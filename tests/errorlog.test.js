'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, io, read, write } = require('./helpers');
const { loadConfig, saveConfig } = require('../scripts/lib/config');
const { run } = require('../scripts/hook');
const { main } = require('../scripts/brain');
const errorlog = require('../scripts/lib/errorlog');

const ctxOf = (out) => (out ? JSON.parse(out).hookSpecificOutput.additionalContext : '');

// A vault whose parent is a file: nothing can be made there, like a drive that is not connected.
function lost() {
  const m = makeVault();
  const cfg = loadConfig(m.cfgFile);
  const base = join(m.t, 'drive');
  cfg.workspaces.w.vault = join(base, 'vault');
  saveConfig(cfg, m.cfgFile);
  fs.writeFileSync(base, 'not a folder');
  const call = (event, min = 0) => run(event, { session_id: 'sess-0001-abcdef', cwd: m.code, source: 'startup' }, { now: new Date(2026, 9, 21, 10, min), cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home') }).stdout;
  return { ...m, base, log: join(m.t, 'cfg', 'error.log'), call };
}

test('a vault that cannot be reached: one line at start, one in the log, the context once it is back', () => {
  const e = lost();
  const c = ctxOf(e.call('session-start'));
  assert.match(c, /^\[second-brain\] workspace=w: its vault cannot be reached: .*vault \([A-Z]+\)\. The brain is off until it is back/);
  assert.doesNotMatch(c, /\n/);
  assert.equal(e.call('prompt', 1), '');
  assert.equal(e.call('stop', 2), '');
  assert.equal(read(e.log).trim().split('\n').length, 1);
  assert.match(read(e.log), /^\S+ vault not reachable: .*vault \([A-Z]+\)\n$/);
  fs.rmSync(e.base);
  assert.match(ctxOf(e.call('prompt', 3)), /^\[second-brain\] workspace=w vault=/);
  assert.equal(e.call('prompt', 4), '');
});

test('the CLI says the vault is not reachable; workspace list marks it', async () => {
  const e = lost();
  const o = io();
  assert.equal(await main(['--config', e.cfgFile, 'status'], { cwd: e.code, ...o }), 8);
  assert.match(o.errText(), /^vault not reachable: .*vault \([A-Z]+\) — connect its drive/);
  const l = io();
  assert.equal(await main(['--config', e.cfgFile, 'workspace', 'list'], { cwd: e.code, ...l }), 0);
  assert.match(l.text(), /- w → .*vault \(not there now\)/);
});

test('group: one entry per message, stacks left out, old ones dropped, the latest first', () => {
  const m = makeVault();
  const log = join(m.t, 'e.log');
  write(log, ['2026-09-01T10:00:00.000Z stop Error: old', '    at x (y.js:1:1)', '2026-10-20T10:00:00.000Z prompt Error: b', '2026-10-20T11:00:00.000Z stop Error: a', '    at x', '2026-10-21T09:00:00.000Z stop Error: a', ''].join('\n'));
  assert.deepEqual(errorlog.group(log, { now: new Date('2026-10-21T10:00:00Z') }), [
    { message: 'stop Error: a', count: 2, first: '2026-10-20T11:00:00.000Z', last: '2026-10-21T09:00:00.000Z' },
    { message: 'prompt Error: b', count: 1, first: '2026-10-20T10:00:00.000Z', last: '2026-10-20T10:00:00.000Z' },
  ]);
  assert.deepEqual(errorlog.group(join(m.t, 'none.log')), []);
});

test('health groups the hook errors and only counts the ones about another workspace', async () => {
  const m = makeVault();
  const cfg = loadConfig(m.cfgFile);
  cfg.workspaces.other = { paths: [], vault: join(m.t, 'secret-client'), language: 'en' };
  saveConfig(cfg, m.cfgFile);
  const now = new Date('2026-10-21T10:00:00Z');
  write(join(m.t, 'cfg', 'error.log'), ['2026-10-20T10:00:00.000Z stop Error: boom', '2026-10-20T11:00:00.000Z stop Error: boom', `2026-10-20T12:00:00.000Z vault not reachable: ${join(m.t, 'secret-client')} (ENOENT)`, ''].join('\n'));
  const o = io();
  assert.equal(await main(['--config', m.cfgFile, 'health'], { cwd: m.code, ...o, now }), 0, o.errText());
  assert.match(o.text(), /hook errors of the last 14 days: 1\n- stop Error: boom — 2×, last 2026-10-20 /);
  assert.match(o.text(), /hook errors about another workspace's vault: 1 /);
  assert.doesNotMatch(o.text(), /secret-client/);
});
