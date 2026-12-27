'use strict';
// What the review of 0.14.1 found, before its release.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { read, write, makeVault, io, daysAgo, ymd } = require('./helpers');
const { main } = require('../scripts/brain');
const hook = require('../scripts/hook');
const git = require('../scripts/lib/git');
const secrets = require('../scripts/lib/secrets');
const state = require('../scripts/lib/state');
const writes = require('../scripts/lib/writes');
const { withLock } = require('../scripts/lib/lock');
const { loadConfig, saveConfig } = require('../scripts/lib/config');

const skip = !git.available();
const foldsCase = ['win32', 'darwin'].includes(process.platform);
const A = 'aaaa1111-0000';
const B = 'bbbb2222-0000';
const REPO = { gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 't', email: 't@example.com' } } } };
function setup(opts) {
  const w = makeVault(opts);
  const run = async (sid, args, more = {}) => {
    const o = io();
    const code = await main(['--config', w.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: w.code, ...more, ...o });
    return { code, text: o.text(), err: o.errText() };
  };
  const committed = () => execFileSync('git', ['-C', w.vault, '-c', 'core.quotepath=off', 'show', '--name-only', '--no-renames', '--format=', 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const start = (sid, cwd = w.code) => JSON.parse(hook.run('session-start', { session_id: sid, cwd }, { cfgFile: w.cfgFile, home: w.t }).stdout || '{"hookSpecificOutput":{}}').hookSpecificOutput.additionalContext || '';
  return { ...w, run, committed, start };
}

test('a long command keeps its lock; one whose writer is gone is broken', () => {
  const w = makeVault();
  const f = join(w.vault, '.brain', 'lock');
  const old = new Date(Date.now() - 60000);
  write(f, String(process.pid));
  fs.utimesSync(f, old, old);
  assert.throws(() => withLock(w.vault, () => 1, { timeoutMs: 60 }), /vault-locked/);
  write(f, '999999999');
  fs.utimesSync(f, old, old);
  assert.equal(withLock(w.vault, () => 1, { timeoutMs: 60 }), 1);
});

test('a session is given only what its command wrote', async () => {
  const w = setup();
  const r = writes.during(w.vault, () => {
    write(join(w.vault, '10_Notes', 'New.md'), 'x');
    fs.renameSync(join(w.vault, '10_Notes', 'New.md'), join(w.vault, '10_Notes', 'Moved.md'));
    write(join(w.vault, '.brain', 'x.json'), '{}');
    write(join(w.t, 'outside.md'), 'x');
    throw new Error('late');
  });
  assert.equal(r.error.message, 'late');
  assert.deepEqual(r.files.map((x) => state.relKey(w.vault, x)).sort(), ['10_Notes/Moved.md', '10_Notes/New.md']);
  write(join(w.vault, '10_Notes', 'After.md'), 'x');
  assert.equal(r.files.length, 2);
});
const PASS = ['S3cret', 'Pass1'].join('');

test('names of code after "pass" or in "A / B" do not stop a commit', () => {
  for (const line of [
    'Pass OAuth2Client to the SDK constructor', 'We pass sha256Hash to verify()', 'pass x509Certificate as the second argument', 'pass `userId2Token` to the mapper',
    'pwd MyProject2Folder shows the wrong folder', 'User flow: Login / OAuth2Callback', 'root cause: IPv4 / IPv6Only sockets', 'Admin panel stack: Next.js / React18Server', 'users table: Postgres15 / MySQL8Compat',
  ]) assert.deepEqual(secrets.scan(line), [], line);
  for (const line of ['User flow: Login / OAuth2Callback', 'root cause: IPv4 / IPv6Only sockets', 'Admin panel stack: Next.js / React18Server']) assert.deepEqual(secrets.doubts(line), [], line);
});

test('the password words are caught with a sign too', () => {
  for (const line of [`pw: ${PASS}`, `pass: ${PASS}`, `pw = ${PASS}`, `passphrase: ${PASS}`, `user: admin pass: ${PASS}`, `la pw del server è ${PASS}`, `the password of the server is ${PASS}`]) assert.equal(secrets.scan(line).length, 1, line);
  for (const line of ['All tests pass: everything is fine', 'pass: OAuth2 and more', 'the password of the user is long']) assert.deepEqual(secrets.scan(line), [], line);
});

test('a very long line is scanned in no time', () => {
  for (const line of [`{"username":"x","data":"${'Ab1'.repeat(70000)}"}`, `user ${'a '.repeat(100000)}`, `user ${'/ '.repeat(100000)}`, `password${' '.repeat(200000)}`, `pw ${'x '.repeat(100000)}`]) {
    const t = Date.now();
    secrets.scan(line);
    secrets.doubts(line);
    assert.ok(Date.now() - t < 1500, `${line.slice(0, 12)}: ${Date.now() - t} ms`);
  }
});

test('of two long titles alike, the second is still found once the first is archived', async () => {
  const w = setup();
  const base = 'Rewrite the importer so that it keeps the order of the rows and the comments when the file it reads comes from ';
  await w.run(A, ['task', 'add', `${base}the staging server`]);
  await w.run(A, ['task', 'add', `${base}the production server`]);
  const dir = join(w.vault, '10_Notes', 'Tasks');
  await w.run(A, ['task', 'done', `${base}the staging server`]);
  const first = fs.readdirSync(dir).find((f) => read(join(dir, f)).includes('staging'));
  write(join(dir, first), read(join(dir, first)).replace(/completed_at: .*/, `completed_at: ${ymd(daysAgo(20))}`));
  await w.run(A, ['index']);
  assert.ok(!fs.existsSync(join(dir, first)));
  assert.equal((await w.run(A, ['task', 'add', `${base}the production server`])).code, 6);
  assert.equal((await w.run(A, ['task', 'done', `${base}the production server`])).code, 0);
});

test('commit leaves out, and takes by folder, hundreds of files', { skip }, async () => {
  const w = setup(REPO);
  await w.run(null, ['commit', '-m', 'start']);
  const files = Array.from({ length: 400 }, (_, i) => join(w.vault, '30_Resources', 'An import of many pages', `Page with a rather long name number ${i}.md`));
  for (const f of files) write(f, '# x\n');
  state.recordFiles(w.vault, B, files);
  await w.run(A, ['task', 'add', 'Mine']);
  const r = await w.run(A, ['commit', '-m', 'mine']);
  assert.equal(r.code, 0, r.err);
  assert.ok(w.committed().includes('10_Notes/Tasks/Mine.md'));
  assert.ok(!w.committed().some((f) => f.startsWith('30_')));
  assert.equal((await w.run(A, ['commit', '-m', 'pages', '30_Resources/An import of many pages'])).code, 0);
  assert.equal(w.committed().length, 400);
});

const g = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, stdio: 'ignore' });
function repo(dir) {
  write(join(dir, 'README.md'), 'licence: ok\n');
  g(dir, 'init', '-q');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'first');
}

