use crate::{
    harnesses::default_home_for, native_export::opencode_dump, Operation, OperationRequest,
};
use rusqlite::{
    params, params_from_iter, types::Value as Sql, Connection, OpenFlags, TransactionBehavior,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const CHILDREN: [(&str, &str); 4] = [
    ("messages", "message"),
    ("parts", "part"),
    ("session_message", "session_message"),
    ("todo", "todo"),
];

fn open(home: &Path, write: bool) -> Result<Connection> {
    let flags = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let c = Connection::open_with_flags(home.join("opencode.db"), flags)?;
    c.busy_timeout(std::time::Duration::from_secs(2))?;
    c.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
    Ok(c)
}
fn exists(c: &Connection, table: &str) -> Result<bool> {
    Ok(c.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |r| r.get(0),
    )?)
}
fn has(c: &Connection, table: &str, key: &str, id: &str) -> Result<bool> {
    Ok(c.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE {key}=?1)"),
        [id],
        |r| r.get(0),
    )?)
}
fn ident(v: &Value, key: &str) -> Result<String> {
    Ok(v[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Missing OpenCode identity")?
        .to_owned())
}
fn insert(c: &Connection, table: &str, row: &Value) -> Result<()> {
    let obj = row.as_object().ok_or("Invalid OpenCode row")?;
    let mut columns = c.prepare("SELECT name FROM pragma_table_info(?1)")?;
    let allowed = columns
        .query_map([table], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<BTreeSet<_>>>()?;
    let mut names = Vec::new();
    let mut values = Vec::new();
    for (k, v) in obj {
        if !allowed.contains(k) || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err(format!("目标数据库不支持字段 {table}.{k}").into());
        }
        names.push(format!("\"{k}\""));
        values.push(match v {
            Value::Null => Sql::Null,
            Value::String(s) => Sql::Text(s.clone()),
            Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    Sql::Integer(i)
                } else {
                    Sql::Real(n.as_f64().ok_or("Invalid number")?)
                }
            }
            _ => return Err("Expected SQLite scalar".into()),
        });
    }
    let slots = vec!["?"; names.len()].join(",");
    c.execute(
        &format!("INSERT INTO {table} ({}) VALUES ({slots})", names.join(",")),
        params_from_iter(values),
    )?;
    Ok(())
}
fn normalized(mut d: Value) -> Value {
    d.as_object_mut().unwrap().remove("project");
    for (key, _) in CHILDREN {
        let mut rows = d[key].as_array().cloned().unwrap_or_default();
        rows.sort_by_cached_key(Value::to_string);
        d[key] = rows.into();
    }
    d
}
fn restore(c: &Connection, dumps: &[Value]) -> Result<usize> {
    let mut pending = Vec::new();
    let mut seen = BTreeSet::new();
    for d in dumps {
        let session = &d["session"];
        let id = ident(session, "id")?;
        if !seen.insert(id.clone()) {
            return Err("Duplicate session in package".into());
        }
        let project = ident(session, "project_id")?;
        let p = d["project"]
            .as_array()
            .filter(|a| a.len() == 1)
            .and_then(|a| a.first())
            .ok_or("Missing project")?;
        if p["id"] != project {
            return Err("Project mismatch".into());
        }
        if !has(c, "project", "id", &project)? {
            // Do not install executable project hooks from a conversation package.
            if p["commands"]
                .as_str()
                .is_some_and(|s| !matches!(s.trim(), "" | "{}" | "null"))
            {
                return Err("请先用 OpenCode 创建含自定义命令的项目".into());
            }
            insert(c, "project", p)?;
        } else {
            let path: Option<String> = c.query_row(
                "SELECT worktree FROM project WHERE id=?1",
                [&project],
                |r| r.get(0),
            )?;
            if p["worktree"].as_str() != path.as_deref() {
                return Err("目标项目路径冲突".into());
            }
        }
        if let Some(w) = session["workspace_id"].as_str() {
            if !has(c, "workspace", "id", w)? {
                return Err("目标缺少原工作区".into());
            }
        }
        if has(c, "session", "id", &id)? {
            if normalized(opencode_dump(c, &id)?) != normalized(d.clone()) {
                return Err(format!("同 ID 会话内容冲突：{id}").into());
            }
            continue;
        }
        insert(c, "session", session)?;
        pending.push(d);
    }
    for d in &pending {
        let id = ident(&d["session"], "id")?;
        if let Some(parent) = d["session"]["parent_id"].as_str() {
            if !has(c, "session", "id", parent)? {
                return Err("目标缺少父会话，请一并导入".into());
            }
        }
        let mut messages = BTreeSet::new();
        for (key, table) in CHILDREN {
            if let Some(rs) = d.get(key) {
                for row in rs.as_array().ok_or("Invalid session rows")? {
                    if row["session_id"] != id {
                        return Err("Session row owner mismatch".into());
                    }
                    if table == "message" {
                        messages.insert(ident(row, "id")?);
                    }
                    if table == "part" && !messages.contains(&ident(row, "message_id")?) {
                        return Err("Part refers to another message".into());
                    }
                    insert(c, table, row)?;
                }
            }
        }
    }
    Ok(pending.len())
}
pub(crate) fn import(home: &Path, dumps: &[Value], apply: bool) -> Result<Value> {
    let mut c = open(home, true)?;
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let count = restore(&tx, dumps)?;
    if apply {
        tx.commit()?;
    } else {
        tx.rollback()?;
    }
    Ok(
        json!({"count":count,"message":format!("{} 条待写入或已写入，{} 条内容相同。",count,dumps.len()-count)}),
    )
}

