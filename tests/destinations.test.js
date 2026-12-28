'use strict';
// A card for several components: what is proven where, on which revision.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeVault, io, read, ymd } = require('./helpers');
const { main } = require('../scripts/brain');
const { run } = require('../scripts/hook');
const { join } = require('node:path');
const tasks = require('../scripts/lib/tasks');

const DEST = ['api@staging', 'client@windows', 'worker@production'];

function setup(lang) {
  const m = makeVault({ lang });
  const brain = async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b', ...args], { cwd: m.code, home: m.t, env: {}, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  const matrix = async (name = 'Import') => (await brain('task', 'destinations', name, '--json')).json().destinations;
  return { ...m, brain, matrix, file: () => tasks.findNote(m.vault, 'Import') };
}
const multi = async (lang) => {
  const m = setup(lang);
  assert.equal((await m.brain('task', 'add', 'Import', ...DEST.flatMap((d) => ['--destination', d]))).code, 0);
  return m;
};
const stage = (m, s, c, e, ...more) => m.brain('task', 'stage', 'Import', s, '--component', c, '--env', e, ...more);

test('destinations: each has its own proof; one that is live promotes no other, and closing says what is not', async () => {
  const m = await multi();
  assert.equal((await stage(m, 'built', 'client', 'windows', '--revision', 'B')).code, 0);
  assert.equal((await stage(m, 'live', 'api', 'staging')).code, 2);
  const r = await stage(m, 'live', 'api', 'staging', '--revision', 'A', '--proof', 'run 142 — green');
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /^Import: api@staging live \(revision A\)/);
  const rows = await m.matrix();
  assert.deepEqual(rows.map((d) => [d.component, d.env, d.stage, d.revision]), [['api', 'staging', 'live', 'A'], ['client', 'windows', 'built', 'B'], ['worker', 'production', null, null]]);
  assert.deepEqual([rows[0].proof, rows[0].date], ['run 142 — green', ymd(new Date())]);
  // the card as a whole has no stage
  assert.equal(tasks.readNote(m.file()).data.stage || '', '');
  assert.match((await m.brain('task', 'list')).text, /api@staging live · client@windows built · worker@production no proof/);
  const done = await m.brain('task', 'done', 'Import');
  assert.match(done.text, /not live: client@windows \(built\), worker@production \(no proof\)/);
  assert.deepEqual((await m.matrix()).map((d) => d.stage), ['live', 'built', null]);
});

test('destinations: a new revision keeps the proof of the one before, with what it was of', async () => {
  const m = await multi('it');
  await stage(m, 'tested', 'api', 'staging', '--revision', 'A', '--proof', 'run 142');
  await stage(m, 'built', 'api', 'staging', '--revision', 'B');
  const [api] = await m.matrix();
  assert.deepEqual([api.stage, api.revision], ['built', 'B']);
  assert.deepEqual([api.before.stage, api.before.revision, api.before.proof], ['tested', 'A', 'run 142']);
  assert.match(read(m.file()), /## Prove\n[\s\S]*api@staging — tested \(revisione A\) — run 142\n- .*api@staging — built \(revisione B\)/);
  assert.match((await m.brain('task', 'destinations', 'Import')).text, /api@staging: built \(revision B, .*\); tested was on revision A/);
});

test('destinations: asked for when needed, only declared ones, only for cards with several', async () => {
  const m = await multi();
  const none = await m.brain('task', 'stage', 'Import', 'built');
  assert.equal(none.code, 2);
  assert.match(none.err, /api@staging, client@windows, worker@production/);
  assert.equal((await stage(m, 'built', 'api', 'mars')).code, 2);
  // one environment only: it need not be said
  assert.equal((await m.brain('task', 'stage', 'Import', 'built', '--component', 'api')).code, 0);
  await m.brain('task', 'add', 'Plain');
  const plain = await m.brain('task', 'stage', 'Plain', 'built', '--component', 'api');
  assert.equal(plain.code, 2);
  assert.match(plain.err, /task destinations "Plain"/);
  assert.equal((await m.brain('task', 'add', 'One', '--destination', 'api@staging')).code, 2);
  assert.equal((await m.brain('task', 'add', 'Bad', '--destination', 'api', '--destination', 'b')).code, 2);
  // declared later: the stage of the whole card is no proof for each
  await m.brain('task', 'stage', 'Plain', 'tested', '--proof', 'x');
  assert.equal((await m.brain('task', 'destinations', 'Plain', 'api@staging', 'client@windows')).code, 0);
  assert.deepEqual((await m.matrix('Plain')).map((d) => d.stage), [null, null]);
  assert.match(read(tasks.findNote(m.vault, 'Plain')), /stage: tested — x/);
});

test('destinations: recap, context, resume and the session start show them all; a plain card is as before', async () => {
  const m = await multi();
  await m.brain('task', 'move', 'Import', 'in-progress');
  await stage(m, 'live', 'api', 'staging', '--proof', 'run 142');
  await m.brain('task', 'add', 'Plain', '--status', 'in-progress');
  await m.brain('task', 'stage', 'Plain', 'tested', '--proof', 'y');
  const recap = (await m.brain('recap')).text;
  assert.match(recap, /- task Import — in-progress\n {2}- api@staging: live .*\n {2}- client@windows: no proof.*\n {2}- worker@production: no proof/);
  assert.match(recap, /- task Plain — in-progress(\n[^ ]|$)/);
  assert.ok(!('destinations' in (await m.brain('recap', '--json')).json().open.find((i) => i.name === 'Plain')));
  assert.match((await m.brain('resume', 'Import')).text, /client@windows: no proof/);
  assert.match((await m.brain('context')).text, /Import \[in-progress · api@staging live · client@windows no proof/);
  const start = run('session-start', { session_id: 's1', cwd: m.code }, { cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home') }).stdout;
  assert.match(JSON.parse(start).hookSpecificOutput.additionalContext, /- Import \[api@staging live/);
  assert.ok(!('destinations' in (await m.brain('task', 'list', '--json')).json().find((i) => i.name === 'Plain')));
});
