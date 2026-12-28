'use strict';
// The commands that only look must not say more than they know, nor less.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, read, write, io, ymd, daysAgo } = require('./helpers');
const { main } = require('../scripts/brain');
const { loadConfig, saveConfig } = require('../scripts/lib/config');
const git = require('../scripts/lib/git');
const tasks = require('../scripts/lib/tasks');

const A = '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b';
const B = '7d2c1b3a-6e5f-4a1b-8c9d-1a2b3c4d5e6f';

function setup(opts) {
  const m = makeVault(opts);
  const as = (sid, now) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', sid, ...args], { cwd: m.code, home: m.t, ...(now ? { now } : {}), env: {}, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  return { ...m, as, brain: as(A) };
}

async function published(m) {
  await m.brain('board', 'setup');
  await m.brain('task', 'add', 'Merger', '--project', 'shop');
  await m.brain('task', 'add', 'Search', '--project', 'shop');
  await m.brain('board', 'html', '--all');
  assert.equal((await m.brain('board', 'published', '--all', '--target', 'site', '--slug', 'home')).code, 0);
}
const goPrivate = (m, name) => {
  const f = tasks.findNote(m.vault, name);
  fs.renameSync(f, f.replace(/\.md$/, '.local.md'));
};

test('visibility: a published card whose note went private by its name, still on the board or not', async () => {
  const m = setup();
  await published(m);
  goPrivate(m, 'Merger');
  fs.writeFileSync(m.board, read(m.board).replace(/\[\[Merger(\|[^\]]*)?\]\]/, '[[Merger.local|Merger]]'));
  const of = async () => (await m.brain('health', '--visibility', '--json')).json();
  assert.deepEqual((await of()).surfaces.publicBoard.reasons, { 'published-now-hidden': 1 });
  fs.writeFileSync(m.board, read(m.board).split('\n').filter((l) => !l.includes('Merger')).join('\n'));
  assert.deepEqual((await of()).surfaces.publicBoard.reasons, { 'published-now-hidden': 1 });
});

test('visibility: a page published before the public board was turned off is still looked at', async () => {
  const m = setup();
  await published(m);
  fs.writeFileSync(m.board, read(m.board).replace(/(\[\[Merger[^\n]*)/, '$1 #internal'));
  const cfg = loadConfig(m.cfgFile);
  cfg.workspaces.w.publicBoard = { ...cfg.workspaces.w.publicBoard, off: true };
  saveConfig(cfg, m.cfgFile);
  const v = (await m.brain('health', '--visibility', '--json')).json();
  assert.equal(v.ok, false);
  assert.deepEqual(v.surfaces.publicBoard.reasons, { 'published-now-hidden': 1 });
  await m.brain('board', 'published', '--all', '--forget');
  assert.match((await m.brain('health', '--visibility')).text, /public board: off/);
});

test('visibility: the decisions Home repeats are looked at too', async () => {
  const m = setup();
  write(join(m.vault, '10_Notes', 'Deal.local.md'), 'x\n');
  fs.appendFileSync(join(m.vault, 'DECISIONS.md'), `\n- ${ymd(new Date())} — go on with [[Deal.local]]\n`);
  await m.brain('index');
  assert.ok((await m.brain('health', '--visibility', '--json')).json().surfaces.indexes.reasons['links-private'] >= 1);
});

test('resume: a note that is no card is in nobody\'s way; the path the error gives works', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Search', '--project', 'shop');
  write(join(m.vault, '20_Projects', 'shop', 'Search.md'), '# Search\n');
  assert.equal((await m.brain('resume', 'Search')).code, 0);
  write(join(m.vault, '20_Projects', 'blog', 'Tasks', 'Search.md'), '---\ntype: task\nstatus: todo\n---\n# Search\n');
  const two = await m.brain('resume', 'Search');
  assert.equal(two.code, 2);
  for (const p of two.err.match(/20_Projects\/\w+\/Tasks\/Search\.md/g)) {
    const r = await m.brain('resume', p, '--json');
    assert.equal(r.code, 0, r.err);
    assert.equal(r.json().file, p);
  }
  assert.equal((await m.brain('resume', '../../code/Search.md')).code, 2);
});

test('resume: a private note is refused before it is read', async () => {
  const m = setup();
  write(join(m.vault, '10_Notes', 'Tasks', 'Hidden.local.md'), '---\ntype: task\nstatus: todo\nproject: "[[walrus]]"\n---\n# Hidden\n');
  const r = await m.brain('resume', 'Hidden.local', '--project', 'shop');
  assert.equal(r.code, 2);
  assert.ok(!r.err.includes('walrus'), r.err);
});

const section = (id, title, lines) => `<!-- brain:session:${id} -->\n## ${title}\n${lines.join('\n')}\n<!-- /brain:session:${id} -->\n`;

test('resume: the checkpoint written last, not of the session opened last; archived dailies too', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Pay');
  await m.brain('task', 'add', 'Old one');
  const day = ymd(new Date());
  write(join(m.vault, '00_Inbox', 'Daily', `${day}.md`), `# ${day}\n\n${section('aaaa1111', '09:00 — Session', ['- Status: x', '- 17:00 [[Pay]] tested, only deploy missing'])}\n${section('bbbb2222', '10:00 — Session', ['- Status: y', '- 10:00 looked at [[Pay]] early'])}`);
  const old = ymd(daysAgo(40));
  write(join(m.vault, '90_Archive', 'Daily', `${old}.md`), `# ${old}\n\n${section('cccc3333', '09:00 — Session', ['- 09:30 [[Old one]] half way'])}`);
  const pay = (await m.brain('resume', 'Pay', '--json')).json().checkpoint;
  assert.deepEqual([pay.session, pay.lines], ['aaaa1111', ['17:00 [[Pay]] tested, only deploy missing']]);
  const back = (await m.brain('resume', 'Old one', '--json')).json().checkpoint;
  assert.deepEqual([back.day, back.session], [old, 'cccc3333']);
});

