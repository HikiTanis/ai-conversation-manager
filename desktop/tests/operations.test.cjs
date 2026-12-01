const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const exe = path.join(root, 'desktop/src-tauri/engine/CodexConversationManager.exe');
const fixture = spawnSync(process.execPath, [path.join(root, 'scripts/make-provider-fixtures.cjs')], { encoding: 'utf8' });
assert.equal(fixture.status, 0, fixture.stderr);
const source = JSON.parse(fixture.stdout);
const work = fs.mkdtempSync(path.join(root, 'artifacts/desktop-operations-'));
// Mock only the process inventory used by the offline guard, in child Node
// processes for these isolated synthetic homes. Production adapter is unmodified.
const preload = path.join(work, 'offline-inventory.cjs');
fs.writeFileSync(preload, `const cp=require('node:child_process'),original=cp.spawnSync;cp.spawnSync=function(file,args,options){if(file==='powershell.exe'&&args?.some(a=>a.includes('Get-CimInstance Win32_Process')))return {status:0,stdout:'[]',stderr:''};return original.apply(this,arguments);};`);
function request(body, read = false) {
  assert.ok(path.resolve(body.home).startsWith(work + path.sep), 'integration tests must use their own synthetic data');
  const child = spawnSync(exe, [read ? '--desktop-read' : '--desktop-operation'], { input: JSON.stringify({ language: 'en', ...body }), env: {...process.env, NODE_OPTIONS: `--require "${preload.split(path.sep).join("/")}"`}, encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
  assert.ifError(child.error);
  const response = JSON.parse(child.stdout);
  assert.equal(child.status, response.ok ? 0 : 1);
  return response;
}
function success(body, read = false) { const r = request(body, read); assert.equal(r.ok, true, r.error); return r.result; }
function snapshot(folder) {
  const entries = {};
  function walk(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else entries[path.relative(folder, f)] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } }
  walk(folder); return entries;
}
function initializeCodexIndex(home) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec(`
    CREATE TABLE backfill_state(id INTEGER PRIMARY KEY, status TEXT NOT NULL, last_watermark TEXT, last_success_at INTEGER, updated_at INTEGER NOT NULL);
    INSERT INTO backfill_state VALUES(1,'complete',NULL,123,123);
    CREATE TABLE threads(
      id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      source TEXT NOT NULL, model_provider TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL,
      sandbox_policy TEXT NOT NULL, approval_mode TEXT NOT NULL, tokens_used INTEGER DEFAULT 0,
      has_user_event INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, archived_at INTEGER,
      cli_version TEXT DEFAULT '', first_user_message TEXT DEFAULT '', memory_mode TEXT DEFAULT 'enabled',
      preview TEXT DEFAULT '', recency_at INTEGER DEFAULT 0, recency_at_ms INTEGER DEFAULT 0, history_mode TEXT DEFAULT 'legacy'
    );
    CREATE TABLE thread_spawn_edges(parent_thread_id TEXT NOT NULL, child_thread_id TEXT PRIMARY KEY, status TEXT NOT NULL);
  `);
  db.close();
}