const BIN: &str = "prismdeck_trash_v1";
fn selected(c: &Connection, ids: &[String]) -> Result<Vec<Value>> {
    if ids.is_empty() {
        return Err("请选择会话".into());
    }
    let mut set = BTreeSet::new();
    for id in ids {
        if !has(c, "session", "id", id)? {
            return Err("会话列表已变化".into());
        }
        let mut q=c.prepare("WITH RECURSIVE family(id) AS (SELECT id FROM session WHERE id=?1 UNION SELECT s.id FROM session s JOIN family f ON s.parent_id=f.id) SELECT id FROM family")?;
        for row in q.query_map([id], |r| r.get::<_, String>(0))? {
            set.insert(row?);
        }
    }
    let mut dumps = Vec::new();
    for id in set {
        for (table, col) in [
            ("session_share", "session_id"),
            ("session_input", "session_id"),
            ("session_context_epoch", "session_id"),
            ("event_sequence", "aggregate_id"),
        ] {
            if exists(c, table)? && has(c, table, col, &id)? {
                return Err(format!("该会话含 {table} 扩展状态，请在 OpenCode 中管理。").into());
            }
        }
        // Reject dependent rows from newer schemas rather than silently cascading them.
        for (parent, allowed) in [
            (
                "session",
                &[
                    "message",
                    "session_message",
                    "todo",
                    "part",
                    "session_share",
                    "session_input",
                    "session_context_epoch",
                ][..],
            ),
            ("message", &["part"][..]),
            ("part", &[][..]),
            ("todo", &[][..]),
            ("session_message", &[][..]),
        ] {
            let mut q=c.prepare("SELECT m.name FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type='table' AND f.\"table\"=?1")?;
            for child in q.query_map([parent], |r| r.get::<_, String>(0))? {
                if !allowed.contains(&child?.as_str()) {
                    return Err("未知 OpenCode 关联表，已停止删除".into());
                }
            }
        }
        let d = opencode_dump(c, &id)?;
        let mismatch: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM part p LEFT JOIN message m ON m.id=p.message_id
             WHERE (m.session_id=?1 AND p.session_id IS NOT ?1)
                OR (p.session_id=?1 AND m.session_id IS NOT ?1))",
            [&id],
            |r| r.get(0),
        )?;
        if mismatch {
            return Err("Message ownership conflict".into());
        }
        dumps.push(d);
    }
    Ok(dumps)
}

