'use strict';
const { readSummaryDatabase } = require('./backend.cjs');
const { isDeepStrictEqual: equal } = require('node:util');
const { fields } = require('./index-store.cjs');

// These are the ordinary tables in the 2.37 native trajectory database. New
// tables may carry history or references, so an unknown layout requires a
// separate compatibility check before claiming that it is contained.
const primaryKeys = {
  trajectory_meta:'trajectory_id', steps:'idx', gen_metadata:'idx',
  executor_metadata:'idx', parent_references:'idx', trajectory_metadata_blob:'id',
  battle_mode_infos:'idx',
};
const quote = name => '"' + name.replaceAll('"', '""') + '"';

function layout(db, id) {
  db.exec('PRAGMA trusted_schema=OFF');
  const schema = db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND type<>'index' ORDER BY name").all();
  if (schema.some(t => t.type !== 'table' || !Object.hasOwn(primaryKeys,t.name) || /^\s*CREATE\s+VIRTUAL\b/i.test(t.sql))) return null;
  const tables = schema.map(t => t.name);
  if (!tables.includes('trajectory_meta') || !tables.includes('steps')) return null;
  const columns = {};
  for (const name of tables) {
    const fields = db.prepare('PRAGMA table_xinfo(' + quote(name) + ')').all();
    const keys = fields.filter(f => f.pk);
    if (keys.length !== 1 || keys[0].name !== primaryKeys[name] || fields.some(f => f.hidden)) return null;
    columns[name] = fields;
  }
  if (!columns.steps.some(c => c.name === 'step_payload') || !columns.steps.some(c => c.name === 'step_type') ||
      !columns.trajectory_meta.some(c => c.name === 'cascade_id')) return null;
  const identities = db.prepare('SELECT trajectory_id,cascade_id FROM trajectory_meta').all();
  if (identities.length !== 1 || identities[0].cascade_id !== id || !identities[0].trajectory_id) return null;
  const { n, min, max } = db.prepare('SELECT count(*) n,min(idx) min,max(idx) max FROM steps').get();
  if (!n || min !== 0 || max !== n - 1 || db.prepare("SELECT 1 FROM steps WHERE typeof(idx)<>'integer' LIMIT 1").get()) return null;
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') return null;
  return { tables, columns, n };
}

function matches(left, right) {
  if (left instanceof Uint8Array && right instanceof Uint8Array)
    return Buffer.from(left.buffer,left.byteOffset,left.byteLength)
      .equals(Buffer.from(right.buffer,right.byteOffset,right.byteLength));
  return Object.is(left,right);
}

function rowsContained(source, target, name) {
  const rows = source.prepare('SELECT * FROM ' + quote(name));
  const lookup = target.prepare('SELECT * FROM ' + quote(name) + ' WHERE ' + quote(primaryKeys[name]) + '=?');
  rows.setReadBigInts(true); lookup.setReadBigInts(true);
  for (const row of rows.iterate()) {
    if (row[primaryKeys[name]] === null) return false;
    const other = lookup.get(row[primaryKeys[name]]);
    if (!other || Object.keys(row).some(key => !matches(row[key], other[key]))) return false;
  }
  return true;
}

// Directional: leave the destination alone only if it retains every source
// row, including opaque payloads, references and auxiliary trajectory data.
// Logical row comparison survives WAL checkpointing and SQLite page rewrites.
function isContainedHistory({ sourceDb, targetDb, id }) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return false;
  try {
    return readSummaryDatabase(sourceDb, source => readSummaryDatabase(targetDb, target => {
      const old = layout(source,id), current = layout(target,id);
      if (!old || !current || current.n < old.n || JSON.stringify(old.columns) !== JSON.stringify(current.columns)) return false;
      return old.tables.every(name => rowsContained(source,target,name));
    }));
  } catch { return false; }
}

function integer(value) {
  if (Number.isSafeInteger(value)) return BigInt(value);
  if (value && typeof value.$int === 'string' && /^-?\d+$/.test(value.$int)) return BigInt(value.$int);
  throw Error('Unsupported integer.');
}

