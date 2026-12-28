'use strict';
// brain health --visibility: do the lists agree on what may be seen? Counts and reasons only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, read, write, io } = require('./helpers');
const { main } = require('../scripts/brain');
const git = require('../scripts/lib/git');

const hasGit = git.available();

function setup(opts) {
  const m = makeVault(opts);
  const brain = async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b', ...args], { cwd: m.code, home: m.t, env: {}, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  return { ...m, brain };
}

function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[f] = `${fs.statSync(f).mtimeMs} ${fs.readFileSync(f, 'latin1')}`;
    }
  };
  walk(dir);
  return out;
}

const SECRET = 'Walrus deal';

async function vaultOf(opts) {
  const m = setup(opts);
  await m.brain('board', 'setup');
  await m.brain('task', 'add', 'Open work', '--project', 'shop');
  await m.brain('task', 'add', 'Inner work', '--project', 'shop');
  fs.writeFileSync(m.board, read(m.board).replace(/(\[\[Inner work[^\n]*)/, '$1 #internal'));
  write(join(m.vault, '20_Projects', 'shop', 'Tasks', `${SECRET}.local.md`), `---\ntype: task\nstatus: todo\nproject: "[[shop]]"\n---\n# ${SECRET}\n\nwalrus body\n`);
  await m.brain('index');
  return m;
}

test('visibility: the agent\'s context and the public board apart, no private title, private notes not read', async () => {
  const m = await vaultOf();
  const before = snapshot(m.vault);
  const real = fs.readFileSync;
  fs.readFileSync = (f, ...a) => {
    if (typeof f === 'string' && f.endsWith('.local.md')) throw new Error('a private note was read');
    return real(f, ...a);
  };
  let r;
  try {
    r = await m.brain('health', '--visibility', '--json');
  } finally {
    fs.readFileSync = real;
  }
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(m.vault), before);
  const v = r.json();
  assert.equal(v.ok, true);
  // an internal card is for the agent, not for the public page
  assert.deepEqual([v.surfaces.context.sources, v.surfaces.context.excluded, v.surfaces.context.outOfScope], [2, 1, 0]);
  assert.deepEqual([v.surfaces.publicBoard.sources, v.surfaces.publicBoard.excluded, v.surfaces.publicBoard.outOfScope], [1, 1, 0]);
  for (const s of ['context', 'search', 'indexes', 'boards', 'publicBoard', 'recap', 'logs']) assert.equal(v.surfaces[s].outOfScope + v.surfaces[s].inconsistent, 0, s);
  assert.ok(!/walrus|Inner work|\.local\.md/i.test(r.text));
  // what could not be looked at is said
  assert.equal(v.complete, false);
  assert.ok(v.unchecked.some((u) => u.surface === 'git'));
  assert.match((await m.brain('health', '--visibility')).text, /not checked: git/);
});

test('visibility: what older versions left is counted by reason, never named', { skip: !hasGit }, async () => {
  const m = await vaultOf({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
  const left = join(m.vault, '90_Archive', 'shop', 'Tasks', `${SECRET}.local — Log.md`);
  write(left, '# log\n');
  git.run(m.vault, ['add', '-f', '--', left]);
  git.run(m.vault, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'old']);
  // an index that still lists it, and a card
  const bugs = join(m.vault, '00_Inbox', 'Bugs.md');
  fs.appendFileSync(bugs, `- [[${SECRET}.local]] — todo\n`);
  fs.writeFileSync(m.board, read(m.board).replace('## ToDo\n', `## ToDo\n\n- [ ] [[${SECRET}.local]]`));
  const r = await m.brain('health', '--visibility', '--json');
  const v = r.json();
  assert.equal(v.ok, false);
  assert.deepEqual(v.surfaces.logs.reasons, { 'private-leftover': 1 });
  assert.deepEqual(v.surfaces.indexes.reasons, { 'links-private': 1 });
  assert.deepEqual(v.surfaces.boards.reasons, { 'links-private': 1 });
  assert.deepEqual(v.surfaces.git.reasons, { tracked: 1, 'in-history': 1 });
  assert.equal(v.surfaces.publicBoard.outOfScope, 0);
  assert.ok(!/walrus/i.test(r.text));
  const { text } = await m.brain('health', '--visibility');
  assert.ok(!/walrus/i.test(text));
  assert.match(text, /logs: 1 .*private note/);
  // as private as the note they came from: no command of the plugin finds them
  assert.equal((await m.brain('search', 'log', '--archive', '--json')).json().filter((x) => /local/.test(x.path)).length, 0);
  assert.equal(v.surfaces.search.outOfScope, 0);
  // the usual health says it too, by number
  const h = await m.brain('health');
  assert.match(h.text, /left of private notes by versions up to 0\.16\.0: 1 file.*1 tracked by git/);
});

test('visibility: a published page that still shows a card now internal', async () => {
  const m = await vaultOf();
  await m.brain('board', 'html', '--project', 'shop');
  await m.brain('board', 'published', '--project', 'shop', '--target', 'site', '--slug', 'home');
  fs.writeFileSync(m.board, read(m.board).replace(/(\[\[Open work[^\n]*)/, '$1 #internal'));
  const v = (await m.brain('health', '--visibility', '--json')).json();
  assert.deepEqual([v.surfaces.publicBoard.inconsistent, v.surfaces.publicBoard.reasons], [1, { 'published-now-hidden': 1 }]);
  // one published before the cards had a name of ours cannot be compared
  const file = join(m.vault, '.brain', 'public-board.json');
  const s = JSON.parse(read(file));
  for (const x of Object.values(s.scopes)) for (const p of [x.made, ...Object.values(x.published)]) delete p.refs;
  fs.writeFileSync(file, JSON.stringify(s));
  const old = (await m.brain('health', '--visibility', '--json')).json();
  assert.ok(old.unchecked.some((u) => u.surface === 'publicBoard'));
});
