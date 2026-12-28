'use strict';
// What a command would do, before it does it: commit --dry-run, task sync --dry-run, index --plan.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, relative } = require('node:path');
const { makeVault, read, write, io, ymd, daysAgo } = require('./helpers');
const { main } = require('../scripts/brain');
const board = require('../scripts/lib/board');
const git = require('../scripts/lib/git');
const tasks = require('../scripts/lib/tasks');

const A = '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b';
const B = '7d2c1b3a-6e5f-4a1b-8c9d-1a2b3c4d5e6f';
const hasGit = git.available();

function setup(opts) {
  const m = makeVault(opts);
  const as = (sid, now) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: m.code, home: m.t, now, env: {}, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  return { ...m, as, brain: as(A) };
}

// every file under a folder, git's and the plugin's own too, with its content and time
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[relative(dir, f)] = `${fs.statSync(f).mtimeMs} ${fs.readFileSync(f, 'latin1')}`;
    }
  };
  walk(dir);
  return out;
}

const typeOn = (file, lane, line) => {
  const B0 = board.parseBoard(read(file));
  board.appendCardLines(board.ensureStatusLane(B0, lane), [line]);
  fs.writeFileSync(file, board.serializeBoard(B0));
};

// --- commit --dry-run ---

test('commit --dry-run: each file with what happens to it and why, nothing touched, the same choice as the commit', { skip: !hasGit }, async () => {
  const m = setup({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
  await m.brain('commit', '-m', 'start', '--all');
  await m.brain('task', 'add', 'Parser');
  await m.as(B)('task', 'add', 'Upload');
  write(join(m.vault, '10_Notes', 'By hand.md'), 'SECRET-LOOKING walrus text\n');
  const before = snapshot(m.vault);
  const r = await m.brain('commit', '--dry-run', '--json');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(m.vault), before);
  const plan = r.json();
  const of = (end) => plan.files.find((f) => f.file.endsWith(end));
  assert.deepEqual([of('Parser.md').action, of('Parser.md').reason], ['take', 'own']);
  assert.deepEqual([of('Upload.md').action, of('Upload.md').reason, of('Upload.md').sessions], ['leave', 'other-session', ['7d2c1b3a']]);
  assert.deepEqual([of('Plan.md').action, of('Plan.md').reason, of('Plan.md').sessions], ['take', 'shared', ['7d2c1b3a']]);
  assert.deepEqual([of('By hand.md').action, of('By hand.md').reason], ['take', 'unclaimed']);
  assert.ok(!r.text.includes('walrus'));
  assert.match((await m.brain('commit', '--dry-run')).text, /Plan\.md — whole, session 7d2c1b3a changed it too/);
  assert.deepEqual(plan.upkeep, []);
  // the commit takes just those
  assert.equal((await m.brain('commit', '-m', 'mine')).code, 0);
  const took = git.run(m.vault, ['show', '--name-only', '--format=', 'HEAD']).split('\n').sort();
  assert.deepEqual(took, plan.files.filter((f) => f.action === 'take').map((f) => f.file).sort());
});

test('commit --dry-run: with paths, with --all, and when the upkeep would add to it', { skip: !hasGit }, async () => {
  const m = setup({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
  await m.brain('commit', '-m', 'start', '--all');
  await m.brain('task', 'add', 'Parser');
  await m.as(B)('task', 'add', 'Upload');
  const named = (await m.brain('commit', '--dry-run', '--json', 'Upload')).json();
  assert.deepEqual(named.files.filter((f) => f.action === 'take').map((f) => [f.file.split('/').pop(), f.reason]), [['Upload.md', 'named']]);
  assert.ok(named.files.filter((f) => f.action === 'leave').every((f) => f.reason === 'not-named'));
  const all = (await m.brain('commit', '--dry-run', '--json', '--all')).json();
  assert.ok(all.files.every((f) => f.action === 'take'));
  assert.equal(all.files.find((f) => f.file.endsWith('Upload.md')).reason, 'all');
  typeOn(m.board, 'todo', '- [ ] Typed by hand');
  const { upkeep } = (await m.brain('commit', '--dry-run', '--json')).json();
  assert.ok(upkeep.length > 0);
  assert.match((await m.brain('commit', '--dry-run')).text, /upkeep .*may change this list/);
  assert.equal((await m.brain('commit')).code, 2);
});

test('commit --dry-run names what would stop the commit, without quoting it', { skip: !hasGit }, async () => {
  const m = setup({ gitMode: 'per-workspace' });
  const token = `ghp_${'a1B2'.repeat(9)}`;
  write(join(m.vault, '10_Notes', 'Keys.md'), `line\ntoken ${token}\n`);
  const r = await m.brain('commit', '--dry-run', '--json');
  assert.equal(r.code, 0);
  assert.deepEqual(r.json().stops.map((s) => [s.file, s.line]), [['10_Notes/Keys.md', 2]]);
  assert.ok(!r.text.includes(token));
});

// --- task sync --dry-run ---

async function syncVault() {
  const m = setup();
  await m.brain('task', 'add', 'Moved', '--project', 'shop');
  await m.brain('task', 'add', 'Twice', '--project', 'blog');
  let text = read(m.board).replace('- [ ] [[Moved]]\n', '');
  fs.writeFileSync(m.board, text);
  typeOn(m.board, 'in-progress', '- [ ] [[Moved]]');
  typeOn(m.board, 'completed', '- [x] [[Twice]]');
  typeOn(m.board, 'todo', '- [ ] Brand new');
  return m;
}

test('task sync --dry-run: every change apart, with board and line, and no file touched', async () => {
  const m = await syncVault();
  const before = snapshot(m.vault);
  const r = await m.brain('task', 'sync', '--dry-run', '--json');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(m.vault), before);
  const plan = r.json();
  const boardLines = read(m.board).split('\n');
  for (const c of plan.changes.filter((x) => x.line)) assert.ok(boardLines[c.line - 1].includes(c.card.replace(/^\[\[|\]\]$/g, '')), `${c.card} at ${c.line}`);
  const said = plan.changes.map((c) => [c.card, c.action, c.from, c.to, c.project]);
  assert.deepEqual(said.sort(), [['Brand new', 'new-note', null, 'todo', null], ['[[Moved]]', 'status', 'todo', 'in-progress', 'shop'], ['[[Twice]]', 'status', 'todo', 'completed', 'blog']].sort());
  // one note, two cards in two lanes: said before anything is written
  assert.deepEqual(plan.ambiguous.map((a) => [a.note, a.cards.map((c) => c.status)]), [['Twice', ['todo', 'completed']]]);
  const shop = (await m.brain('task', 'sync', '--dry-run', '--json', '--project', 'shop')).json();
  assert.deepEqual(shop.changes.map((c) => c.card), ['[[Moved]]']);
  assert.match((await m.brain('task', 'sync', '--dry-run')).text, /Plan:\d+ \[\[Moved\]\] \(shop\): todo → in-progress/);
});

test('task sync does what its preview said; one made on other files is refused', async () => {
  const m = await syncVault();
  const plan = (await m.brain('task', 'sync', '--dry-run', '--json')).json();
  typeOn(m.board, 'todo', '- [ ] One more');
  const before = snapshot(m.vault);
  const late = await m.brain('task', 'sync', '--expect', plan.id);
  assert.equal(late.code, 7);
  assert.match(late.err, /nothing written/);
  assert.deepEqual(Object.keys(snapshot(m.vault)), Object.keys(before));
  assert.equal(read(m.board), before[relative(m.vault, m.board)].replace(/^\S+ /, ''));
  const again = (await m.brain('task', 'sync', '--dry-run', '--json')).json();
  const done = await m.brain('task', 'sync', '--expect', again.id, '--json');
  assert.equal(done.code, 0, done.err);
  assert.deepEqual([done.json().statusChanged, done.json().notesCreated], [again.statusChanged, again.notesCreated]);
  assert.deepEqual((await m.brain('task', 'sync', '--dry-run', '--json')).json().changes.filter((c) => c.card !== '[[Twice]]'), []);
  assert.equal((await m.brain('task', 'sync', '--project', 'shop')).code, 2);
});

test('a plan is not written over files changed since it was made', async () => {
  const m = await syncVault();
  const plan = tasks.planSync(m.ctx);
  const note = tasks.findNote(m.vault, 'Moved');
  fs.appendFileSync(note, '\nwritten in Obsidian meanwhile\n');
  const before = snapshot(m.vault);
  assert.throws(() => tasks.applySync(m.ctx, plan), /plan-stale/);
  assert.deepEqual(snapshot(m.vault), before);
  tasks.syncFromBoard(m.ctx);
  assert.match(read(note), /status: in-progress[\s\S]*written in Obsidian meanwhile/);
});

test('task sync --dry-run: a split board, where a card goes, and a conflict', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Compile', '--project', 'alpha');
  await m.brain('project', 'split', 'beta');
  const own = join(m.vault, '00_Inbox', 'beta', 'beta Plan.md');
  typeOn(own, 'todo', '- [ ] Compile');
  write(join(m.vault, '20_Projects', 'beta', 'Tasks', 'Wander.md'), '---\ntype: task\nstatus: todo\nproject: "[[beta]]"\n---\n# Wander\n');
  typeOn(m.board, 'todo', '- [ ] [[Wander]]');
  const plan = (await m.brain('task', 'sync', '--dry-run', '--json')).json();
  assert.deepEqual(plan.changes.map((c) => [c.card, c.action, c.board, c.toBoard]), [['[[Wander]]', 'other-board', 'Plan', 'beta Plan']]);
  assert.deepEqual(plan.conflicts.map((c) => [c.board, c.card, c.project]), [['beta Plan', 'Compile', 'alpha']]);
});

test('two long titles typed at once, alike up to the cut, are two notes', async () => {
  const m = setup();
  const long = 'A very long title about the parser that goes on and on well past the limit of a file name on every system';
  typeOn(m.board, 'todo', `- [ ] ${long} first`);
  typeOn(m.board, 'todo', `- [ ] ${long} second`);
  assert.equal((await m.brain('task', 'sync', '--json')).json().notesCreated, 2);
});

// --- index --plan ---

test('index --plan: counts by category with the clock of the run, then zero once it has run', async () => {
  const m = setup();
  const day = (n) => ymd(daysAgo(n));
  await m.brain('task', 'add', 'Old');
  await m.brain('task', 'done', 'Old');
  await m.brain('task', 'add', 'Edge');
  await m.brain('task', 'done', 'Edge');
  const setDone = (name, d) => {
    const f = tasks.findNote(m.vault, name);
    fs.writeFileSync(f, read(f).replace(/^completed_at:.*$/m, `completed_at: ${d}`));
  };
  setDone('Old', day(40));
  setDone('Edge', day(13));
  write(join(m.vault, '00_Inbox', 'Ideas.md'), `# Ideas\n\n## shop\n\n- [-] ~~Dark mode walrus~~ ❌ ${day(40)}\n\n## blog\n\n- [-] ~~Dark mode walrus~~ ❌ ${day(40)}\n`);
  write(join(m.vault, 'DECISIONS.md'), `# D\n\n- ${day(40)} — ~~old way~~\n- ${day(2)} — ~~new way~~\n`);
  write(join(m.vault, '00_Inbox', 'Daily', `${day(30)}.md`), '# d\n');
  // entries of several lines count once
  await m.brain('task', 'add', 'Chatty');
  const chatty = tasks.findNote(m.vault, 'Chatty');
  const entry = (i) => `- ${day(3)} — entry ${i} ${'x'.repeat(600)}\n  second line\n`;
  fs.writeFileSync(chatty, `${read(chatty).replace(/\n## Log[\s\S]*$/, '')}\n## Log\n\n${Array.from({ length: 12 }, (_, i) => entry(i)).join('')}`);
  // a private note is not in it, by name or by number
  write(join(m.vault, '10_Notes', 'Tasks', 'Hidden.local.md'), `---\ntype: task\nstatus: completed\ncompleted_at: ${day(90)}\n---\n## Log\n\n${entry(1).repeat(20)}`);
  await m.brain('task', 'sync');
  const before = snapshot(m.vault);
  const r = await m.brain('index', '--plan', '--json');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(m.vault), before);
  const { categories: c, conflicts } = r.json();
  assert.deepEqual([c.cards.source, c.cards.toMove, c.ideas.source, c.ideas.toMove, c.decisions.toMove, c.dailies.toMove], [1, 1, 2, 2, 1, 1]);
  assert.equal(c.logs.notes, 1);
  assert.ok(c.logs.toMove > 0 && c.logs.toMove < 12);
  assert.deepEqual(conflicts, []);
  assert.ok(!/Hidden|walrus|xxxx/.test(r.text));
  const ran = (await m.brain('index', '--json')).json();
  assert.deepEqual([ran.archived, ran.ideasArchived, ran.rotated, ran.decisions, ran.dailies], [1, 2, 1, 1, 1]);
  const archived = read(join(m.vault, '90_Archive', 'Tasks', 'Chatty — Log.md'));
  assert.equal(archived.match(/entry \d+/g).length, c.logs.toMove);
  const after = (await m.brain('index', '--plan', '--json')).json();
  assert.equal(after.toMove, 0);
  assert.match((await m.brain('index', '--plan')).text, /nothing to move/);
});

