'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { read, write, makeVault, io } = require('./helpers');
const { main } = require('../scripts/brain');
const hook = require('../scripts/hook');
const git = require('../scripts/lib/git');
const secrets = require('../scripts/lib/secrets');
const { loadConfig } = require('../scripts/lib/config');

const skip = !git.available();
const runner = (w, cwd = w.code, more = {}) => async (...args) => {
  const o = io();
  const code = await main(['--config', w.cfgFile, ...args], { cwd, ...more, ...o });
  return { code, text: o.text(), err: o.errText() };
};

// --- secrets ---

const VALUE = ['S3cret', 'Phrase', '99x'].join('');

test('a bot token, a password without "=" and a user / password pair stop the commit', () => {
  const bot = ['1234567890', 'AAHq3ZxW9bT7kLmN2pRsV5yEuC8dFgJ0aB1'].join(':');
  for (const line of [bot, `bot ${bot}.`, `pw \`${VALUE}\``, `pass ${VALUE}`, `password ${VALUE}`, `- login: admin / ${VALUE}`, `utente / ${VALUE}`, `user "someone" / \`${VALUE}\``]) {
    assert.equal(secrets.scan(line).length, 1, line);
  }
});

test('ordinary prose about users, passwords and tokens is not a secret', () => {
  for (const line of [
    'the user / password form is on the login page', 'password reset for each user', 'pass the token to the next step', 'pass 2 of 3: OAuth2 support',
    'iPhone / Android14 / Windows11', 'the login works on macOS / Windows10', 'pw and pass, also without a sign', 'token 9add551f0c1d2e3f4a5b', 'meeting at 12:30, ratio 1234567890:12',
    'pass `--dry-run` first', 'the password is in {{secret:DB_PASSWORD}}', 'user / admin / guest roles', 'pass scripts/lib/Secrets2.js to it',
  ]) assert.deepEqual([...secrets.scan(line), ...secrets.doubts(line)], [], line);
});

test('a long mixed string next to login, user, token or key is only a doubt', () => {
  const long = ['q7Zk2LmX', '9vBt4RwY', 's1Np'].join('');
  for (const line of [`token ${long}`, `la chiave del server è ${long}`, `login ${long}`]) {
    assert.deepEqual(secrets.scan(line), [], line);
    assert.equal(secrets.doubts(line).length, 1, line);
  }
  assert.deepEqual(secrets.doubts(`build ${long}`), []);
  assert.deepEqual(secrets.doubts(`the key idea is written here ${'and so on '.repeat(8)}${long}`), []);
});

test('commit goes on with a doubt and says where it is, without quoting it', { skip }, async () => {
  const w = makeVault({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 't', email: 't@example.com' } } } });
  const long = ['q7Zk2LmX', '9vBt4RwY', 's1Np'].join('');
  write(join(w.vault, '10_Notes', 'Access.md'), `# Access\n\ntoken ${long}\n`);
  const r = await runner(w)('commit', '-m', 'x');
  assert.equal(r.code, 0);
  assert.match(r.text, /10_Notes\/Access\.md:3/);
  assert.ok(!r.text.includes(long));
});

// --- the state of a card ---

const stateOf = (w, name, kind = 'Tasks') => /## (?:Status|Stato)\r?\n([^\r\n]*)/.exec(read(join(w.vault, '10_Notes', kind, `${name}.md`)))[1];

test('the stock state of a card follows its lane; a written one never changes', async () => {
  for (const [lang, stock] of [['en', /not started/], ['it', /non iniziato/]]) {
    const w = makeVault({ lang });
    const run = runner(w);
    await run('task', 'add', 'One');
    assert.match(stateOf(w, 'One'), stock);
    await run('task', 'move', 'One', 'in-progress');
    assert.doesNotMatch(stateOf(w, 'One'), stock);
    const doing = stateOf(w, 'One');
    await run('task', 'done', 'One');
    assert.notEqual(stateOf(w, 'One'), doing);
    await run('task', 'move', 'One', 'todo');
    assert.match(stateOf(w, 'One'), stock);
    await run('task', 'add', 'Two', '--status', 'in-progress');
    assert.doesNotMatch(stateOf(w, 'Two'), stock);
    await run('issue', 'add', 'Three');
    await run('issue', 'done', 'Three');
    assert.doesNotMatch(stateOf(w, 'Three', 'Issues'), /investigated|indagare/);
    await run('task', 'add', 'Four');
    await run('note', 'status', 'Four', 'Half of it works.');
    await run('task', 'done', 'Four');
    assert.equal(stateOf(w, 'Four'), 'Half of it works.');
  }
});

