'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { read, write, makeVault } = require('./helpers');
const tasks = require('../scripts/lib/tasks');
const claims = require('../scripts/lib/claims');
const frontmatter = require('../scripts/lib/frontmatter');

const fm = (f) => frontmatter.parse(read(f)).data;

function setup(lang = 'en') {
  const m = makeVault({ lang });
  m.ctx.now = new Date(2026, 5, 2, 9, 0);
  return m;
}

test('done --commit records the shas once and a Log line', () => {
  const { ctx } = setup();
  const { file } = tasks.addItem(ctx, 'task', { title: 'Export CSV' });
  tasks.moveItem(ctx, 'Export CSV', 'in-progress', { commits: ['abc1234'] });
  tasks.moveItem(ctx, 'Export CSV', 'completed', { commits: ['abc1234', 'DEF5678'] });
  assert.deepEqual(fm(file).commits, ['abc1234', 'def5678']);
  assert.match(read(file), /- 2026-06-02 — in progress \(commits abc1234\)\n- 2026-06-02 — done \(commits abc1234, def5678\)\n?$/);
  assert.throws(() => tasks.moveItem(ctx, 'Export CSV', 'completed', { commits: ['xyz'] }), /bad-sha/);
});

test('discard --reason writes the reason in the Log; Italian vault words', () => {
  const { ctx } = setup('it');
  const { file } = tasks.addItem(ctx, 'task', { title: 'Vecchio sistema' });
  tasks.moveItem(ctx, 'Vecchio sistema', 'discarded', { reason: 'sistema rimosso dal codice' });
  assert.match(read(file), /## Log\n- 2026-06-02 — creato\n- 2026-06-02 — scartato: sistema rimosso dal codice\n?$/);
  assert.equal(fm(file).status, 'discarded');
});

test('a card on a note that is not a task moves lanes; the note keeps its frontmatter but status', () => {
  const { ctx, vault: v, board } = setup();
  const spec = join(v, '10_Notes', 'Search spec.md');
  write(spec, '---\ntype: spec\nstatus: todo\n---\n# Search spec\n');
  const plain = join(v, '10_Notes', 'Loose idea.md');
  write(plain, '---\ntype: note\n---\n# Loose idea\n');
  write(board, read(board).replace('## ToDo\n', '## ToDo\n\n- [ ] [[Search spec]]\n- [ ] [[Loose idea]]\n'));
  const r = tasks.moveItem(ctx, 'Search spec', 'completed');
  assert.equal(r.cardOnly, 'spec');
  assert.match(read(board), /## Completed\n\n- \[x\] \[\[Search spec\]\]/);
  assert.equal(fm(spec).status, 'completed');
  assert.equal(fm(spec).type, 'spec');
  tasks.moveItem(ctx, 'Loose idea', 'in-progress');
  assert.match(read(board), /## In Progress\n\n- \[ \] \[\[Loose idea\]\]/);
  assert.equal(fm(plain).status, undefined);
  // sync leaves such cards where they are
  tasks.syncFromBoard(ctx);
  assert.match(read(board), /- \[ \] \[\[Loose idea\]\]/);
});

test('a note that is not a task and has no card stays an error', () => {
  const { ctx, vault: v } = setup();
  write(join(v, '10_Notes', 'No card.md'), '---\ntype: spec\n---\n# No card\n');
  assert.throws(() => tasks.moveItem(ctx, 'No card', 'completed'), /not-an-item/);
});

test('add --todo links a note section; done ticks the matching checkbox there', () => {
  const { ctx, vault: v } = setup();
  const spec = join(v, '10_Notes', 'Reader spec.md');
  write(spec, '---\ntype: spec\n---\n# Reader spec\n\n## TODO\n- [ ] Parse the feed\n- [ ] Cache images\n\n## Plan\n- [ ] Parse the feed later\n');
  const { file } = tasks.addItem(ctx, 'task', { title: 'Parse the feed', todo: 'Reader spec' });
  assert.equal(fm(file).todo, '[[Reader spec#TODO]]');
  const r = tasks.moveItem(ctx, 'Parse the feed', 'completed');
  assert.equal(r.ticked.line, '- [x] Parse the feed');
  assert.match(read(spec), /## TODO\n- \[x\] Parse the feed\n- \[ \] Cache images\n\n## Plan\n- \[ \] Parse the feed later/);
});

test('done with a --todo link and no single match ticks nothing and lists the section', () => {
  const { ctx, vault: v } = setup();
  const spec = join(v, '10_Notes', 'Reader spec.md');
  write(spec, '---\ntype: spec\n---\n# Reader spec\n\n## Steps\n- [ ] Something else\n');
  tasks.addItem(ctx, 'task', { title: 'Cache images', todo: 'Reader spec#Steps' });
  const r = tasks.moveItem(ctx, 'Cache images', 'completed');
  assert.equal(r.ticked, undefined);
  assert.deepEqual(r.todoOpen, { note: 'Reader spec', heading: 'Steps', open: ['Something else'] });
  tasks.addItem(ctx, 'task', { title: 'Something else', todo: 'Reader spec#Steps' });
  tasks.moveItem(ctx, 'Something else', 'discarded');
  assert.match(read(spec), /- \[ \] Something else/, 'discard never ticks');
  assert.throws(() => tasks.addItem(ctx, 'task', { title: 'Orphan', todo: 'Missing note' }), /todo-not-found/);
});

test('moves of a claimed card are refused for other agents', () => {
  const { ctx } = setup();
  const { file } = tasks.addItem(ctx, 'task', { title: 'Shared card' });
  claims.claim(ctx.vault, file, 'helper-1', { now: ctx.now });
  assert.throws(() => tasks.moveItem(ctx, 'Shared card', 'completed'), (e) => e.message === 'claimed' && e.by === 'helper-1');
  assert.throws(() => tasks.setBlocked(ctx, 'Shared card', true), /claimed/);
  tasks.moveItem({ ...ctx, agent: 'helper-1' }, 'Shared card', 'completed');
  assert.equal(fm(file).status, 'completed');
});

test('done --commit on a CRLF task note keeps CRLF and its one Log section', () => {
  const { ctx } = setup();
  const { file } = tasks.addItem(ctx, 'task', { title: 'Windows note' });
  write(file, read(file).replace(/\n/g, '\r\n'));
  tasks.moveItem(ctx, 'Windows note', 'completed', { commits: ['abc1234'] });
  const text = read(file);
  assert.equal(text.match(/## Log/g).length, 1);
  assert.match(text, /- 2026-06-02 — done \(commits abc1234\)\r\n$/);
  assert.match(text, /commits: \[abc1234\]\r\n/);
  assert.doesNotMatch(text.replace(/\r\n/g, ''), /\n/);
});

test('card-only moves: every board, path links; hubs keep their status; --commit is refused', () => {
  const { ctx, vault: v, board } = setup();
  const boards = require('../scripts/lib/boards');
  const spec = join(v, '10_Notes', 'Design.md');
  write(spec, '---\ntype: spec\n---\n# Design\n');
  write(join(v, '20_Projects', 'alpha.md'), '---\ntype: project\nstatus: active\n---\n# alpha\n');
  write(board, read(board).replace('## ToDo\n', '## ToDo\n\n- [ ] [[10_Notes/Design|the design]]\n- [ ] [[alpha]]\n'));
  const split = boards.projectBoardFile(ctx, 'alpha');
  write(split, read(board));
  tasks.moveItem(ctx, 'Design', 'completed');
  for (const f of [board, split]) assert.match(read(f), /## Completed\n\n- \[x\] \[\[10_Notes\/Design\|the design\]\]/, f);
  tasks.moveItem(ctx, 'alpha', 'in-progress');
  assert.equal(fm(join(v, '20_Projects', 'alpha.md')).status, 'active');
  assert.throws(() => tasks.moveItem(ctx, 'Design', 'completed', { commits: ['abc1234'] }), /card-only-flags/);
});