function compressSessions(home) {
  const zlib = require('node:zlib');
  function walk(dir) { if (!fs.existsSync(dir)) return; for (const e of fs.readdirSync(dir, {withFileTypes:true})) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) walk(file);
    else if (file.endsWith('.jsonl')) { fs.writeFileSync(file + '.zst', zlib.zstdCompressSync(fs.readFileSync(file))); fs.unlinkSync(file); }
  } }
  walk(path.join(home, 'sessions')); walk(path.join(home, 'archived_sessions'));
  const dbPath = path.join(home, 'state_5.sqlite');
  if (fs.existsSync(dbPath)) {
    const {DatabaseSync} = require('node:sqlite'), db = new DatabaseSync(dbPath);
    for (const row of db.prepare('select id, rollout_path from threads').all()) {
      if (fs.existsSync(row.rollout_path + '.zst')) db.prepare('update threads set rollout_path=? where id=?').run(row.rollout_path + '.zst', row.id);
    }
    db.close();
  }
}
for (const [provider, compressed] of [['codex', false], ['codex', true], ['dsh', false]]) test(`${provider}${compressed ? '-zstd' : ''}: backup, read-only inspect, import, merge and copy preserve source`, () => {
  // Match the longer hosted-runner checkout paths even in a short local repo.
  // A rollout path remains below MAX_PATH, but appending a GUID suffix would
  // exceed it. Exercise archived import, merge and copy under that boundary.
  const scenario = (provider + (compressed ? '-zstd' : '')).padEnd(Math.max(10, 101 - work.length), 'x');
  const home = path.join(work, scenario, 'source'); fs.cpSync(source[provider], home, { recursive: true });
  if (compressed) compressSessions(home);
  const before = snapshot(home), args = { provider, home };
  const catalog = success({ ...args, action: 'list' }, true), project = catalog.projects[0];
  const output = path.join(work, scenario, provider === 'codex' ? 'backup.codexproject' : 'backup.dshproject');
  success({ ...args, action: 'backup', projectIds: [project.id], includeFiles: true, output });
  const info = success({ ...args, action: 'packageInfo', package: output });
  assert.equal(info.hasFiles, true); assert.equal(info.mainCount, 2); assert.equal(info.subagentCount, 1);
  assert.equal(info.projects.length, 1); assert.ok(info.fileCount >= 1); assert.ok(path.isAbsolute(info.suggestedTarget));
  assert.deepEqual(snapshot(home), before, 'package summary must not write source data');
  assert.equal(request({ ...args, action: 'backup', projectIds: [project.id], output }).ok, false, 'never overwrite an existing backup');
  const destination = path.join(work, scenario, 'destination'); fs.mkdirSync(destination);
  const target = path.join(work, scenario, 'restored-project');
  const nativeProject = crypto.randomUUID();
  if (provider === 'dsh') {
    fs.mkdirSync(path.join(destination, 'storages')); fs.mkdirSync(path.join(destination, 'sessions'));
    fs.writeFileSync(path.join(destination, 'storages/workspace.json'), JSON.stringify({unit:{name:'workspace',version:2},global:{initialized:true,workspaceIds:[],archivedSessionIds:[],pinnedSessionIds:[]},tables:{workspaces:{}}}));
  } else {
    initializeCodexIndex(destination);
  }
  if (compressed) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(destination, 'state_5.sqlite'));
    db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', position INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);" +
      "CREATE TABLE project_roots(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, position INTEGER NOT NULL, path TEXT NOT NULL, PRIMARY KEY(project_id,position));" +
      "ALTER TABLE threads ADD COLUMN project_id TEXT REFERENCES projects(id);");
    db.prepare('INSERT INTO projects(id,name,position,created_at_ms,updated_at_ms) VALUES(?,?,0,1,1)').run(nativeProject, 'Existing project');
    db.prepare('INSERT INTO project_roots VALUES(?,0,?)').run(nativeProject, target);
    db.close();
    fs.writeFileSync(path.join(destination, '.codex-global-state.json'), JSON.stringify({
      'local-projects': {'legacy-id': {id: 'legacy-id', rootPaths: [target], name: 'Existing project'}},
      'project-order': ['legacy-id']
    }));
  }
  const beforeInspect = snapshot(destination);
  const importArgs = { provider, home: destination, package: output, target, map: true, restoreFiles: true, mode: 'merge', conflict: 'empty' };
  success({ ...importArgs, action: 'inspect' });
  assert.deepEqual(snapshot(destination), beforeInspect); assert.equal(fs.existsSync(target), false);
  success({ ...importArgs, action: 'import' });
  assert.equal(fs.readFileSync(path.join(target, 'sample.txt'), 'utf8'), 'Synthetic project');
  let imported = success({ provider, home: destination, action: 'list' }, true);
  assert.equal(imported.projects.flatMap(p => p.sessions).length, 3);
  if (compressed) compressSessions(destination);
  success({ ...importArgs, action: 'import', conflict: 'skip' });
  imported = success({ provider, home: destination, action: 'list' }, true);
  assert.equal(imported.projects.flatMap(p => p.sessions).length, 3, 'merge should be idempotent');
  success({ ...importArgs, action: 'import', conflict: 'skip', mode: 'copy' });
  imported = success({ provider, home: destination, action: 'list' }, true);
  assert.equal(imported.projects.flatMap(p => p.sessions).length, 6);
  if (compressed) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(destination, 'state_5.sqlite'), {readOnly: true});
    const assigned = db.prepare('SELECT id FROM threads WHERE project_id = ?').all(nativeProject).map(row => row.id);
    const main = imported.projects.flatMap(p => p.sessions).filter(s => !s.subagent && !s.archived);
    assert.ok(main.length > 0);
    assert.deepEqual(assigned.sort(), main.map(s => s.id).sort());
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM projects').get().n, 1, 'merge/copy must reuse the native root');
    db.close();
    const legacy = JSON.parse(fs.readFileSync(path.join(destination, '.codex-global-state.json'), 'utf8'));
    for (const session of main) assert.equal(legacy['thread-project-assignments'][session.id].projectId, 'legacy-id');
    // Two distinct native projects can intentionally share a filesystem root.
    const ambiguous = new DatabaseSync(path.join(destination, 'state_5.sqlite'));
    const otherProject = crypto.randomUUID();
    ambiguous.prepare('INSERT INTO projects(id,name,position,created_at_ms,updated_at_ms) VALUES(?,?,1,1,1)').run(otherProject, 'Other project');
    ambiguous.prepare('INSERT INTO project_roots VALUES(?,0,?)').run(otherProject, target);
    const rowsBefore = ambiguous.prepare('SELECT count(*) AS n FROM threads').get().n;
    ambiguous.close();
    const refused = request({...importArgs, action:'import', conflict:'skip', mode:'copy'});
    assert.equal(refused.ok, false, 'ambiguous native project roots must be rejected');
    const after = new DatabaseSync(path.join(destination, 'state_5.sqlite'), {readOnly:true});
    assert.equal(after.prepare('SELECT count(*) AS n FROM threads').get().n, rowsBefore, 'failed assignment must roll back thread indexing');
    after.close();
  }
  assert.deepEqual(snapshot(home), before);
});
test('DSH archive, delete scope, trash restore and purge round trip', () => {
  const home = path.join(work, 'dsh-actions'); fs.cpSync(source.dsh, home, { recursive: true });
  const args = { provider: 'dsh', home }, ids = ['main-demo'];
  success({ ...args, action: 'archive', ids });
  assert.ok(success({ ...args, action: 'list' }, true).projects.flatMap(p => p.sessions).find(s => s.id === ids[0]).archived);
  success({ ...args, action: 'unarchive', ids });
  const plan = success({ ...args, action: 'planDelete', ids });
  assert.equal(plan.sessions.length, 2);
  assert.equal(request({ ...args, action: 'delete', ids, token: 'stale' }).ok, false);
  success({ ...args, action: 'delete', ids, token: plan.token });
  let trash = success({ ...args, action: 'trash' }); assert.equal(trash.items.length, 1);
  success({ ...args, action: 'restore', id: trash.items[0].id });
  assert.equal(success({ ...args, action: 'list' }, true).projects.flatMap(p => p.sessions).length, 3);
  const again = success({ ...args, action: 'planDelete', ids });
  success({ ...args, action: 'delete', ids, token: again.token });
  trash = success({ ...args, action: 'trash' });
  success({ ...args, action: 'purge', id: trash.items[0].id });
  assert.equal(success({ ...args, action: 'trash' }).items.length, 0);
  success({ ...args, action: 'recover' });
});
test('Codex deletion rejects a changed scope without touching source data', () => {
  const home = path.join(work, 'codex-stale'); fs.cpSync(source.codex, home, { recursive: true });
  const args = { provider: 'codex', home }, ids = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'];
  const before = snapshot(home);
  assert.equal(success({ ...args, action: 'planDelete', ids }).sessions.length, 2);
  assert.equal(request({ ...args, action: 'delete', ids, token: 'unconfirmed' }).ok, false);
  assert.deepEqual(snapshot(home), before);
});

