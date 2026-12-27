'use strict';
// 0.16.0: the dependency graph of a project, read by the project's own reader.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const graph = require('../scripts/lib/graph');

const N = (id, kind, extra = {}) => ({ id, kind, ...extra });
const E = (from, to, rel, extra = {}) => ({ from, to, rel, ...extra });
// a page needs a login and a table; the table is made by a migration
const BASE = {
  nodes: [N('m1', 'migration', { name: 'Create users', file: 'db/1.sql', line: 3 }), N('users', 'table', { file: 'db/1.sql', line: 3, rows: 10 }), N('login', 'service'), N('page', 'page', { name: 'Profile page', needs: 'all' }), N('old', 'table'), N('report', 'page')],
  edges: [E('m1', 'users', 'creates'), E('users', 'page', 'read by', { file: 'web/page.js', line: 12 }), E('login', 'page', 'needed by'), E('old', 'report', 'read by')],
};

function setup(data = BASE) {
  const m = makeVault();
  const put = (d) => write(join(m.code, 'graph.json'), JSON.stringify(d));
  put(data);
  write(join(m.code, 'reader.js'), "process.stdout.write(require('fs').readFileSync('graph.json', 'utf8'));");
  const run = async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', 'aaaa1111', ...args], { cwd: m.code, home: m.t, env: { MDV_SECOND_BRAIN_CONFIG: m.cfgFile }, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim() };
  };
  const ready = async (...more) => {
    const r = await run('graph', 'setup', '--project', 'app', '--reader', 'node reader.js', '--start', 'migration', '--start', 'login', '--end', 'page', ...more);
    assert.equal(r.code, 0, r.err);
    const b = await run('graph', 'build', '--project', 'app');
    assert.equal(b.code, 0, b.err);
    return b;
  };
  return { ...m, put, run, ready };
}
const g = (sub, ...a) => ['graph', sub, ...a, '--project', 'app'];

test('build runs the reader in the folder of the project and says what it read', async () => {
  const m = setup();
  const b = await m.ready();
  assert.match(b.text, /app: 6 nodes, 4 connections/);
  assert.match(b.text, /page 2 · table 2 · migration 1 · service 1/);
  assert.ok(!fs.existsSync(join(m.vault, '20_Projects', 'app')), 'nothing in the notes');
});

test('without a reader, before a build, and with a broken reader the message says what to do', async () => {
  const m = setup();
  let r = await m.run(...g('build'));
  assert.equal(r.code, 2);
  assert.match(r.err, /no graph reader for app: brain graph setup/);
  await m.run('graph', 'setup', '--project', 'app', '--reader', 'node reader.js');
  r = await m.run(...g('holes'));
  assert.match(r.err, /no graph built for app: brain graph build/);
  write(join(m.code, 'graph.json'), 'oops');
  r = await m.run(...g('build'));
  assert.equal(r.code, 2);
  assert.match(r.err, /did not print a graph: .*nodes/);
  write(join(m.code, 'reader.js'), "console.error('no table file'); process.exit(4);");
  r = await m.run(...g('build'));
  assert.equal(r.code, 2);
  assert.match(r.err, /exit 4.*no table file/s);
});

test('a bad node or connection is named, a connection to a node that is not there is reported', async () => {
  assert.throws(() => graph.normalize({ nodes: [{ kind: 'x' }], edges: [] }), /node 1 has no id/);
  assert.throws(() => graph.normalize({ nodes: [N('a', 'x'), N('a', 'x')], edges: [] }), /two nodes with id "a"/);
  assert.throws(() => graph.normalize({ nodes: [N('a', 'x')], edges: [{ from: 'a' }] }), /connection 1/);
  const m = setup({ nodes: [N('a', 'x')], edges: [E('ghost', 'a', 'gives')] });
  assert.match((await m.ready()).text, /named but not defined: 1 — ghost/);
});

test('why: who gives it, who asks for it, with file and line', async () => {
  const m = setup();
  await m.ready();
  const r = await m.run(...g('why', 'users'));
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /^users \[table\] — db\/1\.sql:3 — reachable\n {2}rows: 10$/m);
  assert.match(r.text, /^from: 1\n- Create users \[migration\] creates$/m);
  assert.match(r.text, /^to: 1\n- Profile page \[page\] read by — web\/page\.js:12$/m);
  assert.match((await m.run(...g('why', 'profile'))).text, /^Profile page/);
  const none = await m.run(...g('why', 'usrs'));
  assert.equal(none.code, 2);
  assert.match(none.err, /no node "usrs".*users/);
});

