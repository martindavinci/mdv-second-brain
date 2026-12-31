'use strict';
// 0.19.0: what the words of `brain keep-out` are looked for in, and what does not stop anyone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const keep = require('../scripts/lib/keepout');
const git = require('../scripts/lib/git');

const A = 'aaaa1111-0000-4000-8000-000000000000';
const skip = git.available() ? false : 'git not available';
const NOW = new Date(2026, 5, 10, 9, 0);

function setup(opts) {
  const m = makeVault(opts);
  const cli = (sid, env = {}) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: m.code, home: join(m.t, 'home'), now: NOW, ...o, ...env });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  return { ...m, a: cli(A), cli, note: (...p) => join(m.vault, ...p) };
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

function pushed(m, name = 'app') {
  const repo = repoAt(join(m.code, name));
  sh(repo, 'init', '-q', '--bare', join(m.t, `${name}.git`));
  sh(repo, 'remote', 'add', 'origin', join(m.t, `${name}.git`));
  sh(repo, 'push', '-q', '-u', 'origin', 'main');
  const commit = (msg) => {
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', msg);
  };
  return { repo, commit, run: m.cli(A, { cwd: repo }) };
}

test('keep-out check: names without text, files called binary, UTF-16, merges, tags, staged text', { skip }, async () => {
  const cases = {
    'a binary and an empty file': (r) => {
      fs.writeFileSync(join(r.repo, 'acme-logo.png'), Buffer.from([0x89, 0x50, 0, 0, 1, 2]));
      r.commit('x');
    },
    'an empty file': (r) => {
      write(join(r.repo, 'acme-empty.txt'), '');
      r.commit('x');
    },
    'a file git may not show': (r) => {
      write(join(r.repo, '.gitattributes'), '*.json -diff\n');
      write(join(r.repo, 'data.json'), '{ "who": "Acme" }\n');
      r.commit('x');
    },
    'UTF-16, committed': (r) => {
      fs.writeFileSync(join(r.repo, 'u.txt'), Buffer.from('\ufeffclient Acme\r\n', 'utf16le'));
      r.commit('x');
    },
    'UTF-16, not committed': (r) => fs.writeFileSync(join(r.repo, 'u.txt'), Buffer.from('\ufeffclient Acme\r\n', 'utf16le')),
    'said while merging': (r) => {
      sh(r.repo, 'checkout', '-q', '-b', 'side');
      write(join(r.repo, 'a.txt'), 'side\n');
      r.commit('side');
      sh(r.repo, 'checkout', '-q', 'main');
      write(join(r.repo, 'a.txt'), 'main\n');
      r.commit('main');
      spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'merge', 'side'], { cwd: r.repo });
      write(join(r.repo, 'a.txt'), 'both, for Acme\n');
      r.commit('merged');
    },
    'a tag on a pushed commit': (r) => sh(r.repo, 'tag', '-a', 'v1', '-m', 'for Acme'),
    'staged, then taken out of the file': (r) => {
      write(join(r.repo, 'a.txt'), 'Acme\n');
      sh(r.repo, 'add', '.');
      write(join(r.repo, 'a.txt'), 'one\n');
    },
    'other spellings': (r) => write(join(r.repo, 'n.txt'), 'BigCorp\n'),
  };
  const m = setup();
  await m.a('keep-out', 'add', 'Acme', 'big corp');
  await Promise.all(Object.entries(cases).map(async ([name, make], i) => {
    const r = pushed(m, `app${i}`);
    assert.equal((await r.run('keep-out', 'check')).code, 0, `clean: ${name}`);
    make(r);
    assert.equal((await r.run('keep-out', 'check')).code, 5, name);
  }));
});

test('keep-out check: what is public already is not said again; a wrong folder is an error; the repo is named', { skip }, async () => {
  const m = setup();
  const r = pushed(m);
  write(join(r.repo, 'acme.txt'), 'Acme one\nAcme two\nx\n');
  r.commit('Acme');
  sh(r.repo, 'push', '-q');
  await m.a('keep-out', 'add', 'Acme');
  write(join(r.repo, 'acme.txt'), 'Acme two\nAcme one\ny\n');
  r.commit('order');
  const ok = await r.run('keep-out', 'check');
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.text, /app/);
  assert.equal((await m.a('keep-out', 'check', 'app/typo')).code, 2);
});

test('keep-out: a vault that had the word before the list goes on working', { skip }, async () => {
  const m = gitSetup();
  await m.a('project', 'add', 'shop');
  await m.a('task', 'add', 'Export for Acme', '--project', 'shop');
  await m.a('task', 'add', 'Second', '--project', 'shop');
  assert.equal((await m.a('commit', '-m', 'before')).code, 0);
  await m.a('keep-out', 'add', 'Acme');
  await m.a('task', 'done', 'Export for Acme');
  let r = await m.a('commit', '-m', 'done');
  assert.equal(r.code, 0, r.err);
  // a month later the upkeep of the commit moves the card to the archive
  const later = m.cli(A, { now: new Date(2026, 7, 10, 9, 0) });
  await later('note', 'append', 'Second', '--section', 'Log', '--text', '- clean');
  r = await later('commit', '-m', 'clean');
  assert.equal(r.code, 0, r.err);
  await later('project', 'rename', 'shop', 'store');
  r = await later('commit', '-m', 'renamed');
  assert.equal(r.code, 0, r.err);
  await later('note', 'append', 'Second', '--section', 'Log', '--text', '- a call with Acme');
  assert.equal((await later('commit', '-m', 'x')).code, 5, 'what is new still stops');
});

