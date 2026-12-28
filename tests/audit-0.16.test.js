'use strict';
// Faults a user of 0.16.0 reported, each with the case that showed it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const board = require('../scripts/lib/board');
const daily = require('../scripts/lib/daily');
const git = require('../scripts/lib/git');
const graph = require('../scripts/lib/graph');
const ideas = require('../scripts/lib/ideas');
const lock = require('../scripts/lib/lock');
const playbooks = require('../scripts/lib/playbooks');
const questions = require('../scripts/lib/questions');
const recap = require('../scripts/lib/recap');
const steps = require('../scripts/lib/steps');
const tasks = require('../scripts/lib/tasks');

// Codex numbers its threads by time (UUID version 7): two opened in the same minute begin alike. Claude Code's are random.
const CODEX = ['019b6a10-4c1e-7a03-9d51-0f6e2b7c8d11', '019b6a10-9e77-7c42-8b20-5a1d3c4e6f22'];
const CLAUDE = '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b';

function setup(opts) {
  const m = makeVault(opts);
  const as = (sid) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', sid, ...args], { cwd: m.code, home: m.t, env: { MDV_SECOND_BRAIN_CONFIG: m.cfgFile }, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  const brain = as(CLAUDE);
  const ok = async (...args) => {
    const r = await brain(...args);
    assert.equal(r.code, 0, r.err);
    return r;
  };
  return { ...m, as, brain, ok };
}

const own = (m, sid) => daily.ownState(m.vault, 'en', sid);
const status = (file) => tasks.readNote(file).data.status;

// --- 1: sessions whose ids begin alike ---

test('1 a Claude Code id keeps its first 8 characters; ids that begin alike have names of their own', () => {
  assert.equal(daily.shortId(CLAUDE), '5e1f0a2b');
  assert.equal(daily.shortId('abcd1234'), 'abcd1234');
  const [a, b] = CODEX.map(daily.shortId);
  assert.notEqual(a, b);
  assert.match(a, /^019b6a10-[0-9a-f]{6}$/);
  assert.notEqual(daily.shortId('nightly-build'), daily.shortId('nightly-review'));
});

test('1 two Codex sessions of the same minute keep their own checkpoint, steps, resources and hand-offs', async () => {
  const m = setup();
  const [a, b] = CODEX.map(m.as);
  await a('checkpoint', '--status', 'parser');
  await b('checkpoint', '--status', 'installer');
  assert.match(own(m, CODEX[0]), /Status: parser/);
  assert.match(own(m, CODEX[1]), /Status: installer/);
  assert.equal((await a('claim', 'vm')).code, 0);
  assert.equal((await b('claim', 'vm')).code, 9);
  assert.equal((await b('release', 'vm')).code, 9);
  await a('step', 'start', 'build');
  await b('step', 'start', 'review');
  assert.deepEqual(steps.read(m.vault).map((s) => [s.name, s.end]), [['build', null], ['review', null]]);
  await a('hand-off', 'add', 'Check the import', '--text', 'rows twice');
  const waiting = (sid) => require('../scripts/lib/papers').waitingLine(m.ctx, sid);
  assert.equal(waiting(CODEX[0]), null);
  assert.match(waiting(CODEX[1]), /Check the import/);
  assert.equal((await a('recap', '--by-session', '--json')).json().sessions.length, 2);
});

test('1 a section written before under the short name goes on, unless two sessions could own it', async () => {
  const m = setup();
  const now = new Date();
  const old = `# x\n\n## 09:00 — Session\n<!-- brain:session:019b6a10 -->\n- Status: half done\n- Next: —\n- Open: —\n\nLog:\n- 09:00 started\n<!-- /brain:session:019b6a10 -->\n`;
  write(daily.dailyPath(m.vault, now), old);
  const state = require('../scripts/lib/state');
  state.markCliWrite(m.vault, CODEX[0]);
  assert.match(own(m, CODEX[0]), /half done/);
  await m.as(CODEX[0])('checkpoint', '--next', 'tests');
  assert.equal(daily.sessionsIn(read(daily.dailyPath(m.vault, now))).length, 1);
  state.markCliWrite(m.vault, CODEX[1]);
  assert.equal(own(m, CODEX[1]), null);
  assert.equal(own(m, CODEX[0]), null);
});

