'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { read } = require('../../adapters/antigravity/backend.cjs');

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-read-test-'));
  t.after(() => fs.rmSync(tmp, {recursive:true, force:true}));
  const home = path.join(tmp, 'antigravity'), workspace = path.join(tmp, 'Project with spaces');
  fs.mkdirSync(path.join(home, 'conversations'), {recursive:true});
  fs.mkdirSync(workspace);
  const id = randomUUID(), projectId = randomUUID();
  const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,last_modified_time TEXT,workspace_uris TEXT,project_id TEXT,parent_conversation_id TEXT,step_count INTEGER)');
  db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?)').run(id,'Test conversation','2026-11-20T06:00:00Z',JSON.stringify([pathToFileURL(workspace).href]),projectId,'',25);
  const file = path.join(home, 'conversations', id + '.db');
  fs.writeFileSync(file, 'native storage placeholder');
  const logs = path.join(home,'brain',id,'.system_generated','logs');
  fs.mkdirSync(logs, {recursive:true});
  const call = (action, extra) => read({ provider:'antigravity', language:'en', home, action, projectId, id, ...extra });
  return { home, id, projectId, workspace, file, db, logs, call };
}

test('reads native projects and WAL-only title changes without modifying source files', async t => {
  const f = fixture(t);
  try {
    f.db.prepare('UPDATE conversation_summaries SET title=?').run('WAL title');
    const fingerprint = () => fs.readdirSync(f.home).filter(s => s.includes('.db')).sort().map(name =>
      [name, createHash('sha256').update(fs.readFileSync(path.join(f.home, name))).digest('hex')]);
    const before = fingerprint(), cat = await f.call('list');
    assert.deepEqual(fingerprint(),before);
    assert.equal(cat.projects.length,1);
    const p = cat.projects[0];
    assert.equal(p.id,f.projectId); assert.equal(p.path,f.workspace); assert.equal(p.canBackupFiles,true);
    assert.equal(p.sessions[0].title,'WAL title'); assert.equal(p.sessions[0].path,f.file);
    fs.writeFileSync(path.join(f.workspace,'file'), '1234');
    assert.deepEqual(await f.call('storage'), { bytes:4, files:1, directories:0, skipped:0 });
    fs.mkdirSync(path.join(f.home,'annotations'));
    fs.writeFileSync(path.join(f.home,'annotations',f.id + '.pbtxt'), 'archived: true\ntitle: "A new title"\n');
    const renamed = (await f.call('list')).projects[0].sessions[0];
    assert.equal(renamed.title,'A new title'); assert.equal(renamed.archived,true);
  } finally { f.db.close(); }
});

test('selects the full transcript, deduplicates steps, filters tool/thinking records and pages messages', async t => {
  const f = fixture(t); f.db.close();
  const records = Array.from({length:25},(_,i) => ({ step_index:i, type:i % 2 ? 'PLANNER_RESPONSE':'USER_INPUT',
    content:'message ' + i, thinking:'private thinking', tool_calls:['hidden'], created_at:'2026-11-13T09:00:00Z' }));
  records[2].type = 'GENERIC';
  records[24].truncated_fields = ['content'];
  records.push({...records[1], content:'revised response'});
  fs.writeFileSync(path.join(f.logs,'transcript_full.jsonl'), records.map(x => JSON.stringify(x)).join('\n'));
  fs.writeFileSync(path.join(f.logs,'transcript.jsonl'), '{invalid fallback');
  const first = await f.call('preview'), second = await f.call('preview',{offset:20});
  assert.equal(first.messages.length,20); assert.equal(second.messages.length,4); assert.equal(first.total,24);
  assert.equal(first.navigation[0].answer,'revised response');
  assert.equal(first.revision,second.revision); assert.equal(second.hasMore,false);
  assert.equal(second.messages.at(-1).truncated,true);
  assert.ok(!JSON.stringify(first).includes('private thinking'));
  await assert.rejects(f.call('preview',{sessionPath:path.join(f.home,'other.db')}));
  await assert.rejects(f.call('preview',{offset:-1}));
});

test('marks incomplete exports and handles omitted logs and multiple workspace roots', async t => {
  const f = fixture(t);
  try {
    f.db.prepare('UPDATE conversation_summaries SET workspace_uris=?').run(JSON.stringify([pathToFileURL(f.workspace).href,'vscode-remote://remote/work']));
    assert.equal((await f.call('list')).projects[0].canBackupFiles,false);
    assert.equal((await f.call('preview')).messages[0].role,'notice');
    fs.writeFileSync(path.join(f.logs,'transcript.jsonl'), JSON.stringify({step_index:4,type:'USER_INPUT',content:'excerpt',truncated_fields:['content']}));
    const result = await f.call('preview');
    assert.equal(result.messages[0].role,'notice'); assert.equal(result.messages[1].truncated,true);
    fs.writeFileSync(path.join(f.logs, 'transcript_full.jsonl'), '{invalid');
    await assert.rejects(f.call('preview'));
  } finally { f.db.close(); }
});

test('supplements missing message steps using UTF-8 byte offsets and labels index excerpts', async t => {
  const f = fixture(t);
  try {
    fs.unlinkSync(f.file);
    const native = new DatabaseSync(f.file);
    try {
      native.exec('CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER,step_type INTEGER,step_format INTEGER); INSERT INTO steps VALUES(0,14,0),(1,17,0),(2,14,0),(3,15,0)');
      native.prepare('INSERT INTO trajectory_meta VALUES(?)').run(f.id);
    } finally { native.close(); }
    f.db.prepare('UPDATE conversation_summaries SET step_count=4').run();
    f.db.exec('CREATE TABLE conversations_fts(conversation_id TEXT,chunk_index INTEGER,user_body TEXT,agent_body TEXT,user_step_byte_offsets BLOB,agent_step_byte_offsets BLOB)');
    f.db.prepare('INSERT INTO conversations_fts VALUES(?,?,?,?,?,?)').run(f.id,0,'首句\n末句','答案',
      Buffer.from(JSON.stringify([[0,0],[2,Buffer.byteLength('首句\n')]])), Buffer.from('[[3,0]]'));
    fs.writeFileSync(path.join(f.logs,'transcript_full.jsonl'), JSON.stringify({step_index:0,type:'USER_INPUT',content:'原始首句'}));
    const result = await f.call('preview');
    assert.equal(result.messages[0].role,'notice');
    assert.deepEqual(result.messages.slice(1).map(m=>[m.role,m.text,m.truncated]),[
      ['user','原始首句',false],['user','末句',true],['assistant','答案',true]
    ]);
    f.db.prepare('UPDATE conversations_fts SET agent_body=?').run('更新');
    assert.notEqual((await f.call('preview')).revision,result.revision);
  } finally { f.db.close(); }
});
