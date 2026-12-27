'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { makeVault, io, read, ymd } = require('./helpers');
const { main } = require('../scripts/brain');
const { run } = require('../scripts/hook');

function setup(lang) {
  const m = makeVault({ lang });
  const brain = async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, ...args], { cwd: m.code, ...o });
    return { code, out: o.text(), err: o.errText() };
  };
  return { ...m, brain, note: join(m.vault, '10_Notes', 'Tasks', 'Shop.md') };
}

test('stage: written and built need no proof, tested and live do; the Log keeps each', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Shop');
  assert.equal((await m.brain('task', 'stage', 'Shop', 'built')).out, 'Shop: built\n');
  const no = await m.brain('task', 'stage', 'Shop', 'tested');
  assert.equal(no.code, 2);
  assert.match(no.err, /tested needs --proof/);
  assert.match(read(m.note), /^stage: built$/m);
  assert.equal((await m.brain('task', 'stage', 'Shop', 'tested', '--proof', 'placed an order\nin the test shop')).code, 0);
  assert.match(read(m.note), /^stage: tested$/m);
  assert.ok(read(m.note).includes(`- ${ymd(new Date())} — stage: built\n- ${ymd(new Date())} — stage: tested — placed an order in the test shop`));
  assert.match((await m.brain('task', 'list')).out, /- Shop \[todo · tested\]/);
  assert.match((await m.brain('task', 'show', 'Shop')).out, /^Shop · task · todo · tested · /);
  const bad = await m.brain('task', 'stage', 'Shop', 'shipped');
  assert.equal(bad.code, 2);
  assert.match(bad.err, /written \| built \| tested \| live/);
});

test('done says when the stage is below tested; a card without a stage is as before', async () => {
  const m = setup('it');
  await m.brain('task', 'add', 'Shop');
  await m.brain('issue', 'add', 'Crash');
  await m.brain('task', 'stage', 'Shop', 'written');
  assert.match(read(m.note), /— stadio: written/);
  assert.match((await m.brain('task', 'done', 'Shop')).out, /^Shop → completed \(stage written: nothing says it was tried; brain task stage "Shop" tested --proof/);
  assert.equal((await m.brain('issue', 'done', 'Crash')).out, 'Crash → completed\n');
});

test('the session context shows the stage of what is in progress', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Shop', '--status', 'in-progress');
  await m.brain('task', 'stage', 'Shop', 'built');
  const out = run('session-start', { session_id: 's1', cwd: m.code }, { cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home') }).stdout;
  assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /- Shop \[built\] — Started on \d{4}-\d{2}-\d{2}\./);
});
