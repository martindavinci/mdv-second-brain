'use strict';
// What writes does it whole, for the notes it says, and leaves the rest of the vault as people know it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, basename } = require('node:path');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const board = require('../scripts/lib/board');
const git = require('../scripts/lib/git');
const taken = require('../scripts/lib/taken');
const tasks = require('../scripts/lib/tasks');

const A = '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b';
const B = '7d2c1b3a-6e5f-4a1b-8c9d-1a2b3c4d5e6f';

function setup(opts) {
  const m = makeVault(opts);
  const as = (sid) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', sid, ...args], { cwd: m.code, home: m.t, env: {}, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  return { ...m, as, a: as(A), b: as(B) };
}
const typeOn = (file, lane, lines) => {
  const B0 = board.parseBoard(read(file));
  board.appendCardLines(board.ensureStatusLane(B0, lane), lines);
  fs.writeFileSync(file, board.serializeBoard(B0));
};
// `fails(file)`: that write stops as when another program holds the file
async function whileBusy(fails, fn) {
  const real = fs.writeFileSync;
  fs.writeFileSync = (f, ...rest) => {
    if (typeof f === 'string' && fails(f)) throw Object.assign(new Error(`EBUSY: ${basename(f)}`), { code: 'EBUSY' });
    return real(f, ...rest);
  };
  try {
    return await fn();
  } finally {
    fs.writeFileSync = real;
  }
}