pub(crate) fn operate(req: &OperationRequest) -> Result<Value> {
    let home = req
        .home
        .as_ref()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_home_for("opencode"));
    let write = !matches!(req.action, Operation::Trash | Operation::PlanDelete);
    if matches!(req.action, Operation::Trash) && !home.join("opencode.db").exists() {
        return Ok(json!({"items":[]}));
    }
    let mut c = open(&home, write)?;
    let tx = c.transaction_with_behavior(if write {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    })?;
    let result = match req.action {
        Operation::Trash => {
            let mut items = Vec::new();
            if exists(&tx, BIN)? {
                let mut q = tx.prepare(
                    "SELECT id,title,created,bytes FROM prismdeck_trash_v1 ORDER BY created DESC",
                )?;
                for row in q.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"deleted":r.get::<_,String>(2)?,"bytes":r.get::<_,i64>(3)?,"path":"","projectHandled":true})))?{items.push(row?);}
            }
            json!({"items":items})
        }
        Operation::Restore | Operation::Purge => {
            let id = req.id.as_deref().ok_or("Missing trash ID")?;
            if matches!(req.action, Operation::Restore) {
                let raw: String = tx.query_row(
                    "SELECT payload FROM prismdeck_trash_v1 WHERE id=?1",
                    [id],
                    |r| r.get(0),
                )?;
                restore(&tx, &serde_json::from_str::<Vec<Value>>(&raw)?)?;
            }
            if tx.execute("DELETE FROM prismdeck_trash_v1 WHERE id=?1", [id])? != 1 {
                return Err("回收站记录已变化".into());
            }
            json!({"count":1})
        }
        Operation::PlanDelete | Operation::Delete => {
            if req.project_mode.as_deref().is_some_and(|m| m != "none") {
                return Err("仅支持会话清理".into());
            }
            let dumps = selected(&tx, req.ids.as_deref().unwrap_or_default())?;
            let payload = serde_json::to_string(&dumps)?;
            let token = format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&(&home, req.permanent, &payload))?)
            );
            let sessions:Vec<_>=dumps.iter().map(|d|json!({"id":d["session"]["id"],"title":d["session"]["title"],"subagent":d["session"]["parent_id"].is_string()})).collect();
            if matches!(req.action, Operation::PlanDelete) {
                json!({"token":token,"sessions":sessions,"paths":[],"remaining":0})
            } else {
                if req.token.as_deref() != Some(&token) {
                    return Err("会话已变化，请重新预览".into());
                }
                if !req.permanent {
                    tx.execute_batch("CREATE TABLE IF NOT EXISTS prismdeck_trash_v1(id TEXT PRIMARY KEY,title TEXT NOT NULL,created TEXT NOT NULL,bytes INTEGER NOT NULL,payload TEXT NOT NULL)")?;
                    tx.execute("INSERT INTO prismdeck_trash_v1 VALUES(lower(hex(randomblob(16))),?1,?2,?3,?4)",params![sessions[0]["title"].as_str().unwrap_or("OpenCode"),chrono::Local::now().to_rfc3339(),payload.len(),payload])?;
                }
                let mut ids = Vec::new();
                for s in sessions {
                    let id = ident(&s, "id")?;
                    for table in ["part", "message", "todo", "session_message"] {
                        if exists(&tx, table)? {
                            tx.execute(&format!("DELETE FROM {table} WHERE session_id=?1"), [&id])?;
                        }
                    }
                    tx.execute("DELETE FROM session WHERE id=?1", [&id])?;
                    ids.push(id);
                }
                json!({"count":ids.len(),"affectedIds":ids})
            }
        }
        _ => return Err("Unsupported operation".into()),
    };
    tx.commit()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn import_trash_restore_conflicts_and_purge_are_atomic() {
        let dir = std::env::temp_dir().join(format!("prism-oc-roundtrip-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let c = Connection::open(dir.join("opencode.db")).unwrap();
        c.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,worktree TEXT);CREATE TABLE session(id TEXT PRIMARY KEY,project_id TEXT REFERENCES project(id),parent_id TEXT,title TEXT);CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT REFERENCES session(id) ON DELETE CASCADE,time_created INTEGER,data TEXT);CREATE TABLE part(id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT REFERENCES message(id) ON DELETE CASCADE,time_created INTEGER,data TEXT);").unwrap();
        let d = json!({"project":[{"id":"p","worktree":"work"}],"session":{"id":"s","project_id":"p","parent_id":null,"title":"test"},"messages":[{"id":"m","session_id":"s","time_created":0,"data":"hello"}],"parts":[{"id":"a","message_id":"m","session_id":"s","time_created":1,"data":"text"}]});
        assert_eq!(import(&dir, &[d.clone()], false).unwrap()["count"], 1);
        assert!(!has(&c, "session", "id", "s").unwrap());
        import(&dir, &[d.clone()], true).unwrap();
        assert_eq!(import(&dir, &[d.clone()], true).unwrap()["count"], 0);
        let mut bad = d.clone();
        bad["session"]["id"] = "bad".into();
        assert!(import(&dir, &[bad], true).is_err());
        assert!(!has(&c, "session", "id", "bad").unwrap());
        c.execute("INSERT INTO session VALUES ('child','p','s','child')", [])
            .unwrap();
        let mut r:OperationRequest=serde_json::from_value(json!({"provider":"opencode","action":"planDelete","language":"en","home":dir,"ids":["s"]})).unwrap();
        let plan = operate(&r).unwrap();
        assert_eq!(plan["sessions"].as_array().unwrap().len(), 2);
        r.token = plan["token"].as_str().map(String::from);
        r.action = Operation::Delete;
        c.execute("UPDATE session SET title='new' WHERE id='s'", [])
            .unwrap();
        assert!(operate(&r).is_err());
        r.action = Operation::PlanDelete;
        r.token = operate(&r).unwrap()["token"].as_str().map(String::from);
        r.action = Operation::Delete;
        operate(&r).unwrap();
        assert!(!has(&c, "part", "id", "a").unwrap());
        r.action = Operation::Trash;
        r.id = operate(&r).unwrap()["items"][0]["id"]
            .as_str()
            .map(String::from);
        c.execute("INSERT INTO session VALUES('s','p',NULL,'different')", [])
            .unwrap();
        r.action = Operation::Restore;
        assert!(operate(&r).is_err());
        assert!(!has(&c, "session", "id", "child").unwrap());
        c.execute("DELETE FROM session WHERE id='s'", []).unwrap();
        operate(&r).unwrap();
        assert!(has(&c, "part", "id", "a").unwrap());
        assert!(has(&c, "session", "id", "child").unwrap());
        r.action = Operation::PlanDelete;
        r.token = operate(&r).unwrap()["token"].as_str().map(String::from);
        r.action = Operation::Delete;
        operate(&r).unwrap();
        r.action = Operation::Trash;
        r.id = operate(&r).unwrap()["items"][0]["id"]
            .as_str()
            .map(String::from);
        r.action = Operation::Purge;
        operate(&r).unwrap();
        r.action = Operation::Trash;
        assert_eq!(operate(&r).unwrap()["items"], json!([]));
        drop(c);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn package_roundtrip_through_desktop_operations() {
        let dir = std::env::temp_dir().join(format!("prism-oc-package-{}", std::process::id()));
        let source = dir.join("src");
        let target = dir.join("dst");
        let ddl="CREATE TABLE project(id TEXT PRIMARY KEY,worktree TEXT,name TEXT);
            CREATE TABLE session(id TEXT PRIMARY KEY,project_id TEXT,parent_id TEXT,directory TEXT,title TEXT,time_updated INTEGER,time_created INTEGER,time_archived INTEGER);
            CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT);
            CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,data TEXT);";
        for path in [&source, &target] {
            std::fs::create_dir_all(path).unwrap();
            Connection::open(path.join("opencode.db"))
                .unwrap()
                .execute_batch(ddl)
                .unwrap();
        }
        let src = open(&source, true).unwrap();
        src.execute_batch("INSERT INTO project VALUES('p','work','P'); INSERT INTO session VALUES('s','p',NULL,'work','S',1000,1000,NULL); INSERT INTO message VALUES('m','s',1000,'{}');INSERT INTO part VALUES('i','m','s',1000,'{}')").unwrap();
        let file = dir.join("backup.opencodechat");
        let mut req:OperationRequest=serde_json::from_value(json!({"provider":"opencode","language":"en","home":source,"ids":["s"],"action":"backup","output":file})).unwrap();
        crate::native_export::export(&req).unwrap();
        req.home = Some(target.to_string_lossy().into_owned());
        req.package = Some(file.to_string_lossy().into_owned());
        req.action = Operation::PackageInfo;
        assert_eq!(crate::native_export::import(&req).unwrap()["mainCount"], 1);
        req.action = Operation::Inspect;
        assert_eq!(crate::native_export::import(&req).unwrap()["count"], 1);
        let dst = open(&target, false).unwrap();
        assert!(!has(&dst, "session", "id", "s").unwrap());
        req.action = Operation::Import;
        crate::native_export::import(&req).unwrap();
        assert_eq!(
            opencode_dump(&dst, "s").unwrap(),
            opencode_dump(&src, "s").unwrap()
        );
        assert_eq!(crate::native_export::import(&req).unwrap()["count"], 0);
        drop(dst);
        drop(src);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