for (const provider of ['codex', 'dsh']) test(`${provider}: project deletion preserves legacy batch and typed-confirmation guards`, () => {
  const home = path.join(work, `${provider}-project-guards`); fs.cpSync(source[provider], home, { recursive: true });
  const args = { provider, home }, before = snapshot(home);
  const project = success({ ...args, action: 'list' }, true).projects[0];
  const main = project.sessions.filter(s => !s.subagent);
  const partial = request({ ...args, action: 'planDelete', ids: [main[0].id], batch: true, projectMode: 'permanent' });
  assert.equal(partial.ok, false); assert.match(partial.error, /every related main/i);
  const plan = success({ ...args, action: 'planDelete', ids: main.map(s => s.id), batch: true, projectMode: 'permanent' });
  const rejected = request({ ...args, action: 'delete', ids: main.map(s => s.id), batch: true, projectMode: 'permanent', token: plan.token, projectConfirmation: 'wrong-name' });
  assert.equal(rejected.ok, false); assert.match(rejected.error, /folder names do not match/i);
  assert.deepEqual(snapshot(home), before); assert.ok(fs.existsSync(project.path));
});

test('Codex diagnostic preserves live descendants, legacy snapshots', () => {
  const home = path.join(work, 'repair-plan'); fs.cpSync(source.codex, home, { recursive: true });
  const args = { provider: 'codex', home };
  const project = success({ ...args, action: 'list' }, true).projects[0];
  const child = project.sessions.find(s => s.subagent), main = project.sessions.find(s => s.id === child.parentId);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('create table threads(id text primary key, rollout_path text, cwd text, title text, source text, parent_thread_id text)');
  const insert = db.prepare('insert into threads values(?,?,?,?,?,?)');
  insert.run(main.id, path.join(home, 'sessions/missing.jsonl'), project.path, 'Missing parent', 'cli', '');
  insert.run(child.id, child.path, project.path, 'Live child', 'subagent', main.id);
  db.close();
  const snapshotFile = main.path + '.ccm-txn-bak-1'; fs.copyFileSync(main.path, snapshotFile);
  const before = snapshot(home), plan = success({ ...args, action: 'planRepair' });
  assert.deepEqual(plan.ids, []); assert.equal(plan.blocked.length, 1); assert.equal(plan.blocked[0].id, child.id);
  assert.equal(plan.snapshotCount, 0); assert.match(plan.diagnostic, /preserved/i); assert.deepEqual(snapshot(home), before);
  fs.appendFileSync(snapshotFile, '\n');
  const changed = snapshot(home), rejected = request({ ...args, action: 'repair', token: plan.token });
  assert.equal(rejected.ok, true); assert.match(rejected.result.message, /preserved/i); assert.deepEqual(snapshot(home), changed);
});

