'use strict';
// 0.19.0: notes written whole, words that stay out, what is live, shared numbers, what a card misses, many entries at
// once, one text replaced, facts by topic, whose turn it is, a few questions at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, basename, dirname } = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const hook = require('../scripts/hook');
const state = require('../scripts/lib/state');
const git = require('../scripts/lib/git');

const A = 'aaaa1111-0000-4000-8000-000000000000';
const B = 'bbbb2222-0000-4000-8000-000000000000';
const skip = git.available() ? false : 'git not available';
const NOW = new Date(2026, 5, 10, 9, 0);

function setup(opts) {
  const m = makeVault(opts);
  const cli = (sid, env = {}) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: m.code, home: join(m.t, 'home'), now: NOW, ...o, ...env });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  return { ...m, a: cli(A), b: cli(B), cli, note: (...p) => join(m.vault, ...p) };
}
const gitSetup = () => setup({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
function repoAt(dir) {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  write(join(dir, 'a.txt'), 'one\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

// --- notes written whole ---

const hidden = (m) => fs.existsSync(join(m.vault, '.brain', 'redo')) ? fs.readdirSync(join(m.vault, '.brain', 'redo')) : [];

test('a write that fails half way puts the note back as it was', async () => {
  const m = setup();
  await m.a('task', 'add', 'Export PDF');
  const file = m.note('10_Notes', 'Tasks', 'Export PDF.md');
  const before = read(file);
  const real = fs.writeFileSync;
  let once = true;
  fs.writeFileSync = (f, text, ...rest) => {
    if (once && f === file) {
      once = false;
      real(f, String(text).slice(0, 20), ...rest);
      throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
    }
    return real(f, text, ...rest);
  };
  let r;
  try {
    r = await m.a('note', 'status', 'Export PDF', 'half way');
  } finally {
    fs.writeFileSync = real;
  }
  assert.notEqual(r.code, 0);
  assert.equal(read(file), before);
  assert.deepEqual(hidden(m), []);
});

test('a command killed half way: the next one finishes the note, and never touches one changed since', async () => {
  const m = setup();
  await m.a('task', 'add', 'Export PDF');
  const file = m.note('10_Notes', 'Tasks', 'Export PDF.md');
  const kill = join(m.t, 'kill.js');
  write(kill, `const fs = require('node:fs'); const real = fs.writeFileSync;
fs.writeFileSync = (f, text, ...rest) => { if (String(f).endsWith('Export PDF.md')) { real(f, Buffer.from(text).subarray(0, 25)); process.kill(process.pid, 'SIGKILL'); } return real(f, text, ...rest); };`);
  const dying = () => spawnSync(process.execPath, ['-r', kill, join(__dirname, '..', 'scripts', 'brain.js'), '--config', m.cfgFile, '--session', A, 'note', 'status', 'Export PDF', 'said — whole'], { cwd: m.code, encoding: 'utf8' });
  // a lock left behind counts as such after half a minute
  const later = () => fs.utimesSync(join(m.vault, '.brain', 'lock'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  assert.notEqual(dying().status, 0);
  later();
  assert.equal(fs.statSync(file).size, 25, 'the note is cut');
  await m.a('idea', 'add', 'anything');
  assert.match(read(file), /said — whole/);
  assert.match(read(file), /## Log/);
  assert.deepEqual(hidden(m), []);
  dying();
  later();
  fs.writeFileSync(file, '# mended by hand\n');
  await m.a('idea', 'add', 'another');
  assert.equal(read(file), '# mended by hand\n');
  assert.deepEqual(hidden(m), []);
});

test('a rewritten note is the same file: name, creation date, rights, links', async () => {
  const m = setup();
  const file = m.note('10_Notes', 'Plan B.md');
  write(file, '# Plan B\n\nport 80\n');
  fs.linkSync(file, join(m.t, 'second.md'));
  const { ino, birthtimeMs } = fs.statSync(file, { bigint: false });
  if (process.platform !== 'win32') fs.chmodSync(file, 0o640);
  assert.equal((await m.a('note', 'replace', '10_Notes/plan b', '--old', '80', '--new', '81')).code, process.platform === 'linux' ? 2 : 0);
  if (process.platform === 'linux') assert.equal((await m.a('note', 'replace', 'Plan B', '--old', '80', '--new', '81')).code, 0);
  assert.ok(fs.readdirSync(dirname(file)).includes('Plan B.md'));
  assert.deepEqual([fs.statSync(file).ino, fs.statSync(file).birthtimeMs], [ino, birthtimeMs]);
  assert.match(read(join(m.t, 'second.md')), /port 81/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o640);
});

test('no module rewrites a file in place by itself', () => {
  const dir = join(__dirname, '..', 'scripts');
  const bad = [];
  for (const f of ['brain.js', 'hook.js', ...fs.readdirSync(join(dir, 'lib')).map((n) => join('lib', n))]) {
    if (!f.endsWith('.js') || basename(f) === 'files.js') continue;
    read(join(dir, f)).split('\n').forEach((l, i) => {
      if (/writeFileSync\(/.test(l) && !/flag: 'wx'/.test(l)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});

// --- words that stay out ---

test('keep-out: a commit of the vault stops at a word of the list, whole words only, and never writes the list in the vault', { skip }, async () => {
  const m = gitSetup();
  assert.equal((await m.a('keep-out', 'add', 'Acme Corp')).code, 0);
  assert.equal((await m.a('keep-out', 'add', 'zeb*')).code, 0);
  assert.match((await m.a('keep-out', 'list')).text, /Acme Corp[\s\S]*zeb\*/);
  assert.equal((await m.a('commit', '-m', 'start')).code, 0);
  await m.a('task', 'add', 'Acme Corporation is another');
  assert.equal((await m.a('commit', '-m', 'fine')).code, 0, 'part of a word is not the word');
  await m.a('task', 'add', 'Export');
  await m.a('note', 'status', 'Export', 'asked by ACME  corp, for the Zebra2 team');
  const r = await m.a('commit', '-m', 'x');
  assert.equal(r.code, 5);
  assert.match(r.err, /Export\.md:\d+ .*Acme Corp/);
  assert.match(r.err, /zeb\*/);
  const dry = await m.a('commit', '--dry-run');
  assert.match(dry.text, /the commit would stop: .*Export\.md:\d+ — keep-out/);
  // old text of a committed note does not stop later work, only what is new
  assert.equal((await m.a('commit', '-m', 'x', '--allow-words')).code, 0);
  await m.a('note', 'append', 'Export', '--section', 'Log', '--text', '- a clean line');
  assert.equal((await m.a('commit', '-m', 'clean')).code, 0);
  assert.equal((await m.a('commit', '-m', 'for zebra')).code, 5, 'the message counts');
  const all = fs.readdirSync(m.vault, { recursive: true }).map(String).filter((f) => !f.startsWith('.git')).map((f) => join(m.vault, f)).filter((f) => fs.statSync(f).isFile());
  assert.ok(!all.some((f) => read(f).includes('zeb*')));
  assert.equal((await m.a('keep-out', 'remove', 'zeb*')).code, 0);
  assert.doesNotMatch((await m.a('keep-out', 'list')).text, /zeb/);
  assert.equal((await m.a('keep-out', 'remove', 'zeb*')).code, 2);
});

test('keep-out: a question for others and the public page stop too', async () => {
  const m = setup();
  await m.a('keep-out', 'add', 'Acme');
  await m.a('question', 'add', 'Does Acme use it?', '--to', 'Team');
  const r = await m.a('question', 'export', '--to', 'Team', '--out', 'q.md');
  assert.equal(r.code, 5);
  assert.ok(!fs.existsSync(join(m.code, 'q.md')));
  assert.match(r.err, /Does Acme use it/);
  assert.equal((await m.a('question', 'export', '--to', 'Team', '--allow-words')).code, 0);
  await m.a('board', 'setup');
  await m.a('task', 'add', 'Move Acme over');
  assert.match((await m.a('board', 'lint', '--all')).text, /Move Acme over.*keep-out/s);
});

test('keep-out check: a repo, what is not pushed yet, in messages, names, text and tags, and the home folder', { skip }, async () => {
  const m = setup();
  const home = join(m.t, 'home');
  const repo = repoAt(join(m.code, 'app'));
  sh(repo, 'init', '-q', '--bare', join(m.t, 'up.git'));
  write(join(repo, 'old.txt'), 'Acme was here\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-q', '-m', 'published');
  sh(repo, 'remote', 'add', 'origin', join(m.t, 'up.git'));
  sh(repo, 'push', '-q', '-u', 'origin', 'main');
  const run = m.cli(A, { cwd: repo });
  await run('keep-out', 'add', 'Acme');
  assert.match((await run('keep-out', 'check')).text, /nothing/);
  write(join(repo, 'b.txt'), `path = ${home.replace(/\\/g, '/')}/x\nfine\n`);
  write(join(repo, 'acme-notes.txt'), 'x\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-q', '-m', 'for acme');
  sh(repo, 'tag', '-a', 'v1', '-m', 'the ACME release');
  write(join(repo, 'c.txt'), 'acme, not committed\n');
  const r = await run('keep-out', 'check', '--json');
  assert.equal(r.code, 5);
  const where = r.json().hits.map((h) => h.where);
  for (const w of ['message', 'name', 'text', 'tag', 'working tree']) assert.ok(where.includes(w), `${w} in ${where}`);
  assert.ok(r.json().hits.some((h) => h.word === 'home folder' && h.file === 'b.txt'));
  assert.ok(!r.json().hits.some((h) => h.file === 'old.txt'), 'already published: only with --all');
  const all = await run('keep-out', 'check', '--all', '--json');
  assert.ok(all.json().hits.some((h) => h.file === 'old.txt'));
  assert.match((await run('check')).text, /keep-out: \d+ places/);
});

test('keep-out --workspaces: the names of the other workspaces, the ones added later too', async () => {
  const m = setup();
  await m.a('keep-out', 'add', '--workspaces');
  await m.a('question', 'add', 'Like in sidejob?', '--to', 'Team');
  assert.equal((await m.a('question', 'export', '--to', 'Team')).code, 0);
  const cfg = JSON.parse(read(m.cfgFile));
  cfg.workspaces.sidejob = { paths: [join(m.t, 'side')], language: 'en' };
  write(m.cfgFile, JSON.stringify(cfg));
  assert.equal((await m.a('question', 'export', '--to', 'Team')).code, 5);
});

// --- what is live ---

test('live: the last version of each component, with its commit and cards; a session starts with it', async () => {
  const m = setup();
  await m.a('project', 'add', 'app');
  await m.a('task', 'add', 'Export', '--project', 'app');
  assert.match((await m.a('live')).text, /nothing recorded/);
  assert.equal((await m.a('live', 'add', 'server@77', '--commit', 'abc1234', '--cards', 'Export', '--project', 'app')).code, 0);
  await m.a('live', 'add', 'client@5', '--project', 'app');
  await m.a('live', 'add', 'server@78', '--on', 'test', '--project', 'app');
  await m.a('live', 'add', 'server@78', '--commit', 'def5678', '--project', 'app');
  // a step back is one more line
  await m.a('live', 'add', 'server@77', '--note', 'back from 78', '--project', 'app');
  const now = (await m.a('live', '--json')).json();
  assert.deepEqual(now.map((e) => [e.component, e.version, e.on || null]).sort(), [['client', '5', null], ['server', '77', null], ['server', '78', 'test']]);
  assert.equal((await m.a('live', 'list', '--json')).json().length, 5);
  assert.match(read(m.note('10_Notes', 'Live.md')), /- 2026-06-10 — server@77 · commit: abc1234 · cards: \[\[Export\]\] · project: app/);
  assert.equal((await m.a('live', 'add', 'server')).code, 2);
  assert.equal((await m.a('live', 'add', 'server@79', '--cards', 'Nope')).code, 2);
  assert.equal((await m.a('live', 'add', 'server@79', '--commit', 'not a sha')).code, 2);
  fs.mkdirSync(join(m.code, 'app', '.git'), { recursive: true });
  const out = hook.run('session-start', { session_id: B, cwd: join(m.code, 'app') }, { cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home'), vars: {}, now: NOW }).stdout;
  assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /live: .*server@77.*client@5|live: .*client@5.*server@77/);
});

test('release still gives a resource back, whatever its name', async () => {
  const m = setup();
  await m.a('claim', 'live');
  assert.match((await m.a('release', 'live')).text, /released live/);
});

// --- shared numbers ---

test('number: next, take and list; two sessions never take the same one', async () => {
  const m = setup();
  await m.a('task', 'add', 'North map');
  assert.equal((await m.a('number', 'next', 'map')).code, 2, 'a series nobody began has no next: some may be in use');
  assert.equal((await m.a('number', 'take', 'map', '--for', 'x')).code, 2);
  assert.equal((await m.a('number', 'take', 'map', '1-426', '--for', 'already in use')).code, 0);
  assert.match((await m.a('number', 'next', 'map')).text, /^map: 427\b/);
  assert.equal((await m.a('number', 'take', 'map', '427-444', '--for', 'North map')).code, 0);
  const r = await m.b('number', 'take', 'MAP', '440-450', '--for', 'South');
  assert.equal(r.code, 9);
  assert.match(r.err, /427-444.*North map/);
  assert.match((await m.b('number', 'take', 'map', '--count', '3', '--for', 'South')).text, /map 445-447/);
  assert.match(read(m.note('10_Notes', 'Numbers.md')), /- 2026-06-10 — map 427-444 · for: \[\[North map\]\] · session: aaaa1111/);
  assert.match((await m.a('number', 'list')).text, /map: next 448/);
  assert.equal((await m.b('number', 'free', 'map', '445-447', '--note', 'dropped')).code, 0);
  assert.match((await m.a('number', 'next', 'map')).text, /^map: 445\b/);
  assert.equal((await m.a('number', 'free', 'map', '430-431')).code, 2, 'only a whole entry');
  for (const bad of ['9-3', 'x', '-4', '1.5']) assert.equal((await m.a('number', 'take', 'map', bad, '--for', 'x')).code, 2, bad);
  assert.equal((await m.a('number', 'take', 'item', '7')).code, 2, '--for is needed');
});

test('number next: free numbers in the middle are said, and may be taken', async () => {
  const m = setup();
  await m.a('number', 'take', 'item', '1-10', '--for', 'x');
  await m.a('number', 'take', 'item', '20-30', '--for', 'y');
  const n = (await m.a('number', 'next', 'item', '--json')).json();
  assert.equal(n.next, 31);
  assert.deepEqual(n.gaps, [[11, 19]]);
  assert.equal((await m.a('number', 'take', 'item', '12', '--for', 'z')).code, 0);
});

// --- what a card still misses ---

test('wrap: what a card misses, with the command for each; it writes nothing', async () => {
  const m = setup();
  await m.a('task', 'add', 'Export', '--project', 'app');
  await m.a('note', 'append', 'Export', '--section', 'TODO', '--text', '- [ ] margins');
  await m.a('question', 'add', 'Which paper for [[Export]]?', '--to', 'Print', '--project', 'app');
  await m.a('switch', 'add', 'the button of [[Export]]', '--project', 'app');
  await m.a('report', 'add', 'Night run', '--text', 'about [[Export]]', '--distil', 'fonts are slow', '--project', 'app');
  const files = () => fs.readdirSync(m.vault, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).map((f) => [f, read(join(m.vault, f))]);
  const before = files();
  const r = await m.a('wrap', 'Export');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(files(), before);
  for (const re of [/margins/, /brain task stage "Export"/, /no commit/, /fonts are slow|1 line to distil/, /Which paper/, /the button/, /--next/]) assert.match(r.text, re);
  const w = (await m.a('wrap', 'Export', '--json')).json();
  assert.ok(w.missing.some((x) => x.id === 'boxes') && w.missing.some((x) => x.id === 'proof') && w.missing.some((x) => x.id === 'distil'));
  assert.equal((await m.a('wrap', 'Nope')).code, 2);
});

test('wrap: a card with everything in place says so', async () => {
  const m = setup();
  await m.a('feature', 'add', 'Printing');
  await m.a('task', 'add', 'Export', '--feature', 'Printing');
  await m.a('task', 'stage', 'Export', 'tested', '--proof', 'suite green');
  await m.a('report', 'add', 'Run', '--text', 'about [[Export]]');
  await m.a('checkpoint', '--next', 'after [[Export]] the fonts');
  await m.a('task', 'done', 'Export', '--commit', 'abc1234');
  const w = (await m.a('wrap', 'Export', '--json')).json();
  assert.deepEqual(w.missing.map((x) => x.id), []);
  assert.match((await m.a('wrap', 'Export')).text, /nothing missing/);
});

// --- many entries at once ---

test('--file: questions, switches and tasks from a file, a line each, all or none, previewed first', async () => {
  const m = setup();
  write(join(m.code, 'q.txt'), '# for Monday\r\n\r\n- Which field? · topic: data\r\n2. Who owns it? · urgent\r\n* [ ] Third, with 3. in it\r\n');
  const dry = await m.a('question', 'add', '--file', 'q.txt', '--to', 'Team', '--dry-run');
  assert.match(dry.text, /would add 3/);
  assert.match((await m.a('question', 'list')).text, /no open questions/);
  assert.match((await m.a('question', 'add', '--file', 'q.txt', '--to', 'Team')).text, /3 questions/);
  const qs = (await m.a('question', 'list', '--json')).json();
  assert.deepEqual(qs.map((q) => [q.text, q.topic || null, !!q.urgent]), [['Which field?', 'data', false], ['Who owns it?', null, true], ['Third, with 3. in it', null, false]]);
  // the same file again: what is there stays one
  write(join(m.code, 'q.txt'), 'Which field?\nA new one?\n');
  assert.match((await m.a('question', 'add', '--file', 'q.txt', '--to', 'Team')).text, /1 question[\s\S]*already there: 1/);

  write(join(m.code, 's.txt'), 'Shop · decides: Ann\nPrice · kind: placeholder\n');
  assert.equal((await m.a('switch', 'add', '--file', 's.txt')).code, 0);
  assert.deepEqual((await m.a('switch', 'list', '--json')).json().map((e) => [e.text, e.decides || null, e.kind || null]), [['Shop', 'Ann', null], ['Price', null, 'placeholder']]);

  await m.a('task', 'add', 'Taken');
  write(join(m.code, 't.txt'), 'First\nTaken\nSecond\n');
  const no = await m.a('task', 'add', '--file', 't.txt');
  assert.equal(no.code, 2);
  assert.match(no.err, /Taken/);
  assert.deepEqual((await m.a('task', 'list', '--json')).json().map((i) => i.name), ['Taken'], 'none was written');
  write(join(m.code, 't.txt'), 'First\nfirst\n');
  assert.equal((await m.a('task', 'add', '--file', 't.txt')).code, 2, 'the same name twice in the file');
  write(join(m.code, 't.txt'), 'First\nSecond\n');
  assert.match((await m.a('task', 'add', '--file', 't.txt')).text, /2 tasks/);
  assert.equal((await m.a('task', 'list', '--json')).json().length, 3);
  write(join(m.code, 't.txt'), '\n# only a heading\n');
  assert.equal((await m.a('task', 'add', '--file', 't.txt')).code, 2);
  assert.equal((await m.a('task', 'add', 'Word', '--file', 't.txt')).code, 2, 'a title or a file, not both');
});

// --- one text replaced ---

test('note replace: only a text that is there once, never in generated parts, and the claim of a note holds', async () => {
  const m = setup();
  const f = m.note('10_Notes', 'Plan B.md');
  write(f, '---\ntype: note\nupdated: 2026-01-01\n---\n# Plan B\r\n\r\nport 80 here\r\nport 80 there\r\nhost $& one\r\n\r\n<!-- brain:gen -->\r\nmade by the brain\r\n<!-- /brain:gen -->\r\n');
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'port 80', '--new', 'port 81')).code, 2);
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'nowhere', '--new', 'x')).code, 2);
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'made by', '--new', 'x')).code, 2);
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'type: note', '--new', 'type: task')).code, 2);
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'port 80 here', '--new', '$& port 81')).code, 0);
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'port 80 there\nhost', '--new', 'line\nhost')).code, 0, 'lines of a CRLF note');
  assert.equal(read(f), '---\ntype: note\nupdated: 2026-06-10\n---\n# Plan B\r\n\r\n$& port 81\r\nline\r\nhost $& one\r\n\r\n<!-- brain:gen -->\r\nmade by the brain\r\n<!-- /brain:gen -->\r\n');
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'line', '--new=')).code, 0, 'an empty text takes it away');
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'host')).code, 2);
  assert.equal((await m.a('note', 'replace', 'Plan B', '--old', 'host', '--new', '<!-- brain:x -->')).code, 2);
  await m.a('note', 'claim', 'Plan B', '--agent', 'other');
  assert.notEqual((await m.a('note', 'replace', 'Plan B', '--old', 'host', '--new', 'h')).code, 0);
});

