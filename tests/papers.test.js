'use strict';
// 0.15.0: reports, hand-offs, cards taken by a session, templates, questions in number, switches, rules, the short command.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeVault, read, write, io, ymd, daysAgo } = require('./helpers');
const { main } = require('../scripts/brain');
const hook = require('../scripts/hook');
const state = require('../scripts/lib/state');

const A = 'aaaa1111-0000-4000-8000-000000000000';
const B = 'bbbb2222-0000-4000-8000-000000000000';
const today = ymd(new Date());

function setup(opts) {
  const m = makeVault(opts);
  const as = (sid, env = {}) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: m.code, home: join(m.t, 'home'), ...o, ...env });
    return { code, text: o.text().trim(), err: o.errText().trim() };
  };
  const json = async (run, ...args) => JSON.parse((await run(...args, '--json')).text);
  const context = (sid) => JSON.parse(hook.run('session-start', { session_id: sid, cwd: m.code }, { cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home') }).stdout).hookSpecificOutput.additionalContext;
  return { ...m, a: as(A), b: as(B), as, json, context };
}
const note = (m, rel) => read(join(m.vault, rel));

// --- reports ---

test('report add writes a note with its session and the lines to distil; list shows what is left', async () => {
  const m = setup();
  const r = await m.a('report', 'add', 'Import run', '--text', 'What was done.', '--distil', 'The importer needs the header row → MEMORY.md', '--distil', 'Retry twice');
  assert.equal(r.code, 0, r.err);
  const text = note(m, '10_Notes/Reports/Import run.md');
  assert.match(text, /^type: report$/m);
  assert.match(text, /^session: "?aaaa1111"?$/m);
  assert.match(text, /What was done\.\n\n## To distil\n\n- \[ \] The importer needs the header row → MEMORY\.md\n- \[ \] Retry twice\n/);
  assert.match((await m.a('report', 'list')).text, new RegExp(`Import run — ${today}, session aaaa1111, 2 to distil`));
});

test('report mark ticks one line, and the last one closes the report; without a line it closes it all', async () => {
  const m = setup();
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'First lesson', '--distil', 'Second lesson');
  await m.a('report', 'add', 'Two', '--text', 'y');
  assert.equal((await m.a('report', 'mark', 'One', 'First')).code, 0);
  assert.deepEqual((await m.json(m.a, 'report', 'list', '--undistilled')).map((r) => [r.name, r.open.length]), [['One', 1], ['Two', 0]]);
  await m.a('report', 'mark', 'One', 'Second');
  assert.match(note(m, '10_Notes/Reports/One.md'), new RegExp(`^distilled: "?${today}"?$`, 'm'));
  await m.a('report', 'mark', 'Two');
  assert.equal((await m.a('report', 'list', '--undistilled')).text, 'no reports to distil');
  assert.equal((await m.json(m.a, 'report', 'list')).length, 2);
  assert.equal((await m.a('report', 'mark', 'None')).code, 2);
});

test('distil --reports groups the open lines by destination, names those already written and the reports to close', async () => {
  const m = setup();
  write(join(m.vault, 'MEMORY.md'), '# Memory\n\n- The importer needs the header row in every file\n');
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'The importer needs the header row → MEMORY.md', '--distil', 'Cache lives in the temp folder → [[w]]');
  await m.b('report', 'add', 'Two', '--text', 'y', '--distil', 'Build twice before shipping → MEMORY.md', '--distil', 'No place yet');
  await m.b('report', 'add', 'Three', '--text', 'nothing to keep');
  const r = await m.a('distil', '--reports');
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /^MEMORY\.md: 2\n- The importer needs the header row \(One\) — similar in MEMORY\.md:3: "- The importer needs the header row in every file"\n- Build twice before shipping \(Two\)$/m);
  assert.match(r.text, /^\[\[w\]\]: 1\n- Cache lives in the temp folder \(One\)$/m);
  assert.match(r.text, /^no destination: 1\n- No place yet \(Two\)$/m);
  assert.match(r.text, /^nothing left to distil, can be closed: Three — brain report mark/m);
});

test('reports and hand-offs are not orphans for health', async () => {
  const m = setup();
  await m.a('report', 'add', 'Lonely', '--text', 'x');
  await m.a('hand-off', 'add', 'Alone', '--text', 'x');
  const h = await m.json(m.a, 'health');
  assert.deepEqual(h.orphans.filter((o) => /Lonely|Alone/.test(o)), []);
});

// --- hand-offs ---