test('Codex diagnostics preserve compressed rollouts with plain index paths', () => {
  const home = path.join(work, 'repair-compressed'); fs.cpSync(source.codex, home, { recursive: true });
  const args = {provider: 'codex', home};
  const project = success({...args, action:'list'}, true).projects[0];
  compressSessions(home);
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('create table threads(id text primary key, rollout_path text, cwd text, title text, source text, parent_thread_id text)');
  for (const s of project.sessions) db.prepare('insert into threads values(?,?,?,?,?,?)').run(s.id, s.path, project.path, s.title, 'cli', s.parentId || '');
  db.close();
  const before = snapshot(home);
  const plan = success({...args, action:'planRepair'});
  assert.match(plan.diagnostic, /Found 0 /);
  success({...args, action:'repair', token:'old-deletion-plan'});
  assert.deepEqual(snapshot(home), before);
});


test('Codex paginated groups use indexed entry and fingerprint every fragment', () => {
  const home = path.join(work, 'paged-scope'); fs.cpSync(source.codex, home, { recursive: true });
  const args = {provider: 'codex', home};
  const initial = success({...args, action:'list'}, true).projects[0];
  const child = initial.sessions.find(s=>s.subagent), main=initial.sessions.find(s=>s.id===child.parentId);
  const unrelated=initial.sessions.find(s=>!s.subagent && s.id!==main.id);
  const lines=fs.readFileSync(main.path,'utf8').trim().split('\n');
  const meta=JSON.parse(lines[0]);meta.ordinal=0;meta.payload.history_mode='paginated';
  lines[0]=JSON.stringify(meta);fs.writeFileSync(main.path,lines.join('\n')+'\n');
  const active=path.join(path.dirname(main.path),'rollout-paged-'+main.id+'_'+crypto.randomUUID()+'.jsonl');
  meta.ordinal=1604;meta.payload.history_base={thread_id:main.id,end_ordinal_exclusive:1604,end_byte_offset:10};
  fs.writeFileSync(active,JSON.stringify(meta)+'\n');
  const {DatabaseSync}=require('node:sqlite'), db=new DatabaseSync(path.join(home,'state_5.sqlite'));
  db.exec('create table threads(id text primary key, rollout_path text, cwd text, title text, source text, parent_thread_id text)');
  for(const s of initial.sessions) db.prepare('insert into threads values(?,?,?,?,?,?)').run(s.id,s.id===main.id?active:s.path,initial.path,s.title,'cli',s.parentId||'');
  db.close();
  const before=snapshot(home), current=success({...args, action:'list'},true).projects.flatMap(p=>p.sessions).find(s=>s.id===main.id);
  assert.equal(current.path,active,'catalog must use the indexed current fragment');
  const unrelatedPlan=success({...args,action:'planDelete',ids:[unrelated.id],projectMode:'none'});
  assert.equal(unrelatedPlan.fileCount,1,'unrelated multi-file conversation must not block deletion');
  const plan=success({...args,action:'planDelete',ids:[main.id],projectMode:'none'});
  assert.equal(plan.fileCount,plan.sessions.length+1,'scope must include every fragment and descendants');
  assert.deepEqual(snapshot(home),before,'planning must be read-only');
  fs.appendFileSync(main.path,'\n');
  const changed=snapshot(home), rejected=request({...args,action:'delete',ids:[main.id],projectMode:'none',token:plan.token});
  assert.equal(rejected.ok,false);assert.match(rejected.error,/changed/i);
  assert.deepEqual(snapshot(home),changed,'stale older-fragment plan must perform no writes');
});

