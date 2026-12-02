'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const path = require('node:path');

const engine = process.env.CCM_TEST_ENGINE || path.join(__dirname, '../src-tauri/engine/CodexConversationManager.exe');

function initialize(home) {
  fs.mkdirSync(path.join(home, 'conversations'), { recursive: true });
  const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, project_id TEXT,
    parent_conversation_id TEXT, step_count INTEGER, last_modified_time TEXT, raw_summary BLOB);
    CREATE TABLE conversation_parents(conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID;
    CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, archived UNINDEXED, title, user_body, agent_body);`);
  db.close();
}

function isolatedBridge(t) {
  const artifacts = path.resolve(__dirname, '../../artifacts');
  fs.mkdirSync(artifacts, {recursive:true});
  const work = fs.mkdtempSync(path.join(artifacts, 'ag-package-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const preload = path.resolve(__dirname, '../../tests/antigravity/offline-fixture.cjs');
  const source = path.join(work, 'source'), destination = path.join(work, 'destination');
  initialize(source);
  initialize(destination);

  function call(home, action, args = {}) {
    assert.ok([source, destination].includes(home));
    const read = action === 'list' || action === 'preview';
    const child = spawnSync(engine, [read ? '--desktop-read' : '--desktop-operation'], {
      input: JSON.stringify({language:'en', ...args, provider:'antigravity', home, action}),
      env:{...process.env,TEMP:work,TMP:work,LOCALAPPDATA:path.join(work,'local'),AICM_ANTIGRAVITY_TEST_ROOT:work,NODE_OPTIONS:'--require "'+preload.split(path.sep).join('/')+'"'},
      encoding:'utf8', windowsHide:true, timeout:60000,
    });
    assert.ifError(child.error);
    const response = JSON.parse(child.stdout);
    assert.equal(child.status, response.ok ? 0 : 1, child.stderr);
    return response;
  }
  function success(home, action, args) {
    const response = call(home, action, args);
    assert.equal(response.ok, true, response.error);
    return response.result;
  }
  return {work, source, destination, call, success};
}

function snapshot(folder) {
  const result = {};
  for (const rel of fs.readdirSync(folder, { recursive: true })) {
    const entry = path.join(folder, rel);
    result[rel] = fs.statSync(entry).isDirectory() ? null :
      createHash('sha256').update(fs.readFileSync(entry)).digest('hex');
  }
  return result;
}

test('Antigravity canonicalizes short data paths before read, overlap checks and operation locking', {skip:process.platform!=='win32'}, t => {
  const fsRoots = [path.resolve(__dirname,'../../artifacts'), require('node:os').tmpdir()];
  for (const root of fsRoots) {
    if (!fs.existsSync(root)) continue;
    const dir=fs.mkdtempSync(path.join(root,'Antigravity path identity '));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const profile=path.join(dir,'Long profile directory'); initialize(profile);
    const native=fs.realpathSync.native(profile);
    // Only the child process working directory varies. The shell expression is constant.
    const getShort=spawnSync('cmd.exe',['/d','/c','for %I in (.) do @echo %~fsI'],{cwd:native,encoding:'utf8',windowsHide:true});
    assert.equal(getShort.status,0,getShort.stderr);
    const alias=getShort.stdout.trim();
    if (!alias || !path.relative(alias,native)) continue; // Short names can be disabled on this volume.
    assert.equal(path.relative(native,fs.realpathSync.native(alias)),'');
    const request=(home,action,extra={})=>{
      const child=spawnSync(engine,[action==='list'?'--desktop-read':'--desktop-operation'],{
        input:JSON.stringify({provider:'antigravity',language:'en',home,action,...extra}),
        encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,TEMP:dir,TMP:dir},
      });
      assert.ifError(child.error);return JSON.parse(child.stdout);
    };
    const catalog=request(alias,'list');assert.equal(catalog.ok,true,catalog.error);
    assert.equal(path.relative(native,catalog.result.home),'');
    const output=path.join(alias,'new subfolder','session.agchat');
    const refused=request(native,'backup',{ids:[randomUUID()],output});
    assert.equal(refused.ok,false);assert.match(refused.error,/outside the data folder/i);
    assert.equal(fs.existsSync(path.dirname(output)),false);
    const lockHash=createHash('sha256').update(native.toUpperCase()).digest('hex').toUpperCase();
    const locked=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',[
      '$mutex=[Threading.Mutex]::new($true,$env:AG_TEST_LOCK)',
      'try { $env:AG_TEST_REQUEST | & $env:AG_TEST_ENGINE --desktop-operation | Out-String } finally { $mutex.ReleaseMutex(); $mutex.Dispose() }',
    ].join('\n')],{encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,
      AG_TEST_LOCK:'Local\\CcmDesktopOperations-'+lockHash,AG_TEST_ENGINE:engine,
      AG_TEST_REQUEST:JSON.stringify({provider:'antigravity',language:'en',home:alias,action:'trash'}),
    }});
    assert.ifError(locked.error);
    assert.match(JSON.parse(locked.stdout).error,/Another operation is running/);
    const junction=path.join(dir,'linked profile');fs.symlinkSync(native,junction,'junction');
    assert.equal(request(junction,'list').ok,false);
    assert.equal(request(native,'backup',{ids:[randomUUID()],output:path.join(junction,'file.agchat')}).ok,false);
    return;
  }
  t.skip('No 8.3 alias is available on the test volumes.');
});

// Rewrite a compressed entry with the ZIP library used by Windows. Paths are passed
// as data so checkout paths with spaces or shell metacharacters work in CI.
function alterBackup(backup, relative) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [IO.Compression.ZipFile]::Open($env:AG_TEST_PACKAGE, "Update")',
    'try {',
    "  $entry = $zip.Entries | Where-Object { $_.FullName.Replace('\\','/') -ceq $env:AG_TEST_ENTRY } | Select-Object -First 1",
    "  if (!$entry) { throw 'Missing test entry' }",
    '  $stream = $entry.Open()',
    '  try { $stream.SetLength(0); $stream.WriteByte(1) } finally { $stream.Dispose() }',
    '} finally { $zip.Dispose() }',
  ].join('\n');
  const call = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, AG_TEST_PACKAGE: backup, AG_TEST_ENTRY: relative },
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  assert.ifError(call.error);
  assert.equal(call.status, 0, call.stderr);
}

test('Antigravity bridge backs up conversations and projects, imports original IDs, and refuses altered or conflicting data', t => {
  const {work,source,destination,call,success} = isolatedBridge(t);
  const workspace = path.join(work, 'Sample project'), target = path.join(work, 'restored');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'example.txt'), 'project data');
  const id = randomUUID(), projectId = randomUUID();
  const dbPath = path.join('conversations', id + '.db');
  const conversation = new DatabaseSync(path.join(source, dbPath));
  conversation.exec('CREATE TABLE trajectory_meta(trajectory_id TEXT PRIMARY KEY, cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,step_payload BLOB);');
  conversation.prepare('INSERT INTO trajectory_meta VALUES(?,?)').run(randomUUID(), id);
  conversation.prepare('INSERT INTO steps VALUES(?,?,?)').run(0,14,Buffer.from('hello'));
  conversation.close();
  const index = new DatabaseSync(path.join(source, 'conversation_summaries.db'));
  index.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?)').run(
    id, 'Package test', JSON.stringify([pathToFileURL(workspace).href]), projectId,
    '', 1, '2026-12-02T00:00:00Z', null);
  index.prepare('INSERT INTO conversations_fts VALUES(?,?,?,?,?)').run(id,0,'Package test','hello','');
  index.close();
  const log = path.join('brain',id,'.system_generated','logs','transcript_full.jsonl');
  fs.mkdirSync(path.dirname(path.join(source,log)), {recursive:true});
  fs.writeFileSync(path.join(source,log), JSON.stringify({type:'USER_INPUT',step_index:0,content:'hello'}));

  const before = snapshot(source);
  const chat = path.join(work,'session.agchat'), project = path.join(work,'project.agproject');
  success(source, 'backup', {ids:[id], output:chat});
  success(source, 'backup', {projectIds:[projectId], includeFiles:true, output:project});
  assert.equal(success(source, 'packageInfo', {package:chat}).hasFiles, false);
  const info = success(source, 'packageInfo', {package:project});
  assert.equal(info.hasFiles, true); assert.equal(info.mainCount, 1); assert.equal(info.fileCount, 1);
  assert.deepEqual(snapshot(source), before);

  const args = {package:project, restoreFiles:true, target, conflict:'empty', map:false};
  const original = snapshot(destination);
  success(destination,'inspect',args);
  assert.deepEqual(snapshot(destination), original);
  assert.equal(fs.existsSync(target), false);
  const damaged = path.join(work,'altered.agproject');
  fs.copyFileSync(project, damaged);
  alterBackup(damaged, 'data/brain/' + id + '/.system_generated/logs/transcript_full.jsonl');
  assert.equal(call(destination,'import',{...args,package:damaged}).ok,false);
  assert.deepEqual(snapshot(destination), original);
  assert.equal(fs.existsSync(target),false);

  success(destination, 'import',args);
  const imported = success(destination,'list').projects.flatMap(p => p.sessions);
  assert.deepEqual(imported.map(s=>s.id), [id]);
  assert.equal(imported[0].title, 'Package test');
  assert.equal(fs.readFileSync(path.join(target,'example.txt'),'utf8'), 'project data');
  assert.deepEqual(fs.readFileSync(path.join(destination,dbPath)), fs.readFileSync(path.join(source,dbPath)));
  assert.equal(success(destination,'preview',{projectId,id}).messages.at(-1).text,'hello');

  const chatArgs = {package:chat,map:false,restoreFiles:false};
  const importedSnapshot = snapshot(destination);
  assert.match(success(destination,'import',chatArgs).message, /skipped: 1/);
  assert.deepEqual(snapshot(destination), importedSnapshot);
  fs.appendFileSync(path.join(destination,log),'\nchanged by user');
  const changed = snapshot(destination);
  assert.equal(call(destination,'import',chatArgs).ok,false);
  assert.deepEqual(snapshot(destination),changed);
  assert.deepEqual(snapshot(source),before);

  // A separate workspace under the test root exercises the destructive entry
  // point. Keep the source and destination used above intact for these checks.
  const disposable = path.join(work, 'folder-removal-fixture');
  fs.mkdirSync(disposable);
  const sentinel = path.join(disposable,'keep-until-confirmed.txt');
  fs.writeFileSync(sentinel,'AAAA');
  const second = randomUUID(), nested = path.join(disposable,'another-workspace');
  fs.mkdirSync(nested);
  fs.copyFileSync(path.join(source,dbPath),path.join(source,'conversations',second + '.db'));
  const secondDb = new DatabaseSync(path.join(source,'conversations',second + '.db'));
  secondDb.prepare('UPDATE trajectory_meta SET cascade_id=?').run(second);
  secondDb.close();
  function writeIndex(update) {
    const db = new DatabaseSync(path.join(source,'conversation_summaries.db'));
    try { update(db); } finally { db.close(); }
  }
  const folderUri = JSON.stringify([pathToFileURL(disposable).href]);
  writeIndex(db => {
    db.prepare('UPDATE conversation_summaries SET workspace_uris=? WHERE conversation_id=?').run(folderUri,id);
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?)').run(second,'Other thread',folderUri,projectId,'',1,'2026-12-02T00:00:00Z',null);
  });
  const deletion = {ids:[id], projectMode:'permanent', permanent:false};
  assert.equal(call(source,'planDelete',deletion).ok,false,'unselected main conversations protect their project');
  writeIndex(db=>db.prepare('UPDATE conversation_summaries SET project_id=?,workspace_uris=? WHERE conversation_id=?')
    .run(randomUUID(),JSON.stringify([pathToFileURL(nested).href]),second));
  assert.equal(call(source,'planDelete',deletion).ok,false,'another workspace shares part of this folder tree');
  writeIndex(db=>db.prepare('DELETE FROM conversation_summaries WHERE conversation_id=?').run(second));
  fs.unlinkSync(path.join(source,'conversations',second + '.db'));
  const plan = success(source,'planDelete',deletion);
  assert.deepEqual(plan.paths,[disposable]);
  assert.equal(call(source,'delete',{...deletion,token:plan.token,projectConfirmation:'incorrect'}).ok,false);
  fs.writeFileSync(sentinel,'BBBB');
  const confirmed = {...deletion,projectConfirmation:path.basename(disposable)};
  assert.equal(call(source,'delete',{...confirmed,token:plan.token}).ok,false);
  assert.equal(fs.readFileSync(sentinel,'utf8'),'BBBB');
  assert.equal(fs.existsSync(path.join(source,dbPath)),true);
  const fresh = success(source,'planDelete',deletion);
  success(source,'delete',{...confirmed,token:fresh.token});
  assert.equal(fs.existsSync(disposable),false);
  assert.equal(fs.existsSync(path.join(source,dbPath)),false);
  assert.equal(fs.existsSync(path.join(destination,dbPath)),true);
  assert.equal(fs.readFileSync(path.join(workspace,'example.txt'),'utf8'),'project data');

  const trashOnly = {ids:[id], permanent:false, projectMode:'none'};
  const trashPlan = success(destination,'planDelete',trashOnly);
  success(destination,'delete',{...trashOnly,token:trashPlan.token});
  const entry = success(destination,'trash').items[0];
  assert.equal(entry.projectHandled,false,'a complete, isolated project has a verifiable original folder');
  const oldDir = path.join(work,'original-kept');
  fs.renameSync(workspace,oldDir);
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace,'new-project.txt'),'different project at the same path');
  assert.equal(call(destination,'planTrashProject',{id:entry.id}).ok,false);
  assert.equal(fs.readFileSync(path.join(workspace,'new-project.txt'),'utf8'),'different project at the same path');
  fs.unlinkSync(path.join(workspace,'new-project.txt')); fs.rmdirSync(workspace);
  fs.renameSync(oldDir,workspace);
  const proof = success(destination,'planTrashProject',{id:entry.id});
  assert.equal(proof.path,workspace);
  const processFolder = {id:entry.id,projectMode:'permanent',projectConfirmation:path.basename(workspace)};
  assert.equal(call(destination,'trashProject',{...processFolder,token:proof.token,projectConfirmation:'wrong'}).ok,false);
  fs.appendFileSync(path.join(workspace,'example.txt'),' editing after confirmation');
  assert.equal(call(destination,'trashProject',{...processFolder,token:proof.token}).ok,false);
  const reviewed = success(destination,'planTrashProject',{id:entry.id});
  success(destination,'trashProject',{...processFolder,token:reviewed.token});
  assert.equal(fs.existsSync(workspace),false);
  fs.mkdirSync(workspace);
  assert.equal(success(destination,'trash').items[0].projectHandled,true);
  assert.equal(call(destination,'trashProject',{...processFolder,token:reviewed.token}).ok,false);
  assert.equal(fs.existsSync(workspace),true);
});

test('Antigravity bridge advances a same-ID prefix, skips an older backup, and preserves the destination on a fork', t => {
  const {work,source,destination,call,success} = isolatedBridge(t);
  const id = randomUUID(), trajectory = randomUUID(), projectId = randomUUID();
  const project = path.join(work,'project');
  fs.mkdirSync(project);
  const dbPath = path.join('conversations', id + '.db');
  const log = path.join('brain',id,'.system_generated','logs','transcript_full.jsonl');
  const attachment = path.join('brain',id,'result.md');
  const indexFile = 'conversation_summaries.db';
  const question = 'Read the file', answer = 'The file contains two lines';
  const indexedQuestion = question + '\nOriginal search-only excerpt';
  const firstLine = JSON.stringify({type:'USER_INPUT',step_index:0,content:question}) + '\n';
  const replyLine = JSON.stringify({type:'PLANNER_RESPONSE',step_index:1,content:answer}) + '\n';
  const dated = ['2026-12-02T00:00:00Z','2026-12-02T01:00:00Z'];
  function query(home, file, fn, readOnly = false) {
    const db = new DatabaseSync(path.join(home,file),{readOnly});
    try { return fn(db); } finally { db.close(); }
  }
  function messages(home) {
    return success(home,'preview',{id,projectId}).messages
      .filter(m => m.role === 'user' || m.role === 'assistant').map(m => [m.role,m.text]);
  }
  function exportPackage(name) {
    const output = path.join(work,name + '.agchat');
    success(source,'backup',{ids:[id],output});
    return {package:output,map:false,restoreFiles:false};
  }
  query(source,dbPath,db => {
    db.exec('CREATE TABLE trajectory_meta(trajectory_id TEXT PRIMARY KEY,cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,step_payload BLOB)');
    db.prepare('INSERT INTO trajectory_meta VALUES(?,?)').run(trajectory,id);
    db.prepare('INSERT INTO steps VALUES(?,?,?)').run(0,14,Buffer.from(question));
  });
  query(source,indexFile,db => {
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?)').run(
      id,'File review',JSON.stringify([pathToFileURL(project).href]),projectId,'',1,dated[0],null);
    db.prepare('INSERT INTO conversations_fts VALUES(?,?,?,?,?)').run(id,0,'File review',indexedQuestion,'');
  });
  fs.mkdirSync(path.dirname(path.join(source,log)),{recursive:true});
  fs.writeFileSync(path.join(source,log),firstLine);
  const older = exportPackage('older');
  success(destination,'import',older);
  assert.deepEqual(messages(destination),[['user',question]]);

  query(source,dbPath,db => db.prepare('INSERT INTO steps VALUES(?,?,?)').run(1,15,Buffer.from(answer)));
  query(source,indexFile,db => {
    db.prepare('UPDATE conversation_summaries SET step_count=?,last_modified_time=? WHERE conversation_id=?')
      .run(2,dated[1],id);
    db.prepare('INSERT INTO conversations_fts VALUES(?,?,?,?,?)').run(id,0,'File review','',answer);
  });
  fs.appendFileSync(path.join(source,log),replyLine);
  fs.writeFileSync(path.join(source,attachment),'Both lines were read.');
  const newer = exportPackage('newer');
  const beforeAdvance = snapshot(destination);
  assert.match(success(destination,'inspect',newer).message,/existing conversations to extend: 1/);
  assert.deepEqual(snapshot(destination),beforeAdvance);
  assert.match(success(destination,'import',newer).message,/existing conversations to extend: 1/);
  assert.deepEqual(messages(destination),[['user',question],['assistant',answer]]);
  assert.deepEqual(fs.readFileSync(path.join(destination,dbPath)),fs.readFileSync(path.join(source,dbPath)));
  assert.equal(fs.readFileSync(path.join(destination,log),'utf8'),firstLine + replyLine);
  assert.equal(fs.readFileSync(path.join(destination,attachment),'utf8'),'Both lines were read.');
  for (const sql of [
    'SELECT * FROM conversation_summaries WHERE conversation_id=?',
    'SELECT conversation_id,archived,title,user_body,agent_body FROM conversations_fts WHERE conversation_id=? ORDER BY user_body,agent_body',
  ]) {
    const rows = home => query(home,indexFile,db => db.prepare(sql).all(id),true);
    assert.deepEqual(rows(destination),rows(source));
  }

  const advanced = snapshot(destination);
  assert.match(success(destination,'inspect',older).message,/skipped: 1/);
  assert.match(success(destination,'import',older).message,/skipped: 1/);
  assert.deepEqual(snapshot(destination),advanced);
  assert.deepEqual(messages(destination),[['user',question],['assistant',answer]]);

  // Keep both native databases and transcripts identical. A conflicting
  // search-only excerpt still makes these two histories incompatible.
  function replaceIndexQuestion(from,to) {
    query(source,indexFile,db => assert.equal(db.prepare('UPDATE conversations_fts SET user_body=? WHERE conversation_id=? AND user_body=?')
      .run(to,id,from).changes,1));
  }
  replaceIndexQuestion(indexedQuestion,'Only in the incoming search index');
  const differentSearch = exportPackage('different-search');
  for (const action of ['inspect','import']) {
    const rejected = call(destination,action,differentSearch);
    assert.equal(rejected.ok,false,'conflicting search-index bodies must survive even when the steps match');
    assert.deepEqual(snapshot(destination),advanced);
    const restoredExcerpt = query(destination,indexFile,db =>
      db.prepare('SELECT user_body FROM conversations_fts WHERE conversation_id=? AND user_body<>?').get(id,'').user_body,true);
    assert.equal(restoredExcerpt,indexedQuestion);
  }
  replaceIndexQuestion('Only in the incoming search index',indexedQuestion);

  function renameSource(title) {
    query(source,indexFile,db => db.prepare('UPDATE conversation_summaries SET title=? WHERE conversation_id=?').run(title,id));
  }
  renameSource('Edited project conversation title');
  const differentTitle = exportPackage('different-title');
  assert.equal(call(destination,'import',differentTitle).ok,false);
  assert.deepEqual(snapshot(destination),advanced);
  assert.equal(success(destination,'list').projects.flatMap(p => p.sessions).find(s => s.id === id).title,'File review');
  renameSource('File review');

  const conflictingReply = JSON.stringify({type:'PLANNER_RESPONSE',step_index:1,content:'A different response for this step'}) + '\n';
  fs.appendFileSync(path.join(source,log),conflictingReply);
  const duplicateStep = exportPackage('duplicate-transcript-step');
  for (const action of ['inspect','import']) {
    assert.equal(call(destination,action,duplicateStep).ok,false,'an appended revision to an existing transcript step is a fork');
    assert.deepEqual(snapshot(destination),advanced);
    assert.deepEqual(messages(destination),[['user',question],['assistant',answer]]);
  }
  fs.writeFileSync(path.join(source,log),firstLine + replyLine);

  // A fork can have the same ID, a longer log, and more steps. Its second
  // original SQLite step was revised, so neither history covers the other.
  query(source,dbPath,db => {
    db.prepare('UPDATE steps SET step_payload=? WHERE idx=1').run(Buffer.from('different native response'));
    db.prepare('INSERT INTO steps VALUES(?,?,?)').run(2,14,Buffer.from('another question'));
  });
  query(source,indexFile,db => db.prepare('UPDATE conversation_summaries SET step_count=3 WHERE conversation_id=?').run(id));
  fs.appendFileSync(path.join(source,log),JSON.stringify({type:'USER_INPUT',step_index:2,content:'another question'}) + '\n');
  const fork = exportPackage('fork');
  for (const action of ['inspect','import']) {
    const rejected = call(destination,action,fork);
    assert.equal(rejected.ok,false);
    assert.match(rejected.error,/different conversation with this ID/i);
    assert.deepEqual(snapshot(destination),advanced);
    assert.deepEqual(messages(destination),[['user',question],['assistant',answer]]);
  }
});

test('Antigravity desktop pages share a persistent snapshot and recheck source, project, sidecars and language', t => {
  const {work,source,call,success} = isolatedBridge(t);
  const id = randomUUID(), projectId = randomUUID();
  const dbFile = path.join(source,'conversations',id+'.db');
  const db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,step_format INTEGER); CREATE TABLE trajectory_meta(trajectory_id TEXT PRIMARY KEY,cascade_id TEXT)');
  db.prepare('INSERT INTO trajectory_meta VALUES(?,?)').run(randomUUID(),id);
  const logs = path.join(source,'brain',id,'.system_generated','logs'), log = path.join(logs,'transcript_full.jsonl');
  fs.mkdirSync(logs,{recursive:true});
  const records = Array.from({length:45},(_,i) => {
    db.prepare('INSERT INTO steps VALUES(?,?,0)').run(i,i%2 ? 15 : 14);
    return JSON.stringify({type:i%2 ? 'PLANNER_RESPONSE' : 'USER_INPUT', step_index:i, content:'Message '+i});
  });
  db.close();
  fs.writeFileSync(log, records.join('\n')+'\n');
  const summary = new DatabaseSync(path.join(source,'conversation_summaries.db'));
  summary.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?)').run(id,'Cache test','[]',projectId,'',45,'2026-12-02T00:00:00Z',null);
  summary.close();
  const request = {id,projectId,sessionPath:dbFile};
  const page = (extra={}) => success(source,'preview',{...request,...extra});
  const original = snapshot(source);
  const first = page(), last = page({offset:40});
  assert.equal(first.cacheHit,false);
  assert.equal(first.total,45);
  assert.equal(first.messages.length,20);
  assert.deepEqual(first.navigation[15],{index:30,number:16,question:'Message 30',answer:'Message 31'});
  assert.equal(last.cacheHit,true);
  assert.equal(last.revision,first.revision);
  assert.equal(last.messages.length,5);
  assert.equal(last.messages[0].text,'Message 40');
  assert.equal(last.hasMore,false);
  assert.deepEqual(snapshot(source),original);
  const cache = path.join(work,'local','CodexConversationManager','PreviewCache-v1');
  assert.deepEqual(fs.readdirSync(cache).sort(),[first.revision+'.bin',first.revision+'.json']);
  const chinese = page({language:'zh'});
  assert.equal(chinese.cacheHit,false);
  assert.notEqual(chinese.revision,first.revision);
  assert.equal(page({language:'zh',offset:20}).cacheHit,true);
  assert.equal(call(source,'preview',{...request,projectId:randomUUID()}).ok,false);
  assert.equal(call(source,'preview',{...request,sessionPath:path.join(source,'unrelated.db')}).ok,false);

  fs.appendFileSync(log,JSON.stringify({type:'PLANNER_RESPONSE',step_index:45,content:'New reply'})+'\n');
  const changedLog = page({offset:40});
  assert.equal(changedLog.cacheHit,false);
  assert.equal(changedLog.messages.at(-1).text,'New reply');
  assert.equal(page({offset:40}).cacheHit,true);
  const native = new DatabaseSync(dbFile);
  native.exec('PRAGMA journal_mode=WAL; INSERT INTO steps VALUES(45,15,0)');
  try {
    const nativeWal = page();
    assert.equal(nativeWal.cacheHit,false);
    assert.equal(page().cacheHit,true);
    native.exec('INSERT INTO steps VALUES(46,17,0)');
    const newWal = page();
    assert.equal(newWal.cacheHit,false);
    assert.notEqual(newWal.revision,nativeWal.revision);
  } finally { native.close(); }
  assert.equal(page().cacheHit,false);
  fs.writeFileSync(dbFile+'-journal','');
  assert.equal(page().cacheHit,false);
  fs.unlinkSync(dbFile+'-journal');
  assert.equal(page().cacheHit,true,'the unchanged checkpoint can reuse its previous snapshot');

  const changes = new DatabaseSync(path.join(source,'conversation_summaries.db'));
  try {
    changes.exec('PRAGMA journal_mode=WAL');
    changes.prepare('UPDATE conversation_summaries SET step_count=47 WHERE conversation_id=?').run(id);
    assert.equal(page().cacheHit,false);
    assert.equal(page().cacheHit,true);
    changes.prepare('UPDATE conversation_summaries SET project_id=? WHERE conversation_id=?').run('new project',id);
    assert.equal(call(source,'preview',request).ok,false,'a cached old project must lose access to the conversation');
    assert.equal(page({projectId:'new project'}).cacheHit,false);
  } finally { changes.close(); }
  fs.renameSync(log,path.join(logs,'transcript.jsonl'));
  assert.equal(page({projectId:'new project'}).cacheHit,false);
  fs.unlinkSync(path.join(logs,'transcript.jsonl'));
  const removedLog = page({projectId:'new project'});
  assert.equal(removedLog.cacheHit,false);
  assert.ok(removedLog.messages.every(m=>m.role==='notice'));
  fs.writeFileSync(path.join(source,'conversation_summaries.db'),'damaged index');
  fs.writeFileSync(log,records[0]);
  const unassigned = success(source,'list').projects.find(p=>p.sessions.some(s=>s.id===id));
  assert.equal(call(source,'preview',{...request,projectId:'new project'}).ok,false);
  const salvaged = page({projectId:unassigned.id});
  assert.equal(Boolean(salvaged.cacheHit),false);
  assert.equal(salvaged.messages[0].text,'Message 0');
  fs.unlinkSync(dbFile);
  assert.equal(call(source,'preview',{...request,projectId:unassigned.id}).ok,false);
});