test('a hand-off waits for the other sessions, and leaves once it is answered', async () => {
  const m = setup();
  assert.equal((await m.a('hand-off', 'add', 'Finish the exporter', '--text', 'The parser is done; the writer is missing.')).code, 0);
  assert.match(m.context(B), /hand-offs waiting: "Finish the exporter" \(session aaaa1111\) — `show "<name>"`, `hand-off accept "<name>"` to start, `hand-off done "<name>" --answer "…"` to close/);
  assert.doesNotMatch(m.context(A), /hand-offs waiting/);
  assert.equal((await m.b('hand-off', 'done', 'Finish the exporter')).code, 2);
  assert.equal((await m.b('hand-off', 'done', 'Finish the exporter', '--answer', 'Writer added.')).code, 0);
  const text = note(m, '10_Notes/Hand-offs/Finish the exporter.md');
  assert.match(text, /^status: done$/m);
  assert.match(text, /## Answer\n\n- .*session bbbb2222: Writer added\./);
  assert.doesNotMatch(m.context(B), /hand-offs waiting/);
  assert.equal((await m.b('hand-off', 'list')).text, 'no hand-offs waiting');
  assert.match((await m.b('hand-off', 'list', '--all')).text, /Finish the exporter — .*done/);
});

test('an Italian vault gets Italian headings', async () => {
  const m = setup({ lang: 'it' });
  await m.a('report', 'add', 'Uno', '--text', 'x', '--distil', 'Lezione');
  await m.a('hand-off', 'add', 'Due', '--text', 'x');
  await m.b('hand-off', 'done', 'Due', '--answer', 'fatto');
  assert.match(note(m, '10_Notes/Reports/Uno.md'), /## Da distillare\n\n- \[ \] Lezione/);
  assert.match(note(m, '10_Notes/Hand-offs/Due.md'), /## Risposta\n/);
});

// --- cards taken ---

test('task take: one session at a time; the holder and its last sign of life are named', async () => {
  const m = setup();
  await m.a('task', 'add', 'Shared work');
  assert.match((await m.a('task', 'take', 'Shared work')).text, /taken: Shared work/);
  assert.match(note(m, '10_Notes/Tasks/Shared work.md'), /^status: in-progress$/m);
  const r = await m.b('task', 'take', 'Shared work');
  assert.equal(r.code, 9);
  assert.match(r.err, /taken by session aaaa1111 since .*last sign of life/);
  assert.equal((await m.a('task', 'take', 'Shared work')).code, 0);
  assert.equal((await m.b('task', 'take', 'Shared work', '--force')).code, 0);
  assert.match(m.context(A), /- Shared work \[session bbbb2222\]/);
  assert.match((await m.a('task', 'done', 'Shared work')).text, /it was taken by session bbbb2222/);
  assert.doesNotMatch((await m.a('sessions')).text, /taken/);
});

test('a card of a session silent for a day can be taken, and the answer says so', async () => {
  const m = setup();
  await m.a('task', 'add', 'Old work');
  await m.a('task', 'take', 'Old work');
  const dir = join(m.vault, '.brain', 'state');
  for (const f of fs.readdirSync(dir)) fs.utimesSync(join(dir, f), daysAgo(2), daysAgo(2));
  const r = await m.b('task', 'take', 'Old work');
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /it was session aaaa1111's, silent since/);
});

test('sessions lists each session with its cards, since when and the last sign of life', async () => {
  const m = setup();
  await m.a('task', 'add', 'Work A');
  await m.a('task', 'take', 'Work A');
  await m.b('task', 'add', 'Work B');
  const { text } = await m.a('sessions');
  assert.match(text, /^session aaaa1111 \(this one\) — last sign of life .*\n {2}- Work A — taken since /m);
  assert.match(text, /^session bbbb2222 — last sign of life .*\n {2}- Work B — last written /m);
});

// --- recap ---

test('recap --by-session says who did what', async () => {
  const m = setup();
  await m.a('task', 'add', 'Work A');
  await m.a('checkpoint', '--status', 'A at work', '--log', 'built the parser');
  await m.b('checkpoint', '--status', 'B at work');
  await m.b('report', 'add', 'B report', '--text', 'x');
  const { text, code, err } = await m.a('recap', '--by-session');
  assert.equal(code, 0, err);
  assert.match(text, /^session aaaa1111\n- .*: A at work\n {2}- \d\d:\d\d built the parser\n- cards: Work A$/m);
  assert.match(text, /^session bbbb2222\n- .*: B at work\n- reports: B report$/m);
});

// --- templates ---

test('add --template takes a note of the vault template folder', async () => {
  const m = setup();
  write(join(m.vault, '80_Assets', 'Templates', 'Release note.md'), '---\naudience: players\ntype: x\n---\n# {{title}}\n\nOn {{date}}.\n');
  const r = await m.a('note', 'add', 'Version two', '--template', 'release note');
  assert.equal(r.code, 0, r.err);
  const text = note(m, '10_Notes/Version two.md');
  assert.match(text, /^audience: players$/m);
  assert.match(text, new RegExp(`# Version two\\n\\nOn ${today}\\.`));
  await m.a('task', 'add', 'Templated', '--template', 'Release note');
  const t = note(m, '10_Notes/Tasks/Templated.md');
  assert.match(t, /^type: task$/m);
  assert.match(t, /^audience: players$/m);
  const none = await m.a('note', 'add', 'Other', '--template', 'nope');
  assert.equal(none.code, 2);
  assert.match(none.err, /no template "nope".*Release note/);
});

test("the folder set in Obsidian's own template plugin wins", async () => {
  const m = setup();
  write(join(m.vault, '.obsidian', 'templates.json'), '{"folder":"80_Assets/Models"}');
  write(join(m.vault, '80_Assets', 'Models', 'Plain.md'), '# {{title}}\n');
  assert.equal((await m.a('note', 'add', 'From models', '--template', 'Plain')).code, 0);
  write(join(m.vault, '.obsidian', 'templates.json'), '{"folder":"../../outside"}');
  assert.equal((await m.a('note', 'add', 'Escapes', '--template', 'Plain')).code, 2);
});

// --- questions in number ---

test('questions have a short number that done takes, and list filters by text and age', async () => {
  const m = setup();
  await m.a('question', 'add', 'Which header is used by the importer?', '--to', 'Team');
  await m.a('question', 'add', 'How long do we keep the backups?', '--to', 'Team');
  assert.match((await m.a('question', 'list')).text, /- #1 .*header[\s\S]*- #2 .*backups/);
  assert.equal((await m.a('question', 'done', '2', '--to', 'Team', '--answer', 'a month')).code, 0);
  await m.a('question', 'add', 'Who signs the build?', '--to', 'Team');
  const left = (await m.a('question', 'list')).text;
  assert.match(left, /#1 .*header/);
  assert.match(left, /#3 .*signs/);
  assert.doesNotMatch(left, /backups/);
  assert.doesNotMatch((await m.a('question', 'list', '--match', 'build')).text, /header/);
  const file = join(m.vault, '10_Notes', 'Questions — Team.md');
  write(file, read(file).replace(`${today} — Which`, `${ymd(daysAgo(10))} — Which`));
  assert.deepEqual((await m.json(m.a, 'question', 'list', '--older', '5')).map((q) => q.n), ['1']);
});

test('export groups by topic with the urgent ones first, and the answers still come back', async () => {
  const m = setup();
  await m.a('question', 'add', 'Quiet one?', '--to', 'Team', '--topic', 'Build');
  await m.a('question', 'add', 'Colour of the page?', '--to', 'Team', '--topic', 'Design');
  await m.a('question', 'add', 'Is the key revoked?', '--to', 'Team', '--topic', 'Build', '--urgent');
  const md = (await m.a('question', 'export', '--to', 'Team')).text;
  assert.match(md, /## General\n\n### Build\n\n1\. \[urgent\] Is the key revoked\?\n {3}Answer:\n2\. Quiet one\?\n {3}Answer:\n\n### Design\n\n1\. Colour of the page\?/);
  write(join(m.code, 'filled.md'), md.replace('revoked?\n   Answer:', 'revoked?\n   Answer: yes'));
  const r = await m.json(m.a, 'question', 'import', 'filled.md', '--to', 'Team');
  assert.deepEqual(r.answered.map((x) => x.answer), ['yes']);
  assert.deepEqual(r.unmatched, []);
});

// --- switches ---

test('switches: what is ready but off, who decides, since when', async () => {
  const m = setup();
  await m.a('switch', 'add', 'New login page', '--decides', 'the owner');
  await m.a('switch', 'add', 'Price 9.99', '--placeholder', '--project', 'Shop');
  const { text } = await m.a('switch', 'list');
  assert.match(text, new RegExp(`- #1 ${today} — New login page — decides: the owner`));
  assert.match(text, /- #2 .*Price 9\.99 \(Shop\) \[placeholder\]/);
  assert.equal((await m.a('switch', 'done', '1', '--note', 'on since today')).code, 0);
  assert.doesNotMatch((await m.a('switch', 'list')).text, /login/);
  assert.match((await m.a('switch', 'list', '--all')).text, /login.* → on since today/);
});

test('a switch off for two weeks waits in attention; placeholders are counted by check', async () => {
  const m = setup();
  await m.a('switch', 'add', 'New login page');
  await m.a('switch', 'add', 'Price 9.99', '--placeholder', '--project', 'Shop');
  const has = async () => (await m.json(m.a, 'attention', '--refresh')).items.filter((i) => i.kind === 'switches');
  assert.equal((await has()).length, 0);
  const file = join(m.vault, '10_Notes', 'Switches.md');
  write(file, read(file).split(`${today} — New`).join(`${ymd(daysAgo(20))} — New`));
  const [it] = await has();
  assert.equal(it.title, '1 thing ready but off');
  assert.equal(it.severity, 'info');
  assert.match(it.detail, /New login page/);
  const c = await m.a('check', 'Shop');
  assert.equal(c.code, 0);
  assert.match(c.text, /placeholders still open: 1 — Price 9\.99/);
});

// --- rules ---

test('rules keep how to check them, and come back when nobody has for a while', async () => {
  const m = setup();
  await m.a('rule', 'add', 'Every table has a primary key', '--check', 'node tools/keys.js');
  const file = join(m.vault, '10_Notes', 'Rules.md');
  assert.match(read(file), new RegExp(`- ${today} — Every table has a primary key · check: node tools/keys\\.js`));
  assert.equal((await m.a('rule', 'list', '--due')).text, 'no rules to check again');
  write(file, read(file).replace(today + ' — Every', `${ymd(daysAgo(120))} — Every`));
  assert.match((await m.a('rule', 'list', '--due')).text, /#1 .*primary key.*\n {2}check: node tools\/keys\.js/);
  assert.equal((await m.json(m.a, 'attention', '--refresh')).items.filter((i) => i.kind === 'rules-due').length, 1);
  assert.equal((await m.a('rule', 'verify', '1')).code, 2);
  assert.equal((await m.a('rule', 'verify', '1', '--proof', '0 tables without')).code, 0);
  assert.match(read(file), new RegExp(`· checked: ${today}: 0 tables without`));
  assert.equal((await m.a('rule', 'list', '--due')).text, 'no rules to check again');
  assert.equal((await m.a('rule', 'done', 'primary key', '--note', 'no longer true')).code, 0);
  assert.equal((await m.a('rule', 'list')).text, 'no rules');
});

test('the notes of switches and rules are not status notes to audit', async () => {
  const m = setup();
  await m.a('switch', 'add', 'New login page');
  await m.a('rule', 'add', 'One rule');
  assert.deepEqual(await m.json(m.a, 'audit'), []);
});

// --- the short command ---

test('the session comes from the host when --session is missing', async () => {
  const m = setup();
  const bare = m.as(null, { env: { MDV_SECOND_BRAIN_CONFIG: m.cfgFile, CLAUDE_CODE_SESSION_ID: A } });
  assert.equal((await bare('checkpoint', '--status', 'here')).code, 0);
  assert.ok(state.cliLastWrite(m.vault, A));
});

test('launcher writes a short command that runs the newest installed version, and takes it away', async () => {
  const m = setup();
  const home = join(m.t, 'home');
  const bin = join(m.t, 'bin');
  const fake = (v) => {
    const dir = join(home, 'plug', v);
    write(join(dir, 'scripts', 'brain.js'), `module.exports = { main: async (args) => { console.log('${v}', args.join(',')); return 3; } };`);
    return { version: v, installPath: dir };
  };
  write(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'mdv-second-brain@x': [fake('0.9.0'), fake('0.10.0')] } }));
  const env = { MDV_SECOND_BRAIN_CONFIG: m.cfgFile, PATH: bin };
  const run = m.as(A, { env });
  const r = await run('launcher', bin);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(join(bin, 'brain')) && fs.existsSync(join(bin, 'brain.cmd')));
  const js = join(bin, 'brain.launcher.js');
  let got;
  try {
    execFileSync(process.execPath, [js, 'status', 'a b'], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  } catch (e) {
    got = [e.status, e.stdout.trim()];
  }
  assert.deepEqual(got, [3, '0.10.0 status,a b']);
  assert.match(m.context(A), /short form, same session: `brain <command>`/);
  assert.equal((await run('launcher', bin, '--remove')).code, 0);
  assert.ok(!fs.existsSync(join(bin, 'brain')) && !fs.existsSync(js));
  write(join(bin, 'brain'), 'mine');
  assert.equal((await run('launcher', bin)).code, 2);
  assert.equal(read(join(bin, 'brain')), 'mine');
});
