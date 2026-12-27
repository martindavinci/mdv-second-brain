'use strict';
// What a command writes in the vault, for the session's list of files. Every writer of the plugin goes through the
// synchronous calls of `fs`, so they are watched while the command runs: exact, and no walk of the vault.
const fs = require('node:fs');
const path = require('node:path');
const { isInside } = require('./paths');

const watching = new Set();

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
    if (name === 'rmSync' || name === 'unlinkSync') note(...filesOf(String(args[0])));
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

module.exports = { during, noteMove };