// --- facts by topic ---

test('checkpoint --facts <topic>=<text>: one topic changes, the others stay', async () => {
  const m = setup();
  const facts = () => state.readFacts(m.vault, A);
  await m.a('checkpoint', '--facts', 'general words');
  assert.equal((await m.a('checkpoint', '--facts', 'live=server 77', '--facts', 'rules=ask first')).code, 0);
  assert.match(facts(), /general words/);
  await m.a('checkpoint', '--facts', 'live=server 78');
  assert.match(facts(), /live: server 78/);
  assert.match(facts(), /rules: ask first/);
  assert.doesNotMatch(facts(), /server 77/);
  await m.a('checkpoint', '--facts', 'other words, a=b in them');
  assert.match(facts(), /other words, a=b in them/);
  assert.doesNotMatch(facts(), /general words/);
  assert.match(facts(), /rules: ask first/, 'a text without a topic replaces only what has none');
  await m.a('checkpoint', '--facts', 'live=none');
  assert.doesNotMatch(facts(), /server/);
  const long = await m.a('checkpoint', '--facts', `big=${'x'.repeat(1600)}`);
  assert.notEqual(long.code, 0);
  assert.match(facts(), /rules: ask first/);
  // a path or a command is no topic
  await m.a('checkpoint', '--facts', 'C:\\a=b');
  assert.match(facts(), /C:\\a=b/);
  await m.a('checkpoint', '--facts', 'none');
  assert.equal(facts(), null);
});