test('resume: a card proven per destination is not said to have no proof', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Import', '--destination', 'api@staging', '--destination', 'client@windows');
  await m.brain('task', 'stage', 'Import', 'tested', '--component', 'api', '--proof', 'ran it');
  assert.doesNotMatch((await m.brain('resume', 'Import')).text, /last proof: none/);
});

test('attention --new-since refuses a day that does not exist', async () => {
  const m = setup();
  for (const d of ['2026-13-01', '2026-02-30']) assert.equal((await m.brain('attention', '--new-since', d)).code, 2, d);
});

test('previews: a board only written again in the usual form is said', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Alpha');
  fs.writeFileSync(m.board, read(m.board).replace('[[Alpha]]', 'Alpha'));
  const { text } = await m.brain('task', 'sync', '--dry-run');
  assert.match(text, /no card changes/);
  assert.match(text, /00_Inbox\/Plan\.md/);
  assert.match((await m.brain('index', '--plan')).text, /boards/);
  assert.equal((await m.brain('task', 'sync', '--dry-run', '--project')).code, 2);
});

test('index --plan: a note back within budget once its old lines are gone asks for no card', async () => {
  const m = setup();
  const day = ymd(daysAgo(60));
  fs.appendFileSync(join(m.vault, 'DECISIONS.md'), `\n${Array.from({ length: 150 }, (_, i) => `- ${day} — ~~decision ${i} ${'x'.repeat(80)}~~`).join('\n')}\n`);
  const p = (await m.brain('index', '--plan', '--json')).json();
  assert.equal(p.categories.decisions.toMove, 150);
  assert.equal(p.distil, 0);
  assert.match((await m.brain('index', '--plan')).text, /pages that list them/);
  assert.equal((await m.brain('index', '--json')).json().distil.created.length, 0);
});

test('index --plan: a name used again is said to be that', async () => {
  const m = setup();
  const past = daysAgo(20);
  await m.as(A, daysAgo(60))('task', 'add', 'Release');
  await m.as(A, daysAgo(60))('task', 'done', 'Release');
  await m.brain('index');
  await m.as(A, past)('task', 'add', 'Release');
  await m.as(A, past)('task', 'done', 'Release');
  const p = (await m.brain('index', '--plan', '--json')).json();
  assert.deepEqual(p.conflicts.map((c) => c.reason), ['same-name']);
});

test('commit --dry-run names what may hold a secret, as the commit does', { skip: !git.available() }, async () => {
  const m = setup({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
  await m.brain('commit', '-m', 'start', '--all');
  write(join(m.vault, '10_Notes', 'Srv.md'), 'login of the box aB3dE5fG7hJ9kL2mN4\n');
  const r = await m.brain('commit', '--dry-run');
  assert.match(r.text, /may hold a secret: 10_Notes\/Srv\.md:1/);
  assert.ok(!r.text.includes('aB3dE5'));
});

test('board diff: a new column is not a new order; nothing to publish is said', async () => {
  const m = setup();
  await m.brain('board', 'setup');
  assert.match((await m.brain('board', 'diff', '--all')).text, /no cards to show/);
  await published(m);
  fs.writeFileSync(m.board, read(m.board).replace('## In Progress', '## Review\n\n\n## In Progress'));
  const { text } = await m.brain('board', 'diff', '--all');
  assert.match(text, /\+ column Review/);
  assert.doesNotMatch(text, /only the order/);
});

test('index --plan: a hub about to move is not listed as a page written where it was', async () => {
  const m = setup();
  write(join(m.vault, '20_Projects', 'shop', 'shop.md'), '---\ntype: project\nstatus: active\n---\n# shop\n\nx\n');
  const p = (await m.brain('index', '--plan', '--json')).json();
  assert.equal(p.categories.hubs.toMove, 1);
  assert.ok(!p.rebuilt.includes('20_Projects/shop/shop.md'), p.rebuilt.join());
});
