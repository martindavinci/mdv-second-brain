'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { read, write, makeVault, io } = require('./helpers');
const { main } = require('../scripts/brain');

const SPEC = '---\ntype: spec\n---\n# Upload spec\n\n## TODO\n- [ ] Resume uploads\n- [ ] Retry on timeout\n';

async function run(m, args, cwd) {
  const o = io();
  const code = await main(['--config', m.cfgFile, '--session', 'sess-cli-0001', ...args], { cwd: cwd || m.code, ...o });
  return { code, out: o.text(), err: o.errText() };
}

function setup() {
  const m = makeVault();
  write(join(m.vault, '10_Notes', 'Upload spec.md'), SPEC);
  return m;
}

test('note append / tick / verify from the CLI', async () => {
  const m = setup();
  const file = join(m.vault, '10_Notes', 'Upload spec.md');
  let r = await run(m, ['note', 'append', 'Upload spec', '--section', 'TODO', '--text', '- [ ] Progress bar']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /appended to Upload spec#TODO/);
  const long = join(m.t, 'long.md');
  fs.writeFileSync(long, 'line one\nline two\n');
  r = await run(m, ['note', 'append', 'Upload spec', '--section', 'Notes', '--text-file', long]);
  assert.equal(r.code, 0, r.err);
  assert.match(read(file), /## Notes\n\nline one\nline two\n$/);
  r = await run(m, ['note', 'tick', 'Upload spec', 'resume']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /ticked: - \[x\] Resume uploads/);
  r = await run(m, ['note', 'tick', 'Upload spec', 'nothing']);
  assert.equal(r.code, 2);
  assert.match(r.err, /no open checkbox matches "nothing"; open: Retry on timeout; Progress bar/);
  r = await run(m, ['note', 'verify', 'Upload spec', 'Retry on timeout', '--proof', 'test passes']);
  assert.equal(r.code, 0, r.err);
  assert.match(read(file), /- \[ \] Retry on timeout — verified \d{4}-\d{2}-\d{2}: test passes/);
  r = await run(m, ['note', 'verify', 'Upload spec', 'Progress']);
  assert.equal(r.code, 2);
  assert.match(r.err, /missing --proof/);
});

test('note claim / claims / release; a claimed note refuses other agents with exit 9', async () => {
  const m = setup();
  let r = await run(m, ['note', 'claim', 'Upload spec', '--agent', 'helper-a', '--minutes', '30']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /claimed 10_Notes\/Upload spec\.md for helper-a until \d\d:\d\d/);
  r = await run(m, ['note', 'claims']);
  assert.match(r.out, /10_Notes\/Upload spec\.md — helper-a until/);
  r = await run(m, ['note', 'tick', 'Upload spec', 'resume', '--agent', 'helper-b']);
  assert.equal(r.code, 9);
  assert.match(r.err, /claimed by helper-a until \d\d:\d\d/);
  r = await run(m, ['note', 'tick', 'Upload spec', 'resume', '--agent', 'helper-a']);
  assert.equal(r.code, 0, r.err);
  r = await run(m, ['note', 'release', 'Upload spec', '--agent', 'helper-a']);
  assert.equal(r.code, 0, r.err);
  r = await run(m, ['note', 'claims']);
  assert.match(r.out, /no claims/);
});

test('task add --todo, done --commit, discard --reason from the CLI', async () => {
  const m = setup();
  let r = await run(m, ['task', 'add', 'Retry on timeout', '--todo', 'Upload spec']);
  assert.equal(r.code, 0, r.err);
  r = await run(m, ['task', 'done', 'Retry on timeout', '--commit', 'abc1234', '--commit', 'def5678']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Retry on timeout → completed\nticked in Upload spec#TODO: - \[x\] Retry on timeout/);
  r = await run(m, ['task', 'add', 'Something new', '--todo', 'Upload spec#TODO']);
  r = await run(m, ['task', 'done', 'Something new']);
  assert.match(r.out, /nothing ticked in Upload spec#TODO \(no single match\); open: Resume uploads — brain note tick "Upload spec" "<text>"/);
  r = await run(m, ['task', 'add', 'Gone']);
  r = await run(m, ['task', 'discard', 'Gone', '--reason', 'removed from the code']);
  assert.equal(r.code, 0, r.err);
  r = await run(m, ['task', 'done', 'Gone', '--commit', 'zz']);
  assert.equal(r.code, 2);
  assert.match(r.err, /bad commit "zz": 7 to 40 hex characters/);
  r = await run(m, ['task', 'add', 'Bad link', '--todo', 'No such note']);
  assert.equal(r.code, 2);
  assert.match(r.err, /--todo: no note named "No such note"/);
  r = await run(m, ['task', 'done', 'Gone', '--reason', 'x']);
  assert.equal(r.code, 2, 'reason belongs to discard only');
});

test('done on a spec card moves the card only and says so', async () => {
  const m = setup();
  write(m.board, read(m.board).replace('## ToDo\n', '## ToDo\n\n- [ ] [[Upload spec]]\n'));
  const r = await run(m, ['task', 'done', 'Upload spec']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Upload spec → completed \(card only: spec note\)/);
  write(join(m.vault, '10_Notes', 'Bare.md'), '# Bare\n');
  const r2 = await run(m, ['task', 'done', 'Bare']);
  assert.equal(r2.code, 2);
  assert.match(r2.err, /not a task or issue, and no card on a board/);
});

test('every new command has help', async () => {
  const m = setup();
  for (const args of [['note'], ['note', 'append', '--help'], ['task', 'done', '--help'], ['help']]) {
    const r = await run(m, args);
    assert.ok(r.out.length + r.err.length > 0, args.join(' '));
  }
  assert.match((await run(m, ['note', 'append', '--help'])).out, /--text-file/);
  assert.match((await run(m, ['task', 'done', '--help'])).out, /--commit/);
  assert.match((await run(m, ['help'])).out, /note add\|append\|tick\|verify\|claim\|release\|claims/);
});

test('--text-file: UTF-16 with a BOM is decoded, a UTF-8 BOM dropped, binary refused', async () => {
  const m = setup();
  const file = join(m.vault, '10_Notes', 'Upload spec.md');
  const u16 = join(m.t, 'u16.txt');
  fs.writeFileSync(u16, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('- wide line\r\n', 'utf16le')]));
  let r = await run(m, ['note', 'append', 'Upload spec', '--section', 'TODO', '--text-file', u16]);
  assert.equal(r.code, 0, r.err);
  const bom = join(m.t, 'bom.txt');
  fs.writeFileSync(bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('- bom line\n')]));
  r = await run(m, ['note', 'append', 'Upload spec', '--section', 'TODO', '--text-file', bom]);
  assert.equal(r.code, 0, r.err);
  assert.match(read(file), /- \[ \] Retry on timeout\n- wide line\n- bom line\n$/);
  assert.doesNotMatch(read(file), /\uFEFF|\0/);
  const bin = join(m.t, 'bin.dat');
  fs.writeFileSync(bin, Buffer.from([0x41, 0x00, 0x42, 0x00]));
  r = await run(m, ['note', 'append', 'Upload spec', '--section', 'TODO', '--text-file', bin]);
  assert.equal(r.code, 2);
  assert.match(r.err, /not a text file/);
});