test('path: the shortest way, or that there is none', async () => {
  const m = setup();
  await m.ready();
  assert.equal((await m.run(...g('path', 'm1', 'page'))).text, 'Create users → creates → users → read by → Profile page');
  assert.match((await m.run(...g('path', 'm1', 'report'))).text, /no way from Create users to report/);
});

test('holes: asked for but unreachable, reachable but of no use', async () => {
  const m = setup({ ...BASE, nodes: [...BASE.nodes, N('m2', 'migration')] });
  await m.ready();
  const { text } = await m.run(...g('holes'));
  assert.match(text, /^asked for, never reachable: 1\n- old \[table\] — asked for by report$/m);
  assert.match(text, /^reachable, of no use: 1\n- m2 \[migration\]$/m);
});

test('a node that needs everything waits for its last input; one switched off gives nothing', () => {
  const s = { start: ['a'], end: [] };
  const nodes = [N('a', 'x'), N('b', 'x'), N('all', 'y', { needs: 'all' }), N('any', 'y')];
  const edges = [E('a', 'all', 'r'), E('b', 'all', 'r'), E('a', 'any', 'r'), E('b', 'any', 'r')];
  const reach = (over) => [...graph.reachable(graph.normalize({ nodes, edges: over || edges }), s).sure].sort();
  assert.deepEqual(reach(), ['a', 'any']);
  assert.deepEqual(reach([...edges, E('a', 'b', 'r')]), ['a', 'all', 'any', 'b']);
  assert.deepEqual(reach([...edges, E('a', 'b', 'r', { on: false })]), ['a', 'any']);
});

test('a cycle reaches nothing by itself, and a guessed connection makes a doubt, not a hole', () => {
  const s = { start: ['a'], end: [] };
  const h = graph.holes(graph.normalize({ nodes: ['a', 'b', 'c', 'd', 'e'].map((x) => N(x, 'x')), edges: [E('b', 'c', 'r'), E('c', 'b', 'r'), E('a', 'd', 'r', { sure: false }), E('d', 'e', 'r')] }), s);
  assert.deepEqual(h.unreachable.map((x) => x.id), ['b', 'c']);
  assert.deepEqual(h.doubtful.map((x) => x.id), ['d']);
});

test('diff: new, gone and changed connections, changed values, nodes no longer reachable', async () => {
  const m = setup();
  await m.ready();
  assert.match((await m.run(...g('diff'))).err, /nothing to compare with/);
  m.put({ nodes: BASE.nodes.map((n) => (n.id === 'users' ? { ...n, rows: 20, line: 9 } : n)), edges: [E('m1', 'users', 'creates', { on: false }), ...BASE.edges.slice(1, 3), E('users', 'report', 'read by')] });
  await m.run(...g('build'));
  const { text } = await m.run(...g('diff'));
  assert.match(text, /^\+ users → read by → report$/m);
  assert.match(text, /^- old → read by → report$/m);
  assert.match(text, /^~ Create users → creates → users: on true → false$/m);
  assert.match(text, /^~ users: rows 10 → 20$/m);
  assert.match(text, /^no longer reachable: users, Profile page$/m);
  assert.doesNotMatch(text, /line/);
});

