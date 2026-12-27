'use strict';
// `commit` takes this session's work, not what another live session left in the vault.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { write, makeVault, io, daysAgo } = require('./helpers');
const { main } = require('../scripts/brain');
const hook = require('../scripts/hook');
const state = require('../scripts/lib/state');
const git = require('../scripts/lib/git');

const A = 'aaaa1111-0000';
const B = 'bbbb2222-0000';
const skip = !git.available();

function setup(opts = {}) {
  const w = makeVault({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 't', email: 't@example.com' } } }, ...opts });
  const run = async (sid, ...args) => {
    const o = io();
    const code = await main(['--config', w.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: w.code, ...o });
    return { code, text: o.text(), err: o.errText() };
  };
  const files = (rev = 'HEAD') => execFileSync('git', ['-C', w.vault, '-c', 'core.quotepath=off', 'show', '--name-only', '--no-renames', '--format=', rev], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const dirty = () => execFileSync('git', ['-C', w.vault, '-c', 'core.quotepath=off', 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  return { ...w, run, files, dirty };
}

test('commit leaves out the notes of another session and names it', { skip }, async () => {
  const w = setup();
  await w.run(null, 'commit', '-m', 'start');
  await w.run(A, 'task', 'add', 'Alpha one');
  await w.run(B, 'task', 'add', 'Beta two');
  const r = await w.run(A, 'commit', '-m', 'only mine');
  assert.equal(r.code, 0);
  assert.ok(w.files().includes('10_Notes/Tasks/Alpha one.md'));
  assert.ok(!w.files().includes('10_Notes/Tasks/Beta two.md'));
  assert.match(r.text, /left out.*: 1\n- 10_Notes\/Tasks\/Beta two\.md — session bbbb2222/);
  const b = await w.run(B, 'commit', '-m', 'the other');
  assert.ok(w.files().includes('10_Notes/Tasks/Beta two.md'));
  assert.doesNotMatch(b.text, /left out/);
  assert.deepEqual(w.dirty(), []);
});

test('commit --all takes everything; without a session too', { skip }, async () => {
  for (const [sid, extra] of [[A, ['--all']], [null, []]]) {
    const w = setup();
    await w.run(null, 'commit', '-m', 'start');
    await w.run(B, 'task', 'add', 'Beta two');
    const r = await w.run(sid, 'commit', '-m', 'all of it', ...extra);
    assert.ok(w.files().includes('10_Notes/Tasks/Beta two.md'));
    assert.doesNotMatch(r.text, /left out/);
  }
});

test('a file nobody claims (written in Obsidian) goes in, and so does one of a session gone for a day', { skip }, async () => {
  const w = setup();
  await w.run(null, 'commit', '-m', 'start');
  write(join(w.vault, '10_Notes', 'By hand.md'), '# By hand\n');
  await w.run(B, 'task', 'add', 'Beta two');
  const old = daysAgo(2);
  for (const f of fs.readdirSync(join(w.vault, '.brain', 'state'))) if (f.startsWith(B)) fs.utimesSync(join(w.vault, '.brain', 'state', f), old, old);
  await w.run(A, 'commit', '-m', 'mine');
  assert.ok(w.files().includes('10_Notes/By hand.md'));
  assert.ok(w.files().includes('10_Notes/Tasks/Beta two.md'));
});

test('a note both sessions wrote goes in with the first commit', { skip }, async () => {
  const w = setup();
  await w.run(null, 'commit', '-m', 'start');
  await w.run(B, 'task', 'add', 'Shared one');
  await w.run(A, 'task', 'move', 'Shared one', 'in-progress');
  await w.run(A, 'commit', '-m', 'mine');
  assert.ok(w.files().includes('10_Notes/Tasks/Shared one.md'));
});

test('commit <paths> takes only those, by name or path', { skip }, async () => {
  const w = setup();
  await w.run(null, 'commit', '-m', 'start');
  await w.run(A, 'task', 'add', 'Alpha one');
  await w.run(A, 'task', 'add', 'Alpha [2]');
  await w.run(B, 'task', 'add', 'Beta two');
  const r = await w.run(A, 'commit', '-m', 'two of them', 'Alpha one', '10_Notes/Tasks/Beta two.md');
  assert.equal(r.code, 0);
  assert.deepEqual(w.files().sort(), ['10_Notes/Tasks/Alpha one.md', '10_Notes/Tasks/Beta two.md']);
  assert.match(r.text, /left out/);
  const no = await w.run(A, 'commit', '-m', 'x', 'No such note');
  assert.equal(no.code, 2);
  assert.match(no.err, /No such note/);
});

test('a note written with a file tool belongs to its session', { skip }, async () => {
  const w = setup();
  await w.run(null, 'commit', '-m', 'start');
  const ev = (e, sid, extra = {}) => hook.run(e, { session_id: sid, cwd: w.code, ...extra }, { cfgFile: w.cfgFile, home: w.t });
  ev('session-start', B);
  const f = join(w.vault, '10_Notes', 'From a tool.md');
  write(f, '# From a tool\n');
  ev('post-tool', B, { tool_name: 'Write', tool_input: { file_path: f } });
  const r = await w.run(A, 'commit', '-m', 'mine');
  assert.match(r.text, /From a tool\.md — session bbbb2222/);
  assert.ok(w.dirty().includes('10_Notes/From a tool.md'));
});

test('a secret in another session\'s file does not stop this commit', { skip }, async () => {
  const w = setup();
  await w.run(null, 'commit', '-m', 'start');
  await w.run(B, 'task', 'add', 'Beta two');
  fs.appendFileSync(join(w.vault, '10_Notes', 'Tasks', 'Beta two.md'), '\npassword = Abcdef123456\n');
  await w.run(A, 'task', 'add', 'Alpha one');
  assert.equal((await w.run(A, 'commit', '-m', 'mine')).code, 0);
  assert.equal((await w.run(B, 'commit', '-m', 'theirs')).code, 5);
});

test('committed files leave every session\'s list; a note archived by another session stays out whole', { skip }, async () => {
  const w = setup();
  await w.run(B, 'task', 'add', 'Beta two');
  await w.run(null, 'commit', '-m', 'start');
  assert.deepEqual(Object.keys(state.sessionFiles(w.vault, B)), []);
  await w.run(B, 'task', 'delete', 'Beta two', '--yes');
  await w.run(A, 'task', 'add', 'Alpha one');
  await w.run(A, 'commit', '-m', 'mine');
  assert.ok(!w.files().some((f) => /Beta two/.test(f)), w.files().join());
  await w.run(B, 'commit', '-m', 'theirs');
  assert.deepEqual(w.files().filter((f) => /Beta two/.test(f)).sort(), ['10_Notes/Tasks/Beta two.md', '90_Archive/Tasks/Beta two.md']);
});
