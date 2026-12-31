'use strict';
// 0.19.0: no text of a user is lost when a write fails or a command dies.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const state = require('../scripts/lib/state');

const A = 'aaaa1111-0000-4000-8000-000000000000';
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
// Fails the calls of fs that `bad(name, args)` says, while `fn` runs.
async function failing(bad, fn) {
  const names = ['readFileSync', 'writeFileSync', 'renameSync', 'rmSync', 'unlinkSync'];
  const real = Object.fromEntries(names.map((n) => [n, fs[n]]));
  for (const n of names) {
    fs[n] = (...args) => {
      const code = bad(n, args);
      if (code) throw Object.assign(new Error(`${code}: ${n}`), { code });
      return real[n](...args);
    };
  }
  try {
    return await fn();
  } finally {
    Object.assign(fs, real);
  }
}
const base = (a) => String(a[0]).replace(/\\/g, '/').split('/').pop();
const redo = (m) => (fs.existsSync(m.note('.brain', 'redo')) ? fs.readdirSync(m.note('.brain', 'redo')) : []);

test('all or none: a note that could not be read is never taken for a new one', async () => {
  const m = setup();
  await m.a('task', 'add', 'Zero');
  write(join(m.code, 'f.txt'), 'One\nTwo\n');
  const board = m.note('00_Inbox', 'Plan.md');
  const before = read(board);
  let left = 0;
  for (let skipReads = 0; skipReads < 6; skipReads++) {
    left = skipReads;
    let writes = 2;
    await failing((n, a) => {
      if (base(a) !== 'Plan.md') return null;
      if (n === 'readFileSync') return left-- === 0 ? 'EBUSY' : null;
      if (n === 'writeFileSync') return writes-- > 0 ? 'EBUSY' : null;
      return null;
    }, () => m.a('task', 'add', '--file', 'f.txt'));
    assert.ok(fs.existsSync(board), `read ${skipReads}`);
    assert.ok(read(board).includes('[[Zero]]'), `read ${skipReads}`);
    write(board, before);
    for (const f of ['One', 'Two']) fs.rmSync(m.note('10_Notes', 'Tasks', `${f}.md`), { force: true });
  }
});

test('all or none on a full disk: taken back all the same, and said', async () => {
  const m = setup();
  await m.a('task', 'add', 'Zero');
  await m.a('question', 'add', 'Zero?', '--to', 'T');
  write(join(m.code, 'f.txt'), 'One\nTwo\n');
  const files = () => fs.readdirSync(m.vault, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).sort().map((f) => [f, read(join(m.vault, f))]);
  const before = files();
  for (const [args, mark] of [[['question', 'add', '--to', 'T'], 'Two'], [['task', 'add'], 'Two']]) {
    let full = false;
    const r = await failing((n, a) => {
      if (n !== 'writeFileSync') return null;
      if (String(a[1]).includes(mark)) full = true;
      return full && !fs.existsSync(a[0]) ? 'ENOSPC' : null;
    }, () => m.a(...args, '--file', 'f.txt'));
    assert.notEqual(r.code, 0);
    assert.match(r.err, /nothing added/);
    assert.deepEqual(files(), before, args[0]);
  }
});

test('a copy kept aside that cannot be removed: the note is written, no error, and an undone text does not come back', async () => {
  const m = setup();
  await m.a('question', 'add', 'Zero?', '--to', 'T');
  let r = await failing((n, a) => (n === 'rmSync' && String(a[0]).endsWith('.redo') ? 'EPERM' : null), () => m.a('question', 'add', 'Single?', '--to', 'T'));
  assert.equal(r.code, 0, r.err);
  write(join(m.code, 'f.txt'), 'One?\nTwo?\n');
  r = await failing((n, a) => (n === 'rmSync' && String(a[0]).endsWith('.redo') ? 'EPERM' : n === 'writeFileSync' && String(a[1]).includes('Two?') ? 'ENOSPC' : null), () => m.a('question', 'add', '--file', 'f.txt', '--to', 'T'));
  assert.notEqual(r.code, 0);
  await m.a('idea', 'add', 'later');
  const list = (await m.a('question', 'list')).text;
  assert.match(list, /Single\?/);
  assert.doesNotMatch(list, /One\?/);
  assert.deepEqual(redo(m), []);
});

