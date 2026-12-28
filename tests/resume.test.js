'use strict';
// Going back to work: one card with what is tied to it, a hand-off taken by one session only, what a change reaches.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, read, write, io, ymd, daysAgo } = require('./helpers');
const { main } = require('../scripts/brain');
const graph = require('../scripts/lib/graph');
const papers = require('../scripts/lib/papers');
const state = require('../scripts/lib/state');
const taken = require('../scripts/lib/taken');
const tasks = require('../scripts/lib/tasks');

const A = '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b';
const B = '019b6a10-9e77-7c42-8b20-5a1d3c4e6f22';

function setup(opts) {
  const m = makeVault(opts);
  const as = (sid) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: m.code, home: m.t, env: {}, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  const card = (name) => tasks.readNote(tasks.findNote(m.vault, name)).data;
  return { ...m, as, a: as(A), b: as(B), card };
}

function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[f] = `${fs.statSync(f).mtimeMs} ${fs.readFileSync(f, 'latin1')}`;
    }
  };
  walk(dir);
  return out;
}

// --- resume ---

async function twoCards() {
  const m = setup();
  for (const n of ['Orders migration', 'Orders migration rollback']) await m.a('task', 'add', n, '--project', 'shop');
  await m.a('note', 'status', 'Orders migration', 'Half of the rows are over.');
  await m.a('note', 'append', 'Orders migration', '--section', 'TODO', '--text', '- [x] copy the table\n- [ ] import with double records\n- [ ] drop the old one');
  await m.a('note', 'status', 'Orders migration rollback', 'Waiting for the walrus.');
  await m.a('note', 'append', 'Orders migration rollback', '--section', 'TODO', '--text', '- [ ] feed the walrus');
  await m.a('task', 'stage', 'Orders migration', 'tested', '--proof', 'run 142 is green');
  await m.a('task', 'stage', 'Orders migration rollback', 'tested', '--proof', 'walrus run');
  await m.b('task', 'take', 'Orders migration');
  await m.a('hand-off', 'add', 'Check the import', '--text', 'for [[Orders migration]]: rows twice', '--project', 'shop');
  await m.a('hand-off', 'add', 'Walrus food', '--text', 'for [[Orders migration rollback]]', '--project', 'shop');
  await m.a('checkpoint', '--status', 'walrus week', '--log', 'half done [[Orders migration]]', '--log', 'walrus fed [[Orders migration rollback]]');
  return m;
}

test('resume: the card with what is tied to it, nothing of a card with a like name, and it is not taken', async () => {
  const m = await twoCards();
  const before = snapshot(m.vault);
  const r = await m.a('resume', 'Orders migration', '--project', 'shop', '--json');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(m.vault), before);
  const v = r.json();
  assert.deepEqual([v.name, v.project, v.status, v.stage], ['Orders migration', 'shop', 'in-progress', 'tested']);
  assert.equal(v.state, 'Half of the rows are over.');
  assert.equal(v.todo.text, 'import with double records');
  assert.match(v.proof.text, /tested — run 142 is green/);
  assert.deepEqual([v.holder.session, v.holder.live, v.holder.mine], [require('../scripts/lib/daily').shortId(B), true, false]);
  assert.deepEqual(v.handoffs.map((h) => [h.name, h.status]), [['Check the import', 'open']]);
  assert.deepEqual(v.checkpoint.lines.length, 1);
  assert.match(v.checkpoint.lines[0], /half done/);
  assert.ok(!/walrus|rollback/i.test(r.text));
  const { text } = await m.a('resume', 'Orders migration', '--project', 'shop');
  assert.match(text, /^Orders migration · shop · in-progress · tested\n/);
  assert.match(text, /held by: session \S+.*read only/);
  assert.equal(taken.holder(m.vault, 'Orders migration').session, B);
});

