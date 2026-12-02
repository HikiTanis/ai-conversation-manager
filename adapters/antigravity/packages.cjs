'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { list, readSummaryDatabase } = require('./backend.cjs');
const { captureIndex, importSessions, snapshotSession, sessionPaths, ensureOffline } = require('./operations.cjs');
const { isContainedHistory, isContainedIndex } = require('./merge.cjs');
const { validateImportIndex, checkScopedHub, tables } = require('./index-store.cjs');

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function fail(message) { throw new Error(message); }
function checked(root, relative) {
  const parts = relative.replace(/\\/g, '/').split('/');
  if (!parts.length || parts.some(p => !p || p === '.' || p === '..' || /[:\x00-\x1f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)))
    fail('Invalid relative package path.');
  let file = root;
  if (path.relative(root, fs.realpathSync.native(root))) fail('Linked data root.');
  for (const part of parts) {
    file = path.join(file, part);
    if (fs.lstatSync(file, {throwIfNoEntry:false})?.isSymbolicLink()) fail('Linked path: ' + file);
  }
  return file;
}
function digest(file) {
  const h = crypto.createHash('sha256'), buf = Buffer.allocUnsafe(128 * 1024);
  const fd = fs.openSync(file,'r');
  try { let n; while ((n = fs.readSync(fd,buf)) > 0) h.update(buf.subarray(0,n)); }
  finally { fs.closeSync(fd); }
  return h.digest('hex');
}
function owned(id, rel) {
  return rel === 'conversations/' + id + '.db' || rel === 'conversations/' + id + '.db-wal' ||
    rel === 'annotations/' + id + '.pbtxt' ||
    rel.startsWith('brain/' + id + '/');
}
function inventory(home, id) {
  if (!uuid.test(id)) fail('Invalid conversation ID.');
  const files = [];
  function visit(rel) {
    const file = checked(home, rel), st = fs.lstatSync(file);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) visit(rel + '/' + name);
    } else {
      if (!st.isFile() || !owned(id,rel)) fail('Unknown conversation asset: ' + rel);
      files.push({path:rel, size:st.size, sha256:digest(file)});
    }
  }
  for (const raw of sessionPaths(home,id)) {
    const rel = raw.replace(/\\/g,'/');
    if (rel === 'conversations/' + id + '.db-shm' || rel === 'presence/' + id + '.lock') continue;
    if (rel.endsWith('.db-journal') && fs.statSync(checked(home,rel)).size === 0) continue;
    visit(rel);
  }
  return files.sort((a,b) => a.path.localeCompare(b.path));
}
function copyFile(file, to, expected) {
  fs.mkdirSync(path.dirname(to),{recursive:true});
  fs.copyFileSync(file,to,fs.constants.COPYFILE_EXCL);
  if (digest(to) !== expected) fail('File changed during copy.');
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k,canonical(value[k])]));
  return value;
}
const signature = value => hash(JSON.stringify(canonical(value)));
async function exportNative(r) {
  await ensureOffline(r.home);
  const catalog = list(r.home,r.language);
  const chosen = new Set(r.ids || []), groups = new Set(r.projectIds || []);
  const projects = [], sessions = [], native = [];
  for (const p of catalog.projects) {
    const whole = groups.delete(p.id);
    const selected = p.sessions.filter(s => chosen.has(s.id) || (whole && (r.includeFiles || !s.subagent)));
    if (!selected.length) continue;
    if (r.includeFiles && !p.canBackupFiles) fail('Cannot identify one local project folder: ' + p.title);
    const key = 'project-' + (projects.length + 1);
    projects.push({project_key:key, source_project:p.path, source_project_name:p.title,
      target_folder:key, bundles:[]});
    for (const s of selected) {
      chosen.delete(s.id);
      const files = inventory(r.home,s.id);
      if (!files.some(f => f.path === 'conversations/' + s.id + '.db')) fail('A native SQLite conversation is required.');
      const index = await captureIndex(r.home,[s.id]);
      if (index.tables.conversation_summaries.length !== 1) fail('Missing native index row: ' + s.id);
      const indexFile = checked(r.staging,'index/' + s.id + '.json');
      fs.mkdirSync(path.dirname(indexFile),{recursive:true});
      fs.writeFileSync(indexFile,JSON.stringify(index),{flag:'wx'});
      for (const f of files) copyFile(checked(r.home,f.path),checked(r.staging,'data/' + f.path),f.sha256);
      checkDatabase(checked(r.staging,'data/conversations/' + s.id + '.db'),s.id);
      native.push({id:s.id,files,indexHash:digest(indexFile)});
      sessions.push({thread_id:s.id,origin_thread_id:s.id,title:s.title,project_key:key,archived:s.archived,is_subagent:s.subagent,updated_at:s.updated});
    }
  }
  if (chosen.size || groups.size || !sessions.length) fail('Selected conversations or projects are missing.');
  await ensureOffline(r.home);
  for (const item of native) {
    if (signature(inventory(r.home,item.id)) !== signature(item.files) ||
        hash(JSON.stringify(await captureIndex(r.home,[item.id]))) !== item.indexHash) fail('Conversation changed during backup.');
  }
  if (r.projectIds?.length) {
    const current = list(r.home,r.language);
    const members = c => c.projects.filter(p => r.projectIds.includes(p.id))
      .map(p => [p.id,p.path,p.sessions.map(s => s.id).sort()]).sort((a,b) => a[0].localeCompare(b[0]));
    if (signature(members(current)) !== signature(members(catalog))) fail('Project membership changed during backup.');
  }
  return {schema:1,engine:'antigravity',created_at:new Date().toISOString(),mode:r.includeFiles?'projects':'conversations',projects,sessions,native_sessions:native};
}
function mergeIndexes(indexes) {
  const out = {tables:{conversation_summaries:[],conversation_parents:[],conversations_fts:[]},hub:[]};
  for (const index of indexes) {
    for (const key of Object.keys(out.tables)) out.tables[key].push(...index.tables[key]);
    out.hub.push(...index.hub);
  }
  return out;
}
function checkDatabase(file, id) {
  readSummaryDatabase(file, db => {
    db.exec('PRAGMA trusted_schema=OFF');
    if (db.prepare("select 1 from sqlite_schema where type in ('trigger','view') or upper(sql) like '%CREATE VIRTUAL TABLE%' limit 1").get() ||
        !db.prepare("select 1 from sqlite_schema where type='table' and name='steps'").get() ||
        db.prepare('pragma quick_check').get().quick_check !== 'ok') fail('Unsupported or damaged conversation database.');
    const identities = db.prepare('select distinct cascade_id from trajectory_meta').all();
    if (identities.length !== 1 || identities[0].cascade_id !== id) fail('Native database identity mismatch.');
  });
}
// The last JSONL record for a step is the one the desktop client displays.
// A byte prefix alone can hide an edit if the suffix rewrites an earlier step.
function transcriptExtends(file, older) {
  const fd = fs.openSync(file,'r'), buffer = Buffer.allocUnsafe(128 * 1024);
  const prefix = crypto.createHash('sha256');
  let offset = 0, maxOldStep = -1, minNewStep = Infinity, oldEndsAtLineBreak = true;
  function scan(end, old) {
    const decoder = new TextDecoder('utf-8', {fatal:true});
    let pending = '';
    function record(line) {
      if (!line.trim()) return;
      const row = JSON.parse(line);
      if (!Number.isSafeInteger(row.step_index) || row.step_index < 0 || typeof row.type !== 'string')
        throw Error('Unrecognized transcript record.');
      if (old) maxOldStep = Math.max(maxOldStep, row.step_index);
      else minNewStep = Math.min(minNewStep, row.step_index);
    }
    while (offset < end) {
      const count = fs.readSync(fd,buffer,0,Math.min(buffer.length,end-offset),offset);
      if (!count) throw Error('Transcript changed during comparison.');
      const chunk = buffer.subarray(0,count);
      if (old) {
        prefix.update(chunk);
        oldEndsAtLineBreak = chunk.at(-1) === 10 || chunk.at(-1) === 13;
      } else if (offset === older.size && !oldEndsAtLineBreak && chunk[0] !== 10 && chunk[0] !== 13) return false;
      const lines = (pending + decoder.decode(chunk,{stream:true})).split('\n');
      pending = lines.pop();
      for (const line of lines) record(line);
      if (pending.length > 16 * 1024 * 1024) return false;
      offset += count;
    }
    record(pending + decoder.decode());
    return true;
  }
  try {
    if (!scan(older.size,true) || prefix.digest('hex') !== older.sha256) return false;
    return scan(fs.fstatSync(fd).size,false) && minNewStep !== Infinity && minNewStep > maxOldStep;
  } catch { return false; }
  finally { fs.closeSync(fd); }
}
function retainsHistory(id,olderRoot,newerRoot,files,index,current,currentIndex) {
  if (!isContainedIndex(index,currentIndex,id)) return false;
  const db = 'conversations/' + id + '.db';
  if (!isContainedHistory({id,sourceDb:checked(olderRoot,db),targetDb:checked(newerRoot,db)})) return false;
  const byPath = new Map(current.map(f => [f.path,f]));
  return files.every(f => {
    if (f.path === db || f.path === db + '-wal') return true;
    const target = byPath.get(f.path);
    if (!target) return false;
    if (target.sha256 === f.sha256) return true;
    return /\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/.test(f.path) && target.size > f.size &&
      transcriptExtends(checked(newerRoot,f.path),f);
  });
}
async function plan(r) {
  const manifest = readJson(checked(r.staging,'manifest.json')), seen = new Set(), add = [], existing = [];
  if (manifest.engine !== 'antigravity' || manifest.schema !== 1 || !Array.isArray(manifest.native_sessions) || !manifest.native_sessions.length ||
    manifest.native_sessions.length !== manifest.sessions.length) fail('Invalid Antigravity package.');
  for (const item of manifest.native_sessions) {
    const {id, files} = item;
    if (!uuid.test(id) || seen.has(id.toLowerCase()) || !manifest.sessions.some(s => s.thread_id === id) || !Array.isArray(files)) fail('Invalid conversation manifest.');
    seen.add(id.toLowerCase());
    const paths = new Set();
    for (const f of files) {
      if (!owned(id,f.path) || f.path.includes('\\') || paths.has(f.path.toLowerCase())) fail('Unexpected session file.');
      paths.add(f.path.toLowerCase());
      const file = checked(r.staging,'data/' + f.path);
      if (!fs.statSync(file).isFile() || fs.statSync(file).size !== f.size || digest(file) !== f.sha256) fail('Conversation file checksum mismatch.');
    }
    if (!paths.has(('conversations/' + id + '.db').toLowerCase())) fail('Missing conversation database.');
    checkDatabase(checked(r.staging,'data/conversations/' + id + '.db'),id);
    const indexFile = checked(r.staging,'index/' + id + '.json');
    if (digest(indexFile) !== item.indexHash) fail('Index checksum mismatch.');
    const index = readJson(indexFile);
    if (!index.tables || Object.keys(index.tables).length !== tables.length ||
        tables.some(t => !Array.isArray(index.tables[t]) || index.tables[t].some(row => row.conversation_id !== id)) ||
        index.tables.conversation_summaries.length !== 1) fail('Invalid native index scope.');
    checkScopedHub(index,id);
    const current = inventory(r.home,id), currentIndex = await captureIndex(r.home,[id]);
    if (current.length || Object.values(currentIndex.tables).some(rows => rows.length) || currentIndex.hub.length) {
      const staged = checked(r.staging,'data');
      if ((signature(current) === signature(files) && signature(currentIndex) === signature(index)) ||
          retainsHistory(id,staged,r.home,files,index,current,currentIndex)) {
        existing.push(id);
      } else {
        const expected = snapshotSession(r.home,id);
        if (signature(inventory(r.home,id)) !== signature(current) || signature(expected.index) !== signature(currentIndex) ||
            !retainsHistory(id,r.home,staged,current,currentIndex,files,index))
          fail('A different conversation with this ID exists: ' + id);
        add.push({id,files,index,expected});
      }
    } else add.push({id,files,index});
  }
  if (r.action === 'inspect' && add.length)
    validateImportIndex(r.home,mergeIndexes(add.map(item => item.index)),add.map(item => item.id));
  return {add,skipped:existing.length,count:add.length,token:signature([manifest,existing,add.map(s => s.expected || null)]),updated:add.filter(s => s.expected).length};
}
async function execute(r) {
  if (r.action === 'offline') { await ensureOffline(r.home); return {}; }
  if (r.action === 'export') return exportNative(r);
  if (!['inspect','apply'].includes(r.action)) fail('Unsupported package operation.');
  if (r.action === 'apply') await ensureOffline(r.home);
  const p = await plan(r);
  if (r.action === 'inspect') return {token:p.token,count:p.count,skipped:p.skipped,updated:p.updated};
  if (r.token !== p.token) fail('Import destination changed. Inspect the package again.');
  if (!p.add.length) return {};
  const sourceRoot = checked(r.staging,'data');
  await importSessions(r.home,{
    sourceRoot,
    sessions:p.add.map(item => ({
      id:item.id,expected:item.expected,
      files:item.files.map(f => ({rel:f.path,source:checked(sourceRoot,f.path),hash:f.sha256})),
    })),
    index:mergeIndexes(p.add.map(item => item.index)),
  });
  return {};
}
module.exports = {execute};
if (require.main === module) {
  (async () => {
    try { const result = await execute(JSON.parse(fs.readFileSync(0,'utf8'))); console.log(JSON.stringify({ok:true,result})); }
    catch (error) { console.log(JSON.stringify({ok:false,error:error.message})); process.exitCode = 1; }
  })();
}