test('1 the section a session had under the short name is not shown to it as another session’s', () => {
  const m = setup();
  daily.ensureSessionSection(m.vault, 'en', '019b6a10', new Date(2026, 9, 20, 9));
  assert.equal(daily.lastSessionState(m.vault, CODEX[0]), null);
  assert.match(daily.lastSessionState(m.vault, CLAUDE), /^2026-10-20/);
});

// --- 2: a filled export read twice ---

const ops = (m) => questions.list(m.ctx, { to: 'Ops', all: true }).map((q) => [q.project, q.answer]);

test('2 an export read again never answers the same question of another project', () => {
  const m = setup();
  for (const project of ['shop', 'blog', undefined]) questions.add(m.ctx, { to: 'Ops', text: 'Who signs?', project });
  const text = questions.exportText(m.ctx, { to: 'Ops' }).replace(/(## shop\n\n1\. Who signs\?\n {3}Answer:)/, '$1 Ann');
  const twice = [1, 2].map(() => questions.importAnswers(m.ctx, { to: 'Ops', text }));
  assert.deepEqual(twice.map((r) => r.answered.map((a) => a.project)), [['shop'], []]);
  assert.deepEqual(twice[1].already, ['Who signs?']);
  assert.deepEqual(ops(m), [['shop', 'Ann'], ['blog', null], [null, null]]);
});

test('2 a file that does not say which project it is about answers nothing when two could be meant', async () => {
  const m = setup();
  for (const project of ['shop', 'blog']) questions.add(m.ctx, { to: 'Ops', text: 'Who signs?', project });
  questions.add(m.ctx, { to: 'Ops', text: 'Which port?', project: 'blog' });
  const file = join(m.t, 'back.md');
  write(file, '1. Who signs?\n   Answer: Ann\n2. Which port?\n   Answer: 443\n');
  const dry = await m.ok('question', 'import', file, '--to', 'Ops', '--dry-run', '--json');
  const r = await m.ok('question', 'import', file, '--to', 'Ops', '--json');
  assert.deepEqual(dry.json(), r.json());
  assert.deepEqual(r.json().unclear, [{ text: 'Who signs?', projects: ['shop', 'blog'] }]);
  assert.deepEqual(ops(m), [['shop', null], ['blog', null], ['blog', '443']]);
  assert.match((await m.ok('question', 'import', file, '--to', 'Ops')).text, /which project\?.*\n- Who signs\? \(shop, blog\)/);
});

test('2 a heading of another project of the group is not a way to a question', () => {
  const m = setup();
  questions.add(m.ctx, { to: 'Ops', text: 'Who signs?', project: 'blog' });
  questions.add(m.ctx, { to: 'Ops', text: 'Which port?', project: 'shop' });
  const r = questions.importAnswers(m.ctx, { to: 'Ops', text: '## shop\n\n1. Who signs?\n   Answer: Ann\n' });
  assert.deepEqual([r.answered, r.unmatched], [[], ['Who signs?']]);
});

// --- 3: checkpoint --open ---

test('3 checkpoint --open keeps its text, alone and with the others, in both languages', async () => {
  for (const [lang, label] of [['en', 'Open'], ['it', 'Aperto']]) {
    const m = setup({ lang });
    const line = () => new RegExp(`^- ${label}: (.*)$`, 'm').exec(read(daily.dailyPath(m.vault, new Date())))[1];
    await m.ok('checkpoint', '--open', 'who signs');
    assert.equal(line(), 'who signs');
    await m.ok('checkpoint', '--status', 'ready', '--open', 'the port', '--log', 'x');
    assert.equal(line(), 'the port');
    await m.ok('checkpoint', '--open=the name');
    assert.equal(line(), 'the name');
  }
});

test('3 checkpoint writes nothing when a value is missing or text is left over', async () => {
  const m = setup();
  await m.ok('checkpoint', '--status', 'one');
  const file = daily.dailyPath(m.vault, new Date());
  const before = read(file);
  for (const args of [['--status', 'two', '--open'], ['--status', 'two', '--open', ''], ['--open', '--status', 'two'], ['--status', 'two', 'words'], ['--status', 'two', '--log']]) {
    const r = await m.brain('checkpoint', ...args);
    assert.equal(r.code, 2, args.join(' '));
    assert.equal(read(file), before, args.join(' '));
  }
  assert.match((await m.brain('checkpoint', '--open', '')).err, /"—"/);
  await m.ok('idea', 'add', 'Dark mode');
  assert.match((await m.ok('idea', 'list', '--open')).text, /Dark mode/);
});

// --- 4 and 15: project rename ---

async function withGraph(m, name = 'app') {
  await m.ok('project', 'add', name);
  write(join(m.code, 'g.json'), JSON.stringify({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }] }));
  write(join(m.code, 'reader.js'), "process.stdout.write(require('fs').readFileSync('g.json', 'utf8'));");
  await m.ok('graph', 'setup', '--project', name, '--reader', 'node reader.js', '--dir', m.code, '--start', 'a');
  await m.ok('graph', 'build', '--project', name);
  await m.ok('rule', 'add', 'b needs a', '--link', 'a -> b', '--project', name);
  await m.ok('switch', 'add', 'price', '--placeholder', '--project', name);
  await m.ok('task', 'add', 'Move b', '--project', name, '--touches', 'a');
}
const cut = async (m, name) => {
  write(join(m.code, 'g.json'), JSON.stringify({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [] }));
  await m.ok('graph', 'build', '--project', name);
};