test('in a worktree the playbook checks read the files of the worktree', { skip }, async () => {
  const w = setup();
  const app = join(w.code, 'app');
  repo(app);
  const cfg = loadConfig(w.cfgFile);
  const wts = join(w.t, 'wts');
  fs.mkdirSync(wts);
  cfg.workspaces.w.paths.push(wts);
  saveConfig(cfg, w.cfgFile);
  g(app, 'worktree', 'add', '-q', join(wts, 'app-feature'));
  await w.run(A, ['project', 'add', 'app']);
  write(join(w.vault, '10_Notes', 'Rules.md'), '---\ntype: playbook\n---\n# Rules\n\n- `licence` — `README.md` has `licence: ok`\n');
  await w.run(A, ['project', 'playbook', 'app', 'Rules']);
  const tree = join(wts, 'app-feature');
  assert.match(w.start(A, tree), /1 checks? ok/);
  write(join(tree, 'README.md'), 'none\n');
  assert.match(w.start(A, tree), /failing: licence/);
  assert.equal(JSON.parse((await w.run(A, ['check', '--json'], { cwd: tree })).text).failed, 1);
  assert.match(w.start(A, app), /1 checks? ok/);
});

test('a repo nested in a worktree is still the main repo\'s project', { skip }, async () => {
  const w = setup();
  const app = join(w.code, 'app');
  repo(app);
  g(app, 'worktree', 'add', '-q', join(w.code, 'app-feature'));
  repo(join(w.code, 'app-feature', 'vendor', 'lib'));
  await w.run(A, ['task', 'add', 'From the nested repo'], { cwd: join(w.code, 'app-feature', 'vendor', 'lib') });
  assert.ok(fs.existsSync(join(w.vault, '20_Projects', 'app', 'Tasks', 'From the nested repo.md')));
});

test('a worktree of the mapped folder itself is the workspace root, not a project', { skip }, async () => {
  const w = setup();
  repo(w.code);
  g(w.code, 'worktree', 'add', '-q', join(w.code, '.worktrees', 'feat'));
  const cfg = loadConfig(w.cfgFile);
  const wts = join(w.t, 'wts');
  fs.mkdirSync(wts);
  cfg.workspaces.w.paths.push(wts);
  saveConfig(cfg, w.cfgFile);
  g(w.code, 'worktree', 'add', '-q', join(wts, 'feat2'));
  await w.run(A, ['task', 'add', 'Inside'], { cwd: join(w.code, '.worktrees', 'feat') });
  await w.run(A, ['task', 'add', 'Beside'], { cwd: join(wts, 'feat2') });
  for (const n of ['Inside', 'Beside']) assert.ok(fs.existsSync(join(w.vault, '10_Notes', 'Tasks', `${n}.md`)), n);
  assert.ok(!fs.existsSync(join(w.vault, '20_Projects', '.worktrees')));
  assert.doesNotMatch((await w.run(A, ['status'])).text, /without hub/);
});