test('index --plan: what is already in the archive, and what does not add up, said before anything leaves', async () => {
  const m = setup();
  const d = ymd(daysAgo(40));
  const ideas = join(m.vault, '00_Inbox', 'Ideas.md');
  const arch = join(m.vault, '90_Archive', 'Ideas Archive.md');
  write(ideas, `# Ideas\n\n## shop\n\n- [-] ~~Same~~ 🆔 aaaaaa ❌ ${d}\n- [-] ~~New words~~ 🆔 bbbbbb ❌ ${d}\n`);
  write(arch, `# Ideas Archive\n\n## shop\n\n- [-] ~~Same~~ 🆔 aaaaaa ❌ ${d}\n- [-] ~~Other words~~ 🆔 bbbbbb ❌ ${d}\n`);
  // the archive already holds a daily of that day
  write(join(m.vault, '00_Inbox', 'Daily', `${d}.md`), '# d\n');
  write(join(m.vault, '90_Archive', 'Daily', `${d}.md`), '# d\n');
  const plan = (await m.brain('index', '--plan', '--json')).json();
  assert.deepEqual([plan.categories.ideas.source, plan.categories.ideas.already, plan.categories.ideas.toMove], [2, 1, 1]);
  assert.deepEqual(plan.conflicts.map((x) => [x.category, x.reason]).sort(), [['dailies', 'same-name'], ['ideas', 'same-id']]);
  await m.brain('index');
  // nothing lost: both wordings are there, the one that was there only once
  assert.deepEqual(['~~Same~~', '~~New words~~', '~~Other words~~'].map((s) => read(arch).split(s).length - 1), [1, 1, 1]);
});

test('index --plan: a log whose rotation stopped half way is said', async () => {
  const m = setup();
  await m.brain('task', 'add', 'Chatty');
  const f = tasks.findNote(m.vault, 'Chatty');
  const entries = Array.from({ length: 12 }, (_, i) => `- 2026-01-0${1 + (i % 9)} — entry ${i} ${'x'.repeat(600)}`);
  fs.writeFileSync(f, `${read(f).replace(/\n## Log[\s\S]*$/, '')}\n## Log\n\n${entries.join('\n')}\n`);
  write(join(m.vault, '90_Archive', 'Tasks', 'Chatty — Log.md'), `# Chatty — Log\n\n${entries.slice(0, 3).join('\n')}\n`);
  const plan = (await m.brain('index', '--plan', '--json')).json();
  assert.equal(plan.categories.logs.already, 3);
  assert.deepEqual(plan.conflicts.map((x) => [x.category, x.reason, x.file]), [['logs', 'already-there', '10_Notes/Tasks/Chatty.md']]);
});