test('4 a renamed project keeps its rules, switches, questions, graph and the build its cards are compared with', async () => {
  const m = setup();
  await withGraph(m);
  questions.add(m.ctx, { to: 'Ops', text: 'Who signs?', project: 'app' });
  questions.add(m.ctx, { to: 'Ops', text: 'Is it · project: app?', project: 'other' });
  assert.match((await m.ok('project', 'rename', 'app', 'shop', '--dry-run')).text, /graph/);
  assert.equal((await m.ok('check', 'app', '--json')).json().placeholders.length, 1);
  await m.ok('project', 'rename', 'app', 'shop');
  await cut(m, 'shop');
  const now = (await m.ok('check', 'shop', '--json')).json();
  assert.deepEqual([now.failed, now.placeholders.length], [1, 1]);
  const was = (await m.ok('check', 'app', '--json')).json();
  assert.deepEqual([was.failed, was.placeholders.length], [0, 0]);
  assert.deepEqual(questions.list(m.ctx, { to: 'Ops' }).map((q) => q.project), ['shop', 'other']);
  assert.match((await m.ok('task', 'done', 'Move b')).text, /graph: - a → gives → b/);
  assert.ok(!fs.existsSync(join(m.vault, '.brain', 'graphs', 'app')));
});

test('4 nothing moves when the new name already has a graph', async () => {
  const m = setup();
  await withGraph(m);
  await m.ok('graph', 'setup', '--project', 'shop', '--reader', 'node reader.js', '--dir', m.code);
  const r = await m.brain('project', 'rename', 'app', 'shop');
  assert.equal(r.code, 6);
  assert.match(r.err, /graph/);
  assert.ok(fs.existsSync(join(m.vault, '20_Projects', 'app.md')));
});

test('4 a rename that fails gives the graph back; one that failed after the notes moved does not', async (t) => {
  const rename = require('../scripts/lib/rename');
  const whole = rename.applyRename;
  t.after(() => (rename.applyRename = whole));
  const stop = () => {
    throw new Error('stopped');
  };
  for (const [apply, name] of [[stop, 'app'], [(...a) => stop(whole(...a)), 'shop']]) {
    const m = setup();
    await withGraph(m);
    rename.applyRename = apply;
    assert.notEqual((await m.brain('project', 'rename', 'app', 'shop')).code, 0);
    rename.applyRename = whole;
    assert.deepEqual(Object.keys(JSON.parse(read(m.cfgFile)).workspaces.w.graphs), [name]);
    assert.deepEqual(fs.readdirSync(join(m.vault, '.brain', 'graphs')), [name]);
    assert.ok(fs.existsSync(join(m.vault, '20_Projects', `${name}.md`)));
  }
});

test('4 in a brain of a folder a rename keeps the consent to run the reader, and gives none', async () => {
  for (const agreed of [true, false]) {
    const m = setup();
    const dir = join(m.t, 'cloned');
    const file = require('../scripts/lib/locate').folderConfigFile(dir);
    const here = async (...args) => {
      const o = io();
      return { code: await main(['--session', CLAUDE, ...args], { cwd: dir, home: m.t, env: { MDV_SECOND_BRAIN_CONFIG: m.cfgFile }, ...o }), err: o.errText() };
    };
    write(join(dir, 'g.json'), JSON.stringify({ nodes: [{ id: 'a' }], edges: [] }));
    write(join(dir, 'reader.js'), "process.stdout.write(require('fs').readFileSync('g.json', 'utf8'));");
    await here('init', 'own', '--config-here', '--language', 'en');
    await here('project', 'add', 'app');
    if (agreed) assert.equal((await here('graph', 'setup', '--project', 'app', '--reader', 'node reader.js')).code, 0);
    else {
      const cfg = JSON.parse(read(file));
      cfg.workspaces.own.graphs = { app: { reader: 'node reader.js', dir: '.', start: [], all: [], end: [] } };
      write(file, JSON.stringify(cfg));
    }
    const r = await here('project', 'rename', 'app', 'shop');
    assert.equal(r.code, 0, r.err);
    const b = await here('graph', 'build', '--project', 'shop');
    assert.equal(b.code, agreed ? 0 : 2, b.err);
    if (!agreed) assert.match(b.err, /came with the folder/);
  }
});

