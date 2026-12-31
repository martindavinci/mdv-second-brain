'use strict';
// What a command writes in the vault, for the session's list of files. Every writer of the plugin goes through the
// synchronous calls of `fs`, so they are watched while the command runs: exact, and no walk of the vault.
const fs = require('node:fs');
const path = require('node:path');
const { isInside } = require('./paths');

const watching = new Set();
// for `undoable`: what each file was before it was first touched
const saving = new Set();

function save(...files) {
  if (!saving.size) return;
  for (const f of files) {
    if (typeof f !== 'string') continue;
    const p = path.resolve(f);
    for (const m of saving) {
      if (m.has(p)) continue;
      try {
        m.set(p, fs.readFileSync(p));
      } catch (e) {
        // not readable is not the same as not there: never taken away for that
        m.set(p, e.code === 'ENOENT' ? null : undefined);
      }
    }
  }
}

// The files of a folder that was moved or is about to go; the path itself when it is a file.
function filesOf(p) {
  try {
    if (!fs.statSync(p).isDirectory()) return [p];
    return fs.readdirSync(p).flatMap((n) => filesOf(path.join(p, n)));
  } catch {
    return [p];
  }
}

function note(...files) {
  for (const set of watching) for (const f of files) if (typeof f === 'string') set.add(path.resolve(f));
}

// A move, by whatever means, once it is done: the files at the new place and where they were.
function noteMove(from, to) {
  if (watching.size) for (const f of filesOf(to)) note(f, path.join(from, path.relative(to, f)));
}

function watched(name) {
  const real = fs[name];
  const wrap = (...args) => {
    if (name === 'rmSync' || name === 'unlinkSync') {
      note(...filesOf(String(args[0])));
      save(...filesOf(String(args[0])));
    } else if (name === 'renameSync') save(String(args[0]), String(args[1]));
    else save(name === 'copyFileSync' ? args[1] : args[0]);
    const r = real.apply(fs, args);
    if (name === 'renameSync') noteMove(String(args[0]), String(args[1]));
    else if (name === 'copyFileSync') note(args[1]);
    else note(args[0]);
    return r;
  };
  return [() => (fs[name] = wrap), () => (fs[name] = real)];
}

// Runs `fn` → { value } or { error }, and the files under `vault` it wrote, moved or removed (hidden folders left out).
function during(vault, fn) {
  const mine = new Set();
  const outer = watching.size > 0;
  const calls = outer ? [] : ['writeFileSync', 'appendFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'copyFileSync'].map(watched);
  watching.add(mine);
  for (const [on] of calls) on();
  const r = {};
  try {
    r.value = fn();
  } catch (e) {
    r.error = e;
  } finally {
    for (const [, off] of calls) off();
    watching.delete(mine);
  }
  r.files = [...mine].filter((f) => isInside(f, vault) && !path.relative(vault, f).split(path.sep).some((s) => s.startsWith('.')));
  return r;
}

// Runs `fn` in the vault, all or nothing: when it throws, every note it wrote is as it was before.
function undoable(vault, fn) {
  const before = new Map();
  saving.add(before);
  const r = during(vault, fn);
  saving.delete(before);
  if (!r.error) return r.value;
  const left = [];
  for (const [file, was] of before) {
    const rel = path.relative(vault, file);
    if (!isInside(file, vault) || rel.split(path.sep).some((s) => s.startsWith('.'))) continue;
    try {
      if (was === undefined) left.push(rel);
      else if (was === null) fs.rmSync(file, { force: true });
      else if (!fs.existsSync(file) || !fs.readFileSync(file).equals(was)) require('./files').putBack(file, was);
    } catch {
      left.push(rel);
    }
  }
  throw Object.assign(r.error, left.length ? { left } : {});
}

module.exports = { undoable, during, noteMove };
