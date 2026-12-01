const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { zstdCompressSync } = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '../..');
const engine = process.env.CCM_TEST_ENGINE || path.join(root, 'desktop/src-tauri/engine/CodexConversationManager.exe');
const timestamp = '2026-12-01T12:00:00Z';

function page(id, start, base, question) {
  const records = [
    ['session_meta', { id, cwd: root, source: 'cli', model_provider: 'openai', timestamp, history_mode: 'paginated', history_base: base }],
    ['turn_context', { turn_id: randomUUID(), cwd: root }],
    ['response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: question }] }],
  ];
  return records.map(([type,payload], i) => JSON.stringify({timestamp, type, payload, ordinal: start + i}) + '\r\n').join('');
}

function run(home, body) {
  const response = spawnSync(engine, [body.action === 'backup' ? '--desktop-operation' : '--desktop-read'], {
    input: JSON.stringify({provider: 'codex', home, language: 'en', ...body}),
    env: {...process.env, CODEX_HOME: home}, encoding: 'utf8', timeout: 20000,
  });
  assert.ifError(response.error);
  return JSON.parse(response.stdout);
}

test('paginated previews resolve immutable physical IDs and check both prefix boundaries', () => {
  const home = fs.mkdtempSync(path.join(root, 'artifacts/lineage-'));
  const active = path.join(home, 'sessions');
  const archive = path.join(home, 'archived_sessions');
  fs.mkdirSync(active); fs.mkdirSync(archive);
  const parent = randomUUID(), middle = randomUUID(), child = randomUUID();
  const basePath = path.join(archive, 'rollout-2026-12-01T12-00-00-' + parent + '.jsonl.zst');
  const middlePath = path.join(active, 'rollout-2026-12-01T13-00-00-' + parent + '_' + middle + '.jsonl');
  const leafPath = path.join(active, 'rollout-2026-12-01T14-00-00-' + child + '.jsonl');
  const head = page(parent, 0, null, 'base: café');
  const later = JSON.stringify({ordinal:3,type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'other branch'}]}}) + '\n';
  fs.writeFileSync(basePath, zstdCompressSync(Buffer.from(head + later)));
  const middlePage = page(parent, 3, {thread_id:parent,end_ordinal_exclusive:3,end_byte_offset:Buffer.byteLength(head)}, 'middle');
  fs.writeFileSync(middlePath, middlePage);
  const leafBase = {thread_id:middle,end_ordinal_exclusive:6,end_byte_offset:Buffer.byteLength(middlePage)};
  fs.writeFileSync(leafPath, page(child,6,leafBase,'leaf'));
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('create table threads(id text primary key, rollout_path text, cwd text, title text, source text)');
  db.prepare('insert into threads values(?,?,?,?,?)').run(child,leafPath,root,'native fork','cli');
  db.close();
  const project = run(home,{action:'list'}).result.projects.find(p => p.sessions.some(s => s.id === child));
  const preview = () => run(home, {action:'preview', projectId:project.id, id:child, sessionPath:leafPath});
  const a = preview();
  assert.equal(a.ok,true,a.error);
  assert.deepEqual(a.result.messages.map(m=>m.text), ['base: café','middle','leaf']);
  assert.equal(preview().result.cacheHit,true);
  fs.writeFileSync(basePath,zstdCompressSync(Buffer.from(head.replace('café','thé!') + later)));
  const b = preview();
  assert.equal(b.ok,true,b.error);
  assert.equal(b.result.cacheHit,false);
  assert.equal(b.result.messages[0].text,'base: thé!');
  // This thread is missing from the index. A recompressed ancestor has the
  // newest mtime, but its physical descendant is the only possible head.
  fs.utimesSync(basePath, new Date(), new Date(Date.now() + 3000));
  const findParent = () => run(home,{action:'list'}).result.projects.find(p => p.sessions.some(s => s.id === parent));
  const parentProject = findParent();
  assert.equal(parentProject.sessions.find(s=>s.id===parent).path, middlePath);
  const parentRequest = {action:'preview',projectId:parentProject.id,id:parent,sessionPath:middlePath};
  assert.deepEqual(run(home,parentRequest).result.messages.map(m=>m.text),['base: thé!','middle']);
  const orphanBranch = path.join(active,'rollout-2026-12-01T11-00-00-' + parent + '_' + randomUUID() + '.jsonl');
  fs.writeFileSync(orphanBranch, middlePage);
  const staleIndex = new DatabaseSync(path.join(home,'state_5.sqlite'));
  staleIndex.prepare('insert into threads values(?,?,?,?,?)').run(parent,path.join(active,'missing.jsonl'),root,'stale','cli');
  const ambiguous = run(home,parentRequest);
  assert.equal(ambiguous.ok,false,'a previous preview must not hide a newly ambiguous branch');
  const output = path.join(home,'ambiguous.codexchat');
  assert.equal(run(home,{action:'backup',ids:[parent],output}).ok,false);
  assert.equal(fs.existsSync(output),false);
  staleIndex.prepare('update threads set rollout_path=? where id=?').run(middlePath,parent);
  staleIndex.close();
  assert.equal(run(home,parentRequest).ok,true,'the authoritative index selects the branch');
  fs.unlinkSync(orphanBranch);
  fs.writeFileSync(leafPath,page(child,6,{...leafBase,end_byte_offset:leafBase.end_byte_offset-1},'leaf'));
  assert.equal(preview().ok,false,'must reject a byte boundary in a record');
  fs.writeFileSync(leafPath,page(child,5,{...leafBase,end_ordinal_exclusive:5},'leaf'));
  assert.equal(preview().ok,false,'must reject disagreement between ordinal and byte offsets');
  fs.writeFileSync(leafPath,page(child,6,leafBase,'leaf'));
  const duplicate = path.join(archive,path.basename(middlePath));
  fs.copyFileSync(middlePath, duplicate);
  assert.equal(preview().ok,false,'must not guess between duplicate physical IDs');
  fs.unlinkSync(duplicate); fs.unlinkSync(basePath);
  assert.equal(preview().ok,false,'must not show just the leaf when a base goes missing');
});