test('15 links with a path follow a renamed project; the ones to other notes stay', async () => {
  const m = setup();
  await m.ok('project', 'add', 'alpha');
  write(join(m.vault, '20_Projects', 'alpha', 'Steps.md'), '# Steps\n');
  write(join(m.vault, '80_Assets', 'alpha', 'Steps.md'), '# Other steps\n');
  write(join(m.vault, '80_Assets', 'alpha.md'), '# Not the project\n');
  const links = join(m.vault, '10_Notes', 'Links.md');
  write(links, '[[20_Projects/alpha/Steps|how]] [[20_projects/alpha/Steps.md#Two]] ![[20_Projects/alpha/Steps#Two|x]] [[20_Projects/alpha]] [[80_Assets/alpha/Steps]] [[80_Assets/alpha]] [[Steps]] [[alpha]]\n');
  await m.ok('project', 'rename', 'alpha', 'omega');
  assert.equal(read(links), '[[20_Projects/omega/Steps|how]] [[20_Projects/omega/Steps.md#Two]] ![[20_Projects/omega/Steps#Two|x]] [[20_Projects/omega]] [[80_Assets/alpha/Steps]] [[80_Assets/alpha]] [[Steps]] [[omega]]\n');
});

// --- 5: recap of one project ---

test('5 recap --project --since names the notes of that project only, however many others changed', async () => {
  const m = setup();
  write(join(m.vault, '20_Projects', 'shop.md'), '# shop\n');
  write(join(m.vault, '20_Projects', 'shop', 'Reports', 'Prices.md'), '# Prices\n');
  write(join(m.vault, '10_Notes', 'Loose.md'), '---\nproject: "[[shop]]"\n---\n# Loose\n');
  write(join(m.vault, '10_Notes', 'Nobody.md'), '# Nobody\n');
  for (const f of ['20_Projects/shop.md', '20_Projects/shop/Reports/Prices.md', '10_Notes/Loose.md']) fs.utimesSync(join(m.vault, f), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  for (let i = 0; i < 35; i++) write(join(m.vault, '20_Projects', 'blog', 'Reports', `Blog ${i}.md`), '# x\n');
  const since = ['--since', '2026-01-01'];
  const r = await m.ok('recap', '--project', 'Shop', ...since, '--json');
  assert.deepEqual(r.json().notes.sort(), ['10_Notes/Loose.md', '20_Projects/shop.md', '20_Projects/shop/Reports/Prices.md']);
  assert.doesNotMatch((await m.ok('recap', '--project', 'shop', ...since)).text, /[Bb]log/);
  assert.equal(recap.notesChanged(m.vault, new Date(0)).length, 30);
});

// --- 6: what check could not check ---

test('6 check says which rules it could not check, and why', async () => {
  const m = setup();
  await withGraph(m);
  const check = async () => (await m.ok('check', 'app', '--json')).json();
  assert.deepEqual([(await check()).complete, (await check()).unchecked], [true, []]);
  const dir = join(m.vault, '.brain', 'graphs', 'app');
  const [build] = JSON.parse(read(join(dir, 'index.json')));
  write(join(dir, `${build.id}.json.gz`), 'not gzip');
  let r = await check();
  assert.deepEqual([r.complete, r.failed], [false, 0]);
  assert.deepEqual(r.unchecked, [{ project: 'app', rule: 'b needs a', link: 'a -> b', why: 'graph-lost' }]);
  write(join(dir, 'index.json'), '[]');
  r = await check();
  assert.deepEqual([r.complete, r.unchecked[0].why], [false, 'no-graph']);
  assert.match((await m.ok('check', 'app')).text, /not checked: 1 rule.*graph build/);
  await m.ok('graph', 'setup', '--project', 'app', '--remove');
  assert.equal((await check()).complete, false);
  await m.ok('rule', 'done', '1');
  assert.equal((await check()).complete, true);
});

// --- 7: a guessed need ---

test('7 a node only a guess asks for is no hole; a certain need makes it one', () => {
  const nodes = [{ id: 'a', start: true }, { id: 'b' }, { id: 'c' }, { id: 'x' }];
  const holes = (...edges) => graph.holes(graph.normalize({ nodes, edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, ...edges] }), { end: ['b', 'c'] });
  const guess = { from: 'x', to: 'b', sure: false };
  const ids = (l) => l.map((n) => n.id);
  let h = holes(guess);
  assert.deepEqual([ids(h.unreachable), ids(h.guessed), ids(h.doubtful)], [[], ['x'], []]);
  h = holes(guess, { from: 'x', to: 'c' });
  assert.deepEqual([ids(h.unreachable), ids(h.guessed), h.unreachable[0].asks], [['x'], [], ['c']]);
  assert.deepEqual(ids(holes({ ...guess, on: false }).guessed), []);
});