test('resume: what is missing is said; the budget is kept with the references in it', async () => {
  const m = setup();
  await m.a('task', 'add', 'Alone', '--project', 'shop');
  const v = (await m.a('resume', 'Alone', '--json')).json();
  assert.deepEqual(v.missing.sort(), ['checkpoint', 'handoff', 'holder', 'proof', 'todo']);
  const { text } = await m.a('resume', 'Alone');
  assert.match(text, /hand-off: none linked/);
  assert.match(text, /checkpoint: none that links \[\[Alone\]\]/);
  await m.a('note', 'append', 'Alone', '--section', 'TODO', '--text', `- [ ] ${'long words '.repeat(200)}`);
  const f = tasks.findNote(m.vault, 'Alone');
  fs.writeFileSync(f, read(f).replace(/(## Status\n)[^\n]*/, `$1${'state words '.repeat(300)}`));
  for (const max of ['600', '1800']) {
    const cut = (await m.a('resume', 'Alone', '--max-chars', max)).text;
    assert.ok(cut.length <= Number(max), `${cut.length} of ${max}`);
    assert.match(cut, /20_Projects\/shop\/Tasks\/Alone\.md/);
    assert.match(cut, /first open: long words/);
  }
  assert.equal((await m.a('resume', 'Alone', '--project', 'blog')).code, 2);
  assert.equal((await m.a('resume', 'Alon')).code, 2);
  assert.equal((await m.a('resume', 'Alone', '--max-chars', 'x')).code, 2);
});

// --- hand-off accept ---

test('hand-off accept: one session gets it with its card; the other sees who, and changes nothing', async () => {
  const m = setup();
  await m.a('task', 'add', 'Orders', '--project', 'shop');
  await m.a('hand-off', 'add', 'Check the import', '--text', 'rows twice', '--project', 'shop');
  const third = m.as('7d2c1b3a-6e5f-4a1b-8c9d-1a2b3c4d5e6f');
  const r = await m.b('hand-off', 'accept', 'Check the import', '--task', 'Orders', '--json');
  assert.equal(r.code, 0, r.err);
  assert.equal(m.card('Orders').status, 'in-progress');
  assert.equal(taken.holder(m.vault, 'Orders').session, B);
  const note = m.card('Check the import');
  const short = require('../scripts/lib/daily').shortId(B);
  assert.deepEqual([note.status, note.accepted_by, note.accepted_at, note.accepted_task], ['accepted', short, ymd(new Date()), '[[Orders]]']);
  const files = ['Orders', 'Check the import'].map((n) => tasks.findNote(m.vault, n));
  const before = files.map(read);
  const late = await third('hand-off', 'accept', 'Check the import', '--task', 'Orders');
  assert.equal(late.code, 9);
  assert.match(late.err, new RegExp(short));
  assert.equal((await third('hand-off', 'done', 'Check the import', '--answer', 'mine')).code, 9);
  assert.deepEqual(files.map(read), before);
  // no longer waiting for anyone at their start, still listed with who has it
  assert.equal(papers.waitingLine(m.ctx, '7d2c1b3a-6e5f-4a1b-8c9d-1a2b3c4d5e6f', 'shop'), null);
  assert.match((await third('hand-off', 'list')).text, new RegExp(`accepted by session ${short}`));
  assert.equal((await m.a('resume', 'Orders', '--json')).json().handoffs[0].status, 'accepted');
  assert.equal((await m.b('hand-off', 'done', 'Check the import', '--answer', 'fixed')).code, 0);
  assert.equal(m.card('Check the import').status, 'done');
});

test('hand-off accept: a card another session holds, or a closed one, leaves the hand-off open', async () => {
  const m = setup();
  await m.a('task', 'add', 'Orders');
  await m.a('task', 'take', 'Orders');
  await m.a('task', 'add', 'Closed');
  await m.a('task', 'done', 'Closed');
  await m.a('hand-off', 'add', 'Check', '--text', 'x');
  const f = tasks.findNote(m.vault, 'Check');
  const before = read(f);
  assert.equal((await m.b('hand-off', 'accept', 'Check', '--task', 'Orders')).code, 9);
  assert.equal((await m.b('hand-off', 'accept', 'Check', '--task', 'Closed')).code, 2);
  assert.equal((await m.b('hand-off', 'accept', 'Check', '--task', 'Nowhere')).code, 2);
  assert.equal(read(f), before);
  assert.equal(taken.holder(m.vault, 'Orders').session, A);
  assert.equal((await m.as(null)('hand-off', 'accept', 'Check')).code, 2);
});

test('hand-off accept: when the card cannot be written, the hand-off is as before', async () => {
  const m = setup();
  await m.a('task', 'add', 'Orders');
  await m.a('hand-off', 'add', 'Check', '--text', 'x');
  // another agent has claimed the card's note
  await m.a('note', 'claim', 'Orders', '--agent', 'other');
  const f = tasks.findNote(m.vault, 'Check');
  const before = read(f);
  assert.equal((await m.b('hand-off', 'accept', 'Check', '--task', 'Orders')).code, 9);
  assert.equal(read(f), before);
  assert.equal(m.card('Orders').status, 'todo');
});

test('hand-off release gives it back and keeps what happened; a silent holder does not keep it', async () => {
  const m = setup();
  await m.a('task', 'add', 'Orders');
  await m.a('hand-off', 'add', 'Check', '--text', 'x');
  await m.b('hand-off', 'accept', 'Check', '--task', 'Orders');
  assert.equal((await m.a('hand-off', 'release', 'Check')).code, 9);
  const r = await m.b('hand-off', 'release', 'Check');
  assert.equal(r.code, 0, r.err);
  const note = m.card('Check');
  assert.deepEqual([note.status, note.accepted_by || ''], ['open', '']);
  assert.match(read(tasks.findNote(m.vault, 'Check')), /accepted by session .*\[\[Orders\]\][\s\S]*given back by session/);
  assert.equal(taken.holder(m.vault, 'Orders'), null);
  assert.ok(papers.waitingLine(m.ctx, B, null).includes('"Check"'));
  await m.b('hand-off', 'accept', 'Check');
  // a day without a sign of life
  const old = daysAgo(2);
  const dir = state.stateDirOf(m.vault);
  for (const n of fs.readdirSync(dir).filter((x) => x.startsWith(B))) fs.utimesSync(join(dir, n), old, old);
  assert.ok(papers.waitingLine(m.ctx, '7d2c1b3a-6e5f-4a1b-8c9d-1a2b3c4d5e6f', null).includes('"Check"'));
  assert.equal((await m.a('hand-off', 'accept', 'Check')).code, 0);
});

test('a hand-off written before, with no holder, is answered as before', async () => {
  const m = setup();
  write(join(m.vault, '10_Notes', 'Hand-offs', 'Old.md'), '---\ntype: handoff\nstatus: open\nsession: 11112222\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# Old\n\nx\n');
  assert.match((await m.a('hand-off', 'list')).text, /^- Old — 2026-12-01, session 11112222$/);
  assert.equal((await m.a('hand-off', 'done', 'Old', '--answer', 'ok')).code, 0);
  assert.equal((await m.a('hand-off', 'accept', 'Old')).code, 2);
});

// --- graph impact ---

const node = (id, kind = 'table') => ({ id, kind, file: `src/${id}.js`, line: 3 });
async function withGraph(m, g) {
  write(join(m.code, 'reader.js'), `console.log(${JSON.stringify(JSON.stringify(g))});`);
  await m.a('graph', 'setup', '--project', 'shop', '--reader', 'node reader.js', '--start', 'users');
  const r = await m.a('graph', 'build', '--project', 'shop');
  assert.equal(r.code, 0, r.err);
}
const G = {
  nodes: ['users', 'orders', 'mail', 'report', 'audit', 'off', 'far', 'farther', 'farthest', 'guess'].map((n) => node(n)),
  edges: [
    { from: 'users', to: 'orders', rel: 'feeds', file: 'src/orders.js', line: 9 },
    // a cycle
    { from: 'orders', to: 'users', rel: 'counts' },
    // the guess is shorter than the certain way
    { from: 'users', to: 'report', rel: 'maybe', sure: false },
    { from: 'orders', to: 'mail', rel: 'sends' },
    { from: 'mail', to: 'report', rel: 'fills' },
    { from: 'users', to: 'off', rel: 'was', on: false },
    { from: 'report', to: 'guess', rel: 'may', sure: false },
    { from: 'orders', to: 'far', rel: 'a' },
    { from: 'far', to: 'farther', rel: 'b' },
    { from: 'farther', to: 'farthest', rel: 'c' },
    // upstream: not reached
    { from: 'audit', to: 'users', rel: 'writes' },
  ],
};

test('graph impact: downstream only, each node once, the certain way wins over a shorter guess', async () => {
  const m = setup();
  await withGraph(m, G);
  await m.a('rule', 'add', 'Reports come from mail', '--link', 'mail -> report', '--project', 'shop');
  await m.a('task', 'add', 'New mails', '--project', 'shop', '--touches', 'mail');
  await m.a('task', 'add', 'Old mails', '--project', 'shop', '--touches', 'mail');
  await m.a('task', 'done', 'Old mails');
  await m.a('question', 'add', 'Which mail?', '--to', 'ops', '--about', 'mail.line', '--project', 'shop');
  fs.rmSync(join(m.code, 'reader.js'));
  const before = snapshot(m.vault);
  const r = await m.a('graph', 'impact', 'users', '--project', 'shop', '--depth', '3', '--json');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(m.vault), before);
  const v = r.json();
  assert.deepEqual(v.sure.map((n) => n.id).sort(), ['far', 'farther', 'mail', 'orders', 'report']);
  assert.deepEqual(v.guessed.map((n) => n.id), ['guess']);
  const report = v.sure.find((n) => n.id === 'report');
  assert.deepEqual(report.path.map((e) => e.to), ['orders', 'mail', 'report']);
  assert.equal(report.rules.length, 1);
  const mail = v.sure.find((n) => n.id === 'mail');
  assert.deepEqual([mail.cards, mail.questions.length, mail.place], [['New mails'], 1, 'src/mail.js:3']);
  assert.equal(v.beyond, 1);
  assert.ok(v.build.at);
  const four = (await m.a('graph', 'impact', 'users', '--project', 'shop', '--depth', '4')).text;
  assert.match(four, /by a guess[\s\S]*guess/);
  assert.match(four, /to check/);
  assert.ok(!/broken|breaks|fault/i.test(four));
  assert.equal((await m.a('graph', 'impact', 'users', '--project', 'shop', '--depth', '0')).code, 2);
});

test('graph impact: a certain way longer than the depth still wins over a guess within it', () => {
  const g = { nodes: ['a', 'b', 'c', 'd'].map((n) => node(n)), edges: [{ from: 'a', to: 'd', rel: 'x', sure: false }, { from: 'a', to: 'b', rel: 'x' }, { from: 'b', to: 'c', rel: 'x' }, { from: 'c', to: 'd', rel: 'x' }] };
  const r = graph.impact(g, 'a', 1);
  assert.deepEqual(r.sure.map((n) => [n.id, n.path.length]), [['b', 1], ['d', 3]]);
});
