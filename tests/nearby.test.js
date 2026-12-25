'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { join, parse } = require('node:path');
const { defaults, saveConfig } = require('../scripts/lib/config');
const { run } = require('../scripts/hook');
const nearby = require('../scripts/lib/nearby');

// A folder of repos with a vault among them, mapped to nothing.
function env({ vaults = ['notes'], ...more } = {}) {
  const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-near-'));
  const parent = join(t, 'work');
  const cfg = { ...defaults(), root: join(t, 'root'), ...more };
  for (const v of vaults) {
    cfg.workspaces[v] = { paths: [], vault: join(parent, `${v}-vault`), language: 'en', git: { mode: 'none' } };
    fs.mkdirSync(join(parent, `${v}-vault`), { recursive: true });
  }
  for (const d of ['work/app/.git', 'work/app/src', 'elsewhere/x']) fs.mkdirSync(join(t, d), { recursive: true });
  const cfgFile = join(t, 'cfg', 'config.json');
  saveConfig(cfg, cfgFile);
  const now = new Date(2026, 9, 21, 10, 0);
  const start = (cwd, { days = 0, source = 'startup', sid = 's1' } = {}) => {
    const out = run('session-start', { session_id: sid, cwd, source }, { now: new Date(now.getTime() + days * 86400000), cli: '/x/brain.js', cfgFile, home: join(t, 'home') }).stdout;
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  return { t, parent, cfg, cfgFile, start };
}

test('the folder that holds a known vault, a repo next to it and a folder of that repo say how to turn the brain on', () => {
  for (const dir of [[], ['app'], ['app', 'src']]) {
    const e = env();
    const cwd = join(e.parent, ...dir);
    const c = e.start(cwd);
    assert.match(c, /^\[second-brain\] off here: .*the vault of workspace notes/, cwd);
    assert.ok(c.includes(`workspace map "${e.parent}" notes`), c);
    assert.doesNotMatch(c, /\n/);
  }
  const e = env();
  fs.mkdirSync(join(e.parent, 'letters'));
  for (const cwd of [join(e.t, 'elsewhere', 'x'), join(e.parent, 'letters'), e.t]) assert.equal(e.start(cwd), '', cwd);
});

test('said once a week for one folder to map, wherever the session opens, never after a compaction or a resume', () => {
  const e = env();
  assert.equal(e.start(e.parent, { source: 'compact' }), '');
  assert.equal(e.start(e.parent, { source: 'resume' }), '');
  assert.notEqual(e.start(e.parent), '');
  assert.equal(e.start(e.parent, { days: 6, sid: 's2' }), '');
  assert.equal(e.start(join(e.parent, 'app'), { days: 6 }), '');
  assert.notEqual(e.start(e.parent, { days: 8, sid: 's3' }), '');
});

test('an ignored folder and a detached chat stay silent; several vaults are not named', () => {
  const e = env();
  saveConfig({ ...e.cfg, ignore: [e.parent] }, e.cfgFile);
  assert.equal(e.start(e.parent), '');
  const d = env();
  require('../scripts/lib/state').detachSession(join(d.t, 'cfg', 'state'), 's1');
  assert.equal(d.start(d.parent), '');
  const two = env({ vaults: ['alpha', 'beta'] });
  const c = two.start(two.parent);
  assert.match(c, /the vaults of several workspaces/);
  assert.doesNotMatch(c, /alpha|beta/);
});

test('a drive root, the home and a vault that is not there say nothing', () => {
  const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-near-'));
  const home = join(t, 'home');
  fs.mkdirSync(join(home, 'vault'), { recursive: true });
  const cfg = { ...defaults(), workspaces: { w: { paths: [], vault: join(home, 'vault') } } };
  assert.equal(nearby.find(cfg, home, { home }), null);
  cfg.workspaces.d = { paths: [], vault: join(home, 'Documents', 'vault') };
  fs.mkdirSync(cfg.workspaces.d.vault, { recursive: true });
  assert.equal(nearby.find(cfg, join(home, 'Documents'), { home }), null);
  delete cfg.workspaces.d;
  assert.equal(nearby.find(cfg, parse(t).root, { home }), null);
  assert.deepEqual(nearby.find(cfg, home, { home: join(t, 'someone') }), { ws: 'w', dir: home });
  cfg.workspaces.w.vault = join(home, 'gone');
  assert.equal(nearby.find(cfg, home, { home: join(t, 'someone') }), null);
});
