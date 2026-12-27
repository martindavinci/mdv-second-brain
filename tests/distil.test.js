'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { read, write, makeVault } = require('./helpers');
const distil = require('../scripts/lib/distil');
const budget = require('../scripts/lib/budget');
const tasks = require('../scripts/lib/tasks');
const frontmatter = require('../scripts/lib/frontmatter');

const fm = (f) => frontmatter.parse(read(f)).data;

function setup(lang = 'en') {
  const m = makeVault({ lang });
  m.ctx.budgets = { hub: 100, note: 100, memory: 1500, decisions: 5000, state: 50 };
  m.ctx.now = new Date(2026, 5, 2, 9, 0);
  write(join(m.vault, '20_Projects', 'alpha.md'), '---\ntype: project\n---\n# alpha\n' + 'h'.repeat(200));
  return m;
}

test('an oversize note gets one Distil card in its project, once', () => {
  const { ctx, vault: v, board } = setup();
  const r = distil.sync(ctx, budget.check(ctx));
  assert.deepEqual(r.created, ['Distil alpha']);
  const card = join(v, '20_Projects', 'alpha', 'Tasks', 'Distil alpha.md');
  assert.equal(fm(card).distils, '[[20_Projects/alpha]]');
  assert.equal(fm(card).status, 'todo');
  assert.match(read(card), /## Status\n\d+\/100 chars: \[\[20_Projects\/alpha\|alpha\]\] is over budget/);
  assert.match(read(board), /\[\[Distil alpha\]\]/);
  assert.deepEqual(distil.sync(ctx, budget.check(ctx)).created, []);
  tasks.moveItem(ctx, 'Distil alpha', 'in-progress');
  assert.deepEqual(distil.sync(ctx, budget.check(ctx)).created, []);
});

test('back within budget closes the card; over again reopens it; a discarded card stays discarded', () => {
  const { ctx, vault: v } = setup();
  distil.sync(ctx, budget.check(ctx));
  const hub = join(v, '20_Projects', 'alpha.md');
  write(hub, '---\ntype: project\n---\n# alpha\nshort\n');
  let r = distil.sync(ctx, budget.check(ctx));
  assert.deepEqual(r.closed, ['Distil alpha']);
  const card = join(v, '20_Projects', 'alpha', 'Tasks', 'Distil alpha.md');
  assert.equal(fm(card).status, 'completed');
  assert.match(read(card), /done: back within budget/);
  write(hub, '---\ntype: project\n---\n# alpha\n' + 'h'.repeat(300));
  r = distil.sync(ctx, budget.check(ctx));
  assert.deepEqual(r.reopened, ['Distil alpha']);
  assert.equal(fm(card).status, 'todo');
  assert.match(read(card), /back to todo: over budget again \(\d+\/100\)/);
  tasks.moveItem(ctx, 'Distil alpha', 'discarded');
  r = distil.sync(ctx, budget.check(ctx));
  assert.deepEqual([r.created, r.reopened, r.closed], [[], [], []]);
  assert.equal(fm(card).status, 'discarded');
});

test('MEMORY.md gets a workspace-root card; Italian vaults say Distilla; Status sections get no card', () => {
  const { ctx, vault: v } = setup('it');
  write(join(v, '20_Projects', 'alpha.md'), '# alpha\n');
  write(join(v, 'MEMORY.md'), '# Memory\n' + 'm'.repeat(2000));
  const t = tasks.addItem(ctx, 'task', { title: 'Long status' });
  write(t.file, read(t.file).replace('Nuovo, non iniziato.', 's'.repeat(80)));
  const over = budget.check(ctx);
  assert.equal(over.find((x) => x.file.endsWith('Long status.md')).kind, 'state');
  const r = distil.sync(ctx, over);
  assert.deepEqual(r.created, ['Distilla MEMORY']);
  assert.ok(fs.existsSync(join(v, '10_Notes', 'Tasks', 'Distilla MEMORY.md')));
  assert.match(read(join(v, '10_Notes', 'Tasks', 'Distilla MEMORY.md')), /## Stato\n\d+\/1500 caratteri: \[\[MEMORY\|MEMORY\]\] supera il limite/);
});

test('context lines: one line for the notes, one per oversize Status section', () => {
  const lines = distil.contextLines([
    { file: '20_Projects/a.md', chars: 5000, budget: 4000 },
    { file: 'MEMORY.md', chars: 9000, budget: 8000 },
    { file: '10_Notes/Tasks/X.md', chars: 700, budget: 600, kind: 'state' },
  ], 'en');
  assert.deepEqual(lines, [
    'oversize: 2 notes (a, MEMORY) — each has or gets at the next index/commit a "Distil <note>" card (none when the user discarded it); distil = rewrite the current truth shorter, move history to a linked note',
    'oversize: 10_Notes/Tasks/X.md (700/600) — its Status section: rewrite it shorter with `note status "X" "<text>"`',
  ]);
  assert.match(distil.contextLines([{ file: 'a.md', chars: 2, budget: 1 }], 'it')[0], /1 note \(a\) — each has or gets at the next index\/commit a "Distilla <note>" card/);
  const many = Array.from({ length: 7 }, (_, i) => ({ file: `n${i}.md`, chars: 2, budget: 1 }));
  assert.match(distil.contextLines(many, 'en')[0], /^oversize: 7 notes \(n0, n1, n2, n3, n4, \+2\) — /);
  // an old oversize.json has no kind: a card's Status section is still told apart
  assert.deepEqual(distil.contextLines([{ file: '20_Projects/p/Tasks/T.md', chars: 9, budget: 6 }], 'en'), ['oversize: 20_Projects/p/Tasks/T.md (9/6) — its Status section: rewrite it shorter with `note status "T" "<text>"`']);
});

test('brain index adds the cards and says so; context names them in one line', async () => {
  const { io } = require('./helpers');
  const { main } = require('../scripts/brain');
  const { loadConfig, saveConfig } = require('../scripts/lib/config');
  const m = makeVault();
  const cfg = loadConfig(m.cfgFile);
  cfg.budgets = { ...cfg.budgets, hub: 100 };
  saveConfig(cfg, m.cfgFile);
  write(join(m.vault, '20_Projects', 'alpha.md'), '---\ntype: project\n---\n# alpha\n' + 'h'.repeat(200));
  const o = io();
  assert.equal(await main(['--config', m.cfgFile, 'index'], { cwd: m.code, ...o }), 0, o.errText());
  assert.match(o.text(), /distil cards added: Distil alpha/);
  const c = io();
  await main(['--config', m.cfgFile, 'context'], { cwd: m.code, ...c });
  assert.match(c.text(), /oversize: 1 note \(alpha\) — each has or gets at the next index\/commit a "Distil <note>" card/);
});

test('same-named oversize notes in two projects get one card each; a taken name and an archived discard', () => {
  const { ctx, vault: v } = setup();
  write(join(v, '20_Projects', 'alpha.md'), '# alpha\n');
  for (const p of ['alpha', 'beta']) write(join(v, '20_Projects', p, 'Architecture.md'), '# Architecture\n' + 'a'.repeat(300));
  write(join(v, '10_Notes', 'Distil MEMORY.md'), '# my own note with that name\n');
  write(join(v, 'MEMORY.md'), '# Memory\n' + 'm'.repeat(2000));
  const r = distil.sync(ctx, budget.check(ctx));
  assert.deepEqual(r.created.sort(), ['Distil Architecture (alpha)', 'Distil Architecture (beta)', 'Distil MEMORY (card)']);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(distil.sync(ctx, budget.check(ctx)).created, []);
  // a discarded card that was archived still means no
  tasks.moveItem(ctx, 'Distil MEMORY (card)', 'discarded');
  tasks.moveToArchive(ctx, join(v, '10_Notes', 'Tasks', 'Distil MEMORY (card).md'));
  assert.deepEqual(distil.sync(ctx, budget.check(ctx)).created, []);
});

test('brain commit says which Distil cards it added', async () => {
  const { io } = require('./helpers');
  const { main } = require('../scripts/brain');
  const { loadConfig, saveConfig } = require('../scripts/lib/config');
  const m = makeVault();
  const cfg = loadConfig(m.cfgFile);
  cfg.budgets = { ...cfg.budgets, hub: 100 };
  saveConfig(cfg, m.cfgFile);
  write(join(m.vault, '20_Projects', 'alpha.md'), '# alpha\n' + 'h'.repeat(200));
  const o = io();
  assert.equal(await main(['--config', m.cfgFile, 'commit', '-m', 'x'], { cwd: m.code, ...o }), 0, o.errText());
  assert.match(o.text(), /^distil cards added: Distil alpha\n/);
});