test('a live note whose name only looks like what an old version left is an ordinary one', { skip: !git.available() }, async () => {
  const m = setup({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
  for (const n of ['Reboot srv.local (3)', 'Read nas.local — Log']) {
    write(join(m.vault, '10_Notes', 'Tasks', `${n}.md`), `---\ntype: task\nstatus: todo\n---\n# ${n}\n`);
  }
  write(join(m.vault, '90_Archive', 'Tasks', 'Diary.local — Log.md'), '# log\n');
  assert.deepEqual((await m.a('task', 'list', '--json')).json().map((i) => i.name).sort(), ['Read nas.local — Log', 'Reboot srv.local (3)']);
  assert.equal((await m.a('health', '--json')).json().privateLeftovers.files, 1);
  assert.equal((await m.a('commit', '-m', 'x', '--all')).code, 0);
  const files = git.runRaw(m.vault, ['ls-files', '-z']).split('\0');
  assert.ok(files.includes('10_Notes/Tasks/Reboot srv.local (3).md') && files.includes('10_Notes/Tasks/Read nas.local — Log.md'));
  assert.ok(!files.some((f) => f.includes('Diary')));
  assert.equal((await m.a('task', 'done', 'Reboot srv.local (3)')).code, 0);
});

test('stage and hand-off accept find a card only typed on the board so far', async () => {
  const m = setup();
  typeOn(m.board, 'todo', ['- [ ] Typed by hand']);
  assert.equal((await m.a('task', 'stage', 'Typed by hand', 'written')).code, 0);
  typeOn(m.board, 'todo', ['- [ ] Typed again']);
  await m.a('hand-off', 'add', 'Check', '--text', 'x');
  const r = await m.b('hand-off', 'accept', 'Check', '--task', 'Typed again');
  assert.equal(r.code, 0, r.err);
});

test('task sync --expect writes the plan that was looked at, or nothing', async () => {
  const m = setup();
  typeOn(m.board, 'todo', ['- [ ] One']);
  const { id } = (await m.a('task', 'sync', '--dry-run', '--json')).json();
  // a board saved after the check, before the writing
  const real = tasks.planId;
  const crypto = require('node:crypto');
  const createHash = crypto.createHash;
  let once = true;
  crypto.createHash = (...x) => {
    const h = createHash(...x);
    const digest = h.digest.bind(h);
    h.digest = (...y) => {
      const d = digest(...y);
      if (once && d.startsWith(id)) {
        once = false;
        typeOn(m.board, 'todo', ['- [ ] Two']);
      }
      return d;
    };
    return h;
  };
  let r;
  try {
    r = await m.a('task', 'sync', '--expect', id);
  } finally {
    crypto.createHash = createHash;
  }
  assert.ok(real && !once);
  assert.equal(r.code, 7);
  assert.equal(tasks.findNote(m.vault, 'One'), null);
});

test('a sync stopped by a busy file leaves every board as it was', async () => {
  const m = setup();
  await m.a('task', 'add', 'Rt', '--project', 'shop');
  await m.a('project', 'add', 'shop');
  await m.a('project', 'split', 'shop');
  const own = join(m.vault, '00_Inbox', 'shop', 'shop Plan.md');
  fs.writeFileSync(own, read(own).split('\n').filter((l) => !l.includes('[[Rt]]')).join('\n'));
  typeOn(m.board, 'todo', ['- [ ] [[Rt]] my words', '\t- sub line']);
  const before = [m.board, own].map(read);
  const r = await whileBusy((f) => f === own, () => m.a('task', 'sync'));
  assert.notEqual(r.code, 0);
  assert.deepEqual([m.board, own].map(read), before);
  assert.equal((await m.a('task', 'sync')).code, 0);
  assert.match(read(own), /\[\[Rt\]\] my words\n\t- sub line/);
});

test('hand-off accept: a failure after the card moved puts the card back too', async () => {
  const m = setup();
  await m.a('issue', 'add', 'Crash');
  await m.a('hand-off', 'add', 'Check', '--text', 'x');
  const files = [tasks.findNote(m.vault, 'Crash'), tasks.findNote(m.vault, 'Check'), m.board];
  const before = files.map(read);
  const r = await whileBusy((f) => basename(f) === 'Bugs.md', () => m.b('hand-off', 'accept', 'Check', '--task', 'Crash'));
  assert.notEqual(r.code, 0);
  assert.deepEqual(files.map(read), before);
  assert.equal(taken.holder(m.vault, 'Crash'), null);
});

test('hand-off accept: another card takes the place of the first; release clears only what accept wrote', async () => {
  const m = setup();
  for (const n of ['T1', 'T2']) await m.a('task', 'add', n);
  await m.a('hand-off', 'add', 'Check', '--text', 'x');
  const f = tasks.findNote(m.vault, 'Check');
  fs.writeFileSync(f, read(f).replace(/\n---\n/, '\ntask: my own field\naccepted: by the board\n---\n'));
  await m.b('hand-off', 'accept', 'Check', '--task', 'T1');
  const r = await m.b('hand-off', 'accept', 'Check', '--task', 'T2');
  assert.match(r.text, /nobody holds T1 now/);
  assert.equal(taken.holder(m.vault, 'T1'), null);
  assert.equal(taken.holder(m.vault, 'T2').session, B);
  await m.b('hand-off', 'release', 'Check');
  const { data } = tasks.readNote(f);
  assert.deepEqual([data.task, data.accepted, data.status], ['my own field', 'by the board', 'open']);
});

test('a heading inside a code block is no section', async () => {
  const m = setup();
  await m.a('task', 'add', 'F', '--destination', 'api@s', '--destination', 'web@s');
  const f = tasks.findNote(m.vault, 'F');
  fs.writeFileSync(f, `${read(f).trimEnd()}\n\n## Notes\n\n\`\`\`md\n## Proofs\n- an example\n\`\`\`\n\nafter\n`);
  await m.a('task', 'stage', 'F', 'built', '--component', 'api');
  assert.match((await m.a('task', 'destinations', 'F')).text, /api@s: built/);
  assert.match((await m.a('task', 'show', 'F', '--section', 'Notes')).text, /after/);
});

test('a card typed with a dot first gets a note that can be seen, and the next syncs go on', async () => {
  const m = setup();
  typeOn(m.board, 'todo', ['- [ ] .env cleanup']);
  for (let i = 0; i < 3; i++) assert.equal((await m.a('task', 'sync')).code, 0);
  assert.equal((await m.a('task', 'list', '--json')).json().length, 1);
  assert.equal((await m.a('task', 'add', '.npmrc too')).code, 0);
  assert.equal((await m.a('task', 'list', '--json')).json().length, 2);
});

test('checkpoint: a blank value saves nothing and says so', async () => {
  const m = setup();
  for (const k of ['--log', '--status']) assert.equal((await m.a('checkpoint', k, '   ')).code, 2, k);
});
