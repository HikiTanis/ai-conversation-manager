'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const { DatabaseSync } = require('node:sqlite');
const { fileURLToPath, pathToFileURL } = require('node:url');
const {physicalPath, samePath, containsPath} = require('./paths.cjs');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const tr = (lang, en, zh) => lang === 'en' ? en : zh;

function stat(file) {
  try { return fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function regular(file) {
  const info = stat(file);
  if (info && !info.isFile()) throw new Error('Expected a regular file: ' + file);
  return info;
}

function safeDirectory(dir) {
  physicalPath(dir);
  const info = stat(dir);
  if (!info) return false;
  if (!info.isDirectory()) throw new Error('Invalid directory: ' + dir);
  return true;
}

function resolveHome(value) {
  const home = value || process.env.ANTIGRAVITY_MANAGER_HOME || path.join(os.homedir(), '.gemini', 'antigravity');
  if (!path.isAbsolute(home) || !safeDirectory(home)) throw new Error('Antigravity data folder not found: ' + home);
  return path.resolve(home);
}

function fingerprint(info) {
  return info ? [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':') : '-';
}

// A WAL-mode connection can create a shared-memory file even when opened
// read-only. Read checkpointed files as immutable, and replay a live WAL in a
// private snapshot. Never use immutable mode to ignore a committed WAL.
function readSummaryDatabase(file, query) {
  file = physicalPath(file);
  const journal = file + '-journal', wal = file + '-wal';
  const stamps = () => [file, wal, journal].map(p => fingerprint(regular(p))).join('|');
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = stamps();
    let temporary, db;
    try {
      const hasJournal=!!regular(journal)?.size, hasWal=!!regular(wal)?.size;
      if (hasJournal || hasWal) {
        temporary = fs.mkdtempSync(path.join(physicalPath(os.tmpdir()), 'antigravity-index-'));
        const copy = path.join(temporary, 'summaries.db');
        fs.copyFileSync(file, copy);
        if (hasWal) fs.copyFileSync(wal, copy + '-wal');
        if (hasJournal) fs.copyFileSync(journal, copy + '-journal');
        if (before !== stamps()) continue;
        db = new DatabaseSync(copy);
      } else {
        db = new DatabaseSync(pathToFileURL(file).href + '?mode=ro&immutable=1', { readOnly: true });
      }
      db.exec('PRAGMA query_only=ON');
      const rows = query(db);
      if (before === stamps()) return rows;
    } catch (error) {
      if (attempt === 2 || before === stamps()) throw error;
    } finally {
      db?.close();
      if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
  throw new Error('Antigravity index changed while reading. Refresh the list.');
}

function summaryRows(home) {
  const file = path.join(home, 'conversation_summaries.db');
  if (!regular(file)) return [];
  return readSummaryDatabase(file, db => {
    const columns = new Set(db.prepare('pragma table_info(conversation_summaries)').all().map(row => row.name));
    if (!columns.has('conversation_id')) throw new Error('Unrecognized Antigravity summary database.');
    const fields = ['conversation_id','title','last_modified_time','workspace_uris','project_id','parent_conversation_id','step_count'];
    const select = fields.map(name => columns.has(name) ? name : 'NULL AS ' + name).join(',');
    const rows = db.prepare('SELECT ' + select + ' FROM conversation_summaries').all();
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_parents'").get()) {
      const parents = new Map(db.prepare('SELECT conversation_id,parent_id FROM conversation_parents').all()
        .map(row => [row.conversation_id,row.parent_id]));
      for (const row of rows) row.parent_conversation_id ||= parents.get(row.conversation_id);
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='conversations_fts'").get() &&
        db.prepare('pragma table_info(conversations_fts)').all().some(row => row.name === 'archived')) {
      const archived = new Set(db.prepare('SELECT DISTINCT conversation_id FROM conversations_fts WHERE archived=1').all().map(r => r.conversation_id));
      for (const row of rows) row.archived = archived.has(row.conversation_id);
    }
    return rows;
  });
}

function localPath(uri) {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:' || url.hostname || url.search || url.hash) return '';
    const file = fileURLToPath(url);
    return path.isAbsolute(file) ? path.normalize(file) : '';
  } catch { return ''; }
}

function eligibleRoot(dir, home) {
  try {
    if (!dir || !safeDirectory(dir) || path.parse(dir).root === path.resolve(dir) ||
        containsPath(dir, home) || containsPath(home, dir)) return false;
    return ![os.homedir(), process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
      .some(protectedPath => protectedPath && samePath(dir, protectedPath));
  } catch { return false; }
}

function workspace(row) {
  let uris = [];
  try {
    const parsed = JSON.parse(row.workspace_uris);
    if (Array.isArray(parsed)) uris = parsed.filter(u => typeof u === 'string' && u);
  } catch { /* Older indexes may omit the workspace. */ }
  return {uris, projectId:row.project_id || 'workspace:' + digest(JSON.stringify([...new Set(uris)].sort()))};
}

function catalog(home, lang) {
  const warnings = [], projects = new Map(), steps = new Map();
  const dir = path.join(home, 'conversations');
  if (!safeDirectory(dir)) return { home, provider:'antigravity', projects:[], warnings:[tr(lang, 'No conversations folder found.', '未找到 conversations 目录。')], steps };
  let summaries;
  try { summaries = new Map(summaryRows(home).map(row => [row.conversation_id, row])); }
  catch (error) {
    warnings.push(tr(lang, 'Could not read the Antigravity index: ', '无法读取 Antigravity 索引：') + error.message);
    summaries = new Map();
  }
  const annotations = path.join(home, 'annotations'), hasAnnotations = safeDirectory(annotations);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const filenames = new Set(entries.map(entry => entry.name.toLowerCase()));
  for (const entry of entries) {
    const ext = path.extname(entry.name).toLowerCase(), id = path.basename(entry.name, path.extname(entry.name));
    if (!uuid.test(id) || !['.db','.pb'].includes(ext) || !entry.isFile()) continue;
    if (ext === '.pb' && filenames.has(id.toLowerCase() + '.db')) continue;
    const filename = path.join(dir, entry.name), info = regular(filename);
    if (!info) continue;
    const row = summaries.get(id) || {};
    const {uris,projectId} = workspace(row);
    if (!projects.has(projectId)) projects.set(projectId, { id: projectId, sessions: [], roots: new Set() });
    const project = projects.get(projectId);
    for (const uri of uris) project.roots.add(uri);
    let archived = Boolean(row.archived), title = row.title || id;
    const annotation = path.join(annotations, id + '.pbtxt');
    if (hasAnnotations && regular(annotation)) {
      const data = fs.readFileSync(annotation, 'utf8');
      const flag = /^\s*archived:\s*(true|false)\s*$/m.exec(data);
      if (flag) archived = flag[1] === 'true';
      const name = /^\s*title:\s*("(?:[^"\\]|\\.)*")\s*$/m.exec(data);
      if (name) { try { title = JSON.parse(name[1]) || title; } catch { /* Keep native summary title. */ } }
    }
    const wal = ext === '.db' ? regular(filename + '-wal') : null;
    const last = Date.parse(row.last_modified_time);
    const updated = Number.isFinite(last) ? new Date(last).toISOString() : info.mtime.toISOString();
    if (Number.isSafeInteger(row.step_count)) steps.set(id, row.step_count);
    project.sessions.push({ id, title, path: filename, bytes: info.size + (wal?.size || 0), updated,
      parentId: row.parent_conversation_id || '', parentTitle:summaries.get(row.parent_conversation_id)?.title || '',
      subagent: Boolean(row.parent_conversation_id), archived,
      source: 'Antigravity', compressed: false });
  }
  if ([...summaries.keys()].some(id => !filenames.has(id.toLowerCase() + '.db') && !filenames.has(id.toLowerCase() + '.pb')))
    warnings.push(tr(lang, 'Some index entries have no local conversation file.', '部分索引记录缺少本地会话文件。'));
  for (const project of projects.values()) {
    const roots = [...project.roots];
    project.workspaceRoots = [...new Set(roots.map(uri => localPath(uri) || uri))];
    const localRoots = roots.map(localPath);
    const singleRoot = localRoots.length > 0 && localRoots.every(dir => {
      if (!dir || !localRoots[0]) return false;
      if (dir === localRoots[0]) return true;
      try { return samePath(localRoots[0],dir); } catch { return false; }
    });
    project.path = singleRoot ? localRoots[0] : '';
    project.title = project.path ? path.basename(project.path) || project.path : project.workspaceRoots.join(' · ') ||
      (project.id.startsWith('workspace:') ? tr(lang, 'Unassigned', '未分配项目') : project.id);
    project.canBackupFiles = eligibleRoot(project.path, home);
    project.sessions.sort((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
    delete project.roots;
  }
  return { provider:'antigravity', home, warnings, projects:[...projects.values()].sort((a,b) => a.title.localeCompare(b.title)), steps };
}

function list(home, lang = 'en') {
  const { steps, ...result } = catalog(resolveHome(home), lang);
  return result;
}

function storage(project, lang) {
  const result = { bytes:0, files:0, directories:0, skipped:0 };
  if (!project.canBackupFiles) return { ...result, error:tr(lang, 'No single eligible local workspace.', '未找到可统计的单一本地项目目录。') };
  const pending = [project.path];
  while (pending.length) {
    const dir = pending.pop();
    try {
      if (!safeDirectory(dir)) { result.skipped++; continue; }
      for (const entry of fs.readdirSync(dir, { withFileTypes:true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) { result.directories++; pending.push(file); }
        else if (entry.isFile()) { const info = regular(file); if (info) { result.files++; result.bytes += info.size; } }
        else result.skipped++;
      }
    } catch { result.skipped++; }
  }
  return result;
}

// Published transcript step indices align with native SQLite steps. Only use
// the message types observed in format 0. A search excerpt is never promoted
// to a full response or used to replace a better transcript record.
function supplementTranscript(home, session, seen, rows) {
  if (path.extname(session.path).toLowerCase() !== '.db') return null;
  try {
    const missing = readSummaryDatabase(session.path, db => {
      const identity = db.prepare('SELECT DISTINCT cascade_id FROM trajectory_meta').all();
      if (identity.length !== 1 || identity[0].cascade_id !== session.id) return null;
      return db.prepare('SELECT idx, step_type, step_format FROM steps ORDER BY idx').all()
        .filter(step => !seen.has(step.idx));
    });
    if (!missing) return null;
    const roles = new Map();
    for (const step of missing) {
      if (step.step_format !== 0) return null;
      if (step.step_type === 14) roles.set(step.idx, 'user');
      else if (step.step_type === 15) roles.set(step.idx, 'assistant');
      else if (![17,23,101,132].includes(step.step_type)) return null;
    }
    if (roles.size === 0) return { missing:missing.length, messageSteps:0, added:0 };
    const file = path.join(home, 'conversation_summaries.db');
    if (!regular(file)) return null;
    const chunks = readSummaryDatabase(file, db => db.prepare(
      'SELECT user_body,user_step_byte_offsets,agent_body,agent_step_byte_offsets ' +
      'FROM conversations_fts WHERE conversation_id=? AND chunk_index>=0 ORDER BY chunk_index'
    ).all(session.id));
    const excerpts = new Map();
    for (const chunk of chunks) {
      for (const [prefix, role] of [['user','user'],['agent','assistant']]) {
        const raw = chunk[prefix + '_step_byte_offsets'], body = chunk[prefix + '_body'];
        if (!raw || !body) continue;
        const offsets = JSON.parse(Buffer.from(raw).toString('utf8'));
        const data = Buffer.from(body,'utf8');
        if (!Array.isArray(offsets)) return null;
        for (let i = 0; i < offsets.length; i++) {
          const [step, start] = offsets[i];
          const end = i + 1 < offsets.length ? offsets[i + 1][1] : data.length;
          if (!Number.isSafeInteger(step) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
              start < 0 || end < start || end > data.length) return null;
          if (roles.get(step) !== role) continue;
          const text = new TextDecoder('utf-8', { fatal:true }).decode(data.subarray(start,end)).trim();
          if (text) excerpts.set(step, { role, time:'', text:text.slice(0,100000), truncated:true });
        }
      }
    }
    for (const [index, msg] of excerpts) rows.set(index,msg);
    return { missing:missing.length, messageSteps:roles.size, added:excerpts.size };
  } catch { return null; } // An older format can still show its exported transcript.
}

async function preview(home, session, expectedSteps, offset, lang, emit) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid preview offset.');
  const dir = path.join(home, 'brain', session.id, '.system_generated', 'logs');
  const rows = new Map(), seen = new Set();
  let source, stamp;
  if (safeDirectory(dir)) {
    for (const name of ['transcript_full.jsonl','transcript.jsonl']) {
      const file = path.join(dir, name), info = regular(file);
      if (!info) continue;
      source = file; stamp = fingerprint(info); break;
    }
  }
  const notices = [];
  if (source) {
    const stream = fs.createReadStream(source, { encoding:'utf8' });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        const row = JSON.parse(line.replace(/^\uFEFF/, ''));
        if (!Number.isSafeInteger(row.step_index) || row.step_index < 0) throw new Error('Unsupported Antigravity transcript record.');
        seen.add(row.step_index);
        const user = row.type === 'USER_INPUT', assistant = row.type === 'PLANNER_RESPONSE';
        rows.delete(row.step_index); // Appended snapshots may revise the same step.
        if ((!user && !assistant) || typeof row.content !== 'string' || !row.content.trim()) continue;
        rows.set(row.step_index, { role:user ? 'user' : 'assistant', time:row.created_at || '',
          text:row.content.slice(0,100000), truncated:row.content.length > 100000 || Boolean(row.truncated_fields?.includes('content')) });
      }
    } finally { lines.close(); stream.destroy(); }
    if (fingerprint(regular(source)) !== stamp) throw new Error(tr(lang, 'Conversation changed. Refresh the list.', '会话已变更，请刷新后重试。'));
  }
  if (!source || (seen.size && (!seen.has(0) || [...seen].some(index => index >= seen.size))) || expectedSteps > seen.size) {
    const extra = supplementTranscript(home, session, seen, rows);
    if (extra?.added) {
      notices.push(tr(lang, 'Some steps are available only as excerpts from the Antigravity search index.', '部分步骤仅能显示 Antigravity 搜索索引保存的摘录。'));
    } else if (!source) {
      notices.push(tr(lang, 'Antigravity has not exported a readable transcript for this conversation.', 'Antigravity 尚未为此会话生成可读的对话记录。'));
    } else if (extra?.missing > 0 && extra.messageSteps === 0 && seen.size + extra.missing === expectedSteps) {
      notices.push(tr(lang, 'The exported log omits native tool or system steps. All recorded user and assistant message steps are present.', '导出日志省略了工具或系统步骤，已包含原生记录中的全部用户和助手消息步骤。'));
    } else {
      notices.push(tr(lang, 'Antigravity has exported only part of this transcript.', 'Antigravity 仅生成了部分会话记录。'));
    }
  }
  const messages = notices.map(text => ({ role:'notice', text, time:'', truncated:false }));
  const ordered = [...rows.keys()].sort((a,b)=>a-b);
  if (emit) {
    for (const message of messages) await emit(message);
    for (const step of ordered) await emit(rows.get(step));
    return;
  }
  const navigation = [];
  for (const step of ordered) {
    const msg = rows.get(step);
    if (msg.role === 'user') navigation.push({ index:messages.length, number:navigation.length + 1, question:msg.text.slice(0,180), answer:'' });
    else if (navigation.length && !navigation.at(-1).answer) navigation.at(-1).answer = msg.text.slice(0,300);
    messages.push(msg);
  }
  const page = messages.slice(offset,offset + 20), nextOffset = offset + page.length;
  // Include the search excerpts so changing only the index invalidates a page.
  const revision = createHash('sha256').update([source,stamp,expectedSteps].join('|'));
  for (const msg of messages) revision.update(JSON.stringify(msg));
  return { revision:revision.digest('hex'), total:messages.length, messages:page, nextOffset,
    hasMore:nextOffset < messages.length, navigation };
}

// The project lookup is restricted to the selected ID. Both SQLite sidecars
// and both transcript choices participate even when they do not exist yet.
function previewIdentity(request, home) {
  if (!uuid.test(request.id) || !safeDirectory(path.join(home,'conversations'))) throw new Error('Conversation is missing.');
  const base = path.join(home,'conversations',request.id);
  const file = regular(base + '.db') ? base + '.db' : base + '.pb';
  if (!regular(file) || (request.sessionPath && !samePath(file,request.sessionPath))) throw new Error('Conversation is missing or changed.');
  const summary = path.join(home,'conversation_summaries.db');
  const logs = path.join(home,'brain',request.id,'.system_generated','logs');
  const stamp = file => {
    const s = fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
    if (!s) return '-';
    if (!s.isFile()) throw new Error('Invalid preview source: ' + file);
    return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join(':');
  };
  const revision = () => {
    const withSidecars = db => [db,db+'-wal',db+'-journal'];
    const files = [...withSidecars(file),...withSidecars(summary)];
    if (safeDirectory(logs)) files.push(path.join(logs,'transcript_full.jsonl'),path.join(logs,'transcript.jsonl'));
    return digest(JSON.stringify(['ag-preview-v1',home,request.id,request.projectId,request.language,files.map(f=>[f,stamp(f)])]));
  };
  const before = revision();
  let row;
  if (regular(summary)) {
    try {
      row = readSummaryDatabase(summary, db => {
        const columns = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map(r=>r.name));
        const fields = ['workspace_uris','project_id','step_count'].map(k=>columns.has(k) ? k : 'NULL AS '+k);
        return db.prepare('SELECT '+fields.join(',')+' FROM conversation_summaries WHERE conversation_id=?').get(request.id);
      });
    } catch (error) {
      // The catalog can still expose exported transcripts as unassigned when
      // the summary is unreadable. Use the ordinary uncached reader for them.
      if (request.action === 'previewKey' && request.projectId === workspace({}).projectId) return {revision:''};
      throw error;
    }
  }
  if (workspace(row || {}).projectId !== request.projectId || before !== revision()) throw new Error('Project changed. Refresh the list.');
  return {revision:before, session:{id:request.id,path:file}, steps:row?.step_count};
}