test('near: the neighbourhood as Mermaid, with labels that cannot break it', async () => {
  const m = setup({ nodes: [N('a"]', 'x'), N('b', 'x'), N('c', 'x'), N('d', 'x')], edges: [E('a"]', 'b', 'gives|x'), E('b', 'c', 'gives'), E('c', 'd', 'gives')] });
  await m.ready();
  const one = (await m.run(...g('near', 'b', '--depth', '1'))).text;
  assert.match(one, /^```mermaid\nflowchart LR\n/);
  assert.match(one, /n\d\["a#quot;#93;"\]/);
  assert.match(one, /-->\|"gives#124;x"\|/);
  assert.doesNotMatch(one, /\["d"\]/);
  assert.match((await m.run(...g('near', 'b', '--depth', '2'))).text, /\["d"\]/);
});

test('a card that touches nodes gets their changes in its Log when it is done', async () => {
  const m = setup();
  await m.ready();
  await m.run('task', 'add', 'More rows', '--project', 'app', '--touches', 'users');
  const file = join(m.vault, '20_Projects', 'app', 'Tasks', 'More rows.md');
  assert.match(read(file), /^touches: \[?"?users/m);
  m.put({ ...BASE, nodes: BASE.nodes.map((n) => (n.id === 'users' ? { ...n, rows: 20 } : n.id === 'old' ? { ...n, rows: 1 } : n)) });
  await m.run(...g('build'));
  const r = await m.run('task', 'done', 'More rows');
  assert.equal(r.code, 0, r.err);
  assert.match(read(file), /- \d{4}-\d\d-\d\d — graph: ~ users: rows 10 → 20\n/);
  assert.doesNotMatch(read(file), /old/);
  assert.equal((await m.run('task', 'add', 'Bad', '--project', 'app', '--touches', 'nope')).code, 2);
});

test('a rule tied to a connection fails check and build once the connection is gone', async () => {
  const m = setup();
  await m.ready();
  assert.equal((await m.run('rule', 'add', 'The page reads users', '--project', 'app', '--link', 'users -> page')).code, 0);
  assert.doesNotMatch((await m.run('check', 'app')).text, /✗/);
  m.put({ ...BASE, edges: BASE.edges.slice(2) });
  assert.match((await m.run(...g('build'))).text, /rules broken: 1 — The page reads users \(no connection users -> page\)/);
  const c = await m.run('check', 'app', '--json');
  assert.equal(JSON.parse(c.text).failed, 1);
  assert.equal((await m.run('rule', 'add', 'Bad', '--project', 'app', '--link', 'users')).code, 2);
});

test('a question about a value keeps it, and says when it changed', async () => {
  const m = setup();
  await m.ready();
  await m.run('question', 'add', 'Is this enough?', '--to', 'Team', '--project', 'app', '--about', 'users.rows');
  assert.match((await m.run('question', 'export', '--to', 'Team')).text, /1\. Is this enough\? \(users\.rows = 10\)/);
  m.put({ ...BASE, nodes: BASE.nodes.map((n) => (n.id === 'users' ? { ...n, rows: 20 } : n)) });
  await m.run(...g('build'));
  assert.match((await m.run('question', 'list')).text, /users\.rows = 10, now 20/);
  assert.match((await m.run('question', 'done', '1', '--to', 'Team', '--answer', 'make it 20')).text, /users\.rows was 10, now 20/);
});

test('page: one file, no address outside it, and data that cannot close its script', async () => {
  const m = setup({ nodes: [N('</script><b>', 'x'), N('b', 'x')], edges: [E('</script><b>', 'b', 'gives')] });
  await m.ready();
  const r = await m.run(...g('page', '--out', 'graph.html'));
  assert.equal(r.code, 0, r.err);
  const html = read(join(m.code, 'graph.html'));
  assert.equal(html.match(/<\/script>/g).length, 2);
  assert.doesNotMatch(html, /(src|href)="https?:/);
});

test('setup alone shows the settings, --remove forgets them', async () => {
  const m = setup();
  await m.ready('--all-of', 'page');
  const { text } = await m.run(...g('setup'));
  assert.match(text, /reader: node reader\.js/);
  assert.match(text, /start: migration, login/);
  assert.match(text, /needs everything: page/);
  assert.equal((await m.run(...g('setup', '--remove'))).code, 0);
  assert.equal((await m.run(...g('build'))).code, 2);
});

test('the session of a project with a graph is told about it, and only that one', async () => {
  const hook = require('../scripts/hook');
  const m = setup();
  write(join(m.code, 'app', 'x.js'), '');
  await m.run('project', 'add', 'app');
  const context = () => JSON.parse(hook.run('session-start', { session_id: 's1', cwd: join(m.code, 'app') }, { cli: '/x/brain.js', cfgFile: m.cfgFile, home: m.t }).stdout).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(context(), /dependency graph/);
  await m.ready();
  assert.match(context(), /^dependency graph \(read \d{4}-\d\d-\d\d\): `graph why "<node>"` before you change something, `graph build` then `graph diff` after$/m);
});