// What a killed command leaves: the copy aside, and the note as `there`.
function killed(m, file, text, there, { old = 'old text\n', noteAt = 0, name = '999999.aaaaaaaa' } = {}) {
  const sha = require('node:crypto').createHash('sha1').update(old).digest('hex');
  const f = m.note('.brain', 'redo', `${name}.redo`);
  write(f, `${JSON.stringify({ file: '10_Notes/N.md', was: sha })}\n${text}`);
  write(file, there);
  const at = new Date(Date.now() - 100000);
  fs.utimesSync(f, at, at);
  fs.utimesSync(file, at, new Date(at.getTime() + noteAt));
}

test('after a killed command: finished, left alone, or kept for the user', async () => {
  const m = setup();
  const file = m.note('10_Notes', 'N.md');
  const text = 'one\ntwo\nthe last line\n';
  const after = async (...args) => {
    killed(m, file, text, ...args);
    const r = await m.a('idea', 'add', `i${Math.random()}`);
    assert.deepEqual(redo(m), []);
    return { now: read(file), err: r.err };
  };
  assert.equal((await after('one\nt')).now, text, 'cut');
  assert.equal((await after('')).now, text, 'emptied by the write');
  assert.equal((await after('one\ntwo\n', { noteAt: 60000 })).now, 'one\ntwo\n', 'the user took the last line away since');
  assert.equal((await after('', { noteAt: 60000 })).now, '', 'the user emptied it since');
  assert.equal((await after('one\n', { old: 'one\n' })).now, 'one\n', 'never begun: as it was');
  const cut = await after('one\nt\n', { noteAt: 60000 });
  assert.equal(cut.now, 'one\nt\n');
  assert.match(cut.err, /N\.md/);
  const kept = /(\S*lost\S*)/.exec(cut.err)[1];
  assert.equal(read(join(m.vault, kept)), text);
  assert.equal((await m.a('idea', 'add', 'quiet')).err, '', 'said once');
  assert.match((await after('\0'.repeat(text.length))).err, /N\.md/, 'zeros, as a power cut leaves them');
});

test('a copy that cannot be read goes after a day', async () => {
  const m = setup();
  const f = m.note('.brain', 'redo', '999999.bbbbbbbb.redo');
  write(f, '\0\0\0');
  await m.a('idea', 'add', 'one');
  const old = new Date(Date.now() - 2 * 86400000);
  if (fs.existsSync(f)) fs.utimesSync(f, old, old);
  await m.a('idea', 'add', 'two');
  assert.deepEqual(redo(m), []);
});

test('a note that is not UTF-8 is not touched', async () => {
  const m = setup();
  const file = m.note('10_Notes', 'Old.md');
  const bytes = Buffer.from('citt\u00e0\nport 80\n', 'latin1');
  fs.writeFileSync(file, bytes);
  for (const args of [['note', 'replace', 'Old', '--old', 'port 80', '--new', 'port 81'], ['note', 'tick', 'Old', 'x']]) {
    const r = await m.a(...args);
    assert.equal(r.code, 2);
    assert.match(r.err, /UTF-8/);
    assert.ok(fs.readFileSync(file).equals(bytes));
  }
});

test('number: a range written by hand is never given again', async () => {
  for (const line of ['map 11 - 30', 'map 11 \u2013 30', 'map 11 \u2014 30', 'map 11 to 30', 'map 30-11']) {
    const m = setup();
    await m.a('number', 'take', 'map', '1-10', '--for', 'x');
    const f = m.note('10_Notes', 'Numbers.md');
    write(f, `${read(f)}- 2026-06-10 \u2014 ${line} \u00b7 for: by hand\n`);
    const r = await m.a('number', 'take', 'map', '--count', '5', '--for', 'y');
    assert.ok(r.code === 2 || /31-35/.test(r.text), `${line}: ${r.text}`);
  }
});

test('live off: only of its project', async () => {
  const m = setup();
  await m.a('live', 'add', 'server@3', '--project', 'shop');
  await m.a('live', 'add', 'server@2', '--project', 'app');
  const both = await m.a('live', 'off', 'server');
  assert.equal(both.code, 2);
  assert.match(both.err, /shop/);
  const r = await m.a('live', 'off', 'server', '--project', 'app');
  assert.match(r.text, /app/);
  assert.deepEqual((await m.a('live', '--json')).json().map((e) => e.project), ['shop']);
});

test('facts: blank lines and list marks between topics', async () => {
  const m = setup();
  await m.a('checkpoint', '--facts', 'live=server 77', '--facts', 'branch=old');
  await m.a('checkpoint', '--facts', '- live=server 78\n\n- branch=new\n');
  assert.equal(state.readFacts(m.vault, A), '\u2022 live: server 78\n\u2022 branch: new');
});