// --- 8: a step left open ---

test('8 a step left open past 12 hours stays out of the totals when the next one starts', () => {
  const { vault } = setup();
  const at = (h, min = 0) => new Date(2026, 10, 12, h, min);
  const run = (session, hours, min) => {
    steps.start(vault, { session, name: 'build', now: at(0) });
    const r = steps.start(vault, { session, name: 'review', now: at(hours, min) });
    const tl = steps.timeline(steps.read(vault).filter((s) => s.session === session), { from: at(0), now: at(hours + 1, min) });
    return { ...r, tl, totals: Object.fromEntries(tl.totals) };
  };
  const over = run('a', 12, 1);
  assert.deepEqual(Object.keys(over.totals), ['review']);
  assert.match(steps.text(over.tl, { title: 't' }), /\? +build \(not ended\)/);
  assert.equal(over.ended.end, null);
  assert.equal(run('b', 12, 0).totals.build, 12 * 3600000);
  // the end of a step is the word of who did it, however long it took
  steps.start(vault, { session: 'c', name: 'import', now: at(0) });
  assert.equal(steps.end(vault, { session: 'c', now: at(15) }).end, at(15).toISOString());
  assert.equal(steps.end(vault, { session: 'a', now: at(14) }).name, 'review');
});

test('8 the CLI says a step was left open, without a made up time', async () => {
  const m = setup();
  const at = (h) => new Date(2026, 10, 12, h);
  steps.start(m.vault, { session: daily.shortId(CLAUDE), name: 'build', now: at(1) });
  const o = io();
  assert.equal(await main(['--config', m.cfgFile, '--session', CLAUDE, 'step', 'start', 'review'], { cwd: m.code, ...o, now: at(20) }), 0);
  assert.match(o.text(), /^not ended: build/);
});

// --- 9: private notes ---

const PRIVATE = 'Draft.local';
function privateCard(m, dir = 'Tasks', front = 'type: task\nstatus: todo\n') {
  const file = join(m.vault, '20_Projects', 'shop', dir, `${PRIVATE}.md`);
  write(file, `${front ? `---\n${front}---\n` : ''}# Draft\n\n## Status\n\nsecretstate\n\n## Log\n\n${Array.from({ length: 120 }, (_, i) => `- line ${i} ${'words '.repeat(12)}`).join('\n')}\n`);
  return file;
}
const everything = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? everything(join(dir, e.name)) : [join(dir, e.name)]));

test('9 the upkeep never reads a private note into another file', async () => {
  for (const [dir, front] of [['Tasks', 'type: task\nstatus: todo\n'], ['Issues', 'type: issue\nstatus: in-progress\n'], ['Features', 'type: feature\nlifecycle: proposed\n'], ['Tasks', ''], ['Tasks', 'type: task\nstatus: completed\ncompleted_at: 2026-01-01\n'], ['.', '']]) {
    const m = setup();
    const file = privateCard(m, dir, front);
    await m.ok('task', 'add', 'Plain', '--project', 'shop');
    const before = read(file);
    await m.ok('index');
    await m.ok('index');
    assert.equal(read(file), before, dir);
    for (const f of everything(m.vault)) if (f !== file) assert.ok(!f.includes(PRIVATE) && !/Draft|secretstate|line 3 words/.test(read(f)), `${dir}: ${f}`);
    assert.doesNotMatch((await m.ok('context', '--project', 'shop')).text, /Draft|secretstate/);
    assert.doesNotMatch((await m.ok('recap', '--month', '--date', '2026-01-10')).text, /Draft/);
    assert.match(read(m.board), /\[\[Plain\]\]/);
  }
});