async function read(request) {
  const home = resolveHome(request.home), lang = request.language || 'zh';
  if (request.action === 'list') return list(home, lang);
  const result = catalog(home, lang);
  const project = result.projects.find(p => p.id === request.projectId);
  if (!project) throw new Error(tr(lang,'Project changed. Refresh the list.','项目已变更，请刷新列表。'));
  if (request.action === 'storage') return storage(project, lang);
  if (request.action !== 'preview') throw new Error('Unsupported Antigravity read.');
  const session = project.sessions.find(s => s.id === request.id);
  if (!session || (request.sessionPath && !samePath(session.path, request.sessionPath)))
    throw new Error(tr(lang,'Conversation changed. Refresh the list.','会话已变更，请刷新列表。'));
  return preview(home, session, result.steps.get(session.id), request.offset ?? 0, lang);
}

module.exports = { list, read, resolveHome, readSummaryDatabase };

if (require.main === module) {
  (async () => {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 65536) throw new Error('Read request is too large.');
      chunks.push(chunk);
    }
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.provider !== 'antigravity' || !['list','storage','preview','previewKey','streamPreview'].includes(request.action))
      throw new Error('Unsupported Antigravity request.');
    if (request.action === 'previewKey' || request.action === 'streamPreview') {
      const home = resolveHome(request.home), source = previewIdentity(request,home);
      if (request.action === 'previewKey') {
        process.stdout.write(JSON.stringify({ok:true,result:source.revision})); return;
      }
      if (source.revision !== request.revision) throw new Error('Conversation changed. Refresh the list.');
      const {once} = require('node:events');
      await preview(home,source.session,source.steps,0,request.language,async message => {
        if (!process.stdout.write(JSON.stringify({ok:true,result:message})+'\n')) await once(process.stdout,'drain');
      });
      if (source.revision !== previewIdentity(request,home).revision) throw new Error('Conversation changed. Refresh the list.');
      process.stdout.write('{"ok":true}\n'); return;
    }
    process.stdout.write(JSON.stringify({ ok:true, result:await read(request) }));
  })().catch(error => {
    process.stdout.write(JSON.stringify({ ok:false, error:error.message }));
    process.exitCode = 1;
  });
}
