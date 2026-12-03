use crate::{harnesses, OperationRequest};
use rusqlite::{types::ValueRef, Connection};
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipWriter};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn rows(conn: &Connection, sql: &str, key: &str) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare(sql)?;
    let names: Vec<_> = stmt.column_names().into_iter().map(str::to_owned).collect();
    let mut rows = stmt.query([key])?;
    let mut values = Vec::new();
    while let Some(row) = rows.next()? {
        let mut object = Map::new();
        for (index, name) in names.iter().enumerate() {
            let v = match row.get_ref(index)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(i) => i.into(),
                ValueRef::Real(n) => json!(n),
                ValueRef::Text(t) => std::str::from_utf8(t)?.into(),
                ValueRef::Blob(_) => {
                    return Err("Unsupported binary field in OpenCode session".into())
                }
            };
            object.insert(name.clone(), v);
        }
        values.push(object.into());
    }
    Ok(values)
}

pub(crate) fn opencode_dump(conn: &Connection, id: &str) -> Result<Value> {
    let session = rows(conn, "SELECT * FROM session WHERE id=?1", id)?
        .pop()
        .ok_or("OpenCode session disappeared")?;
    let project = rows(
        conn,
        "SELECT * FROM project WHERE id=?1",
        session["project_id"].as_str().unwrap_or(""),
    )?;
    let mut dump = json!({"session":session,"project":project,
        "messages":rows(conn,"SELECT * FROM message WHERE session_id=?1 ORDER BY time_created,id",id)?,
        "parts":rows(conn,"SELECT * FROM part WHERE session_id=?1 ORDER BY time_created,id",id)?});
    for table in ["session_message", "todo"] {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [table],
            |r| r.get(0),
        )?;
        if exists {
            dump[table] = rows(
                conn,
                &format!("SELECT * FROM {table} WHERE session_id=?1"),
                id,
            )?
            .into();
        }
    }
    Ok(dump)
}

fn package(req: &OperationRequest, file: &mut File) -> Result<usize> {
    if req.include_files {
        return Err("该来源支持导出原始会话记录，请选择「仅对话」。".into());
    }
    let provider = req.provider.as_str();
    let catalog = harnesses::read_native_catalog(provider, req.home.as_deref(), &req.language)?;
    let root = Path::new(&catalog.home).canonicalize()?;
    let ids = req
        .ids
        .clone()
        .unwrap_or_default()
        .into_iter()
        .collect::<HashSet<_>>();
    let projects = req
        .project_ids
        .clone()
        .unwrap_or_default()
        .into_iter()
        .collect::<HashSet<_>>();
    let mut seen = HashSet::new();
    let snap = if provider == "opencode" {
        Some(harnesses::open_sqlite_readonly_snapshot(
            &root.join("opencode.db"),
        )?)
    } else {
        None
    };
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut manifest = Vec::new();
    for project in catalog.projects {
        for session in project.sessions {
            if !ids.contains(&session.id) && !projects.contains(&project.id) {
                continue;
            }
            let (relative, entry) = if let Some(snap) = &snap {
                let name = format!("sessions/{}.json", manifest.len());
                zip.start_file(&name, options)?;
                serde_json::to_writer(&mut zip, &opencode_dump(&snap.conn, &session.id)?)?;
                (None, name)
            } else {
                let path = PathBuf::from(&session.path).canonicalize()?;
                let rel = path.strip_prefix(&root)?.to_path_buf();
                let mut input = File::open(&path)?;
                let before = input.metadata()?;
                let name = format!(
                    "sessions/{}.{}",
                    manifest.len(),
                    if provider == "gemini-cli" {
                        "json"
                    } else {
                        "jsonl"
                    }
                );
                zip.start_file(&name, options)?;
                let copied = io::copy(&mut input, &mut zip)?;
                let after = fs::metadata(&path)?;
                if copied != before.len()
                    || copied != after.len()
                    || before.modified()? != after.modified()?
                {
                    return Err("会话在导出时发生变化，请重试。".into());
                }
                (Some(rel), name)
            };
            seen.insert(session.id.clone());
            manifest.push(json!({"entry":entry,"relative":relative,"id":session.id,"title":session.title,"parentId":session.parent_id,
                "subagent":session.subagent,"project":project.path,"projectTitle":project.title}));
        }
    }
    if manifest.is_empty() || !ids.is_subset(&seen) {
        return Err("选择的会话已变化，请刷新。".into());
    }
    zip.start_file("manifest.json", options)?;
    serde_json::to_writer(
        &mut zip,
        &json!({"format":"prismdeck-session-export","version":1,"provider":provider,"sessions":manifest}),
    )?;
    zip.finish()?.sync_all()?;
    Ok(manifest.len())
}

