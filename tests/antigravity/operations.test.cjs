'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {pathToFileURL}=require('node:url');
const artifacts=path.resolve(__dirname,'../../artifacts');fs.mkdirSync(artifacts,{recursive:true});
const suiteRoot=fs.mkdtempSync(path.join(artifacts,'ag-operations-tests-'));
process.env.TEMP=suiteRoot;process.env.TMP=suiteRoot;
process.env.AICM_ANTIGRAVITY_TEST_ROOT=suiteRoot;
require('./offline-fixture.cjs');
test.after(()=>fs.rmSync(suiteRoot,{recursive:true,force:true}));
const {execute,captureIndex,restoreIndex,importSessions,snapshotSession}=require('../../adapters/antigravity/operations.cjs');
const {checkScopedHub,validateImportIndex}=require('../../adapters/antigravity/index-store.cjs');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(suiteRoot,'home-')),home=path.join(root,'profile'),project=path.join(root,'project');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const dir of [home,project,path.join(home,'conversations'),path.join(home,'annotations')]) fs.mkdirSync(dir);
  const dbFile=path.join(home,'conversation_summaries.db');
  const db=new DatabaseSync(dbFile);
  db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,workspace_uris TEXT,parent_conversation_id TEXT,raw_summary BLOB); CREATE TABLE conversation_parents(conversation_id TEXT PRIMARY KEY,parent_id TEXT); CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,archived UNINDEXED,user_body)');
  const parent=randomUUID(),child=randomUUID(),other=randomUUID();
  const encoded=[];
  for(const id of [parent,child,other]) {
    const par=id===child?parent:'';
    db.prepare('insert into conversation_summaries values(?,?,?,?,?)').run(id,'title '+id,JSON.stringify([pathToFileURL(id===other?path.join(root,'elsewhere'):project).href]),par,Buffer.from([0,255,9]));
    db.prepare('insert into conversation_parents values(?,?)').run(id,par);
    db.prepare('insert into conversations_fts values(?,?,?)').run(id,0,'query body');
    const d=new DatabaseSync(path.join(home,'conversations',id+'.db'));d.exec('CREATE TABLE steps(idx integer primary key)');d.close();
    encoded.push(Buffer.concat([Buffer.from([10,40,10,36]),Buffer.from(id),Buffer.from([18,0])]));
  }
  db.close(); fs.writeFileSync(path.join(home,'agyhub_summaries_proto.pb'),Buffer.concat(encoded));
  const brain=path.join(home,'brain',parent,'sub');fs.mkdirSync(brain,{recursive:true});fs.writeFileSync(path.join(brain,'proof.md'),'original contents');
  fs.writeFileSync(path.join(home,'annotations',parent+'.pbtxt'),'title: "Test title"\nstarred: true\n');
  const run=(action,rest={})=>execute({provider:'antigravity',home,language:'en',action,...rest});
  return {home,project,dbFile,parent,child,other,run};
}
test('Antigravity scoped trash restores exact rows, hub, artifacts and annotations; stale deletion fails',t=>{
  const {home,project,parent,child,other,run}=fixture(t), req={ids:[parent]};
  const before=captureIndex(home,[parent,child]),unrelated=captureIndex(home,[other]);
  const p=run('planDelete',req);assert.deepEqual(new Set(p.sessions.map(s=>s.id)),new Set([parent,child]));
  const artifact=path.join(home,'brain',parent,'sub/proof.md');
  fs.writeFileSync(artifact,'changed contents!');
  assert.throws(()=>run('delete',{...req,token:p.token}),/scope changed/);
  fs.writeFileSync(artifact,'original contents');
  run('delete',{...req,token:run('planDelete',req).token});
  assert.equal(fs.existsSync(artifact),false);
  assert.deepEqual(captureIndex(home,[parent,child]),{tables:{conversation_summaries:[],conversation_parents:[],conversations_fts:[]},hub:[]});
  assert.deepEqual(unrelated,captureIndex(home,[other]));
  const item=run('trash').items[0]; assert.equal(item.path,project); assert.equal(item.projectHandled,false);
  const proof=run('trashProjectProof',{id:item.id});assert.equal(proof.path,project);
  fs.renameSync(project,project+'-old');fs.mkdirSync(project);
  assert.throws(()=>run('trashProjectProof',{id:item.id}),/identity/);
  const conflict=path.join(home,'conversations',parent+'.db');fs.writeFileSync(conflict,'new');
  assert.throws(()=>run('restore',{id:item.id}),/same ID/);fs.unlinkSync(conflict);
  run('restore',{id:item.id});
  assert.deepEqual(captureIndex(home,[parent,child]),before);
  assert.deepEqual(captureIndex(home,[other]),unrelated);
  assert.equal(fs.readFileSync(artifact,'utf8'),'original contents');
  assert.deepEqual(run('trash').items,[]);
});
test('archive and unarchive preserve unrelated annotations; repair keeps restorable index text',t=>{
  const {home,parent,other,run}=fixture(t),req={ids:[parent]};
  const file=path.join(home,'annotations',parent+'.pbtxt');
  run('archive',req);assert.match(fs.readFileSync(file,'utf8'),/archived: true/);
  assert.equal(Number(captureIndex(home,[parent]).tables.conversations_fts[0].archived),1);
  run('unarchive',req);assert.match(fs.readFileSync(file,'utf8'),/starred: true/);
  assert.equal(Number(captureIndex(home,[parent]).tables.conversations_fts[0].archived),0);
  const before=captureIndex(home,[other]); fs.unlinkSync(path.join(home,'conversations',other+'.db'));
  const p=run('planRepair');assert.deepEqual(p.ids,[other]);run('repair',{token:p.token});
  const repaired=run('trash').items[0];run('restore',{id:repaired.id});
  assert.deepEqual(captureIndex(home,[other]),before);
});
test('index import rejects a foreign row or malformed hub entry atomically',t=>{
  const {home,parent}=fixture(t),id=randomUUID(),snapshot=captureIndex(home,[parent]);
  for(const rows of Object.values(snapshot.tables)) for(const r of rows) r.conversation_id=id;
  assert.throws(()=>restoreIndex(home,snapshot,[id]),/hub entry/);
  assert.equal(captureIndex(home,[id]).tables.conversation_summaries.length,0);
  snapshot.hub=[];snapshot.tables.conversations_fts[0].conversation_id=randomUUID();
  assert.throws(()=>restoreIndex(home,snapshot,[id]),/index row/);
  assert.equal(captureIndex(home,[id]).tables.conversation_summaries.length,0);
});
test('import preflight tests native constraints and hub ownership without touching the profile',t=>{
  const {home,parent,dbFile,other}=fixture(t);
  const db=new DatabaseSync(dbFile);db.exec('ALTER TABLE conversation_summaries ADD COLUMN checked_value INTEGER NOT NULL DEFAULT 10 CHECK (checked_value > 0)');db.close();
  const snapshot=captureIndex(home,[parent]), files=[dbFile,path.join(home,'agyhub_summaries_proto.pb')];
  const hashes=()=>files.map(f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
  const before=hashes(), names=fs.readdirSync(home).sort();
  validateImportIndex(home,snapshot,[parent]);checkScopedHub(snapshot,parent);
  assert.throws(()=>checkScopedHub(snapshot,other),/invalid Antigravity hub entry/);
  assert.throws(()=>checkScopedHub({...snapshot,hub:snapshot.hub.concat(snapshot.hub)},parent),/invalid Antigravity hub entry/);
  const broken=structuredClone(snapshot);broken.tables.conversation_summaries[0].checked_value=-1;
  assert.throws(()=>validateImportIndex(home,broken,[parent]),/CHECK constraint/);
  broken.tables.conversation_summaries[0].raw_summary={$blob:'bad base64'};
  assert.throws(()=>validateImportIndex(home,broken,[parent]),/base64/);
  assert.deepEqual(hashes(),before);assert.deepEqual(fs.readdirSync(home).sort(),names);
  assert.throws(()=>validateImportIndex(suiteRoot,snapshot,[parent]),/initialize/);
});
test('interrupted filesystem move restores earlier files and keeps the original rows',t=>{
  const {home,parent,child,run}=fixture(t), req={ids:[parent]}, before=captureIndex(home,[parent,child]);
  const p=run('planDelete',req), rename=fs.renameSync;let moves=0;
  fs.renameSync=function(src,dst) {
    if(dst.includes(path.sep+'files'+path.sep) && ++moves===2) throw Error('fixture move failure');
    return rename(src,dst);
  };
  try {assert.throws(()=>run('delete',{...req,token:p.token}),/fixture move failure/);}
  finally {fs.renameSync=rename;}
  assert.deepEqual(captureIndex(home,[parent,child]),before);assert.deepEqual(run('trash').items,[]);
  assert.equal(run('planDelete',req).token,p.token);
});
test('merged import rechecks the destination, updates the selected branch and retains other rows',t=>{
  const {home,parent,other}=fixture(t), expected=snapshotSession(home,parent), untouched=captureIndex(home,[other]);
  const sourceRoot=fs.mkdtempSync(path.join(suiteRoot,'extracted-'));
  const rel='conversations/'+parent+'.db', source=path.join(sourceRoot,rel);
  fs.mkdirSync(path.dirname(source));fs.copyFileSync(path.join(home,rel),source);
  const db=new DatabaseSync(source);db.exec('INSERT INTO steps VALUES (42)');db.close();
  let index=structuredClone(expected.index);index.tables.conversation_summaries[0].title='merged';
  const files=[{source,rel,hash:createHash('sha256').update(fs.readFileSync(source)).digest('hex')}];
  // Include previous brain artifacts and annotation as the package merge planner requires.
  for(const asset of ['brain/'+parent+'/sub/proof.md','annotations/'+parent+'.pbtxt']) {
    const src=path.join(sourceRoot,asset);fs.mkdirSync(path.dirname(src),{recursive:true});fs.copyFileSync(path.join(home,asset),src);
    files.push({source:src,rel:asset,hash:createHash('sha256').update(fs.readFileSync(src)).digest('hex')});
  }
  importSessions(home,{sourceRoot,sessions:[{id:parent,files,expected}],index});
  assert.equal(captureIndex(home,[parent]).tables.conversation_summaries[0].title,'merged');
  assert.deepEqual(captureIndex(home,[other]),untouched);
  assert.deepEqual(fs.readFileSync(path.join(home,rel)),fs.readFileSync(source));
  assert.throws(()=>importSessions(home,{sourceRoot,sessions:[{id:parent,files,expected}],index}),/changed before merge/);
});
test('a killed adapter releases its lock and the next process recovers the original conversation',t=>{
  const {home,parent,child,run}=fixture(t),before=captureIndex(home,[parent,child]),ids=[parent];
  const plan=run('planDelete',{ids}), fault=path.join(suiteRoot,'crash.cjs');
  fs.writeFileSync(fault,[
    "const fs=require('node:fs'),path=require('node:path'),rename=fs.renameSync;",
    "fs.renameSync=function(src,to){rename(src,to);if(to.includes(path.sep+'files'+path.sep))process.exit(78)};",
  ].join('\n'));
  const result=require('node:child_process').spawnSync(process.execPath,[
    '--require',require.resolve('./offline-fixture.cjs'),'--require',fault,require.resolve('../../adapters/antigravity/operations.cjs'),
  ],{input:JSON.stringify({home,provider:'antigravity',action:'delete',ids,token:plan.token}),encoding:'utf8'});
  assert.equal(result.status,78,result.stderr||result.stdout);
  assert.equal(fs.existsSync(path.join(home,'.conversation-manager/transaction/journal.json')),true);
  run('recover');run('recover');
  assert.deepEqual(run('trash').items,[]);
  assert.deepEqual(captureIndex(home,[parent,child]),before);
  assert.equal(run('planDelete',{ids}).token,plan.token);
});