// --- whose turn it is ---

test('attention --for: what the user decides, and what an agent can go on with', async () => {
  const m = setup();
  await m.a('task', 'add', 'Export');
  await m.a('task', 'done', 'Export', '--left', 'try it on a phone');
  await m.a('checkpoint', '--ask', 'Blue or red?');
  await m.a('attention', '--refresh');
  const user = await m.a('attention', '--for', 'user');
  assert.match(user.text, /Blue or red/);
  assert.doesNotMatch(user.text, /phone/);
  const agent = await m.a('attention', '--for', 'agent');
  assert.match(agent.text, /phone/);
  assert.doesNotMatch(agent.text, /Blue or red/);
  assert.equal((await m.a('attention', '--for', 'nobody')).code, 2);
  const all = (await m.a('attention', '--json')).json();
  assert.deepEqual([...new Set(all.items.map((i) => i.for))].sort(), ['agent', 'user']);
  assert.match((await m.a('attention', '--new-since', '2026-01-01', '--for', 'agent')).text, /phone/);
});

// --- a few questions at a time ---

test('question export --top: urgent first, then the ones about something that is off, then the oldest', async () => {
  const m = setup();
  const day = (d) => m.cli(A, { now: new Date(2026, 5, d, 9, 0) });
  await day(1)('question', 'add', 'Oldest one here?', '--to', 'Team');
  await day(2)('question', 'add', 'Next one along?', '--to', 'Team');
  await day(3)('question', 'add', 'When does the payment gateway start?', '--to', 'Team');
  await day(4)('question', 'add', 'Burning?', '--to', 'Team', '--urgent');
  await m.a('switch', 'add', 'payment gateway of the shop');
  const r = await m.a('question', 'export', '--to', 'Team', '--top', '3', '--json');
  const md = r.json().markdown;
  assert.ok(/Burning/.test(md) && /payment gateway/.test(md) && /Oldest/.test(md) && !/Next one/.test(md), md);
  assert.equal(r.json().left, 1);
  assert.match((await m.a('question', 'export', '--to', 'Team', '--top', '3', '--out', 'q.md')).text, /3 of 4/);
  for (const bad of ['0', 'x', '-1', '1.5']) assert.equal((await m.a('question', 'export', '--to', 'Team', `--top=${bad}`)).code, 2, bad);
  write(join(m.code, 'q.md'), read(join(m.code, 'q.md')).replace(/Answer:/, 'Answer: now'));
  assert.match((await m.a('question', 'import', 'q.md', '--to', 'Team')).text, /answered: 1/);
});

