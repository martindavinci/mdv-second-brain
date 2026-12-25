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
  // the other vault's folder starts with this one's
  cfg.workspaces.zeta = { paths: [join(m.t, 'zeta-code')], vault: `${m.vault}-secret`, language: 'en' };
  saveConfig(cfg, m.cfgFile);
  const day = (d, h) => new Date(2026, 9, d, h).toISOString();
  const now = new Date(2026, 9, 21, 10);
  write(join(m.t, 'cfg', 'error.log'), [`${day(20, 10)} stop Error: boom`, `${day(20, 11)} stop Error: boom`, `${day(20, 12)} vault not reachable: ${m.vault}-secret (ENOENT)`, `${day(20, 12)} attention --refresh: invalid attention block for workspace zeta: x`, `${day(20, 12)} stop Error: ENOENT: no such file, open '${join(m.t, 'zeta-code', 'client', 'a.js')}'`, `${day(20, 9)} stop Error: ENOENT: no such file, open '${join(m.vault, 'x.md')}'`, ''].join('\n'));
  const o = io();
  assert.equal(await main(['--config', m.cfgFile, 'health'], { cwd: m.code, ...o, now }), 0, o.errText());
  assert.match(o.text(), /hook errors of the last 14 days: 2\n- stop Error: boom — 2×, last 2026-10-20 11:00\n- stop Error: ENOENT: .*x\.md' — 1×/);
  assert.match(o.text(), /hook errors about another workspace: 3 /);
  assert.doesNotMatch(o.text(), /secret|zeta/);
});

test('the vault of a second workspace that is away: one log line for many writes, the other paths of the call still count', () => {
  const m = makeVault();
  const cfg = loadConfig(m.cfgFile);
  const base = join(m.t, 'drive');
  cfg.workspaces.two = { paths: [join(m.t, 'two-code')], vault: join(base, 'vault'), language: 'en', git: { mode: 'none' } };
  saveConfig(cfg, m.cfgFile);
  fs.writeFileSync(base, 'not a folder');
  const call = (event, input) => run(event, { session_id: 'sess-0001-abcdef', cwd: m.code, ...input }, { now: new Date(2026, 9, 21, 10), cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home') }).stdout;
  call('session-start');
  for (const f of ['a', 'b', 'c']) assert.equal(call('post-tool', { tool_name: 'Write', tool_input: { file_path: join(m.t, 'two-code', f) } }), '');
  assert.equal(read(join(m.t, 'cfg', 'error.log')).trim().split('\n').length, 1);
  assert.equal(require('../scripts/lib/state').load(m.vault, 'sess-0001-abcdef').dirtyAt, null);
  call('post-tool', { tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Add File: ${join(m.t, 'two-code', 'd')}\n+x\n*** Add File: ${join(m.code, 'e')}\n+x\n*** End Patch` } });
  assert.ok(require('../scripts/lib/state').load(m.vault, 'sess-0001-abcdef').dirtyAt);
});