test('9 a card typed for a private note changes nothing in it and makes no note', async () => {
  const m = setup();
  const file = privateCard(m);
  const before = read(file);
  write(m.board, read(m.board).replace('## Completed\n', `## Completed\n\n- [x] [[${PRIVATE}]]\n- [x] [[Gone.local]]\n`));
  await m.ok('index');
  assert.equal(read(file), before);
  assert.ok(fs.existsSync(file) && !everything(m.vault).some((f) => f.includes('Gone')));
  const r = await m.brain('task', 'done', PRIVATE);
  assert.equal(r.code, 2);
  assert.match(r.err, /private/);
  assert.equal(read(file), before);
  const pub = require('../scripts/lib/publicboard').collect(m.ctx);
  assert.doesNotMatch(JSON.stringify(pub.lanes || pub), /local/);
});

test('9 a log an older version took out of a private note is never committed', { skip: !git.available() }, () => {
  const m = setup({ gitMode: 'per-workspace' });
  write(join(m.vault, '90_Archive', 'shop', 'Tasks', `${PRIVATE} — Log.md`), 'x\n');
  write(join(m.vault, '10_Notes', 'Open.md'), 'x\n');
  const changed = git.changedPaths(m.vault, '.');
  assert.ok(changed.includes('10_Notes/Open.md'));
  assert.ok(!changed.some((f) => f.includes(PRIVATE)));
  git.run(m.vault, ['add', '-f', '--all']);
  assert.deepEqual(git.trackedPrivate(m.vault, '.').filter((f) => f.includes('90_Archive')).length, 1);
});

test('9 a title that ends in .local makes an ordinary note, found by that title', async () => {
  const m = setup();
  await m.ok('task', 'add', 'Rename printer.local');
  await m.ok('task', 'done', 'Rename printer.local');
  assert.equal(status(join(m.vault, '10_Notes', 'Tasks', 'Rename printer local.md')), 'completed');
});

// --- 10: a title typed on another project's board ---

const typeOn = (file, lane, text) => write(file, read(file).replace(`## ${lane}\n`, `## ${lane}\n\n${text}\n`));

test('10 a title typed on a project’s own board never moves the card of another project', async () => {
  const m = setup();
  await m.ok('task', 'add', 'Compile', '--project', 'alpha');
  await m.ok('project', 'split', 'beta');
  const beta = join(m.vault, '00_Inbox', 'beta', 'beta Plan.md');
  typeOn(beta, 'Completed', '- [x] Compile');
  const file = tasks.findNote(m.vault, 'Compile');
  const [text, note] = [read(beta), read(file)];
  for (let i = 0; i < 2; i++) {
    const r = (await m.ok('task', 'sync', '--json')).json();
    assert.equal(r.statusChanged, 0);
    assert.equal(r.conflicts.length, 1);
  }
  assert.deepEqual([read(beta), read(file)], [text, note]);
  assert.match((await m.ok('task', 'sync')).text, /beta Plan.*Compile.*alpha/);
  assert.match((await m.ok('index')).text, /Compile.*alpha/);
});

test('10 a title typed on the main board still finds its note', async () => {
  const m = setup();
  await m.ok('task', 'add', 'Compile', '--project', 'alpha');
  write(m.board, read(m.board).replace('- [ ] [[Compile]]', '').replace('## Completed\n', '## Completed\n\n- [x] Compile\n'));
  await m.ok('task', 'sync');
  assert.equal(status(tasks.findNote(m.vault, 'Compile')), 'completed');
});

// --- 11: two cards of one note ---

