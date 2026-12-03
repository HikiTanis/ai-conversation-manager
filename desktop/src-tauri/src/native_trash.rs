use crate::{harnesses, native_export::restore_path, Operation, OperationRequest};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MARKER: &str = ".prismdeck-trash-";

struct Entry {
    path: PathBuf,
    relative: PathBuf,
    hash: String,
    session: harnesses::NativeSession,
}

fn digest(path: &Path) -> Result<String> {
    let mut input = fs::File::open(path)?;
    let mut hash = Sha256::new();
    io::copy(&mut input, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn trash_entries(root: &Path, provider: &str) -> Vec<(String, PathBuf, PathBuf)> {
    let mut out = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(6)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
    {
        let path = entry.path();
        let Some((base, tag)) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.rsplit_once(MARKER))
        else {
            continue;
        };
        if tag.len() != 32 || !tag.bytes().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let original = path.with_file_name(base);
        let Ok(rel) = original.strip_prefix(root) else {
            continue;
        };
        if restore_path(provider, &rel.to_string_lossy()).is_err() {
            continue;
        }
        let id = format!("{:x}", Sha256::digest(path.to_string_lossy().as_bytes()));
        out.push((id, path.to_owned(), original));
    }
    out
}

pub(crate) fn operate(req: &OperationRequest) -> Result<Value> {
    let provider = req.provider.as_str();
    let home = req
        .home
        .as_ref()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| harnesses::default_home_for(provider));
    if matches!(req.action, Operation::Trash) && !home.is_dir() {
        return Ok(json!({"items":[]}));
    }
    let root = home.canonicalize()?;
    if matches!(
        req.action,
        Operation::Trash | Operation::Restore | Operation::Purge
    ) {
        let entries = trash_entries(&root, provider);
        if matches!(req.action, Operation::Trash) {
            let items:Vec<_>=entries.into_iter().map(|(id,p,original)|json!({"id":id,"title":original.file_name().unwrap_or_default().to_string_lossy(),
                "path":original.parent(),"originalPath":original,"bytes":p.metadata().map(|m|m.len()).unwrap_or(0),"deleted":"","projectHandled":true})).collect();
            return Ok(json!({"items":items}));
        }
        let (_, p, original) = entries
            .into_iter()
            .find(|(id, _, _)| Some(id) == req.id.as_ref())
            .ok_or("回收站条目已变化")?;
        if matches!(req.action, Operation::Restore) {
            // An existing conversation, even a newer one with the same ID, always wins.
            fs::hard_link(&p, &original)?;
        }
        fs::remove_file(p)?;
        return Ok(json!({"count":1}));
    }
    if req.project_mode.as_deref().is_some_and(|m| m != "none") {
        return Err("此来源仅支持清理会话文件".into());
    }
    let ids = req
        .ids
        .clone()
        .unwrap_or_default()
        .into_iter()
        .collect::<HashSet<_>>();
    if ids.is_empty() {
        return Err("请选择会话".into());
    }
    let cat = harnesses::read_native_catalog(provider, req.home.as_deref(), &req.language)?;
    let sessions: Vec<_> = cat.projects.into_iter().flat_map(|p| p.sessions).collect();
    let parents: Vec<_> = sessions
        .iter()
        .filter(|s| ids.contains(&s.id) && !s.subagent)
        .filter_map(|s| {
            let p = Path::new(&s.path);
            Some(p.parent()?.join(p.file_stem()?).join("subagents"))
        })
        .collect();
    let mut found = HashSet::new();
    let mut rows = Vec::new();
    for session in sessions {
        let path = Path::new(&session.path);
        if !ids.contains(&session.id) && !parents.iter().any(|p| path.starts_with(p)) {
            continue;
        }
        let actual = path.canonicalize()?;
        let relative = actual.strip_prefix(&root)?.to_path_buf();
        restore_path(provider, &relative.to_string_lossy())?;
        if fs::symlink_metadata(path)?.file_type().is_symlink() {
            return Err("Session file is a link".into());
        }
        found.insert(session.id.clone());
        rows.push(Entry {
            hash: digest(&actual)?,
            path: actual,
            relative,
            session,
        });
    }
    if !ids.is_subset(&found) {
        return Err("会话列表已变化，请刷新。".into());
    }
    rows.sort_by(|a, b| a.relative.cmp(&b.relative));
    let mut fingerprint = Sha256::new();
    fingerprint.update(serde_json::to_vec(&(provider, &root, req.permanent))?);
    for r in &rows {
        fingerprint.update(serde_json::to_vec(&(&r.relative, &r.hash))?);
    }
    let token = format!("{:x}", fingerprint.finalize());
    if matches!(req.action, Operation::PlanDelete) {
        return Ok(
            json!({"token":token,"paths":[],"remaining":0,"fileCount":rows.len(),"sessions":rows.iter().map(|r|&r.session).collect::<Vec<_>>()}),
        );
    }
    if req.token.as_deref() != Some(&token) {
        return Err("会话内容已变化，请重新核对删除范围。".into());
    }
    let count = rows.len();
    for r in rows {
        let tag = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let target = r.path.with_file_name(format!(
            "{}{MARKER}{tag:032x}",
            r.path
                .file_name()
                .ok_or("Invalid filename")?
                .to_string_lossy()
        ));
        if target.exists() {
            return Err("Trash destination already exists".into());
        }
        fs::rename(&r.path, &target)?;
        if req.permanent {
            if digest(&target)? != r.hash {
                return Err("会话在清理期间变化，已保留至回收站。".into());
            }
            fs::remove_file(target)?;
        }
    }
    Ok(json!({"count":count,"affectedIds":found}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_plan_and_restore_conflict_leave_the_transcript_intact() {
        let root = std::env::temp_dir().join(format!("prism-trash-test-{}", std::process::id()));
        let p = root.join("project/chats/session-test.json");
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        let raw = b"{\"sessionId\":\"s\",\"messages\":[]}";
        fs::write(&p, raw).unwrap();
        let mut req:OperationRequest=serde_json::from_value(json!({"action":"planDelete","provider":"gemini-cli","language":"en","home":root,"ids":["s"]})).unwrap();
        req.token = operate(&req).unwrap()["token"].as_str().map(String::from);
        fs::write(&p, [raw.as_slice(), b" "].concat()).unwrap();
        req.action = Operation::Delete;
        assert!(operate(&req).is_err());
        assert!(p.exists());
        req.action = Operation::PlanDelete;
        req.token = operate(&req).unwrap()["token"].as_str().map(String::from);
        req.action = Operation::Delete;
        operate(&req).unwrap();
        assert!(!p.exists());
        req.action = Operation::Trash;
        req.id = operate(&req).unwrap()["items"][0]["id"]
            .as_str()
            .map(String::from);
        req.action = Operation::Restore;
        fs::write(&p, "new").unwrap();
        assert!(operate(&req).is_err());
        assert_eq!(fs::read(&p).unwrap(), b"new");
        fs::remove_file(&p).unwrap();
        operate(&req).unwrap();
        assert_eq!(fs::read(&p).unwrap(), [raw.as_slice(), b" "].concat());
        fs::remove_dir_all(root).unwrap();
    }
}
