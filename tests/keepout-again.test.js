'use strict';
// 0.19.0: what must not slip past `brain keep-out`, and what must not stop anyone for ever.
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

test('keep-out check: what a merge adds by itself, staged bytes, a second remote, tags off the branch', { skip }, async () => {
  const merge = (r, make) => {
    sh(r.repo, 'checkout', '-q', '-b', 'side');
    write(join(r.repo, 'b.txt'), 'side\n');
    r.commit('side');
    sh(r.repo, 'checkout', '-q', 'main');
    write(join(r.repo, 'c.txt'), 'main\n');
    r.commit('main');
    sh(r.repo, 'merge', '-q', '--no-commit', 'side');
    make();
    r.commit('merged');
  };
  const utf16 = Buffer.from('\ufefffor Acme\r\n', 'utf16le');
  const cases = {
    'a name only': (r) => merge(r, () => write(join(r.repo, 'acme-plan.txt'), 'x\n')),
    'a binary': (r) => merge(r, () => fs.writeFileSync(join(r.repo, 'x.bin'), Buffer.concat([Buffer.alloc(40), Buffer.from('for Acme '), Buffer.alloc(40, 1)]))),
    'staged UTF-16': (r) => {
      fs.writeFileSync(join(r.repo, 'u.txt'), utf16);
      sh(r.repo, 'add', '.');
      fs.rmSync(join(r.repo, 'u.txt'));
    },
    'pushed only to another remote': (r) => {
      sh(r.repo, 'init', '-q', '--bare', `${r.repo}-two.git`);
      sh(r.repo, 'remote', 'add', 'two', `${r.repo}-two.git`);
      write(join(r.repo, 'a.txt'), 'Acme\n');
      r.commit('x');
      sh(r.repo, 'push', '-q', 'two', 'main');
    },
    'text of an old encoding': (r) => {
      fs.writeFileSync(join(r.repo, 'l.txt'), Buffer.from('la Citt\u00e0 Nuova\n', 'latin1'));
      r.commit('x');
    },
    'one stray zero': (r) => {
      write(join(r.repo, 'z.txt'), `${'some text\n'.repeat(30)}\0 QZX\n`);
      r.commit('x');
    },
    'another sign between the parts': (r) => write(join(r.repo, 'n.txt'), 'the Foo Bar plan\n'),
  };
  const m = setup();
  await m.a('keep-out', 'add', 'Acme', 'foo-bar', 'citt\u00e0 nuova', 'QZX');
  for (const [name, make] of Object.entries(cases)) {
    const r = pushed(m, name.replace(/\W/g, ''));
    make(r);
    const c = await r.run('keep-out', 'check');
    assert.equal(c.code, 5, `${name}: ${c.text}`);
  }
  assert.equal((await m.a('keep-out', 'add', '*corp')).code, 2);
});

test('keep-out check: what is on the remote already is not said for ever', { skip }, async () => {
  const m = setup();
  const r = pushed(m);
  sh(r.repo, 'checkout', '-q', '-b', 'acme-fix');
  fs.appendFileSync(join(r.repo, 'a.txt'), 'two\n');
  sh(r.repo, 'commit', '-q', '-a', '-m', 'x', '--author', 'Bob at Acme <bob@example.com>');
  sh(r.repo, 'tag', '-a', 'v1', '-m', 'for Acme');
  sh(r.repo, 'push', '-q', '-u', 'origin', 'acme-fix', 'v1');
  await m.a('keep-out', 'add', 'Acme');
  let c = await r.run('keep-out', 'check');
  assert.equal(c.code, 0, c.text);
  fs.appendFileSync(join(r.repo, 'a.txt'), 'three\n');
  sh(r.repo, 'commit', '-q', '-a', '-m', 'y', '--author', 'Bob at Acme <bob@example.com>');
  c = await r.run('keep-out', 'check');
  assert.equal(c.code, 0, c.text);
  sh(r.repo, 'tag', '-a', 'v2', '-m', 'for Acme', 'HEAD~1');
  assert.equal((await r.run('keep-out', 'check')).code, 5, 'a tag the remote does not have');
  assert.doesNotMatch((await r.run('check')).text, /keep-out: \d+ place/, 'brain check asks no remote: it does not count what it cannot know');
});