test('flags without a value and bad values are errors, not silently ignored', async () => {
  const m = setup();
  await run(m, ['task', 'add', 'Some work']);
  let r = await run(m, ['task', 'done', 'Some work', '--commit']);
  assert.equal(r.code, 2);
  assert.match(r.err, /--commit needs a sha/);
  r = await run(m, ['audit', '--days']);
  assert.equal(r.code, 2);
  r = await run(m, ['task', 'add', 'Dry', '--todo', 'No such note', '--dry-run']);
  assert.equal(r.code, 2);
  assert.match(r.err, /--todo: no note named "No such note"/);
  r = await run(m, ['note', 'claim', 'Upload spec', '--minutes', '1e12']);
  assert.equal(r.code, 2);
  assert.match(r.err, /bad --minutes/);
  r = await run(m, ['note', 'claim', 'Upload spec', '--agent', 'Helper', '--minutes', '3000']);
  assert.match(r.out, /until \d{4}-\d{2}-\d{2} \d\d:\d\d/, 'a claim past today shows its date');
  r = await run(m, ['note', 'tick', 'Upload spec', 'resume', '--agent', 'helper']);
  assert.equal(r.code, 0, 'agent ids ignore case');
});

test('a name two notes share asks for the path', async () => {
  const m = setup();
  write(join(m.vault, '20_Projects', 'alpha', 'Upload spec.md'), '# other\n');
  const r = await run(m, ['note', 'tick', 'Upload spec', 'resume']);
  assert.equal(r.code, 2);
  assert.match(r.err, /several notes have that name: .*10_Notes\/Upload spec\.md.*20_Projects\/alpha\/Upload spec\.md — give the vault-relative path/);
});
