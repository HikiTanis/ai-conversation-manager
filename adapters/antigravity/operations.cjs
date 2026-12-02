'use strict';
const fs = require('node:fs'), path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const {list, resolveHome, readSummaryDatabase} = require('./backend.cjs');
const idx = require('./index-store.cjs');
const {idsOf,checked,sessionPaths,captureIndex,hubFile,nativeDb,tableExists} = idx;
const base = '.conversation-manager', txn = base + '/transaction', trash = base + '/trash';
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const exists = fs.existsSync;
function ensureOffline(home) {
  if (process.platform === 'win32') {
    // Hub registration files persist after exit and their PIDs are reused.
    // Check the actual Windows process names, including standalone language servers.
    const ps = spawnSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',"[Diagnostics.Process]::GetProcesses() | ForEach-Object { $_.ProcessName }"],
      {windowsHide:true,encoding:'utf8',timeout:12000});
    if (ps.error || ps.status !== 0 || !ps.stdout.trim()) throw Error('Cannot verify that Antigravity is closed.');
    if (/^(?:Antigravity.*|agy(?:-hub)?|language_server(?:_windows_(?:x64|arm64))?)\r?$/im.test(ps.stdout))
      throw Error('请先完全退出 Antigravity / Close Antigravity first.');
    return;
  }
  const daemon = checked(home,'daemon');
  if (exists(daemon)) {
    for (const name of fs.readdirSync(daemon)) {
      if (!/^hub_\d+\.json$/.test(name)) continue;
      const {pid} = JSON.parse(fs.readFileSync(checked(home,'daemon/'+name),'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Cannot verify the Antigravity hub registration.');
      try { process.kill(pid,0); } catch (e) { if(e.code === 'ESRCH') continue; throw e; }
      throw Error('请先完全退出 Antigravity / Close the Antigravity hub first.');
    }
  }
}
function hashTree(file) {
  const hash = crypto.createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
  let bytes = 0, count = 0;
  function walk(p,relative) {
    const info = fs.lstatSync(p);
    if (info.isSymbolicLink() || path.relative(p,fs.realpathSync.native(p)) !== '') throw Error('Linked file in Antigravity data.');
    hash.update(JSON.stringify([relative,info.isDirectory()?'directory':info.size]));
    if (info.isDirectory()) { for(const child of fs.readdirSync(p).sort()) walk(path.join(p,child),relative+'/'+child); return; }
    if (!info.isFile()) throw Error('Unsupported Antigravity file.');
    const fd = fs.openSync(p,'r');
    try { let n; while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0) hash.update(buffer.subarray(0,n)); }
    finally {fs.closeSync(fd);}
    bytes += info.size; count++;
  }
  walk(file,'');
  return {hash:hash.digest('hex'),bytes,count};
}
function atomicJson(home,rel,obj) {
  const target = checked(home,rel), tmp = checked(home,rel+'.'+crypto.randomUUID());
  fs.writeFileSync(tmp,JSON.stringify(obj),{flag:'wx',flush:true});
  fs.renameSync(tmp,target);
}
function mkdirFor(file) { fs.mkdirSync(path.dirname(file),{recursive:true}); }
function securityPath(home,rel) {
  const uuid = '[0-9a-fA-F-]{36}', live = '(?:conversations/'+uuid+'\\.(?:db(?:-(?:wal|shm|journal))?|pb)|annotations/'+uuid+'\\.pbtxt|presence/'+uuid+'\\.lock|brain/'+uuid+')';
  if (![new RegExp('^'+live+'$'),new RegExp('^\\.conversation-manager/trash/'+uuid+'/(?:meta\\.json|files/'+live+')$'),
        /^\.conversation-manager\/transaction\/stage-\d+$/, /^agyhub_summaries_proto\.pb$/].some(r=>r.test(rel)))
    throw Error('Invalid transaction path.');
  return checked(home,rel);
}
function removeInternal(home,rel) {
  if (rel!==txn && !new RegExp('^\\.conversation-manager/(?:trash|garbage)/[0-9a-f-]{36}$').test(rel)) throw Error('Invalid cleanup path.');
  fs.rmSync(checked(home,rel),{recursive:true,force:true});
}
function withLock(home,fn) {
  const folder=checked(home,base); fs.mkdirSync(folder,{recursive:true});
  const file=checked(home,base+'/control.db');
  for(const suffix of ['-wal','-shm','-journal']) checked(home,base+'/control.db'+suffix);
  const db=new DatabaseSync(file);
  try { db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE'); return fn(); }
  finally {db.close();}
}
function move(home,from,to) {
  const source=securityPath(home,from), target=securityPath(home,to);
  if (exists(target)) throw Error('Refusing to overwrite existing data: '+target);
  mkdirFor(target); fs.renameSync(source,target);
}
function readJournal(home) {
  const file=checked(home,txn+'/journal.json');
  if(!exists(file)) return null;
  const j=JSON.parse(fs.readFileSync(file,'utf8')); idsOf(j.ids);
  if(!Array.isArray(j.moves) || !Number.isInteger(j.started) || j.started<0 || j.started>j.moves.length) throw Error('Malformed recovery journal.');
  for(const m of j.moves) {securityPath(home,m.from);securityPath(home,m.to);}
  if(j.clean && !new RegExp('^\\.conversation-manager/trash/[0-9a-f-]{36}$').test(j.clean)) throw Error('Malformed cleanup journal.');
  return j;
}
function recoverPending(home) {
  if (!exists(checked(home,txn))) return;
  const j=readJournal(home);
  if(!j) {removeInternal(home,txn);return;} // preparations precede the first published journal
  // A killed writer can leave SQLite's hot rollback journal. Opening the
  // original offline database for a transaction lets SQLite recover it first.
  const indexPath=checked(home,nativeDb);
  for(const suffix of ['-wal','-shm','-journal']) checked(home,nativeDb+suffix);
  const db=new DatabaseSync(exists(indexPath)?indexPath:':memory:');
  let current;
  try {db.exec('BEGIN IMMEDIATE');current=digest(idx.captureRows(db,j.ids));db.exec('COMMIT');}
  finally {db.close();}
  const committed=j.committed || (j.before!==j.after && current===j.after);
  if (!committed) {
    if(current!==j.before) throw Error('The conversation index changed after interruption. Preserve the recovery journal.');
    while(j.started>0) {
      const m=j.moves[j.started-1], src=securityPath(home,m.from), dst=securityPath(home,m.to);
      if(exists(dst) && !exists(src)) {
        if(hashTree(dst).hash!==m.hash) throw Error('Moved data changed. Preserve the recovery journal.');
        move(home,m.to,m.from);
      } else if(!exists(src) || exists(dst) || hashTree(src).hash!==m.hash) throw Error('Conflicting recovery files.');
      j.started--; atomicJson(home,txn+'/journal.json',j);
    }
  } else if (j.clean) removeInternal(home,j.clean);
  removeInternal(home,txn);
}
function transact(home,ids,prepare) {
  if (exists(checked(home,txn))) throw Error('请先恢复中断操作 / Recover the interrupted operation first.');
  const indexPath=checked(home,nativeDb);
  for(const suffix of ['-wal','-shm','-journal']) checked(home,nativeDb+suffix);
  const db=new DatabaseSync(exists(indexPath)?indexPath:':memory:');
  let started=false;
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE'); started=true;
    if(exists(indexPath) && (!tableExists(db,'conversation_summaries') ||
       db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('trigger','view') LIMIT 1").get()))
      throw Error('Unrecognized Antigravity native index. No changes were made.');
    const before=digest(idx.captureRows(db,ids));
    fs.mkdirSync(checked(home,txn)); let serial=0;
    const moves=[], next=()=>txn+'/stage-'+serial++;
    const write=(rel,data) => {
      const original=securityPath(home,rel), stage=next();
      fs.writeFileSync(securityPath(home,stage),data,{flag:'wx',flush:true});
      if(exists(original)) moves.push({from:rel,to:next()});
      moves.push({from:stage,to:rel});
    };
    const result=prepare(db,{moves,write,next});
    const j={ids,before,after:digest(idx.captureRows(db,ids)),moves,started:0,clean:result.clean};
    for(const m of moves) {
      const source=securityPath(home,m.from), stamp=hashTree(source).hash;
      if(m.hash && m.hash!==stamp) throw Error('Data changed after planning.');
      m.hash=stamp;
    }
    ensureOffline(home);
    atomicJson(home,txn+'/journal.json',j);
    for(const m of moves) {
      if(hashTree(securityPath(home,m.from)).hash!==m.hash) throw Error('Data changed before move.');
      if(exists(securityPath(home,m.to))) throw Error('A destination file already exists.');
      j.started++; atomicJson(home,txn+'/journal.json',j); move(home,m.from,m.to);
    }
    db.exec('COMMIT'); started=false; j.committed=true;
    atomicJson(home,txn+'/journal.json',j);
    if(j.clean) removeInternal(home,j.clean);
    removeInternal(home,txn); return result;
  } catch(error) {
    if(started) db.exec('ROLLBACK');
    if(exists(checked(home,txn))) recoverPending(home);
    throw error;
  } finally {db.close();}
}
function selectedIndex(db, home, ids) {
  return {tables:idx.captureRows(db,ids),hub:idx.readHub(home).filter(r=>ids.includes(r.id)).map(r=>r.raw.toString('base64'))};
}
function installIndex(home,db,snap,ids,write) {
  if(Object.values(idx.captureRows(db,ids)).some(rows=>rows.length) || idx.readHub(home).some(r=>ids.includes(r.id))) throw Error('Existing conversation index conflict.');
  idx.insertRows(db,snap,ids);
  if(snap.hub.length) write(hubFile,idx.restoredHub(home,snap,ids));
}
function restoreIndex(home,snapshot,values) {
  home=resolveHome(home); const ids=idsOf(values); ensureOffline(home);
  return withLock(home,()=>transact(home,ids,(db,{write})=>{installIndex(home,db,snapshot,ids,write);return {};}));
}
function snapshotSession(home,id) {
  return {index:captureIndex(home,[id]),files:sessionPaths(home,id).sort().map(rel=>({rel,hash:hashTree(checked(home,rel)).hash}))};
}
function copyVerified(src,dst,expected) {
  mkdirFor(dst); fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL);
  const h=crypto.createHash('sha256'), buffer=Buffer.allocUnsafe(1024*1024), file=fs.openSync(dst,'r');
  try { let n;while((n=fs.readSync(file,buffer))>0) h.update(buffer.subarray(0,n)); }
  finally {fs.closeSync(file);}
  if(h.digest('hex')!==expected) throw Error('Package file changed while importing.');
}
function importSessions(home,{sourceRoot,sessions,index}) {
  home=resolveHome(home); ensureOffline(home);
  if(!path.isAbsolute(sourceRoot) || path.relative(sourceRoot,fs.realpathSync.native(sourceRoot))!=='' ||
     overlap(home,sourceRoot) || overlap(sourceRoot,home)) throw Error('Invalid extracted package root.');
  const ids=idsOf(sessions.map(s=>s.id));
  if(ids.length!==sessions.length) throw Error('Duplicate package conversation.');
  return withLock(home,()=>transact(home,ids,(db,{next,moves,write})=>{
    const updated=[];
    for(const {id,expected,files} of sessions) {
      const current={index:selectedIndex(db,home,[id]),files:sessionPaths(home,id).sort().map(rel=>({rel,hash:hashTree(checked(home,rel)).hash}))};
      if(expected) {
        if(digest(expected)!==digest(current)) throw Error('Destination history changed before merge.');
        updated.push(id);
        for(const f of current.files) moves.push({from:f.rel,to:next(),hash:f.hash});
      } else if(current.files.length || current.index.hub.length || Object.values(current.index.tables).some(rows=>rows.length)) throw Error('Destination conversation already exists.');
      const groups=new Map();
      for(const f of files) {
        const brain='brain/'+id, group=f.rel.startsWith(brain+'/')?brain:f.rel;
        if(group!==brain && !['conversations/'+id+'.db','conversations/'+id+'.db-wal','conversations/'+id+'.pb','annotations/'+id+'.pbtxt'].includes(group)) throw Error('Invalid package file ownership.');
        checked(sourceRoot,f.rel);
        if(!path.isAbsolute(f.source) || path.relative(checked(sourceRoot,f.rel),f.source)!=='' || !fs.lstatSync(f.source).isFile()) throw Error('Invalid package input path.');
        if(!groups.has(group)) groups.set(group,next());
        const stage=groups.get(group), dst=checked(home,stage+f.rel.slice(group.length));
        copyVerified(f.source,dst,f.hash);
      }
      if(!groups.has('conversations/'+id+'.db')) throw Error('Missing native conversation database.');
      for(const [group,stage] of groups) moves.push({from:stage,to:group});
    }
    for(const id of updated) idx.removeRows(db,[id]);
    idx.insertRows(db,index,ids);
    if(index.hub.length || idx.readHub(home).some(r=>updated.includes(r.id))) write(hubFile,idx.restoredHub(home,index,ids,updated));
    return {message:'已导入 / Imported.'};
  }));
}
function dropIndex(home,db,ids,write) {
  idx.removeRows(db,ids);
  const all=idx.readHub(home);
  if(all.some(r=>ids.includes(r.id))) write(hubFile,Buffer.concat(all.filter(r=>!ids.includes(r.id)).map(r=>r.raw)));
}
function relations(home) {
  const file=checked(home,nativeDb);
  if(!exists(file)) return [];
  return readSummaryDatabase(file,db=>{
    const rows=[];
    for(const [table,parent] of [['conversation_summaries','parent_conversation_id'],['conversation_parents','parent_id']]) {
      if (!tableExists(db,table)) continue;
      const cols=db.prepare('pragma table_info('+table+')').all().map(r=>r.name);
      rows.push(...db.prepare('SELECT conversation_id AS id,'+(cols.includes(parent)?parent:"''")+' AS parent FROM '+table).all());
    }
    return rows;
  });
}
function descendants(values,edges) {
  const ids=new Set(values);
  let previous; do {previous=ids.size;for(const e of edges) if(ids.has(e.parent)) ids.add(e.id);} while(previous!==ids.size);
  return idsOf([...ids]);
}
function overlap(a,b) {
  const rel=path.relative(a,b);
  return !rel || (!path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep));
}
function directoryProof(folder) {
  if(!folder || !path.isAbsolute(folder) || folder===path.parse(folder).root) return null;
  try {
    const s=fs.lstatSync(folder,{bigint:true});
    if(!s.isDirectory() || s.isSymbolicLink() || path.relative(folder,fs.realpathSync.native(folder)) || !s.ino || !s.birthtimeNs) return null;
    return [s.dev,s.ino,s.birthtimeNs].join('/');
  } catch { return null; }
}
function referenced(catalog,folder,omitted) {
  return catalog.projects.some(p=>p.sessions.some(s=>!omitted.includes(s.id)) &&
    (p.workspaceRoots || [p.path]).some(root=>root && path.isAbsolute(root) && (overlap(folder,root)||overlap(root,folder))));
}
function projectProof(catalog,ids) {
  const projects=catalog.projects.filter(p=>p.sessions.some(s=>ids.includes(s.id)));
  if(catalog.warnings.length || projects.length!==1 || !projects[0].canBackupFiles || !projects[0].sessions.some(s=>!s.subagent) ||
     referenced(catalog,projects[0].path,ids)) return null;
  const folder=projects[0].path, proof=directoryProof(folder);
  return proof?{path:folder,proof}:null;
}
function deletionPlan(home,r) {
  if(r.projectMode && r.projectMode!=='none') throw Error('Project folder operations must use the desktop project confirmation.');
  const requested=idsOf(r.ids), catalog=list(home,r.language);
  const byId=new Map(catalog.projects.flatMap(p=>p.sessions.map(s=>[s.id,{...s,projectPath:p.path}])));
  if(requested.some(id=>!byId.has(id))) throw Error('Conversation selection changed.');
  const ids=descendants(requested,relations(home));
  if(!exists(checked(home,nativeDb)) || ids.some(id=>!exists(checked(home,'conversations/'+id+'.db'))))
    throw Error('Native SQLite conversation storage is required for deletion.');
  const sessions=ids.map(id=>{const s=byId.get(id);if(!s) throw Error('A related conversation has no local file. Check the index first.');return {id,title:s.title,subagent:s.subagent,projectPath:s.projectPath};});
  const files=ids.flatMap(id=>sessionPaths(home,id)).sort().map(rel=>({rel,...hashTree(checked(home,rel))}));
  const snapshot=captureIndex(home,ids);
  const folder=projectProof(catalog,ids);
  const token=digest([home,requested,!!r.batch,!!r.permanent,ids,files,snapshot,folder]);
  return {ids,sessions,files,snapshot,token,folder};
}
function trashList(home) {
  const folder=checked(home,trash); if(!exists(folder)) return [];
  return fs.readdirSync(folder).filter(id=>idx.idPattern.test(id)).flatMap(id=>{
    const f=checked(home,trash+'/'+id+'/meta.json'); if(!exists(f)) return [];
    const meta=JSON.parse(fs.readFileSync(f,'utf8'));
    const eligible=meta.folder && !meta.projectHandled && directoryProof(meta.folder.path)===meta.folder.proof;
    return [{id,title:meta.sessions.map(s=>s.title).join(' · '),path:eligible?meta.folder.path:meta.sessions[0].projectPath,deleted:meta.deleted,
      bytes:meta.files.reduce((s,f)=>s+f.bytes,0),projectHandled:!eligible}];
  });
}
function deleteSelected(home,r) {
  const p=deletionPlan(home,r);
  if(p.token!==r.token) throw Error('Deletion scope changed. Review it again.');
  const batch=crypto.randomUUID(), dir=trash+'/'+batch;
  return transact(home,p.ids,(db,{moves,write})=>{
    if(digest(selectedIndex(db,home,p.ids))!==digest(p.snapshot)) throw Error('Conversation index changed.');
    for(const f of p.files) moves.push({from:f.rel,to:dir+'/files/'+f.rel,hash:f.hash});
    write(dir+'/meta.json',JSON.stringify({ids:p.ids,sessions:p.sessions,files:p.files,index:p.snapshot,folder:p.folder,deleted:new Date().toISOString()}));
    dropIndex(home,db,p.ids,write);
    return {clean:r.permanent?dir:undefined,message:r.permanent?'已永久删除 / Deleted permanently.':'已移入回收站 / Moved to trash.'};
  });
}
function restoreTrash(home,batch) {
  idsOf([batch]); const dir=trash+'/'+batch, meta=JSON.parse(fs.readFileSync(checked(home,dir+'/meta.json'),'utf8'));
  const ids=idsOf(meta.ids);
  if(ids.some(id=>sessionPaths(home,id).length)) throw Error('A conversation or attachment with the same ID already exists.');
  return transact(home,ids,(db,{moves,write})=>{
    installIndex(home,db,meta.index,ids,write);
    for(const f of meta.files) {
      if(!ids.some(id=>new RegExp('^(?:conversations/'+id+'\\.(?:pb|db(?:-(?:wal|shm|journal))?)|brain/'+id+'|annotations/'+id+'\\.pbtxt|presence/'+id+'\\.lock)$').test(f.rel)))
        throw Error('Invalid trash entry.');
      moves.push({from:dir+'/files/'+f.rel,to:f.rel,hash:f.hash});
    }
    return {clean:dir,message:'已还原 / Restored.'};
  });
}
function archive(home,r) {
  const ids=idsOf(r.ids), enable=r.action==='archive';
  if(!exists(checked(home,nativeDb)) || ids.some(id=>!exists(checked(home,'conversations/'+id+'.db'))))
    throw Error('Native SQLite conversation storage is required for archiving.');
  const sessions=new Set(list(home,r.language).projects.flatMap(p=>p.sessions.map(s=>s.id)));
  if(ids.some(id=>!sessions.has(id))) throw Error('Conversation selection changed.');
  return transact(home,ids,(db,{write})=>{
    for(const id of ids) {
      const rel='annotations/'+id+'.pbtxt', file=checked(home,rel);
      let text=exists(file)?fs.readFileSync(file,'utf8'):'';
      const pattern=/^archived:[ \t]*(true|false)[ \t]*\r?$/gm;
      if((text.match(/^archived\s*:/gm)||[]).length!==(text.match(pattern)||[]).length) throw Error('Unknown Antigravity archive annotation.');
      text=text.replace(pattern,'').trimEnd();
      write(rel,text+(text?'\n':'')+'archived: '+enable+'\n');
      if(tableExists(db,'conversations_fts') && db.prepare('pragma table_info(conversations_fts)').all().some(c=>c.name==='archived'))
        db.prepare('UPDATE conversations_fts SET archived=? WHERE conversation_id=?').run(+enable,id);
    }
    return {message:enable?'已归档 / Archived.':'已取消归档 / Unarchived.'};
  });
}
function repairPlan(home) {
  const edges=relations(home), all=new Set(edges.map(r=>r.id));
  for(const r of idx.readHub(home)) if(r.id) all.add(r.id);
  const file=checked(home,nativeDb);
  if(exists(file)) readSummaryDatabase(file,db=>{
    if(tableExists(db,'conversations_fts')) for(const row of db.prepare('SELECT DISTINCT conversation_id AS id FROM conversations_fts').all()) all.add(row.id);
  });
  const live=new Set(list(home).projects.flatMap(p=>p.sessions.map(s=>s.id)));
  // Also protect missing ancestors of missing-but-partially-recoverable descendants.
  const retained=new Set([...all].filter(id=>live.has(id)||sessionPaths(home,id).length));
  const ids=[],blocked=[];
  for(const id of [...all].sort()) {
    if(live.has(id)) continue;
    if(descendants([id],edges).some(child=>retained.has(child))) blocked.push({id,rootId:id,title:id,path:''});
    else ids.push(id);
  }
  return {ids,blocked,token:digest([home,ids,edges,ids.length?captureIndex(home,ids):null])};
}
function execute(r) {
  if(r.provider!=='antigravity') throw Error('Unsupported provider.');
  const home=resolveHome(r.home);
  if(r.action==='planDelete') {const p=deletionPlan(home,r);return {sessions:p.sessions,fileCount:p.files.reduce((n,f)=>n+f.count,0),token:p.token,paths:[],remaining:0};}
  if(r.action==='planRepair') return repairPlan(home);
  if(r.action==='trash') return {items:trashList(home)};
  ensureOffline(home);
  return withLock(home,()=>{
    if(r.action==='recover') {recoverPending(home);return {message:'恢复完成 / Recovery complete.'};}
    if(exists(checked(home,txn))) throw Error('Recover the interrupted operation first.');
    switch(r.action) {
      case 'delete': return deleteSelected(home,r);
      case 'archive': case 'unarchive': return archive(home,r);
      case 'restore': return restoreTrash(home,r.id);
      case 'trashProjectProof': case 'finishTrashProject': {
        idsOf([r.id]); const rel=trash+'/'+r.id+'/meta.json';
        const meta=JSON.parse(fs.readFileSync(checked(home,rel),'utf8')), folder=meta.folder;
        if(!folder || meta.projectHandled || !folder.proof) throw Error('No eligible project folder in this trash entry.');
        if(r.action==='trashProjectProof') {
          if(directoryProof(folder.path)!==folder.proof || referenced(list(home,r.language),folder.path,[])) throw Error('Project identity or references have changed.');
          return folder;
        }
        if(r.proof!==folder.proof || exists(folder.path)) throw Error('Project folder removal cannot be verified.');
        meta.projectHandled=true; atomicJson(home,rel,meta); return {message:'Project folder handled.'};
      }
      case 'purge': {
        idsOf([r.id]);const dir=trash+'/'+r.id, dest=base+'/garbage/'+crypto.randomUUID();
        if(!exists(checked(home,dir+'/meta.json'))) throw Error('Trash entry no longer exists.');
        mkdirFor(checked(home,dest));fs.renameSync(checked(home,dir),checked(home,dest));removeInternal(home,dest);
        return {message:'已清空该项 / Trash item purged.'};
      }
      case 'repair': {
        const p=repairPlan(home);if(p.token!==r.token) throw Error('Repair scope changed.');
        if(!p.ids.length) return {message:'没有可修复条目 / No repair needed.'};
        return transact(home,p.ids,(db,{write})=>{
          // The index can contain the only surviving transcript. Keep the selected
          // rows and raw protobuf entries in a restorable batch before removing them.
          const index=selectedIndex(db,home,p.ids);
          const sessions=p.ids.map(id=>({id,title:index.tables.conversation_summaries.find(s=>s.conversation_id===id)?.title || id,projectPath:''}));
          const dir=trash+'/'+crypto.randomUUID();
          write(dir+'/meta.json',JSON.stringify({ids:p.ids,sessions,files:[],index,deleted:new Date().toISOString()}));
          dropIndex(home,db,p.ids,write);
          return {message:'已将所选残留索引备份到回收站 / Selected index entries were moved to trash.'};
        });
      }
      default: throw Error('Unsupported Antigravity operation.');
    }
  });
}
module.exports={execute,captureIndex,restoreIndex,sessionPaths,ensureOffline,snapshotSession,importSessions};
if(require.main===module) {
  try { const req=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(JSON.stringify({ok:true,result:execute(req)})); }
  catch(e) {process.stdout.write(JSON.stringify({ok:false,error:e.message}));process.exitCode=1;}
}
