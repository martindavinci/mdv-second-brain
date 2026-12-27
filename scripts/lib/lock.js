'use strict';
// One writer at a time per vault (two sessions, or a hook and the CLI): <vault>/.brain/lock.
const fs = require('node:fs');
const path = require('node:path');
const { normalize } = require('./paths');

const held = new Map();

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// A long command keeps its lock while it runs; after deadMs the number may be another program's by now.
function abandoned(file, staleMs, deadMs = 600000) {
  const age = Date.now() - fs.statSync(file).mtimeMs;
  if (age <= staleMs) return false;
  const pid = Number(fs.readFileSync(file, 'utf8'));
  if (age > deadMs || !Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code !== 'EPERM';
  }
}

// Re-entrant within a process; a lock older than staleMs whose writer is gone (it crashed) is broken.
function withLock(vault, fn, { timeoutMs = 5000, staleMs = 30000 } = {}) {
  const key = normalize(vault);
  if (held.get(key)) {
    held.set(key, held.get(key) + 1);
    try {
      return fn();
    } finally {
      held.set(key, held.get(key) - 1);
    }
  }
  const file = path.join(vault, '.brain', 'lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (abandoned(file, staleMs)) {
          fs.rmSync(file, { force: true });
          continue;
        }
      } catch {}
      if (Date.now() - start > timeoutMs) throw new Error('vault-locked');
      sleep(25);
    }
  }
  held.set(key, 1);
  try {
    return fn();
  } finally {
    held.delete(key);
    fs.rmSync(file, { force: true });
  }
}

module.exports = { withLock };