test('a card dragged on the board, in a CRLF note, gets its state too', async () => {
  const w = makeVault();
  const run = runner(w);
  await run('task', 'add', 'Dragged');
  const f = join(w.vault, '10_Notes', 'Tasks', 'Dragged.md');
  fs.writeFileSync(f, read(f).replace(/\n/g, '\r\n'));
  const b = read(w.board);
  fs.writeFileSync(w.board, b.replace('- [ ] [[Dragged]]\n', '').replace(/(## In Progress\n+)/, '$1- [ ] [[Dragged]]\n'));
  await run('task', 'sync');
  assert.match(read(f), /status: in-progress/);
  assert.doesNotMatch(stateOf(w, 'Dragged'), /not started/);
});

// --- long titles ---

const LONG = 'Import of the monthly report with many words that go on and on until the limit (a parenthesis that never closes) ';

test('a long title is cut at a word, without an open bracket, and says so', async () => {
  const w = makeVault();
  const r = await runner(w)('--json', 'task', 'add', `${LONG}first`);
  const { name } = JSON.parse(r.text);
  assert.ok(name.length <= 100);
  assert.ok(LONG.startsWith(`${name} `), name);
  assert.doesNotMatch(name, /\(/);
  assert.match((await runner(w)('task', 'add', `${LONG}second`)).text, /shortened/);
});

test('two long titles alike up to the cut are two notes, each found by its own title', async () => {
  const w = makeVault();
  const run = runner(w);
  const a = JSON.parse((await run('--json', 'task', 'add', `${LONG}first`)).text);
  const b = JSON.parse((await run('--json', 'task', 'add', `${LONG}second`)).text);
  assert.equal(b.name, `${a.name} 2`);
  assert.equal((await run('task', 'add', `${LONG}first`)).code, 6);
  assert.equal((await run('task', 'done', `${LONG}second`)).code, 0);
  assert.match(read(b.file), /status: completed/);
  assert.match(read(a.file), /status: todo/);
});

test('a note cut in the middle of a word by an older version is still found by its title', async () => {
  const w = makeVault();
  const title = `${LONG}first`;
  const old = title.slice(0, 100).trim();
  write(join(w.vault, '10_Notes', 'Tasks', `${old}.md`), `---\ntype: task\ntitle: "${title}"\nstatus: todo\n---\n# ${title}\n`);
  assert.equal((await runner(w)('task', 'done', title)).code, 0);
  assert.match(read(join(w.vault, '10_Notes', 'Tasks', `${old}.md`)), /status: completed/);
  assert.equal((await runner(w)('task', 'add', title)).code, 6);
});

// --- doubles ---

test('the same open question is refused; for another project, or once closed, it is not', async () => {
  const w = makeVault();
  const run = runner(w);
  assert.equal((await run('question', 'add', 'Which colour?', '--to', 'QA')).code, 0);
  const again = await run('question', 'add', 'which  colour?', '--to', 'qa');
  assert.equal(again.code, 6);
  assert.match(again.err, /already open since \d{4}-/);
  assert.equal((await run('question', 'add', 'Which colour?', '--to', 'QA', '--project', 'site')).code, 0);
  await run('question', 'done', 'Which colour?', '--to', 'QA', '--answer', 'blue');
});

test('a card much like others is added, with the closest ones named', async () => {
  const w = makeVault();
  const run = runner(w);
  await run('task', 'add', 'Export the monthly invoices');
  await run('task', 'add', 'Rewrite the search page');
  const r = await run('task', 'add', 'Monthly invoices export button');
  assert.equal(r.code, 0);
  assert.match(r.text, /similar: "Export the monthly invoices" \[todo\]/);
  assert.doesNotMatch(r.text, /Rewrite/);
});

// --- worktrees ---

function repoWithWorktree(w, where) {
  const g = (d, ...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'pipe' });
  const app = join(w.code, 'app');
  fs.mkdirSync(app);
  g(app, 'init', '-q');
  g(app, 'commit', '-q', '--allow-empty', '-m', 'x');
  g(app, 'worktree', 'add', '-q', where);
  return { app, tree: join(app, where), g };
}

test('a git worktree is its main repo\'s project, in cards, context, status and bootstrap', { skip }, async () => {
  const w = makeVault();
  const { app, tree } = repoWithWorktree(w, '../app-feature');
  await runner(w, app)('project', 'add', 'app');
  fs.mkdirSync(join(tree, 'src'));
  await runner(w, join(tree, 'src'))('task', 'add', 'From the worktree');
  assert.ok(fs.existsSync(join(w.vault, '20_Projects', 'app', 'Tasks', 'From the worktree.md')));
  assert.match((await runner(w, tree)('context')).text, /project app —/);
  assert.doesNotMatch((await runner(w)('status')).text, /without hub/);
  assert.match((await runner(w)('bootstrap', '--dry-run')).text, /app-feature — excluded \(worktree\)/);
});

test('a worktree in a folder of worktrees too; one with a hub of its own keeps it; a submodule-like .git is a repo', { skip }, async () => {
  const w = makeVault();
  fs.mkdirSync(join(w.code, 'trees'));
  const { app, tree, g } = repoWithWorktree(w, '../trees/one');
  await runner(w, tree)('task', 'add', 'Nested');
  assert.ok(fs.existsSync(join(w.vault, '20_Projects', 'app', 'Tasks', 'Nested.md')));
  g(app, 'worktree', 'add', '-q', '../own');
  await runner(w)('project', 'add', 'own');
  await runner(w, join(w.code, 'own'))('task', 'add', 'Its own');
  assert.ok(fs.existsSync(join(w.vault, '20_Projects', 'own', 'Tasks', 'Its own.md')));
  write(join(w.code, 'sub', '.git'), 'gitdir: ../app/.git/modules/sub\n');
  await runner(w, join(w.code, 'sub'))('task', 'add', 'In a submodule');
  assert.ok(fs.existsSync(join(w.vault, '20_Projects', 'sub', 'Tasks', 'In a submodule.md')));
});

// --- init ---

test('init without a language changes nothing; --quick takes the system\'s', async () => {
  const w = makeVault();
  const dir = join(w.t, 'fresh');
  fs.mkdirSync(dir);
  const before = read(w.cfgFile);
  assert.equal((await runner(w, dir)('init', 'p2')).code, 4);
  assert.equal(read(w.cfgFile), before);
  const here = await runner(w, dir)('init', '--here');
  assert.equal(here.code, 4);
  assert.ok(!fs.existsSync(join(dir, 'SecondBrain')));
  const r = await runner(w, dir, { locale: 'it-IT' })('init', 'p2', '--quick');
  assert.equal(r.code, 0);
  assert.match(r.text, /language: it/);
  assert.equal(loadConfig(w.cfgFile).workspaces.p2.language, 'it');
});

// --- the Stop reminder ---

function stopSession() {
  const w = makeVault();
  const at = (m) => new Date(2026, 0, 5, 10, m);
  const ev = (e, m, extra = {}) => hook.run(e, { session_id: 'cccc3333-0000', cwd: w.code, ...extra }, { cfgFile: w.cfgFile, home: w.t, now: at(m) }).stdout;
  const cli = async (m, ...args) => main(['--config', w.cfgFile, '--session', 'cccc3333-0000', ...args], { cwd: w.code, now: at(m), ...io() });
  const edit = (m) => ev('post-tool', m, { tool_name: 'Write', tool_input: { file_path: join(w.code, 'a.txt') } });
  ev('session-start', 0);
  ev('prompt', 0);
  return { w, ev, cli, edit };
}

test('the Stop reminder names the cards the session wrote and asks for no second answer', async () => {
  const s = stopSession();
  await s.cli(1, 'task', 'add', 'Import page', '--status', 'in-progress');
  s.edit(50);
  const { reason } = JSON.parse(s.ev('stop', 51));
  assert.match(reason, /\[\[Import page\]\]/);
  assert.doesNotMatch(reason, /the active note/);
  assert.match(reason, /do not write it again/i);
});

test('Stop is silent soon after a checkpoint, and speaks when there was none', async () => {
  const s = stopSession();
  s.edit(1);
  assert.match(s.ev('stop', 2), /"block"/);
  await s.cli(3, 'checkpoint', '--log', 'x');
  s.edit(5);
  assert.equal(s.ev('stop', 6), '');
  assert.match(s.ev('stop', 40), /"block"/);
});

// --- messages ---

test('not found names the closest notes', async () => {
  const w = makeVault();
  const run = runner(w);
  await run('task', 'add', 'Parallel 3');
  await run('task', 'add', 'Something else');
  for (const args of [['show', 'Paralel 3'], ['task', 'done', 'Paralel 3'], ['note', 'status', 'Paralel 3', 'x']]) {
    const r = await run(...args);
    assert.equal(r.code, 2);
    assert.match(r.err, /not found: "Paralel 3".*Parallel 3/);
    assert.doesNotMatch(r.err, /Something else/);
  }
  assert.match((await run('show', 'Zzzz')).err, /^not found: "Zzzz"\n$/);
});

test('done on a closed card says since when', async () => {
  const w = makeVault();
  const run = runner(w);
  await run('task', 'add', 'One');
  await run('task', 'done', 'One');
  assert.match((await run('task', 'done', 'One')).text, /already completed \(\d{4}-\d{2}-\d{2}\)/);
});

test('check without playbooks says what they are; note status is named where a state is moved or too long', async () => {
  const w = makeVault();
  assert.match((await runner(w)('check')).text, /type: playbook[\s\S]*brain project playbook/);
  assert.match((await runner(w)('task', 'move', '--help')).text, /note status/);
  assert.match(require('../scripts/lib/distil').contextLines([{ file: '10_Notes/Tasks/X.md', chars: 700, budget: 600, kind: 'state' }], 'en')[0], /note status "X"/);
});

test('a state written by hand over its limit is said at once', async () => {
  const s = stopSession();
  await s.cli(1, 'task', 'add', 'Import page');
  const f = join(s.w.vault, '10_Notes', 'Tasks', 'Import page.md');
  fs.writeFileSync(f, read(f).replace('New, not started.', 'word '.repeat(150)));
  assert.match(s.ev('post-tool', 2, { tool_name: 'Edit', tool_input: { file_path: f } }), /749\/600.*note status/);
});

// --- noise ---

test('folders left out of the orphans, and the repos line off, are settings of the workspace', async () => {
  const w = makeVault();
  const run = runner(w);
  write(join(w.vault, '10_Notes', 'Reports', 'Run 1.md'), '# Run 1\n');
  write(join(w.vault, '10_Notes', 'Loose.md'), '# Loose\n');
  fs.mkdirSync(join(w.code, 'app', '.git'), { recursive: true });
  assert.match((await run('health')).text, /Run 1/);
  assert.match((await run('status')).text, /without hub/);
  assert.equal((await run('workspace', 'notices', 'w', '--skip-orphans', '10_Notes/Reports', '--repos', 'off')).code, 0);
  const h = (await run('health')).text;
  assert.doesNotMatch(h, /Run 1/);
  assert.match(h, /Loose/);
  assert.doesNotMatch((await run('status')).text, /without hub/);
  assert.match((await run('workspace', 'notices', 'w')).text, /10_Notes\/Reports[\s\S]*repos.*off/);
  assert.equal((await run('workspace', 'notices', 'w', '--skip-orphans', 'none', '--repos', 'on')).code, 0);
  assert.match((await run('health')).text, /Run 1/);
});

test('an oversize note claimed by a session is not offered to the others', async () => {
  const w = makeVault();
  const run = runner(w);
  write(join(w.vault, '20_Projects', 'app.md'), `---\ntype: project\n---\n# app\n\n${'word '.repeat(1000)}\n`);
  await run('index');
  const start = (sid) => hook.run('session-start', { session_id: sid, cwd: w.code }, { cfgFile: w.cfgFile, home: w.t }).stdout;
  assert.match(start('dddd4444'), /oversize: 1 note \(app\)/);
  await run('--session', 'dddd4444', 'note', 'claim', 'app');
  assert.doesNotMatch(start('eeee5555'), /oversize/);
  assert.match(start('dddd4444'), /oversize: 1 note \(app\)/);
});