// --- found by the review ---

test('--dry-run writes nothing, with or without --file', async () => {
  const m = setup();
  assert.match((await m.a('question', 'add', 'Which?', '--to', 'T', '--dry-run')).text, /would add/);
  assert.match((await m.a('switch', 'add', 'thing', '--dry-run')).text, /would add/);
  assert.equal((await m.a('question', 'list', '--json')).json().length + (await m.a('switch', 'list', '--json')).json().length, 0);
});

test('--file: a write that fails takes back the ones before it', async () => {
  const m = setup();
  write(join(m.code, 'f.txt'), 'One\nTwo\n');
  const files = () => fs.readdirSync(m.vault, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).sort().map((f) => [f, read(join(m.vault, f))]);
  await m.a('task', 'add', 'Zero');
  await m.a('question', 'add', 'Zero?', '--to', 'T');
  const before = files();
  for (const [args, bad] of [[['task', 'add'], (f, text) => basename(f) === 'Two.md'], [['question', 'add', '--to', 'T'], (f, text) => /Two$/m.test(String(text))]]) {
    const real = fs.writeFileSync;
    fs.writeFileSync = (f, text, ...rest) => {
      if (typeof f === 'string' && !f.includes('.brain') && bad(f, text)) throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
      return real(f, text, ...rest);
    };
    let r;
    try {
      r = await m.a(...args, '--file', 'f.txt');
    } finally {
      fs.writeFileSync = real;
    }
    assert.notEqual(r.code, 0);
    assert.match(r.err, /nothing added/);
    assert.deepEqual(files(), before);
  }
  assert.equal((await m.a('task', 'add', '--file', 'f.txt')).code, 0);
});

