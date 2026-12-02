'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { readSummaryDatabase } = require('./backend.cjs');

const tables = ['conversation_summaries', 'conversation_parents', 'conversations_fts'];
const nativeDb = 'conversation_summaries.db', hubFile = 'agyhub_summaries_proto.pb';
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function idsOf(values) {
  if (!Array.isArray(values) || !values.length || values.some(id => typeof id !== 'string' || !idPattern.test(id)))
    throw Error('Invalid Antigravity conversation selection.');
  return [...new Set(values)].sort();
}

// Check every existing component, including directories reached through junctions.
function checked(home, relative) {
  if (!path.isAbsolute(home)) throw Error('Expected an absolute Antigravity home.');
  home=path.resolve(home);
  if (!relative || relative.split(/[\\/]/).some(p => !p || p === '.' || p === '..' || /[:\x00-\x1f]/.test(p) || /[. ]$/.test(p) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw Error('Invalid relative path.');
  const absolute = path.join(home, relative);
  let current = absolute;
  while (current !== home) {
    const info = fs.lstatSync(current, {throwIfNoEntry:false});
    if (info && (info.isSymbolicLink() || (info.isFile() && info.nlink>1) || (!info.isDirectory() && !info.isFile()) ||
        path.relative(current, fs.realpathSync.native(current)) !== '')) throw Error('Unsupported linked Antigravity file: ' + current);
    current = path.dirname(current);
  }
  return absolute;
}

function sessionPaths(home, id) {
  idsOf([id]);
  const candidates = ['.db', '.db-wal', '.db-shm', '.db-journal', '.pb'].map(ext => 'conversations/' + id + ext);
  candidates.push('annotations/' + id + '.pbtxt', 'brain/' + id, 'presence/' + id + '.lock');
  return candidates.filter(rel => fs.existsSync(checked(home, rel)));
}

// The hub is a protobuf map<string, Summary>. Preserve original encoded bytes,
// including unknown fields, and splice only entries owned by the selected IDs.
function fields(buffer) {
  let offset = 0;
  function varint() {
    let n = 0n;
    for (let shift = 0n; shift <= 63n && offset < buffer.length; shift += 7n) {
      const b = buffer[offset++];
      n |= BigInt(b & 127) << shift;
      if (b < 128) return n;
    }
    throw Error('Invalid Antigravity hub varint.');
  }
  const result = [];
  while (offset < buffer.length) {
    const start = offset, tag = Number(varint()), wire = tag % 8, field = Math.floor(tag / 8);
    if (!field || field > 0x1fffffff) throw Error('Invalid Antigravity hub field.');
    let data;
    if (wire === 0) varint();
    else {
      const length = wire === 2 ? Number(varint()) : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (!(length >= 0 && length <= buffer.length - offset)) throw Error('Invalid Antigravity hub record.');
      data = buffer.subarray(offset, offset + length); offset += length;
    }
    result.push({field, wire, data, raw:buffer.subarray(start, offset)});
  }
  return result;
}
function hubRecords(buffer) {
  return fields(buffer).map(entry => {
    if (entry.field !== 1) return {raw:entry.raw};
    if (entry.wire !== 2) throw Error('Unexpected Antigravity hub format.');
    const keys = fields(entry.data).filter(part => part.field === 1 && part.wire === 2);
    const id = keys.length === 1 && keys[0].data.toString('utf8');
    if (!idPattern.test(id)) throw Error('Unexpected Antigravity hub key.');
    return {raw:entry.raw, id};
  });
}
function readHub(home) {
  const file = checked(home, hubFile);
  return fs.existsSync(file) ? hubRecords(fs.readFileSync(file)) : [];
}
function tableExists(db, name) {
  return !!db?.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get('table', name);
}
function encode(value) {
  if (ArrayBuffer.isView(value)) return {$blob:Buffer.from(value).toString('base64')};
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : {$int:value.toString()};
  return value;
}
function base64(value) {
  if (typeof value !== 'string') throw Error('Invalid encoded Antigravity data.');
  const bytes=Buffer.from(value,'base64');
  if(bytes.toString('base64')!==value) throw Error('Invalid base64 in Antigravity index.');
  return bytes;
}
function decode(value) {
  if (value === null || typeof value === 'string' || typeof value === 'number') return value;
  if (value && Object.keys(value).length === 1) {
    if (typeof value.$blob === 'string') return base64(value.$blob);
    if (typeof value.$int === 'string' && /^-?(?:0|[1-9]\d{0,18})$/.test(value.$int)) {
      const n=BigInt(value.$int);
      if(BigInt.asIntN(64,n)===n) return n;
    }
  }
  throw Error('Invalid Antigravity index value.');
}
function captureRows(db, ids) {
  const rows = {};
  for (const t of tables) {
    rows[t] = [];
    if (!tableExists(db,t)) continue;
    const statement = db.prepare('SELECT * FROM ' + t + ' WHERE conversation_id=?');
    statement.setReadBigInts(true);
    for (const id of ids) {
      for (const row of statement.all(id)) {
        rows[t].push(Object.fromEntries(Object.entries(row).map(([k,v]) => [k,encode(v)])));
      }
    }
  }
  return rows;
}
function captureIndex(home, values) {
  const ids = idsOf(values), file = checked(home, nativeDb);
  const rows = fs.existsSync(file) ? readSummaryDatabase(file, db => captureRows(db, ids)) : captureRows(null, ids);
  return {tables:rows, hub:readHub(home).filter(r => ids.includes(r.id)).map(r => r.raw.toString('base64'))};
}
function removeRows(db, ids) {
  for (const t of tables) {
    if (!tableExists(db,t)) continue;
    const stmt = db.prepare('DELETE FROM ' + t + ' WHERE conversation_id=?');
    for (const id of ids) stmt.run(id);
  }
}
function insertRows(db, snapshot, ids) {
  if (!snapshot?.tables || Object.keys(snapshot.tables).some(k => !tables.includes(k))) throw Error('Invalid index snapshot.');
  for (const t of tables) {
    const rows = snapshot.tables[t];
    if (!Array.isArray(rows)) throw Error('Invalid Antigravity index table.');
    if (!rows.length) continue;
    if (!tableExists(db,t)) throw Error('Missing destination index table: ' + t);
    const columns = db.prepare('pragma table_info(' + t + ')').all().map(r => r.name);
    for (const row of rows) {
      const keys = Object.keys(row);
      if (!ids.includes(row.conversation_id) || keys.some(k => !columns.includes(k) || !/^[a-z_][a-z0-9_]*$/i.test(k)))
        throw Error('Incompatible Antigravity index row.');
      const stmt = db.prepare('INSERT INTO ' + t + '(' + keys.map(k => '"' + k + '"').join(',') + ') VALUES (' + keys.map(() => '?').join(',') + ')');
      stmt.run(...keys.map(k => decode(row[k])));
    }
  }
}
function checkedHubEntries(snapshot,ids) {
  const seen=new Set(), additions=[];
  if (!Array.isArray(snapshot.hub)) throw Error('Invalid hub snapshot.');
  for (const encoded of snapshot.hub) {
    const raw=base64(encoded), records=hubRecords(raw);
    if (records.length !== 1 || !ids.includes(records[0].id) || seen.has(records[0].id)) throw Error('Conflicting or invalid Antigravity hub entry.');
    const parts=fields(fields(raw)[0].data), values=parts.filter(f=>f.field===2);
    if(values.length!==1 || values[0].wire!==2) throw Error('Invalid Antigravity hub summary.');
    fields(values[0].data); // The value itself must be a complete encoded Summary message.
    seen.add(records[0].id); additions.push(records[0]);
  }
  return additions;
}
function checkScopedHub(snapshot,id) {
  checkedHubEntries(snapshot,idsOf([id]));
}
function restoredHub(home,snapshot,ids,replaced=[]) {
  const existing = readHub(home).filter(r=>!replaced.includes(r.id)), seen = new Set(existing.map(r=>r.id));
  const additions=checkedHubEntries(snapshot,ids);
  if(additions.some(r=>seen.has(r.id))) throw Error('Conflicting or invalid Antigravity hub entry.');
  return Buffer.concat([...existing,...additions].map(r=>r.raw));
}
function validateImportIndex(home,snapshot,values) {
  const ids=idsOf(values), file=checked(home,nativeDb);
  if(!fs.existsSync(file)) throw Error('Open this Antigravity profile once to initialize its native index.');
  restoredHub(home,snapshot,ids,ids);
  // Exercise the destination's actual FTS module, NOT NULL, unique and type
  // constraints in a private copy. SQLite can safely replay its journal there.
  const relatives=[nativeDb,nativeDb+'-wal',nativeDb+'-journal'];
  const stamps=()=>relatives.map(rel=>{
    const stat=fs.lstatSync(checked(home,rel),{bigint:true,throwIfNoEntry:false});
    return stat?[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'):'-';
  }).join('|');
  const before=stamps(), dir=fs.mkdtempSync(path.join(os.tmpdir(),'ag-inspect-index-'));
  let db;
  try {
    for(const rel of relatives) {
      const source=checked(home,rel);
      if(fs.existsSync(source)) fs.copyFileSync(source,path.join(dir,rel),fs.constants.COPYFILE_EXCL);
    }
    if(before!==stamps()) throw Error('Antigravity index changed during inspection. Retry.');
    db=new DatabaseSync(path.join(dir,nativeDb));
    db.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE');
    if(!tableExists(db,'conversation_summaries') ||
       db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('trigger','view') LIMIT 1").get())
      throw Error('Unrecognized Antigravity native index.');
    removeRows(db,ids);
    insertRows(db,snapshot,ids);
    db.exec('ROLLBACK');
  } finally {
    db?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
module.exports = { fields,idsOf,idPattern,checked,nativeDb,hubFile,tables,sessionPaths,readHub,restoredHub,
  tableExists,captureRows,captureIndex,insertRows,removeRows,checkScopedHub,validateImportIndex };
