'use strict';
// One writer at a time per vault (two sessions, or a hook and the CLI): <vault>/.brain/lock, which says who holds it:
// { pid, at, id, ns }.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { normalize } = require('./paths');
const { recover } = require('./files');

const held = new Map();
// clocks and start times are rounded
const SLACK_MS = 5000;

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Where process numbers mean the same: a sandbox on Linux (Codex's) may count its own.
function pidSpace() {
  try {
    return fs.readlinkSync('/proc/self/ns/pid');
  } catch {
    return '';
  }
}

// When a process started (ms); null when the system does not tell, undefined when it did not answer in time.
function startOf(pid) {
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[DateTimeOffset]::new((Get-Process -Id ${pid}).StartTime).ToUnixTimeMilliseconds()`]]
    : ['ps', ['-o', 'etime=', '-p', String(pid)]];
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.error && r.error.code === 'ETIMEDOUT') return undefined;
  const said = r.status === 0 ? r.stdout.trim() : '';
  if (process.platform === 'win32') return /^\d+$/.test(said) ? Number(said) : null;
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(said);
  return m ? Date.now() - (((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 : null;
}

function ownerOf(text) {
  try {
    const o = JSON.parse(text);
    // a bare number: written by a version up to 0.16.0
    return Number.isInteger(o) ? { pid: o } : o && Number.isInteger(o.pid) ? o : null;
  } catch {
    return null;
  }
}

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// A long command keeps its lock while it runs. After deadMs its number may be another program's by now: it is when that
// program started after the lock was taken, and when nothing can tell it counts as such. No answer in
// time is no answer: the lock stays, and the next try asks again.
function abandoned(file, text, staleMs, starts, deadMs = 600000) {
  const age = Date.now() - fs.statSync(file).mtimeMs;
  if (age <= staleMs) return false;
  const o = ownerOf(text);
  if (!o || o.pid <= 0) return true;
  if (o.ns !== undefined && o.ns !== pidSpace()) return age > deadMs;
  if (!running(o.pid)) return true;
  if (age <= deadMs) return false;
  if (o.at && starts.get(o.pid) === undefined) starts.set(o.pid, startOf(o.pid));
  const started = o.at ? starts.get(o.pid) : null;
  if (started === undefined) return false;
  return started === null || started > o.at + SLACK_MS;
}

const readLock = (file) => fs.readFileSync(file, 'utf8');

// Removes the lock only while it is still the one meant: another writer may have taken it since.
function remove(file, text) {
  try {
    if (readLock(file) === text) fs.rmSync(file, { force: true });
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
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
  const mine = JSON.stringify({ pid: process.pid, at: start, id: crypto.randomUUID(), ns: pidSpace() });
  // asked once: it takes the system a while
  const starts = new Map();
  for (;;) {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const text = readLock(file);
        if (abandoned(file, text, staleMs, starts)) {
          remove(file, text);
          continue;
        }
      } catch {}
      if (Date.now() - start > timeoutMs) throw new Error('vault-locked');
      sleep(25);
    }
  }
  held.set(key, 1);
  try {
    // what a command that died was writing, before anyone reads it
    recover(vault);
    return fn();
  } finally {
    held.delete(key);
    remove(file, mine);
  }
}

module.exports = { withLock };