function timestamp(value) {
  const parts = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!parts) throw Error('Unsupported timestamp.');
  const milliseconds = Date.parse(parts[1] + 'T' + parts[2] + parts[4]);
  return BigInt(milliseconds) * 1000000n + BigInt((parts[3] || '').padEnd(9,'0'));
}

function bytes(value) {
  if (!value || typeof value.$blob !== 'string') throw Error('Unsupported blob.');
  return Buffer.from(value.$blob,'base64');
}

function varint(number) {
  if (number < 0n) throw Error('Negative protobuf value.');
  const data = [];
  while (number > 127n) { data.push(Number(number & 127n) | 128); number >>= 7n; }
  return Buffer.from([...data,Number(number)]);
}

function normalizedSummary(row) {
  // Verified against 2.37's SQLite projection. Strip a mutable field only
  // when its encoded bytes exactly reproduce the corresponding SQL value.
  const expected = new Map();
  for (const [tag, name] of [[2,'step_count'],[16,'last_user_input_step_index']]) {
    if (row[name] != null && integer(row[name]) >= 0n)
      expected.set(tag,Buffer.concat([varint(BigInt(tag * 8)),varint(integer(row[name]))]));
  }
  for (const [tag,name] of [[3,'last_modified_time'],[10,'last_user_input_time']]) {
    if (!row[name]) continue;
    const ns = timestamp(row[name]);
    if (ns < 0n) continue;
    const seconds = Buffer.concat([Buffer.from([8]),varint(ns / 1000000000n)]);
    const fraction = ns % 1000000000n;
    const data = fraction ? Buffer.concat([seconds,Buffer.from([16]),varint(fraction)]) : seconds;
    expected.set(tag,Buffer.concat([varint(BigInt(tag * 8 + 2)),varint(BigInt(data.length)),data]));
  }
  const result = [];
  for (const part of fields(bytes(row.raw_summary))) {
    if (expected.get(part.field)?.equals(part.raw)) expected.delete(part.field);
    else result.push(part.raw);
  }
  return Buffer.concat(result);
}

function scopedHub(entries, row, id) {
  if (entries.length !== 1) throw Error('Ambiguous hub record.');
  const wrapper = fields(Buffer.from(entries[0],'base64'));
  if (wrapper.length !== 1 || wrapper[0].field !== 1 || wrapper[0].wire !== 2) throw Error('Unknown hub wrapper.');
  const parts = fields(wrapper[0].data), keys = parts.filter(p => p.field === 1), values = parts.filter(p => p.field === 2);
  if (keys.length !== 1 || keys[0].wire !== 2 || !keys[0].data.equals(Buffer.from(id)) ||
      values.length !== 1 || values[0].wire !== 2 || !values[0].data.equals(bytes(row.raw_summary)))
    throw Error('Unverified hub entry.');
  return parts.map(part => part === values[0] ? null : part.raw);
}

function sameColumns(old, next) {
  return !!next && equal(Object.keys(old).sort(),Object.keys(next).sort());
}

function offsets(value) {
  if (value == null || value === '') return [];
  const positions = JSON.parse(typeof value === 'string' ? value : bytes(value).toString('utf8'));
  if (!Array.isArray(positions)) throw Error('Unsupported search offsets.');
  return positions;
}

function retainedText(old, next, role) {
  const body = role + '_body', positions = role + '_step_byte_offsets';
  if (equal(old[body],next[body]) && equal(old[positions],next[positions])) return true;
  if (typeof old[body] !== 'string' || typeof next[body] !== 'string' || !next[body].startsWith(old[body])) return false;
  const before = offsets(old[positions]), after = offsets(next[positions]);
  const oldSize = Buffer.byteLength(old[body]), newSize = Buffer.byteLength(next[body]);
  if ((!before.length && oldSize) || after.length <= before.length || !equal(before,after.slice(0,before.length))) return false;
  if (after[before.length][1] !== oldSize) return false;
  return after.every((pair,i) => Array.isArray(pair) && pair.length === 2 &&
    pair.every(Number.isSafeInteger) && pair[0] >= 0 && pair[1] >= 0 && pair[1] <= newSize &&
    (i ? pair[0] > after[i-1][0] && pair[1] >= after[i-1][1] : pair[1] === 0) &&
    (i < before.length || pair[0] > old.chunk_last_step));
}