pub(crate) fn export(req: &OperationRequest) -> Result<Value> {
    let output = Path::new(req.output.as_deref().ok_or("请选择导出位置")?);
    let suffix = format!("{}chat", req.provider.as_str());
    if !output.is_absolute() || output.extension().and_then(|s| s.to_str()) != Some(&suffix) {
        return Err(format!("请选择 .{suffix} 文件").into());
    }
    let tmp = output.with_extension(format!("{suffix}.{}.partial", std::process::id()));
    let mut file = File::options().write(true).create_new(true).open(&tmp)?;
    let result = (|| {
        let count = package(req, &mut file)?;
        file.flush()?;
        drop(file);
        // Publish only complete packages and never replace a file chosen by another writer.
        fs::hard_link(&tmp, output)?;
        Ok(json!({"count":count,"message":format!("已导出 {count} 条原始会话记录。")}))
    })();
    let _ = fs::remove_file(&tmp);
    result
}

fn component_ok(s: &str) -> bool {
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    !s.is_empty()
        && !s.starts_with('.')
        && !s.ends_with(['.', ' '])
        && !s
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !(stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
}

pub(crate) fn restore_path(provider: &str, relative: &str) -> Result<PathBuf> {
    let relative = relative.replace('\\', "/");
    let fields: Vec<_> = relative.split('/').collect();
    if !fields.iter().all(|s| component_ok(s)) {
        return Err("Invalid session path in package".into());
    }
    let valid = match (provider, fields.as_slice()) {
        ("gemini-cli", [_, "chats", file]) => {
            file.starts_with("session-") && file.ends_with(".json")
        }
        ("claude-code", ["projects", _, file]) => file.ends_with(".jsonl"),
        ("claude-code", ["projects", _, _, "subagents", file]) => {
            file.starts_with("agent-") && file.ends_with(".jsonl")
        }
        _ => false,
    };
    if !valid {
        return Err("Unsupported native session layout".into());
    }
    Ok(fields.iter().collect())
}

fn validate_body(provider: &str, id: &str, content: &[u8]) -> Result<()> {
    if provider == "gemini-cli" {
        let value: Value = serde_json::from_slice(content)?;
        if value["sessionId"] != id || !value["messages"].is_array() {
            return Err("Gemini session header mismatch".into());
        }
    } else {
        let mut found = false;
        for line in content
            .split(|b| *b == 10)
            .filter(|s| !s.iter().all(u8::is_ascii_whitespace))
        {
            let row: Value = serde_json::from_slice(line)?;
            if let Some(s) = row["sessionId"].as_str() {
                if s != id {
                    return Err("Claude session ID conflict".into());
                }
                found = true;
            }
        }
        if !found {
            return Err("Missing Claude session ID".into());
        }
    }
    Ok(())
}

pub(crate) fn import(req: &OperationRequest) -> Result<Value> {
    use crate::Operation;
    use std::io::Read;
    let provider = req.provider.as_str();
    let path = Path::new(req.package.as_deref().ok_or("Missing package")?);
    let f = File::open(path)?;
    let bytes = f.metadata()?.len();
    let mut archive = zip::ZipArchive::new(f)?;
    let mut manifest = Vec::new();
    archive
        .by_name("manifest.json")?
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut manifest)?;
    if manifest.len() > 4 * 1024 * 1024 {
        return Err("Package manifest exceeds limit".into());
    }
    let info: Value = serde_json::from_slice(&manifest)?;
    if info["format"] != "prismdeck-session-export"
        || info["version"] != 1
        || info["provider"] != provider
    {
        return Err("Package format or provider mismatch".into());
    }
    let records = info["sessions"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 10000)
        .ok_or("Invalid package sessions")?;
    let mut projects = std::collections::BTreeMap::new();
    for rec in records {
        let p = rec["project"].as_str().unwrap_or("");
        projects.insert(p, json!({"path":p,"title":rec["projectTitle"]}));
    }
    if matches!(req.action, Operation::PackageInfo) {
        let sub = records.iter().filter(|rec| rec["subagent"] == true).count();
        return Ok(
            json!({"projects":projects.into_values().collect::<Vec<_>>(),"bytes":bytes,"created":"","mainCount":records.len()-sub,
            "subagentCount":sub,"hasFiles":false,"fileCount":0,"fileBytes":0,"suggestedTarget":"","raw":false}),
        );
    }
    if req.map || req.restore_files || req.mode.as_deref() == Some("copy") {
        return Err("此格式保留原始会话编号及项目归属".into());
    }
    let home = req
        .home
        .as_ref()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| harnesses::default_home_for(provider));
    if provider == "opencode" {
        let mut dumps = Vec::new();
        let mut remaining = 256 * 1024 * 1024u64;
        for (idx, rec) in records.iter().enumerate() {
            let name = format!("sessions/{idx}.json");
            if rec["entry"] != name {return Err("Invalid session package entry".into());}
            let entry = archive.by_name(&name)?;
            let size = entry.size();
            if size > remaining || size > 128*1024*1024 {return Err("Session package exceeds limit".into());}
            let mut data = Vec::new();
            entry.take(size+1).read_to_end(&mut data)?;
            if data.len() as u64 != size {return Err("Invalid entry size".into());}
            remaining -= size;
            let dump:Value = serde_json::from_slice(&data)?;
            if dump["session"]["id"] != rec["id"] {return Err("Session identity mismatch".into());}
            dumps.push(dump);
        }
        return crate::opencode_store::import(&home,&dumps,matches!(req.action,Operation::Import));
    }
    let root = home.canonicalize()?;
    let mut staged = Vec::new();
    let mut seen = HashSet::new();
    let mut total = 0u64;
    for (idx, rec) in records.iter().enumerate() {
        let name = rec["entry"].as_str().ok_or("Missing package entry")?;
        let expected = format!(
            "sessions/{idx}.{}",
            if provider == "gemini-cli" {
                "json"
            } else {
                "jsonl"
            }
        );
        if name != expected {
            return Err("Invalid package entry name".into());
        }
        let rel = restore_path(
            provider,
            rec["relative"].as_str().ok_or("Missing relative path")?,
        )?;
        let id = rec["id"].as_str().ok_or("Missing session ID")?;
        if !seen.insert(rel.to_string_lossy().to_lowercase()) {
            return Err("Duplicate session path".into());
        }
        let mut entry = archive.by_name(name)?;
        let limit = 128 * 1024 * 1024;
        if entry.size() > limit || total.saturating_add(entry.size()) > 256 * 1024 * 1024 {
            return Err("Restore package exceeds size limit".into());
        }
        let mut content = Vec::new();
        (&mut entry).take(limit + 1).read_to_end(&mut content)?;
        if content.len() as u64 != entry.size() {
            return Err("Invalid entry size".into());
        }
        total += content.len() as u64;
        validate_body(provider, id, &content)?;
        let dst = root.join(rel);
        for ancestor in dst.ancestors().take_while(|p| *p != root) {
            match fs::symlink_metadata(ancestor) {
                Ok(meta)
                    if meta.file_type().is_symlink()
                        || !ancestor.canonicalize()?.starts_with(&root) =>
                {
                    return Err("Restore path crosses a link".into())
                }
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        if dst.exists() {
            if dst.metadata()?.len() != content.len() as u64 || fs::read(&dst)? != content {
                return Err(format!("目标已有不同内容：{}", dst.display()).into());
            }
        } else {
            staged.push((dst, content));
        }
    }
    let count = staged.len();
    if matches!(req.action, Operation::Import) {
        for (dst, content) in staged {
            let parent = dst.parent().ok_or("Invalid destination")?;
            fs::create_dir_all(parent)?;
            if !parent.canonicalize()?.starts_with(&root) {
                return Err("Destination changed during restore".into());
            }
            let tmp = dst.with_extension(format!("{}.partial", std::process::id()));
            let mut f = File::options().write(true).create_new(true).open(&tmp)?;
            let write = (|| -> io::Result<()> {
                f.write_all(&content)?;
                f.sync_all()?;
                drop(f);
                fs::hard_link(&tmp, &dst)
            })();
            let _ = fs::remove_file(&tmp);
            write?;
        }
    }
    Ok(
        json!({"count":count,"message":format!("{} 条会话，{} 条与本地相同。",count,records.len()-count)}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_packages_restore_into_an_empty_home_and_preserve_conflicts() {
        let root = std::env::temp_dir().join(format!("prism-export-test-{}", std::process::id()));
        for (provider,relative,raw) in [
            ("claude-code","projects/-demo/sess.jsonl","{\"type\":\"user\",\"sessionId\":\"sess\",\"cwd\":\"demo\",\"message\":{\"content\":\"hello\"}}\n"),
            ("gemini-cli","project/chats/session-1.json","{\"sessionId\":\"sess\",\"messages\":[{\"type\":\"user\",\"content\":\"hello\"}]}"),
        ]{
            let home=root.join(provider);
            let src=home.join(relative);
            fs::create_dir_all(src.parent().unwrap()).unwrap();
            fs::write(&src,raw).unwrap();
            let out=root.join(format!("{provider}.{provider}chat"));
            let mut req:OperationRequest=serde_json::from_value(json!({"provider":provider,"language":"en","action":"backup","home":home,"output":out,"ids":["sess"]})).unwrap();
            export(&req).unwrap();
            let dst_home=home.join("restored");
            fs::create_dir(&dst_home).unwrap();
            req.home=Some(dst_home.to_string_lossy().into_owned());req.package=Some(out.to_string_lossy().into_owned());
            req.action=crate::Operation::Inspect;
            assert_eq!(import(&req).unwrap()["count"],1);
            let dst=dst_home.join(relative);
            assert!(!dst.exists());
            req.action=crate::Operation::Import;
            assert_eq!(import(&req).unwrap()["count"],1);
            assert_eq!(fs::read_to_string(&dst).unwrap(),raw);
            assert_eq!(import(&req).unwrap()["count"],0);
            fs::write(&dst,"conflict").unwrap();
            assert!(import(&req).is_err());
            assert_eq!(fs::read_to_string(&dst).unwrap(),"conflict");
        }
        assert!(restore_path("gemini-cli", "../chats/session-x.json").is_err());
        assert!(restore_path("claude-code", "projects/x/CON.jsonl").is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn opencode_export_keeps_only_selected_session_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE session(id TEXT,project_id TEXT);CREATE TABLE project(id TEXT);
        CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
        CREATE TABLE part(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
        CREATE TABLE session_message(session_id TEXT,data TEXT);
        INSERT INTO project VALUES ('demo'); INSERT INTO session VALUES ('a','demo'),('b','demo');
        INSERT INTO message VALUES ('m','a',1000,'hello'),('other','b',1200,'private');
        INSERT INTO part VALUES ('p','a',1100,'text');INSERT INTO session_message VALUES('a','new schema');").unwrap();
        let export = opencode_dump(&conn, "a").unwrap();
        assert_eq!(export["messages"].as_array().unwrap().len(), 1);
        assert_eq!(export["parts"][0]["id"], "p");
        assert_eq!(export["session_message"][0]["data"], "new schema");
        assert!(!export.to_string().contains("private"));
    }
}