test('facts: "none" first, a whole file, bullets of the user, several topics in one text, sessions at once', async () => {
  const m = setup();
  const facts = () => state.readFacts(m.vault, A) || '';
  await m.a('checkpoint', '--facts', 'old=1');
  await m.a('checkpoint', '--facts', 'none', '--facts', 'live=server 78');
  assert.match(facts(), /live: server 78/);
  assert.doesNotMatch(facts(), /old/);
  write(join(m.code, 'facts.md'), '\u2022 deploy: server 77\nbranch=x\n');
  await m.a('checkpoint', '--facts-file', 'facts.md');
  assert.equal(facts(), '\u2022 deploy: server 77\nbranch=x', 'a file is the whole of them');
  await m.a('checkpoint', '--facts', 'deploy is server 78 now');
  assert.equal(facts(), 'deploy is server 78 now');
  await m.a('checkpoint', '--facts', 'branch=feat/x\nlive=server 77');
  await m.a('checkpoint', '--facts', 'live=server 78\nbranch=feat/y');
  assert.doesNotMatch(facts(), /77|feat\/x/);
  const brain = join(__dirname, '..', 'scripts', 'brain.js');
  await Promise.all(['a', 'b', 'c', 'd', 'e'].map((k) => new Promise((done) => spawn(process.execPath, [brain, '--config', m.cfgFile, '--session', A, 'checkpoint', '--facts', `${k}${k}=${k}`], { cwd: m.code, stdio: 'ignore' }).on('close', done))));
  for (const k of ['aa', 'bb', 'cc', 'dd', 'ee']) assert.ok(facts().includes(`${k}: `), k);
});

