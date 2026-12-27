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

test('a checkpoint made after the change is enough; a later change asks again once it is not recent', () => {
  const m = setup();
  m.says(use(2, 'PowerShell', { command: 'Set-Location app; .\\gen.ps1' }));
  put(join(m.code, 'app', 'a.js'), 2, 'new\n');
  state.markCliWrite(m.vault, SID, at(3));
  assert.equal(m.call('stop', 4), '');
  m.call('prompt', 5);
  m.says(use(2, 'Bash', { command: 'cd app' }), use(6, 'Bash', { command: 'cd app && sed -i s/a/b/ a.js' }));
  put(join(m.code, 'app', 'a.js'), 6, 'newer\n');
  assert.equal(m.call('stop', 7), '');
  assert.match(m.call('stop', 24), /Changed by commands: app\/a\.js\./);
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
  // a deleted file counts when a command names it: an old deletion does not
  fs.rmSync(join(app, 'a.js'));
  fs.utimesSync(app, at(2), at(2));
  assert.deepEqual(shellwork.changed(app, at(1), m.vault, Date.now() + 20000).map((f) => f.file), [join(app, 'b c.js')]);
  assert.deepEqual(shellwork.changed(app, at(1), m.vault, Date.now() + 20000, ['rm app/a.js']).map((f) => f.file).sort(), [join(app, 'a.js'), join(app, 'b c.js')]);
});

test('commands: only shell tools since the turn began, in order', () => {
  const m = setup();
  m.says(use(0, 'Bash', { command: 'old' }), use(2, 'Bash', { command: 'one' }), JSON.stringify({ type: 'user', timestamp: at(2).toISOString(), message: { content: '"tool_use"' } }), use(3, 'PowerShell', { command: 'two' }), use(3, 'Edit', { file_path: 'x' }));
  assert.deepEqual(shellwork.commands(m.transcript, at(1)), ['one', 'two']);
});

test('reads and calls of the brain are not work; what is not known to read is', () => {
  const none = ['git status', 'git -C app log --oneline | head -5', 'cd app && ls -la; cat a.js', 'node "/x/scripts/brain.js" --session s checkpoint --log "x"', 'rg foo 2>/dev/null', 'git diff 2>&1 | tail -3', 'Get-ChildItem app 2>$null', "sed -n '1,5p' a.js"];
  assert.deepEqual(shellwork.writing(none), []);
  const some = ['npm run build', 'echo x > a.txt', 'cat a >> b', 'cd app && sed -i s/a/b/ a.js', 'node gen.js 2>/dev/null'];
  assert.equal(shellwork.writing(some).length, some.length);
  // the CLI's own path names no repo
  assert.deepEqual(shellwork.writing(['node /x/site/scripts/brain.js status && npm test']), ['npm test']);
});

test('while another session works in the vault, only what a command names counts', () => {
  const m = setup();
  m.says(use(2, 'Bash', { command: 'cd app && node tools/gen.js lib' }));
  state.save(m.vault, 'othr-0002', state.fresh('othr-0002', 'w', at(2)));
  put(join(m.code, 'app', 'theirs.js'), 2);
  assert.equal(m.call('stop', 3), '');
  put(join(m.code, 'app', 'lib', 'mine.js'), 2);
  assert.match(m.call('stop', 4), /Changed by commands: app\/lib\/mine\.js\./);
});

test('files rewritten in a folder git does not track yet are seen', () => {
  const m = setup();
  put(join(m.code, 'app', 'out', 'gen', 'x.js'), -30);
  put(join(m.code, 'app', 'out', 'gen', 'y.js'), -30);
  m.says(use(2, 'Bash', { command: 'cd app && make' }));
  assert.equal(m.call('stop', 3), '');
  put(join(m.code, 'app', 'out', 'gen', 'x.js'), 2, 'again\n');
  assert.match(m.call('stop', 4), /Changed by commands: app\/out\/gen\/x\.js\./);
});

test('a chat attached to a workspace, in a folder of none, is reminded too', () => {
  const m = setup();
  const loose = join(m.t, 'loose');
  put(join(loose, 'a.js'), -60);
  git(loose, ['init', '-q']);
  state.bindSession(join(m.t, 'cfg', 'state'), SID, 'w', { attached: true, contextSent: true });
  m.says(use(2, 'Bash', { command: 'node gen.js' }));
  put(join(loose, 'a.js'), 2, 'new\n');
  assert.match(m.call('stop', 3, { cwd: loose }), /Changed by commands: a\.js\./);
});
