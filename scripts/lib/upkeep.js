'use strict';
// What `brain index` (and the start of every commit) would move, counted with the functions that move it. Reads only,
// and never says what a note holds.
const fs = require('node:fs');
const path = require('node:path');
const board = require('./board');
const budget = require('./budget');
const daily = require('./daily');
const ideas = require('./ideas');
const papers = require('./papers');
const projects = require('./projects');
const tasks = require('./tasks');

const rel = (ctx, f) => path.relative(ctx.vault, f).replace(/\\/g, '/');
const readIf = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

// How many of `items` are in `there`, each of those counted once.
function countIn(items, there) {
  const left = new Map();
  for (const t of there) left.set(t, (left.get(t) || 0) + 1);
  return items.filter((i) => left.get(i) && left.set(i, left.get(i) - 1)).length;
}

const REASONS = {
  'same-name': 'the archive has one with that name: both are kept, this one with a number',
  'same-id': 'the archive has that 🆔 with other words: both are kept',
  'already-there': 'lines of it are in the archive already (a run that stopped half way?): they would be there twice',
  'two-hubs': 'a hub in both places: neither is moved, keep one',
};

// → { categories: { <name>: { source, already, toMove } }, toMove, conflicts: [{ category, reason, file? }], sync, rebuilt, distil }
function plan(ctx, { now, archiveAfterDays, dailyInboxDays }) {
  const conflicts = [];
  const conflict = (category, reason, file) => conflicts.push({ category, reason, ...(file ? { file } : {}) });
  const c = {};

  const hubs = projects.hubsToMove(ctx.vault);
  c.hubs = { source: hubs.length, already: 0, toMove: hubs.length };
  for (const p of projects.hubConflicts(ctx.vault)) conflict('hubs', 'two-hubs', p);

  // on the boards as the sync that comes first would leave them
  const sync = tasks.planSync(ctx);
  const done = tasks.doneCards(sync.list, sync.idx, sync.noteOf, now, archiveAfterDays);
  const files = [...new Set(done.map((d) => d.file))];
  const kept = board.parseBoard(readIf(tasks.planArchive(ctx))).lanes.flatMap((l) => board.cards(l).map((x) => x.link && x.link.toLowerCase()));
  const names = files.map((f) => path.basename(f, '.md').toLowerCase());
  c.cards = { source: files.length, already: 0, toMove: files.length };
  files.forEach((f, i) => {
    // a card archived before has its line there too: it is the name that comes back, not a run that stopped
    if (fs.existsSync(path.join(tasks.archiveDir(ctx.vault, f), path.basename(f)))) conflict('cards', 'same-name', rel(ctx, f));
    else if (kept.includes(names[i])) conflict('cards', 'already-there', rel(ctx, f));
  });

  const i = ideas.planArchive(ctx, now, archiveAfterDays);
  c.ideas = { source: i.pending.reduce((n, p) => n + p.take.length, 0), already: i.already, toMove: i.insert.length };
  for (const id of i.sameId) conflict('ideas', 'same-id', `🆔 ${id}`);

  const answered = papers.answeredBefore(ctx, now, archiveAfterDays);
  c.handoffs = { source: answered.length, already: 0, toMove: answered.length };
  for (const f of answered) if (fs.existsSync(path.join(tasks.archiveDir(ctx.vault, f), path.basename(f)))) conflict('handoffs', 'same-name', rel(ctx, f));

  // a card that goes to the archive goes with its whole Log
  const logs = budget.planRotation(ctx).filter((r) => !files.includes(r.file));
  c.logs = { source: 0, already: 0, toMove: 0, notes: logs.length };
  for (const r of logs) {
    const there = countIn(r.moved.map((e) => e.trimEnd()), budget.entriesOf(readIf(r.archFile).split(/\r?\n/)).map((e) => e.trimEnd()));
    c.logs.source += r.moved.length;
    c.logs.already += there;
    c.logs.toMove += r.moved.length;
    if (there) conflict('logs', 'already-there', rel(ctx, r.file));
  }

  const d = budget.planDecisions(ctx, now, archiveAfterDays);
  const there = countIn(d.moved, readIf(d.arch).split('\n'));
  c.decisions = { source: d.moved.length, already: there, toMove: d.moved.length };
  if (there) conflict('decisions', 'already-there', rel(ctx, d.file));

  const old = daily.oldDailies(ctx.vault, now, dailyInboxDays);
  c.dailies = { source: old.length, already: 0, toMove: old.length };
  for (const f of old) if (fs.existsSync(path.join(daily.archiveDir(ctx.vault), f))) conflict('dailies', 'same-name', `00_Inbox/Daily/${f}`);

  // the pages the upkeep writes again, when what they say now is not what is there
  const rebuilt = [];
  const put = (file, text) => {
    if (hubs.some((p) => projects.legacyHubFile(ctx.vault, p) === file)) return;
    if (readIf(file) !== text) rebuilt.push(rel(ctx, file));
  };
  require('./indexes').rebuildIndexes(ctx, { put });
  require('./home').rebuildHome(ctx, { put });
  const toMove = Object.values(c).reduce((n, x) => n + x.toMove, 0);
  const planned = new Map([[d.file, d.kept.join('\n')], ...logs.map((r) => [r.file, r.text]), ...files.map((f) => [f, null])]);
  return {
    categories: c,
    toMove,
    conflicts,
    sync: { changes: sync.changes.length, conflicts: sync.res.conflicts.length, writes: sync.writes.length },
    // the pages are compared as the vault is now: what moves first may change others
    rebuilt,
    more: !!(toMove || sync.writes.length),
    distil: require('./distil').pending(ctx, budget.check(ctx, { planned })),
  };
}