test('wrap: a short name is not looked for inside other words', async () => {
  const m = setup();
  await m.a('task', 'add', 'UI');
  await m.a('report', 'add', 'Nightly', '--text', 'the build is slow', '--distil', 'x');
  await m.a('question', 'add', 'Who guides it?', '--to', 'T');
  const w = (await m.a('wrap', 'UI', '--json')).json();
  assert.ok(!w.missing.some((x) => x.id === 'distil') && !w.open.length, JSON.stringify(w));
});

test('number: a line of the series written by hand is read, or stops the next one', async () => {
  const m = setup();
  await m.a('number', 'take', 'map', '1-10', '--for', 'x');
  const f = m.note('10_Notes', 'Numbers.md');
  write(f, `${read(f)}- 2026-06-10 — map 11\u201320 · for: by hand\n`);
  assert.match((await m.a('number', 'next', 'map')).text, /^map: 21\b/);
  write(f, `${read(f)}- map 21-30 (north)\n`);
  const r = await m.a('number', 'take', 'map', '--for', 'y');
  assert.equal(r.code, 2);
  assert.match(r.err, /map 21-30 \(north\)/);
  assert.equal((await m.a('number', 'take', 'item', '1', '--for', 'y')).code, 0, 'another series is not in doubt');
});

test('note replace: one line in CRLF, mixed line ends, a frontmatter closed with a space', async () => {
  const m = setup();
  const f = m.note('10_Notes', 'Odd.md');
  write(f, 'one line\r\n');
  await m.a('note', 'replace', 'Odd', '--old', 'line', '--new', 'a\nb');
  assert.equal(read(f), 'one a\r\nb\r\n');
  write(f, 'x\r\nfirst\nsecond\r\n');
  assert.equal((await m.a('note', 'replace', 'Odd', '--old', 'x\nfirst\nsecond', '--new', 'y')).code, 0);
  assert.equal(read(f), 'y\r\n');
  write(f, '---\ntype: note\n--- \nbody\n');
  assert.equal((await m.a('note', 'replace', 'Odd', '--old', 'type: note', '--new', 'type: task')).code, 2);
});

test('live: a name with a scope, and a component that is not there any more', async () => {
  const m = setup();
  assert.equal((await m.a('live', 'add', '@scope/pkg@1')).code, 0);
  await m.a('live', 'add', 'old@1');
  await m.a('live', 'add', 'old@2');
  assert.equal((await m.a('live', 'off', 'old', '--note', 'retired')).code, 0);
  assert.deepEqual((await m.a('live', '--json')).json().map((e) => [e.component, e.version]), [['@scope/pkg', '1']]);
  assert.equal((await m.a('live', 'list', '--json')).json().length, 3);
  assert.equal((await m.a('live', 'off', 'nope')).code, 2);
});