for (const kind of ['same-thread', 'forked-compressed']) {
  test(`Codex paginated ${kind} exports just the selected history and imports it into an empty profile`, () => {
    const home = path.join(work, 'history-' + kind);
    const directory = path.join(home, 'sessions', '2026', '12', '01');
    const project = path.join(home, 'project');
    const destination = path.join(home, 'destination');
    for (const dir of [directory, project, destination]) fs.mkdirSync(dir, { recursive: true });
    initializeCodexIndex(home);
    initializeCodexIndex(destination);
    const id = crypto.randomUUID();
    const baseId = kind === 'same-thread' ? id : crypto.randomUUID();
    const timestamp = '2026-12-01T15:00:00Z';
    function record(ordinal, type, payload) { return JSON.stringify({ ordinal, timestamp, type, payload }) + '\n'; }
    function meta(ordinal, thread, base) {
      return record(ordinal, 'session_meta', {
        id: thread, session_id: thread, cwd: project, timestamp, originator: 'codex-cli', source: 'cli',
        cli_version: '0.172.0', model_provider: 'openai', history_mode: 'paginated', history_base: base,
      });
    }
    function question(ordinal, text) {
      return record(ordinal, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
    }
    const baseFile = path.join(directory, `rollout-2026-12-01T14-50-00-${baseId}.jsonl`);
    const baseText = meta(0, baseId) + record(1, 'turn_context', { turn_id: crypto.randomUUID(), cwd: project }) + question(2, '开头 first question');
    fs.writeFileSync(baseFile, baseText + question(3, 'excluded future branch'));
    const base = { thread_id: baseId, end_ordinal_exclusive: 3, end_byte_offset: Buffer.byteLength(baseText) };
    const activeFile = path.join(directory, `rollout-2026-12-01T15-00-00-${id}_${crypto.randomUUID()}.jsonl`);
    fs.writeFileSync(activeFile, meta(3, id, base) + question(4, '末段 last question'));
    if (kind === 'forked-compressed') compressSessions(home);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
    const add = db.prepare(`INSERT INTO threads(id,rollout_path,created_at,updated_at,source,model_provider,cwd,title,sandbox_policy,approval_mode,history_mode)
      VALUES(?,?,100,200,'cli','openai',?,'paged','read-only','never','paginated')`);
    add.run(id, activeFile, project);
    if (baseId !== id) add.run(baseId, baseFile, project);
    db.close();

    const sourceArgs = { provider: 'codex', home };
    const selected = success({ ...sourceArgs, action: 'list' }, true).projects.find(p => p.sessions.some(s => s.id === id));
    const messages = page => page.messages.map(message => message.text);
    const expected = ['开头 first question', '末段 last question'];
    const preview = { ...sourceArgs, action: 'preview', projectId: selected.id, id };
    assert.deepEqual(messages(success(preview, true)), expected);
    const output = path.join(home, 'full-history.codexchat');
    success({ ...sourceArgs, action: 'backup', ids: [id], output });
    const imports = { provider: 'codex', home: destination, package: output, map: false, restoreFiles: false, mode: 'copy', conflict: 'empty' };
    success({ ...imports, action: 'inspect' });
    success({ ...imports, action: 'import' });
    const projects = success({ provider: 'codex', home: destination, action: 'list' }, true).projects;
    const [imported] = projects.flatMap(p => p.sessions);
    assert.notEqual(imported.id, id);
    const restored = success({ ...preview, home: destination, projectId: projects[0].id, id: imported.id }, true);
    assert.deepEqual(messages(restored), expected);
    const records = fs.readFileSync(imported.path, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(records[0].payload.id, imported.id);
    assert.ok(records.every(r => !r.payload.history_base));
    assert.deepEqual(records.map(r => r.ordinal), records.map((_, i) => i));

    // A cached preview or a previous successful export must not hide a missing ancestor.
    fs.unlinkSync(kind === 'forked-compressed' ? baseFile + '.zst' : baseFile);
    assert.equal(request(preview, true).ok, false);
    const missingOutput = path.join(home, 'missing-base.codexchat');
    assert.equal(request({ ...sourceArgs, action: 'backup', ids: [id], output: missingOutput }).ok, false);
    assert.equal(fs.existsSync(missingOutput), false);
  });
}