const NAMES = { hubs: 'hubs', cards: 'cards', ideas: 'ideas', handoffs: 'hand-offs', logs: 'log entries', decisions: 'decisions', dailies: 'dailies' };

function lines(p) {
  const moves = Object.entries(p.categories).filter(([, x]) => x.source).map(([k, x]) => `- ${NAMES[k]}: ${x.toMove} to move${x.notes ? ` (${x.notes} ${x.notes === 1 ? 'note' : 'notes'})` : ''}${x.already ? `, ${x.already} already in the archive` : ''}`);
  return [
    moves.length ? 'brain index would move (nothing written):' : 'nothing to move',
    ...moves,
    ...(p.conflicts.length ? [`look at these first: ${p.conflicts.length}`, ...p.conflicts.map((x) => `- ${NAMES[x.category]}${x.file ? `, ${x.file}` : ''}: ${REASONS[x.reason]}`)] : []),
    ...(p.sync.changes ? [`the boards change ${p.sync.changes} ${p.sync.changes === 1 ? 'card' : 'cards'} first: brain task sync --dry-run`] : p.sync.writes ? ['the boards are written again in the usual form (brain task sync --dry-run)'] : []),
    ...(p.rebuilt.length || p.more ? [`pages written again: ${[...p.rebuilt, ...(p.more ? ['the pages that list them, where they change'] : [])].join(', ')}`] : []),
    ...(p.distil ? [`cards for notes over their budget: ${p.distil}`] : []),
  ];
}

// What the upkeep before a commit would add to it, in a few words each.
function effects(p) {
  return [
    ...Object.entries(p.categories).filter(([, x]) => x.toMove).map(([k, x]) => `${x.toMove} ${NAMES[k]} to the archive`),
    ...(p.sync.writes ? [`${p.sync.writes} files the boards change`] : []),
    ...(p.rebuilt.length ? [`${p.rebuilt.length} pages written again`] : []),
    ...(p.distil ? [`${p.distil} cards for notes over their budget`] : []),
  ];
}

module.exports = { plan, lines, effects };