test('a vault file written by a tool while the vault is locked is still the session\'s, at once', { skip }, async () => {
  const w = setup(REPO);
  await w.run(null, ['commit', '-m', 'start']);
  w.start(B);
  const file = join(w.vault, '10_Notes', 'From a tool.md');
  write(file, '# x\n');
  write(join(w.vault, '.brain', 'lock'), '1');
  const t = Date.now();
  hook.run('post-tool', { session_id: B, cwd: w.code, tool_name: 'Write', tool_input: { file_path: file } }, { cfgFile: w.cfgFile, home: w.t });
  assert.ok(Date.now() - t < 2500, `${Date.now() - t} ms`);
  fs.rmSync(join(w.vault, '.brain', 'lock'));
  assert.ok(state.load(w.vault, B).flushedAt);
  await w.run(A, ['task', 'add', 'Mine']);
  await w.run(A, ['commit', '-m', 'mine']);
  assert.ok(!w.committed().includes('10_Notes/From a tool.md'));
  await w.run(B, ['commit', '-m', 'theirs']);
  assert.ok(w.committed().includes('10_Notes/From a tool.md'));
  assert.deepEqual(state.sessionFiles(w.vault, B), {});
});

test('a path in another case is the same file', { skip: skip || !foldsCase }, async () => {
  const w = setup(REPO);
  await w.run(null, ['commit', '-m', 'start']);
  w.start(B);
  write(join(w.vault, '10_Notes', 'From B.md'), '# x\n');
  hook.run('post-tool', { session_id: B, cwd: w.code, tool_name: 'Write', tool_input: { file_path: join(w.vault, '10_notes', 'from b.md') } }, { cfgFile: w.cfgFile, home: w.t });
  await w.run(A, ['task', 'add', 'Mine']);
  await w.run(A, ['commit', '-m', 'mine']);
  assert.ok(!w.committed().includes('10_Notes/From B.md'));
  const r = await w.run(A, ['commit', '-m', 'named', '10_notes/FROM b.md']);
  assert.match(r.text, /^committed/);
  assert.ok(w.committed().includes('10_Notes/From B.md'));
});

test('with names, the rest left out is not said to be of other sessions when it is not', { skip }, async () => {
  const w = setup(REPO);
  await w.run(null, ['commit', '-m', 'start']);
  await w.run(A, ['task', 'add', 'One']);
  await w.run(A, ['task', 'add', 'Two']);
  assert.doesNotMatch((await w.run(A, ['commit', '-m', 'x', 'One'])).text, /their session/);
});

test('a setup without a language says the whole command again', async () => {
  const w = setup();
  const dir = join(w.t, 'my new');
  fs.mkdirSync(dir);
  assert.match((await w.run(null, ['init', '--here'], { cwd: dir })).err, /brain init \S+ --here --language <code>/);
  assert.match((await w.run(null, ['init', 'p2', '--vault', 'a b', '--git-mode', 'none'], { cwd: dir })).err, /brain init p2 --vault "a b" --git-mode none --language <code>/);
});

test('the Stop reminder never names the card of another live session', async () => {
  const w = setup();
  await w.run(B, ['task', 'add', 'Beta card', '--status', 'in-progress']);
  w.start(A);
  hook.run('post-tool', { session_id: A, cwd: w.code, tool_name: 'Write', tool_input: { file_path: join(w.code, 'a.txt') } }, { cfgFile: w.cfgFile, home: w.t });
  const { reason } = JSON.parse(hook.run('stop', { session_id: A, cwd: w.code }, { cfgFile: w.cfgFile, home: w.t }).stdout);
  assert.doesNotMatch(reason, /Beta card/);
});

test('the state of a distil card follows its lane and its size', async () => {
  const w = setup();
  const over = (n) => write(join(w.vault, 'MEMORY.md'), `# Memory\n\n${'word '.repeat(n)}\n`);
  over(2000);
  await w.run(A, ['index']);
  const dir = join(w.vault, '10_Notes', 'Tasks');
  const card = () => read(join(dir, fs.readdirSync(dir).find((f) => /Distil MEMORY/.test(f))));
  assert.match(card(), /100\d\d\/8000/);
  over(10);
  await w.run(A, ['index']);
  assert.match(card(), /## Status\r?\nCompleted on/);
  over(2400);
  await w.run(A, ['index']);
  assert.match(card(), /## Status\r?\n[^\n]*120\d\d\/8000/);
});

test('brain context leaves out the oversize note another session has claimed; notices take folders only', async () => {
  const w = setup();
  write(join(w.vault, 'MEMORY.md'), `# Memory\n\n${'word '.repeat(2000)}\n`);
  await w.run(A, ['index']);
  assert.match((await w.run(B, ['context'])).text, /oversize/);
  await w.run(A, ['note', 'claim', 'MEMORY', '--agent', 'x']);
  assert.doesNotMatch((await w.run(B, ['context'])).text, /oversize/);
  assert.equal((await w.run(A, ['workspace', 'notices', 'w', '--skip-orphans', 'MEMORY.md'])).code, 2);
});