function chunkContains(old, next) {
  if (!sameColumns(old,next)) return false;
  for (const key of Object.keys(old)) {
    if (equal(old[key],next[key])) continue;
    if (['user_body','agent_body','user_step_byte_offsets','agent_step_byte_offsets'].includes(key)) continue;
    if (['last_modified_time','last_step_created_at','step_count','chunk_last_step'].includes(key) &&
        integer(next[key]) >= integer(old[key])) continue;
    return false;
  }
  return retainedText(old,next,'user') && retainedText(old,next,'agent');
}

function validSearchRanges(rows) {
  if (!rows.some(r => Object.hasOwn(r,'chunk_index'))) return true;
  const ordered = [...rows].sort((a,b) => a.chunk_index - b.chunk_index);
  let lastChunk = -2, lastStep = -1;
  for (const row of ordered) {
    if (!Number.isSafeInteger(row.chunk_index) || row.chunk_index <= lastChunk) return false;
    lastChunk = row.chunk_index;
    if (lastChunk === -1) {
      if (row.user_body || row.agent_body) return false;
      continue;
    }
    if (!Number.isSafeInteger(row.chunk_first_step) || !Number.isSafeInteger(row.chunk_last_step) ||
        row.chunk_first_step <= lastStep || row.chunk_last_step < row.chunk_first_step) return false;
    lastStep = row.chunk_last_step;
    for (const role of ['user','agent']) {
      const position = offsets(row[role + '_step_byte_offsets']);
      const size = Buffer.byteLength(row[role + '_body'] || '');
      if (size && !position.length) return false;
      if (position.some(([step,start],i) => !Number.isSafeInteger(step) || !Number.isSafeInteger(start) ||
          step < row.chunk_first_step || step > lastStep || start < 0 || start > size ||
          (i ? step <= position[i-1][0] || start < position[i-1][1] : start !== 0))) return false;
    }
  }
  return true;
}

function searchContains(old, next) {
  if (equal(old,next)) return true;
  if (!validSearchRanges(old) || !validSearchRanges(next)) return false;
  if (old.length && old.some(r => r.archived === 1) !== next.some(r => r.archived === 1)) return false;
  const remaining = [...next];
  for (const row of old) {
    let match;
    if (Number.isSafeInteger(row.chunk_index)) {
      const sameChunk = remaining.filter(r => r.chunk_index === row.chunk_index);
      if (sameChunk.length !== 1 || !chunkContains(row,sameChunk[0])) return false;
      match = remaining.indexOf(sameChunk[0]);
    } else {
      match = remaining.findIndex(r => equal(row,r));
      if (match < 0) return false;
    }
    remaining.splice(match,1);
  }
  return true;
}

// Both directions of a merge use this predicate. An index can contain user
// content that is absent from the transcript, plus manually edited metadata.
function isContainedIndex(older, newer, id) {
  try {
    const a = older.tables, b = newer.tables;
    for (const t of [a,b]) {
      if (!equal(Object.keys(t).sort(),['conversation_parents','conversation_summaries','conversations_fts']) ||
          t.conversation_summaries.length !== 1 ||
          Object.values(t).some(rows => !Array.isArray(rows) || rows.some(r => r.conversation_id !== id))) return false;
    }
    const old = a.conversation_summaries[0], next = b.conversation_summaries[0];
    if (!sameColumns(old,next) || !equal(a.conversation_parents,b.conversation_parents)) return false;
    for (const key of Object.keys(old)) {
      if (equal(old[key],next[key])) continue;
      if (['step_count','last_user_input_step_index'].includes(key) && integer(next[key]) >= integer(old[key])) continue;
      if (['last_modified_time','last_user_input_time'].includes(key) && timestamp(next[key]) >= timestamp(old[key])) continue;
      if (key === 'raw_summary' && normalizedSummary(old).equals(normalizedSummary(next))) continue;
      return false;
    }
    if (!equal(older.hub,newer.hub) && older.hub.length &&
        !equal(scopedHub(older.hub,old,id),scopedHub(newer.hub,next,id))) return false;
    return searchContains(a.conversations_fts,b.conversations_fts);
  } catch { return false; }
}

module.exports = { isContainedHistory, isContainedIndex };