test('11 moving a card that is there twice keeps what is written under and on both', async () => {
  const m = setup();
  await m.ok('task', 'add', 'Package');
  write(m.board, read(m.board).replace('- [ ] [[Package]]', '- [ ] [[Package]] #fast\n\t- [ ] one\n\t- [ ] same'));
  typeOn(m.board, 'Completed', '- [x] [[Package|The parcel]] #internal @{2026-05-01}\n\t- [ ] two\n\t- [ ] same');
  await m.ok('task', 'move', 'Package', 'in-progress');
  const text = read(m.board);
  assert.equal(text.match(/\[\[Package/g).length, 1);
  for (const x of ['#fast', '- [ ] one', '- [ ] two', 'The parcel', '#internal', '@{2026-05-01}']) assert.ok(text.includes(x), x);
  const lane = board.findLaneByStatus(board.parseBoard(text), 'in-progress');
  assert.equal(board.cards(lane).length, 1);
  assert.ok(lane.lines.join('\n').includes('- [ ] two'));
});

test('11 a copy with nothing of its own adds nothing', async () => {
  const m = setup();
  await m.ok('task', 'add', 'Package');
  write(m.board, read(m.board).replace('- [ ] [[Package]]', '- [ ] [[Package]]\n\t- one\n- [ ] [[Package]]\n\t- one'));
  await m.ok('task', 'done', 'Package');
  assert.match(read(m.board), /## Completed\n\n- \[x\] \[\[Package\]\]\n\t- one\n\n/);
});

test('11 a finished card that is there twice goes to the archive once, with both', () => {
  const m = setup();
  write(join(m.vault, '10_Notes', 'Tasks', 'Package.md'), '---\ntype: task\nstatus: completed\ncompleted_at: 2026-01-01\n---\n# Package\n');
  typeOn(m.board, 'Completed', '- [x] [[Package]]\n\t- one\n- [x] [[Package]]\n\t- two');
  assert.deepEqual(tasks.archiveDone(m.ctx), ['Package']);
  const arch = read(join(m.vault, '90_Archive', 'Plan Archive.md'));
  assert.ok(arch.includes('- one') && arch.includes('- two'));
});

// --- 12: the same idea twice ---

test('12 the same idea under two projects is archived under both, and a second try adds nothing', () => {
  const m = setup();
  const file = join(m.vault, '00_Inbox', 'Ideas.md');
  const line = '- [x] Dark mode ✅ 2025-01-01';
  const inbox = `# Ideas\n\n## alpha\n\n${line}\n${line}\n\n## beta\n\n${line}\n`;
  write(file, inbox);
  const count = () => read(join(m.vault, '90_Archive', 'Ideas Archive.md')).split(/^## /m).slice(1).map((s) => [s.split('\n')[0], s.split(line).length - 1]);
  assert.equal(ideas.archiveIdeas(m.ctx, new Date(2026, 1, 1), 14), 3);
  assert.deepEqual(count(), [['alpha', 2], ['beta', 1]]);
  assert.doesNotMatch(read(file), /Dark mode/);
  // stopped after the archive was written: the inbox still holds them
  write(file, inbox);
  ideas.archiveIdeas(m.ctx, new Date(2026, 1, 1), 14);
  assert.deepEqual(count(), [['alpha', 2], ['beta', 1]]);
});

// --- 13 and 14: the board as the Kanban plugin writes it ---

test('13 a lane with a card limit is the lane it says; its title stays as written', async () => {
  const m = setup();
  await m.ok('task', 'add', 'Compile');
  write(m.board, read(m.board).replace('- [ ] [[Compile]]\n', '').replace('## In Progress\n', '## In Progress (5)\n\n- [ ] [[Compile]]\n').replace('## Completed\n', '## Done (2)\n').replace('## Discarded', '## Review (5)\n\n## Discarded'));
  await m.ok('task', 'sync');
  assert.equal(status(tasks.findNote(m.vault, 'Compile')), 'in-progress');
  await m.ok('task', 'done', 'Compile');
  await m.ok('task', 'move', 'Compile', 'in-progress');
  assert.deepEqual(board.parseBoard(read(m.board)).lanes.map((l) => l.title), ['ToDo', 'In Progress (5)', 'Done (2)', 'Review (5)', 'Discarded']);
  assert.equal(board.laneStatus('Review (5)'), null);
});

test('14 a card moves with what is indented under it, also past a blank line', async () => {
  const m = setup();
  await m.ok('task', 'add', 'Upload');
  await m.ok('task', 'add', 'Other');
  const card = '[[Upload]]\n  first\n\n  second\n\n\n  third';
  write(m.board, read(m.board).replace('[[Upload]]', `${card}\n\nmy own line`));
  await m.ok('task', 'done', 'Upload');
  const lanes = board.parseBoard(read(m.board)).lanes;
  assert.ok(lanes[2].lines.join('\n').includes(card));
  const todo = lanes[0].lines.join('\n');
  assert.ok(todo.includes('my own line') && todo.includes('[[Other]]'));
  assert.doesNotMatch(todo, /first|second|third/);
});

// --- 16: a file read in part ---

test('16 a text missing from the part that was read is not said to be missing', async () => {
  const m = setup();
  const rule = { id: 'old', glob: 'big.txt', op: 'lacks', pattern: 'OLDNAME' };
  const big = 'a'.repeat(1024 * 1024);
  const at = (text) => {
    write(join(m.code, 'big.txt'), text);
    return playbooks.evaluate(m.code, rule);
  };
  assert.deepEqual(at(`${big}OLDNAME`), { ok: false, failing: [], unsure: ['.'] });
  assert.deepEqual(at(`OLDNAME${big}`), { ok: false, failing: ['.'] });
  assert.deepEqual(at(big), { ok: true, failing: [] });
  write(join(m.vault, '10_Notes', 'Family.md'), '---\ntype: playbook\n---\n- `old` — `big.txt` lacks `OLDNAME`\n');
  write(join(m.vault, '20_Projects', 'code.md'), '---\ntype: project\nplaybooks: ["[[Family]]"]\n---\n# code\n');
  at(`${big}OLDNAME`);
  const [r] = playbooks.run(m.vault, playbooks.hubData(m.vault, 'code'), m.code);
  assert.deepEqual([r.failed, r.unchecked], [[], [{ id: 'old', units: ['.'] }]]);
  assert.match(playbooks.contextLine([r]), /1 not checked/);
  const waived = playbooks.run(m.vault, { playbooks: ['[[Family]]'], waive: ['old@.'] }, m.code)[0];
  assert.deepEqual(waived.unchecked, []);
});

// --- 17: the lock of a long command ---

const age = (file, s) => fs.utimesSync(file, new Date(Date.now() - s * 1000), new Date(Date.now() - s * 1000));

test('17 a command still at work keeps the vault past ten minutes', async () => {
  const m = setup();
  const file = join(m.vault, '.brain', 'lock');
  const holder = spawn(process.execPath, ['-e', `require(${JSON.stringify(require.resolve('../scripts/lib/lock'))}).withLock(process.argv[1], () => { process.stdout.write('in'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000); })`, m.vault], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(holder.stdout, 'data');
    age(file, 1200);
    assert.throws(() => lock.withLock(m.vault, () => 1, { timeoutMs: 1 }), /vault-locked/);
  } finally {
    holder.kill();
    await once(holder, 'exit');
  }
  age(file, 1200);
  assert.equal(lock.withLock(m.vault, () => 2, { timeoutMs: 1000 }), 2);
});

test('17 a number another program has by now does not hold the vault', () => {
  const m = setup();
  const file = join(m.vault, '.brain', 'lock');
  lock.withLock(m.vault, () => {
    const mine = JSON.parse(read(file));
    assert.equal(mine.pid, process.pid);
    write(file, JSON.stringify({ ...mine, at: Date.now() - 86400000 }));
  });
  assert.ok(fs.existsSync(file), 'not ours any more: left there');
  age(file, 1200);
  // a busy machine may need more than one try to say when that program started
  assert.equal(lock.withLock(m.vault, () => 3, { timeoutMs: 60000 }), 3);
});

test('17 a system too slow to say when the holder started does not free the vault', () => {
  const m = setup();
  const file = join(m.vault, '.brain', 'lock');
  const cp = require('node:child_process');
  const lib = require.resolve('../scripts/lib/lock');
  const real = cp.spawnSync;
  const kept = require.cache[lib];
  let answer = { status: null, stdout: '', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
  cp.spawnSync = () => answer;
  delete require.cache[lib];
  try {
    const fresh = require(lib);
    const text = JSON.stringify({ ...JSON.parse(fresh.withLock(m.vault, () => read(file))), at: Date.now() - 1200000 });
    write(file, text);
    age(file, 1200);
    assert.throws(() => fresh.withLock(m.vault, () => 1, { timeoutMs: 1 }), /vault-locked/);
    assert.equal(read(file), text);
    // nothing on this system can ever tell: the lock is not kept for good
    answer = { status: null, stdout: '', error: Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' }) };
    assert.equal(fresh.withLock(m.vault, () => 2, { timeoutMs: 1000 }), 2);
  } finally {
    cp.spawnSync = real;
    require.cache[lib] = kept;
  }
});

test('17 a lock someone else took meanwhile is not removed', () => {
  const m = setup();
  const file = join(m.vault, '.brain', 'lock');
  lock.withLock(m.vault, () => write(file, 'theirs'));
  assert.equal(read(file), 'theirs');
});
