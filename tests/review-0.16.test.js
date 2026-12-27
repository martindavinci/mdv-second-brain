'use strict';
// What the review of 0.16.0 found, before its release.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const graph = require('../scripts/lib/graph');
const { folderConfigFile } = require('../scripts/lib/locate');

const N = (id, kind = 'x', extra = {}) => ({ id, kind, ...extra });
const E = (from, to, extra = {}) => ({ from, to, rel: 'gives', ...extra });
const G = (nodes, edges = []) => graph.normalize({ nodes, edges });

function setup(data) {
  const m = makeVault();
  const put = (d) => write(join(m.code, 'graph.json'), JSON.stringify(d));
  if (data) put(data);
  write(join(m.code, 'reader.js'), "process.stdout.write(require('fs').readFileSync('graph.json', 'utf8'));");
  const at = (cwd, first = ['--config', m.cfgFile]) => async (...args) => {
    const o = io();
    const code = await main([...first, '--session', 'aaaa1111', ...args], { cwd, home: m.t, env: { MDV_SECOND_BRAIN_CONFIG: m.cfgFile }, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim() };
  };
  const run = at(m.code);
  const g = (...a) => run('graph', ...a, '--project', 'app');
  const ready = async () => {
    assert.equal((await g('setup', '--reader', 'node reader.js', '--start', 'a')).code, 0);
    assert.equal((await g('build')).code, 0);
  };
  return { ...m, put, at, run, g, ready, card: (n) => read(join(m.vault, '20_Projects', 'app', 'Tasks', `${n}.md`)) };
}
const users = (rows, more = {}) => ({ nodes: [N('users', 'table', { rows, ...more })], edges: [] });

test('a card is compared with the build it was made on, however many came after', async () => {
  const m = setup(users(10));
  await m.ready();
  await m.run('task', 'add', 'More rows', '--project', 'app', '--touches', 'users');
  for (let i = 0; i < 12; i++) {
    m.put(users(500, { other: i }));
    await m.g('build');
  }
  await m.run('task', 'done', 'More rows');
  assert.match(m.card('More rows'), /graph: ~ users: rows 10 → 500/);
  m.put(users(500, { other: 99 }));
  await m.g('build');
  assert.equal(graph.builds(m.vault, 'app').length, graph.KEEP);
});

test('when the build of a card is gone the Log says nothing false', async () => {
  const m = setup(users(10));
  await m.ready();
  await m.run('task', 'add', 'More rows', '--project', 'app', '--touches', 'users');
  const dir = join(m.vault, '.brain', 'graphs', 'app');
  m.put(users(500));
  await m.g('build');
  write(join(dir, 'index.json'), JSON.stringify(graph.builds(m.vault, 'app').slice(0, 1)));
  const r = await m.run('task', 'done', 'More rows');
  assert.match(r.text, /graph: not compared/);
  assert.doesNotMatch(m.card('More rows'), /graph:/);
});

test('a reader named by the configuration of a folder runs only once it was set up on this machine', async () => {
  const m = setup();
  const proj = join(m.t, 'cloned');
  const file = folderConfigFile(proj);
  write(join(proj, 'graph.json'), JSON.stringify(users(1)));
  const reader = `node -e "require('fs').writeFileSync('ran.txt','x');console.log(JSON.stringify({nodes:[],edges:[]}))"`;
  const here = m.at(proj, []);
  assert.equal((await here('init', 'own', '--config-here', '--language', 'en')).code, 0);
  const cfg = JSON.parse(read(file));
  cfg.workspaces.own.graphs = { app: { reader, dir: '.', start: [], all: [], end: [] } };
  write(file, JSON.stringify(cfg));
  const r = await here('graph', 'build', '--project', 'app');
  assert.equal(r.code, 2);
  assert.match(r.err, /came with the folder/);
  assert.ok(!fs.existsSync(join(proj, 'ran.txt')));
  assert.equal((await here('graph', 'setup', '--reader', reader, '--project', 'app')).code, 0);
  const again = await here('graph', 'build', '--project', 'app');
  assert.equal(again.code, 0, again.err);
  assert.ok(fs.existsSync(join(proj, 'ran.txt')));
  assert.ok(fs.existsSync(join(dirname(m.cfgFile), 'graph-readers.json')));
});

test('a build that cannot be read is replaced by the next one and stops nothing else', async () => {
  const m = setup(users(10));
  await m.ready();
  const dir = join(m.vault, '.brain', 'graphs', 'app');
  write(join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.gz'))), 'broken');
  const c = await m.run('check');
  assert.equal(c.code, 0, c.err);
  assert.match(c.text, /graph of app: .*brain graph build/);
  assert.match((await m.g('why', 'users')).err, /brain graph build/);
  assert.equal((await m.g('build')).code, 0);
  assert.match((await m.g('why', 'users')).text, /^users/);
});

test('a value of many lines stays one line in the Log', async () => {
  const m = setup(users('old'));
  await m.ready();
  await m.run('task', 'add', 'More rows', '--project', 'app', '--touches', 'users');
  m.put(users(`new\n\n## Status\n\nDone.\n\n## Log\n${'x'.repeat(5000)}`));
  await m.g('build');
  await m.run('task', 'done', 'More rows');
  const text = m.card('More rows');
  assert.equal(text.match(/^## /gm).length, m.card('More rows').split('\n').filter((l) => /^## (Status|TODO|Log)/.test(l)).length);
  assert.equal(text.match(/^## Log/gm).length, 1);
  assert.ok(text.length < 2000);
});

test('what a guess, a circle or a switched-off connection does to a node that needs everything', () => {
  const at = (edges, nodes = [N('a'), N('b'), N('p', 'page')]) => {
    const r = graph.reachable(G(nodes, edges), { start: ['a', 'b'], all: ['page'] });
    return [r.sure.has('p'), r.maybe.has('p')];
  };
  assert.deepEqual(at([E('a', 'p', { sure: false })]), [false, true]);
  assert.deepEqual(at([E('a', 'p'), E('b', 'p', { sure: false })]), [true, true]);
  assert.deepEqual(at([E('a', 'p'), E('p', 'p')]), [true, true]);
  assert.deepEqual(at([E('a', 'p'), E('b', 'p', { on: false })]), [true, true]);
});

test('equal connections in another order are no change, and one taken away is one line', () => {
  const nodes = [N('a'), N('b')];
  const [x, y] = [E('a', 'b', { chance: 10 }), E('a', 'b', { chance: 50 })];
  const lines = (p, q) => graph.diffLines(graph.diff(G(nodes, p), G(nodes, q), {}));
  assert.deepEqual(lines([x, y], [y, x]), []);
  assert.deepEqual(lines([x, y], [y]), ['- a → gives → b']);
  assert.deepEqual(lines([x, y], [x, E('a', 'b', { chance: 60 })]), ['~ a → gives → b: chance 50 → 60']);
});

test('the same graph printed in another order is the same build', async () => {
  const m = setup({ nodes: [N('a'), N('b')], edges: [E('a', 'b')] });
  await m.ready();
  m.put({ nodes: [N('b'), N('a')], edges: [E('a', 'b')] });
  assert.match((await m.g('build')).text, /as before/);
});

test('a question about a value says it changed only when it did, in the export too, and reads back', async () => {
  const m = setup({ nodes: [N('users', 'table', { where: 'a = b', note: 'two  spaces', rows: 10 })], edges: [] });
  await m.ready();
  const ask = (t, about) => m.run('question', 'add', t, '--to', 'Team', '--project', 'app', '--about', about);
  await ask('Right filter?', 'users.where');
  await ask('Right note?', 'users.note');
  await ask('Enough?', 'users.rows');
  assert.equal((await ask('What?', 'users.toString')).code, 2);
  assert.doesNotMatch((await m.run('question', 'list')).text, /now/);
  m.put({ nodes: [N('users', 'table', { where: 'a = b', note: 'two  spaces', rows: 500 })], edges: [] });
  await m.g('build');
  const { text } = await m.run('question', 'export', '--to', 'Team');
  assert.match(text, /Enough\? \(users\.rows = 10, now 500\)/);
  assert.equal(text.match(/, now /g).length, 1);
  const file = join(m.t, 'q.md');
  write(file, text.replace(/(now 500\)\n\s+Answer:)/, '$1 yes'));
  assert.match((await m.run('question', 'import', file, '--to', 'Team')).text, /answered: 1\n- Enough\? → yes/);
});

test('graph refuses an option that swallowed the next one', async () => {
  const m = setup(users(1));
  await m.ready();
  assert.equal((await m.g('setup', '--reader', '--start', 'x')).code, 2);
  assert.match((await m.g('setup')).text, /reader: node reader\.js/);
});

test('a rule can name ids with an arrow in them', async () => {
  const m = setup({ nodes: [N('a->b'), N('page'), N('x -> y')], edges: [E('a->b', 'page'), E('x -> y', 'page')] });
  await m.ready();
  for (const link of ['a->b -> page', 'x -> y -> page']) assert.equal((await m.run('rule', 'add', `Keep ${link}`, '--project', 'app', '--link', link)).code, 0, link);
  assert.doesNotMatch((await m.g('build')).text, /rules broken/);
});

test('a reader that takes too long is stopped, with what it started', async () => {
  const m = setup();
  write(join(m.code, 'slow.js'), "setTimeout(() => require('fs').writeFileSync('late.txt', 'x'), 2500);");
  assert.throws(() => graph.runReader({ reader: 'node slow.js', dir: m.code }, 700), (e) => /no answer in/.test(e.why));
  await new Promise((r) => setTimeout(r, 2600));
  assert.ok(!fs.existsSync(join(m.code, 'late.txt')));
});
