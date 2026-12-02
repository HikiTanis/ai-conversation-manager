'use strict';
const fs = require('node:fs');
const path = require('node:path');

// A short name must be an alternate spelling of this same filesystem object.
// Junctions and symlinks are disallowed even when their targets lie inside the root.
function physicalPath(value, {singleLink = false} = {}) {
  if (!path.isAbsolute(value)) throw Error('Expected an absolute path.');
  const full = path.resolve(value), root = path.parse(full).root;
  const parts = full.slice(root.length).split(path.sep).filter(Boolean);
  let existing = root, count = 0;
  for (const part of parts) {
    const candidate = path.join(existing, part);
    const info = fs.lstatSync(candidate, {throwIfNoEntry:false});
    if (!info) break;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()) ||
        (singleLink && info.isFile() && info.nlink > 1)) throw Error('Unsupported linked path: ' + candidate);
    existing = candidate;
    count++;
  }
  const real = fs.realpathSync.native(existing);
  if (path.relative(existing, real)) {
    const realRoot = path.parse(real).root;
    const long = real.slice(realRoot.length).split(path.sep).filter(Boolean);
    if (process.platform !== 'win32' || path.relative(root, realRoot) || long.length !== count)
      throw Error('Unsupported redirected path: ' + existing);
    let original = root, expanded = realRoot;
    for (let i = 0; i < count; i++) {
      original = path.join(original, parts[i]);
      expanded = path.join(expanded, long[i]);
      if (parts[i].toLowerCase() === long[i].toLowerCase()) continue;
      if (!/^(?=[^.]{1,8}(?:\.|$))[^. ]+~\d+(?:\.[^. ]{1,3})?$/i.test(parts[i]))
        throw Error('Unsupported redirected path: ' + original);
      const a = fs.lstatSync(original, {bigint:true}), b = fs.lstatSync(expanded, {bigint:true});
      if (a.isSymbolicLink() || b.isSymbolicLink() || !a.ino || a.ino !== b.ino || a.dev !== b.dev)
        throw Error('Unverified short path: ' + original);
    }
  }
  // A not-yet-created suffix is anchored to its verified existing parent.
  return path.join(real, ...parts.slice(count));
}

function samePath(a, b) {
  return !path.relative(physicalPath(a), physicalPath(b));
}

function containsPath(a, b) {
  const rel = path.relative(physicalPath(a), physicalPath(b));
  return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

module.exports = {physicalPath, samePath, containsPath};
