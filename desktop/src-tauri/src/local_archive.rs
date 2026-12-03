use rusqlite::{params, Connection, OpenFlags};
use serde_json::Value;
use std::{fs, path::Path};

pub fn set(
    db: &Path,
    provider: &str,
    home: &str,
    ids: &[String],
    archived: bool,
) -> Result<(), String> {
    if ids.is_empty() || ids.iter().any(String::is_empty) {
        return Err("请选择对话".into());
    }
    if let Some(parent) = db.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut conn = Connection::open(db).map_err(|e| e.to_string())?;
    (|| -> rusqlite::Result<()> {
        let tx = conn.transaction()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS archive(provider TEXT NOT NULL, home TEXT NOT NULL, id TEXT NOT NULL, archived INTEGER NOT NULL, PRIMARY KEY(provider,home,id))")?;
        {
            let mut statement = tx.prepare("INSERT INTO archive VALUES (?1,?2,?3,?4) ON CONFLICT(provider,home,id) DO UPDATE SET archived=excluded.archived")?;
            for id in ids {
                statement.execute(params![provider, home, id, archived])?;
            }
        }
        tx.commit()
    })().map_err(|e| e.to_string())
}

pub fn apply(db: &Path, provider: &str, catalog: &mut Value) -> Result<(), String> {
    if !db.is_file() {
        return Ok(());
    }
    let home = catalog["home"].as_str().ok_or("Missing catalog home")?;
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id,archived FROM archive WHERE provider=?1 AND home=?2")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![provider, home], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<std::collections::HashMap<_, _>>>()
        .map_err(|e| e.to_string())?;
    for project in catalog["projects"].as_array_mut().into_iter().flatten() {
        for session in project["sessions"].as_array_mut().into_iter().flatten() {
            if let Some(value) = session["id"].as_str().and_then(|id| rows.get(id)) {
                session["archived"] = (*value).into();
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn archive_survives_reopen_and_is_scoped_by_provider_and_home() {
        let path =
            std::env::temp_dir().join(format!("prism-archive-test-{}.sqlite", std::process::id()));
        let read = |provider, home| {
            let mut cat =
                json!({"home":home,"projects":[{"sessions":[{"id":"same","archived":false}]}]});
            apply(&path, provider, &mut cat).unwrap();
            cat["projects"][0]["sessions"][0]["archived"]
                .as_bool()
                .unwrap()
        };
        let ids = vec!["same".into()];
        set(&path, "claude-code", "a", &ids, true).unwrap();
        assert!(read("claude-code", "a"));
        assert!(!read("claude-code", "b"));
        assert!(!read("codex", "a"));
        set(&path, "claude-code", "a", &ids, false).unwrap();
        assert!(!read("claude-code", "a"));
        fs::remove_file(path).unwrap();
    }
}
