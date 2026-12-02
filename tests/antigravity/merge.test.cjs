'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isContainedHistory, isContainedIndex } = require('../../adapters/antigravity/merge.cjs');

test('certifies only a complete native row prefix, including WAL, references and opaque data', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-merge-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const id = randomUUID(), trajectory = randomUUID();
  const sourceDb = path.join(dir,'source.db'), targetDb = path.join(dir,'target.db');
  const source = new DatabaseSync(sourceDb);
  source.exec('CREATE TABLE trajectory_meta(trajectory_id TEXT PRIMARY KEY,cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,step_payload BLOB); CREATE TABLE parent_references(idx INTEGER PRIMARY KEY,data BLOB);');
  source.prepare('INSERT INTO trajectory_meta VALUES(?,?)').run(trajectory,id);
  source.exec("INSERT INTO steps VALUES(0,14,x'0102'),(1,15,x'1234'); INSERT INTO parent_references VALUES(0,x'AABB')");
  source.close();
  fs.copyFileSync(sourceDb,targetDb);
  const target = new DatabaseSync(targetDb);
  try {
    const contained = () => isContainedHistory({sourceDb,targetDb,id});
    target.exec("PRAGMA journal_mode=WAL; INSERT INTO steps VALUES(2,15,x'05')");
    assert.equal(contained(),true);
    assert.equal(isContainedHistory({sourceDb:targetDb,targetDb:sourceDb,id}),false);
    target.exec("UPDATE steps SET step_payload=x'9999' WHERE idx=1");
    assert.equal(contained(),false);
    target.exec("UPDATE steps SET step_payload=x'1234' WHERE idx=1; DELETE FROM parent_references");
    assert.equal(contained(),false);
    target.exec("INSERT INTO parent_references VALUES(0,x'AABB'); UPDATE steps SET idx=5 WHERE idx=2");
    assert.equal(contained(),false);
    target.exec('UPDATE steps SET idx=2 WHERE idx=5');
    target.prepare('UPDATE trajectory_meta SET trajectory_id=?').run(randomUUID());
    assert.equal(contained(),false);
    target.prepare('UPDATE trajectory_meta SET trajectory_id=?').run(trajectory);
    target.exec('CREATE TABLE future_history(idx INTEGER PRIMARY KEY,data BLOB)');
    assert.equal(contained(),false);
  } finally { target.close(); }
});

test('index containment protects search-only content, manual metadata and unknown hub bytes', () => {
  const id = randomUUID();
  const blob = b => ({$blob:Buffer.from(b).toString('base64')});
  function summary(n) {
    const raw = Buffer.from([16,n,40,7]); // step_count plus an unknown field
    return {conversation_id:id,title:'Kept title',group_id:'kept group',raw_summary:blob(raw),step_count:n,
      last_modified_time:'2026-12-02T04:00:00.'+(12345678 + n)+'Z'};
  }
  function hub(summary, opaque) {
    const raw = Buffer.from(summary.raw_summary.$blob,'base64');
    const entry = Buffer.concat([Buffer.from([10,36]),Buffer.from(id),Buffer.from([18,raw.length]),raw,Buffer.from([24,opaque])]);
    return [Buffer.concat([Buffer.from([10,entry.length]),entry]).toString('base64')];
  }
  function index(n) {
    const row = summary(n);
    const chunk = {conversation_id:id,chunk_index:0,chunk_first_step:0,chunk_last_step:n-1,archived:0,
      user_body:'第一句\n',agent_body:'A\n',user_step_byte_offsets:blob('[[0,0]]'),agent_step_byte_offsets:blob('[[1,0]]')};
    if (n === 3) {
      chunk.user_step_byte_offsets = blob(JSON.stringify([[0,0],[2,Buffer.byteLength(chunk.user_body)]]));
      chunk.user_body += '追加\n';
    }
    return {tables:{conversation_summaries:[row],conversation_parents:[],conversations_fts:[chunk]},hub:hub(row,8)};
  }
  const old = index(2), next = index(3);
  assert.equal(isContainedIndex(old,next,id),true);
  assert.equal(isContainedIndex(next,old,id),false);
  for (const change of [
    i => { i.tables.conversations_fts[0].user_body = '其他\n追加\n'; },
    i => { i.tables.conversations_fts[0].agent_body = 'A\n附加到既有步骤'; },
    i => { i.tables.conversations_fts[0].archived = 1; },
    i => { i.tables.conversations_fts[0].user_step_byte_offsets = blob('[[0,0],[2,1]]'); },
    i => { const first = i.tables.conversations_fts[0]; i.tables.conversations_fts.push({...first,chunk_index:1,user_body:'later chunk overwrites step 0'}); },
    i => { i.tables.conversation_summaries[0].group_id = ''; },
    i => { i.tables.conversation_summaries[0].title = 'Lost title'; },
    i => { i.tables.conversation_summaries[0].raw_summary = blob([16,3,40,6]); },
    i => { i.hub = hub(i.tables.conversation_summaries[0],7); },
    i => { i.hub = []; },
    i => { i.tables.conversation_summaries[0].last_modified_time = '2026-12-02T04:00:00.12345670Z'; },
  ]) {
    const conflicting = structuredClone(next); change(conflicting);
    assert.equal(isContainedIndex(old,conflicting,id),false);
  }
});
