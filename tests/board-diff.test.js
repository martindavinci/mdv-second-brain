'use strict';
// brain board diff: what the readers of a published board would see change.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, read, io } = require('./helpers');
const { main } = require('../scripts/brain');

const SID = '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b';
const STORE = ['.brain', 'public-board.json'];

async function setup() {
  const m = makeVault();
  const brain = async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', SID, ...args], { cwd: m.code, home: m.t, env: {}, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  await brain('board', 'setup');
  for (const n of ['Search', 'Payments', 'Login']) await brain('task', 'add', n, '--project', 'shop');
  const publish = async (target, slug) => {
    await brain('board', 'html', '--project', 'shop');
    assert.equal((await brain('board', 'published', '--project', 'shop', '--target', target, '--slug', slug, ...(target === 'artifact' ? ['--version', '1'] : []))).code, 0);
  };
  const diff = async (...args) => (await brain('board', 'diff', '--project', 'shop', '--json', ...args)).json();
  return { ...m, brain, publish, diff };
}

test('board diff: new, moved and changed cards; a hidden one is only a number; nothing is written', async () => {
  const m = await setup();
  await m.publish('site', 'home');
  await m.brain('task', 'move', 'Search', 'in-progress');
  await m.brain('task', 'add', 'Coupons', '--project', 'shop');
  fs.writeFileSync(m.board, read(m.board).replace(/(\[\[Payments[^\n]*)/, '$1 #internal').replace('|Login]]', '|Sign in]]'));
  const store = read(join(m.vault, ...STORE));
  const list = fs.readdirSync(join(m.vault, '.brain')).sort();
  const r = await m.brain('board', 'diff', '--project', 'shop', '--target', 'site', '--json');
  assert.equal(r.code, 0, r.err);
  const d = r.json();
  assert.deepEqual(d.added.map((c) => c.card), ['Coupons']);
  assert.deepEqual(d.moved.map((c) => [c.card, c.from, c.to]), [['Search', 'ToDo', 'In Progress']]);
  assert.deepEqual(d.changed.map((c) => c.card), ['Sign in']);
  assert.equal(d.removed, 1);
  assert.ok(!r.text.includes('Payments'));
  const { text } = await m.brain('board', 'diff', '--project', 'shop', '--target', 'site');
  assert.ok(!text.includes('Payments'));
  assert.match(text, /no longer there: 1/);
  assert.equal(read(join(m.vault, ...STORE)), store);
  assert.deepEqual(fs.readdirSync(join(m.vault, '.brain')).sort(), list);
});

test('board diff: each place is compared with its own version', async () => {
  const m = await setup();
  await m.publish('site', 'home');
  await m.brain('task', 'add', 'Coupons', '--project', 'shop');
  await m.publish('artifact', 'abc');
  assert.deepEqual((await m.diff('--target', 'site')).added.map((c) => c.card), ['Coupons']);
  assert.deepEqual((await m.diff('--target', 'artifact')).added, []);
  assert.match((await m.brain('board', 'diff', '--project', 'shop', '--target', 'artifact')).text, /nothing changed/);
  const which = await m.brain('board', 'diff', '--project', 'shop');
  assert.equal(which.code, 2);
  assert.match(which.err, /site, artifact|artifact, site/);
});

test('board diff: a page published before moves were kept says so; one never published has only new cards', async () => {
  const m = await setup();
  const never = await m.diff();
  assert.deepEqual([never.published, never.added.length], [null, 3]);
  await m.publish('site', 'home');
  const file = join(m.vault, ...STORE);
  const s = JSON.parse(read(file));
  for (const x of Object.values(s.scopes)) for (const p of [x.made, ...Object.values(x.published)]) delete p.refs;
  fs.writeFileSync(file, JSON.stringify(s));
  await m.brain('task', 'move', 'Search', 'in-progress');
  const d = await m.diff('--target', 'site');
  assert.deepEqual([d.added.map((c) => c.card), d.moved, d.removed, d.certain], [['Search'], [], 1, false]);
  assert.match((await m.brain('board', 'diff', '--project', 'shop', '--target', 'site')).text, /counts as one new and one gone/);
});