test('keep-out: UTF-16 and big notes are read, by commit too', { skip }, async () => {
  const m = gitSetup();
  await m.a('commit', '-m', 'start');
  await m.a('keep-out', 'add', 'Acme');
  const f = m.note('10_Notes', 'U16.md');
  fs.writeFileSync(f, Buffer.from('\ufeffclient Acme\r\n', 'utf16le'));
  assert.equal((await m.a('commit', '-m', 'x')).code, 5);
  fs.rmSync(f);
  write(m.note('10_Notes', 'Big.md'), `${'a line of text\n'.repeat(400000)}Acme\n`);
  assert.equal((await m.a('commit', '-m', 'x')).code, 5);
});

test('keep-out: the list follows a moved vault, survives parallel adds, and is never quietly empty', async () => {
  const m = setup();
  const brain = join(__dirname, '..', 'scripts', 'brain.js');
  const env = { ...process.env, MDV_SECOND_BRAIN_CONFIG: m.cfgFile };
  const codes = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => new Promise((done) => spawn(process.execPath, [brain, 'keep-out', 'add', `word${n}`], { cwd: m.code, env, stdio: 'ignore' }).on('close', done))));
  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0]);
  const a = m.cli(A, { env });
  assert.equal((await a('keep-out', 'list', '--json')).json().words.length, 6);
  const cfg = JSON.parse(read(m.cfgFile));
  fs.renameSync(m.vault, join(m.t, 'moved'));
  cfg.workspaces.w.vault = join(m.t, 'moved');
  write(m.cfgFile, JSON.stringify(cfg));
  assert.equal((await a('keep-out', 'list', '--json')).json().words.length, 6);
  const list = join(dirname(m.cfgFile), 'keep-out.json');
  write(list, read(list).replace(/\[[^\]]*\]/, '"word1"'));
  assert.equal((await a('keep-out', 'list')).code, 5);
  await a('question', 'add', 'x?', '--to', 'T');
  assert.equal((await a('question', 'export', '--to', 'T')).code, 5);
});

test('brain check still answers when the repo cannot be looked at', { skip }, async () => {
  const m = setup();
  const r = pushed(m);
  await m.a('keep-out', 'add', 'Acme');
  const real = git.runRaw;
  git.runRaw = (dir, args, ...rest) => {
    if (args.includes('rev-list')) throw Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS' });
    return real(dir, args, ...rest);
  };
  try {
    const c = await r.run('check');
    assert.equal(c.code, 0, c.err);
    assert.match(c.text, /keep-out: not checked/);
  } finally {
    git.runRaw = real;
  }
});

test('keep-out: the home folder in any spelling, and not in an address', () => {
  const win = keep.homeMatcher(['C:', 'Users', 'bob'].join('\\'));
  const nix = keep.homeMatcher(['', 'home', 'bob'].join('/'));
  const yes = (m, parts, sep, start = '') => assert.deepEqual(keep.inLine(`see "${start}${parts.join(sep)}${sep}x"`, [m]), ['home folder'], start + parts.join(sep));
  yes(win, ['C:', 'users', 'BOB'], '\\');
  yes(win, ['C:', 'Users', 'bob'], '\\\\');
  yes(win, ['c', 'Users', 'bob'], '/', '/');
  yes(win, ['mnt', 'c', 'Users', 'bob'], '/', '/');
  yes(win, ['C-', 'Users', 'bob'], '-');
  yes(nix, ['home', 'bob'], '/', '/');
  yes(nix, ['home', 'bob'], '/', 'file:///');
  assert.deepEqual(keep.inLine('https://x.org/root/a', [keep.homeMatcher('/root')]), []);
  assert.deepEqual(keep.inLine(['', 'home', 'bobby', 'x'].join('/'), [nix]), []);
});

test('keep-out: a word across two lines, and across two parts of a big file', { skip }, async () => {
  const m = setup();
  const r = pushed(m);
  await m.a('keep-out', 'add', 'big corp');
  write(join(r.repo, 'a.txt'), 'one\nfor big\ncorp\n');
  r.commit('x');
  const hit = (await r.run('keep-out', 'check', '--json')).json().hits;
  assert.deepEqual(hit.map((h) => [h.where, h.file, h.line]), [['text', 'a.txt', 2]]);
  const eight = 8 * 1024 * 1024;
  const line = 'some text here\n';
  const head = line.repeat(Math.floor((eight - 5) / line.length));
  write(join(r.repo, 'big.txt'), `${head}${'x'.repeat(eight - 4 - head.length - 1)} big corp\n${line.repeat(10)}`);
  const big = (await r.run('keep-out', 'check', '--json')).json().hits.filter((h) => h.file === 'big.txt');
  assert.deepEqual(big.map((h) => h.line), [head.split('\n').length]);
});

test('keep-out check says what it did not look at', { skip }, async () => {
  const m = setup();
  const r = pushed(m);
  await m.a('keep-out', 'add', 'Acme');
  sh(r.repo, 'checkout', '-q', '-b', 'side');
  write(join(r.repo, 'b.txt'), 'Acme\n');
  r.commit('b');
  sh(r.repo, 'checkout', '-q', 'main');
  const c = await r.run('keep-out', 'check');
  assert.equal(c.code, 0, c.text);
  assert.match(c.text, /not looked at: 1 commit of other local branches/);
  assert.equal((await r.run('keep-out', 'check', '--all')).code, 5);
});
