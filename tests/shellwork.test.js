'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeVault, write } = require('./helpers');
const { run } = require('../scripts/hook');
const state = require('../scripts/lib/state');
const shellwork = require('../scripts/lib/shellwork');

const SID = 'sess-0001-abcdef';
const T0 = new Date(2026, 9, 21, 10, 0);
const at = (min) => new Date(T0.getTime() + min * 60000);
const use = (min, name, input) => JSON.stringify({ type: 'assistant', timestamp: at(min).toISOString(), message: { content: [{ type: 'tool_use', name, input }] } });

function git(dir, args, when) {
  const env = { ...process.env, ...(when ? { GIT_AUTHOR_DATE: when.toISOString(), GIT_COMMITTER_DATE: when.toISOString() } : {}) };
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] });
}

function put(file, min, text = 'x\n') {
  write(file, text);
  fs.utimesSync(file, at(min), at(min));
}

// Two repos in the mapped folder, one committed file each, long before the turn (which begins at minute 1).
function setup() {
  const m = makeVault();
  for (const r of ['app', 'site']) {
    put(join(m.code, r, 'a.js'), -60);
    git(join(m.code, r), ['init', '-q']);
    git(join(m.code, r), ['add', '-A']);
    git(join(m.code, r), ['commit', '-q', '-m', 'first'], at(-60));
  }
  const transcript = join(m.t, 'transcript.jsonl');
  const says = (...lines) => fs.writeFileSync(transcript, lines.join('\n') + '\n');
  const call = (event, min, input = {}) => run(event, { session_id: SID, cwd: m.code, transcript_path: transcript, ...input }, { now: at(min), cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home') }).stdout;
  call('session-start', 0);
  call('prompt', 1);
  return { ...m, says, call, transcript };
}

test('files a command changed in a repo it names ask for a checkpoint, once', () => {
  const m = setup();
  m.says(use(2, 'Bash', { command: 'python tools/gen.py app/a.js' }));
  put(join(m.code, 'app', 'a.js'), 2, 'new\n');
  put(join(m.code, 'app', 'made.js'), 2);
  const r = JSON.parse(m.call('stop', 3));
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /Changed by commands: app\/(a|made)\.js, app\/(a|made)\.js\./);
  assert.equal(m.call('stop', 4), '');
});

test('a checkpoint made after the change is enough; a later change asks again', () => {
  const m = setup();
  m.says(use(2, 'PowerShell', { command: 'Set-Location app; .\\gen.ps1' }));
  put(join(m.code, 'app', 'a.js'), 2, 'new\n');
  state.markCliWrite(m.vault, SID, at(3));
  assert.equal(m.call('stop', 4), '');
  m.call('prompt', 5);
  m.says(use(2, 'Bash', { command: 'cd app' }), use(6, 'Bash', { command: 'cd app && sed -i s/a/b/ a.js' }));
  put(join(m.code, 'app', 'a.js'), 6, 'newer\n');
  assert.match(m.call('stop', 7), /Changed by commands: app\/a\.js\./);
});

test('no command this turn, a repo no command names, or no transcript: nothing', () => {
  const m = setup();
  put(join(m.code, 'app', 'a.js'), 2, 'another session\n');
  m.says(use(0, 'Bash', { command: 'cd app' }), use(2, 'Read', { file_path: 'app/a.js' }));
  assert.equal(m.call('stop', 3), '');
  m.says(use(2, 'Bash', { command: 'cd site && npm test; ls my-app app.old' }));
  assert.equal(m.call('stop', 3), '');
  m.says('{broken', '');
  assert.equal(m.call('stop', 3), '');
  assert.equal(m.call('stop', 3, { transcript_path: join(m.t, 'none') }), '');
  assert.equal(m.call('stop', 3, { transcript_path: undefined }), '');
});

test('work committed during the turn, a deleted file and a file with a space count; files from before do not', () => {
  const m = setup();
  const app = join(m.code, 'app');
  put(join(app, 'old draft.txt'), -30);
  put(join(app, 'b c.js'), 2);
  git(app, ['add', 'b c.js']);
  git(app, ['commit', '-q', '-m', 'second'], at(2));
  const found = shellwork.changed(app, at(1), m.vault, Date.now() + 20000).map((f) => f.file);
  assert.deepEqual(found, [join(app, 'b c.js')]);
  fs.rmSync(join(app, 'a.js'));
  fs.utimesSync(app, at(2), at(2));
  assert.deepEqual(shellwork.changed(app, at(1), m.vault, Date.now() + 20000).map((f) => f.file).sort(), [join(app, 'a.js'), join(app, 'b c.js')]);
});

test('commands: only shell tools since the turn began, in order', () => {
  const m = setup();
  m.says(use(0, 'Bash', { command: 'old' }), use(2, 'Bash', { command: 'one' }), JSON.stringify({ type: 'user', timestamp: at(2).toISOString(), message: { content: '"tool_use"' } }), use(3, 'PowerShell', { command: 'two' }), use(3, 'Edit', { file_path: 'x' }));
  assert.deepEqual(shellwork.commands(m.transcript, at(1)), ['one', 'two']);
});