test('keep-out: what was not read is said by commit and check', { skip }, async () => {
  const big = Buffer.concat([Buffer.alloc(9 * 1024 * 1024), Buffer.from('Acme')]);
  const m = gitSetup();
  await m.a('commit', '-m', 'start');
  await m.a('keep-out', 'add', 'Acme');
  fs.writeFileSync(m.note('10_Notes', 'scan.pdf'), big);
  fs.writeFileSync(m.note('10_Notes', 'z.docx'), Buffer.from('PK\u0003\u0004 zipped', 'latin1'));
  for (const extra of [['--dry-run'], []]) {
    const c = await m.a('commit', '-m', 'x', ...extra);
    assert.equal(c.code, 0, c.err);
    assert.match(c.text, /not looked into.*scan\.pdf/);
    assert.match(c.text, /not looked into.*z\.docx/);
  }
  const r = pushed(m);
  fs.writeFileSync(join(r.repo, 's.bin'), big);
  const v = (await r.run('check', '--json')).json();
  assert.equal(v.complete, false);
  assert.ok(v.unchecked.some((u) => u.rule === 'keep-out' && /s\.bin/.test(u.why)));
});

test('keep-out: a list that went missing stops, a copied vault has its own', async () => {
  const m = setup();
  await m.a('keep-out', 'add', 'Acme');
  const list = join(dirname(m.cfgFile), 'keep-out.json');
  const env = { env: { MDV_SECOND_BRAIN_CONFIG: m.cfgFile } };
  const a = m.cli(A, env);
  await a('keep-out', 'add', 'Acme');
  // a copy of the vault, .brain too
  fs.cpSync(m.vault, join(m.t, 'copy'), { recursive: true });
  const cfg = JSON.parse(read(m.cfgFile));
  cfg.workspaces.w.vault = join(m.t, 'copy');
  write(join(m.t, 'copy.json'), JSON.stringify(cfg));
  const copy = async (...args) => {
    const o = io();
    const code = await main(['--config', join(m.t, 'copy.json'), '--session', A, ...args], { cwd: m.code, now: NOW, ...o, ...env });
    return { code, text: o.text(), err: o.errText() };
  };
  assert.match((await copy('keep-out', 'list')).text, /Acme/);
  assert.equal((await copy('keep-out', 'remove', 'Acme')).code, 0);
  assert.match((await a('keep-out', 'list')).text, /Acme/);
  // the list is gone
  fs.rmSync(list);
  assert.equal((await a('keep-out', 'list')).code, 5);
  await a('question', 'add', 'Acme?', '--to', 'T');
  assert.equal((await a('question', 'export', '--to', 'T')).code, 5);
  assert.equal((await a('keep-out', 'add', 'Acme')).code, 0, 'the way out');
  assert.equal((await a('keep-out', 'remove', 'Acme')).code, 0);
  assert.equal((await a('keep-out', 'list')).code, 0);
});

test('keep-out: a known note name covers only itself; old text in other encodings is old', { skip }, async () => {
  const m = gitSetup();
  write(m.note('10_Notes', 'Acme.md'), '# Acme\n');
  fs.writeFileSync(m.note('10_Notes', 'U.md'), Buffer.from('\ufeffold Acme line\r\nx\r\n', 'utf16le'));
  const nfd = 'perche\u0301 Acme\n';
  write(m.note('10_Notes', 'D.md'), `${nfd}x\n`);
  assert.equal((await m.a('commit', '-m', 'start')).code, 0);
  await m.a('keep-out', 'add', 'Acme');
  sh(m.vault, 'config', 'grep.column', 'true');
  fs.writeFileSync(m.note('10_Notes', 'U.md'), Buffer.from('\ufeffold Acme line\r\ny\r\n', 'utf16le'));
  fs.rmSync(m.note('10_Notes', 'D.md'));
  write(m.note('10_Notes', 'Sub', 'D.md'), `y\n${nfd}`);
  write(m.note('10_Notes', 'L.md'), 'see [[Acme]] and [[Acme|them]] and [[Acme#x]]\n');
  let c = await m.a('commit', '-m', 'edits');
  assert.equal(c.code, 0, c.err);
  for (const bad of ['[[Acme Industries]]', '[[Acme-secret plan]]', '[[Acme pays 2M']) {
    write(m.note('10_Notes', 'L.md'), `${bad}\n`);
    c = await m.a('commit', '-m', 'x');
    assert.equal(c.code, 5, bad);
  }
});
