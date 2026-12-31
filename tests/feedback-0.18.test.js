'use strict';
// 0.18.0: sessions nobody sits at, sessions that did nothing, a newer version of the plugin, lessons and their
// destinations, what a commit says, proofs left when a card is closed, code that reads a password.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, read, write, io, daysAgo } = require('./helpers');
const { main } = require('../scripts/brain');
const hook = require('../scripts/hook');
const state = require('../scripts/lib/state');
const secrets = require('../scripts/lib/secrets');
const git = require('../scripts/lib/git');

const A = 'aaaa1111-0000-4000-8000-000000000000';
const B = 'bbbb2222-0000-4000-8000-000000000000';
const skip = git.available() ? false : 'git not available';
const DAY = 86400000;

function setup(opts) {
  const m = makeVault(opts);
  const cli = (sid, env = {}) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, ...(sid ? ['--session', sid] : []), ...args], { cwd: m.code, home: join(m.t, 'home'), ...o, ...env });
    return { code, text: o.text().trim(), err: o.errText().trim() };
  };
  const fire = (event, sid, input = {}, o = {}) => hook.run(event, { session_id: sid, cwd: m.code, ...input }, { cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home'), vars: {}, ...o }).stdout;
  return { ...m, a: cli(A), b: cli(B), cli, fire, stateDir: join(m.t, 'cfg', 'state') };
}
const said = (out) => (out ? JSON.parse(out).hookSpecificOutput.additionalContext : '');

// --- sessions nobody sits at ---

function rollout(m, source) {
  const f = join(m.t, `rollout-${source}.jsonl`);
  // the real first line is long: the instructions of the model are in it
  write(f, `${JSON.stringify({ type: 'session_meta', payload: { id: B, source, base_instructions: { text: `"source":"cli" ${'x'.repeat(200000)}` } } })}\n{"type":"turn_context"}\n`);
  return f;
}

test('codex exec gets no context and leaves no trace; the same folder in the TUI does', () => {
  const m = setup();
  const exec = { transcript_path: rollout(m, 'exec') };
  for (const e of ['session-start', 'prompt', 'post-tool', 'stop']) assert.equal(m.fire(e, B, { ...exec, tool_name: 'Edit', tool_input: { file_path: join(m.code, 'a.js') } }, { host: 'codex' }), '', e);
  assert.equal(state.load(m.vault, B), null);
  assert.equal(state.readIndex(m.stateDir, B), null);
  assert.match(said(m.fire('session-start', A, { transcript_path: rollout(m, 'cli') }, { host: 'codex' })), /workspace=w/);
});

test('codex exec --ephemeral has no transcript: no context; a transcript that cannot be read changes nothing', () => {
  const m = setup();
  assert.equal(m.fire('session-start', B, { transcript_path: null }, { host: 'codex' }), '');
  assert.match(said(m.fire('session-start', A, { transcript_path: join(m.t, 'none.jsonl') }, { host: 'codex' })), /workspace=w/);
  assert.match(said(m.fire('session-start', A, {}, { host: 'codex' })), /workspace=w/);
});

test('claude -p gets no context; MDV_SECOND_BRAIN=on asks for it, off silences any session', () => {
  const m = setup();
  const p = { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
  assert.equal(m.fire('session-start', B, {}, { vars: p }), '');
  assert.match(said(m.fire('session-start', B, {}, { vars: { ...p, MDV_SECOND_BRAIN: 'on' } })), /workspace=w/);
  assert.match(said(m.fire('session-start', A, {}, { vars: { CLAUDE_CODE_ENTRYPOINT: 'cli' } })), /workspace=w/);
  assert.equal(m.fire('session-start', A, {}, { vars: { MDV_SECOND_BRAIN: 'off' } }), '');
  assert.equal(m.fire('prompt', A, { prompt: 'x' }, { vars: { MDV_SECOND_BRAIN: 'OFF' } }), '');
});

test('a session attached by hand keeps its context, also without a person; a pending activation is not used up', () => {
  const m = setup();
  const vars = { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
  state.writePending(m.stateDir, m.code, 'w');
  assert.equal(m.fire('session-start', B, {}, { vars }), '');
  assert.equal(state.consumePending(m.stateDir, m.code), 'w');
  state.bindSession(m.stateDir, B, 'w', { attached: true });
  assert.match(said(m.fire('session-start', B, {}, { vars })), /workspace=w/);
});

// --- sessions that did nothing ---

test('sessions lists who did something and counts the others; --all lists them', async () => {
  const m = setup();
  m.fire('session-start', A);
  m.fire('session-start', B);
  await m.a('task', 'add', 'Real work');
  const { text } = await m.a('sessions');
  assert.match(text, /session aaaa1111 \(this one\)/);
  assert.doesNotMatch(text, /bbbb2222/);
  assert.match(text, /^1 session that wrote nothing \(--all\)$/m);
  assert.match((await m.a('sessions', '--all')).text, /session bbbb2222/);
  // a file of the work changed by a tool is work
  m.fire('post-tool', B, { tool_name: 'Edit', tool_input: { file_path: join(m.code, 'a.js') } });
  assert.match((await m.a('sessions')).text, /session bbbb2222/);
});

test('a session that holds a shared resource did something', async () => {
  const m = setup();
  m.fire('session-start', B);
  await m.b('claim', 'build-machine');
  assert.match((await m.a('sessions')).text, /session bbbb2222/);
});

test('the state of a session that did nothing goes after a day, what others hold stays 30', () => {
  const m = setup();
  const now = new Date();
  for (const s of [A, B, 'cccc']) m.fire('session-start', s);
  state.markCliWrite(m.vault, A, now);
  const st = state.stateDirOf(m.vault);
  const old = daysAgo(2);
  for (const f of fs.readdirSync(st)) if (!f.startsWith('cccc')) fs.utimesSync(join(st, f), old, old);
  for (const f of fs.readdirSync(join(m.stateDir, 'sessions'))) fs.utimesSync(join(m.stateDir, 'sessions', f), old, old);
  state.prune(m.vault, m.stateDir, now);
  assert.deepEqual(fs.readdirSync(st).sort(), [`${A}.cli`, `${A}.json`, 'cccc.json']);
  // without it a chat left open overnight would lose its workspace
  assert.ok(state.readIndex(m.stateDir, B));
  assert.equal(m.fire('prompt', B, { prompt: 'back' }), '');
  assert.ok(state.load(m.vault, B));
});

// --- a newer version of the plugin ---

const updates = () => require('../scripts/lib/updates');
function pluginAt(m, version, changelog = '') {
  const root = join(m.t, 'plugins', 'cache', 'market', 'mdv-second-brain', version);
  write(join(root, 'package.json'), JSON.stringify({ version }));
  write(join(root, 'CHANGELOG.md'), changelog);
  return root;
}
const tags = (...v) => v.map((x) => `0000\trefs/tags/${x}`).join('\n');

test('a newer version is said once a day at session start, with the command; nothing is asked there', () => {
  const m = setup();
  const root = pluginAt(m, '0.18.0');
  const now = new Date(2027, 0, 5, 10);
  const calls = [];
  const run = (cmd, args) => (calls.push([cmd, ...args]), tags('v0.9.0', 'v0.18.0', 'v0.19.0', 'v0.20.0-beta.1'));
  updates().check({ stateDir: m.stateDir, now, run });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['git', 'ls-remote', '--tags']);
  const start = (sid, at, r = root) => said(m.fire('session-start', sid, {}, { root: r, now: at }));
  const first = start(A, now);
  assert.match(first, /mdv-second-brain 0\.18\.0 is installed, 0\.19\.0 is out/);
  assert.match(first, /claude plugin update mdv-second-brain@market/);
  assert.doesNotMatch(start(B, new Date(now.getTime() + 3600000)), /is out/);
  assert.match(start(B, new Date(now.getTime() + DAY)), /is out/);
  assert.doesNotMatch(start(B, new Date(now.getTime() + 2 * DAY), pluginAt(m, '0.19.0')), /is out/);
  assert.equal(calls.length, 1);
});

test('updateCheck false also silences what was found before; two checks at once ask once', () => {
  const m = setup();
  const root = pluginAt(m, '0.18.0');
  const now = new Date(2027, 0, 5, 10);
  let n = 0;
  const run = () => {
    if (++n === 1) updates().check({ stateDir: m.stateDir, now, run });
    return tags('v0.19.0');
  };
  updates().check({ stateDir: m.stateDir, now, run });
  assert.equal(n, 1);
  const cfg = JSON.parse(read(m.cfgFile));
  write(m.cfgFile, JSON.stringify({ ...cfg, updateCheck: false }));
  assert.doesNotMatch(said(m.fire('session-start', A, {}, { root, now })), /is out/);
  write(m.cfgFile, JSON.stringify(cfg));
  assert.match(said(m.fire('session-start', A, {}, { root, now })), /is out/);
});

test('the version is asked at most once a day, also when the network is away; updateCheck false never asks', async () => {
  const m = setup();
  let n = 0;
  const run = () => {
    n++;
    throw new Error('offline');
  };
  const now = new Date(2027, 0, 5, 10);
  updates().check({ stateDir: m.stateDir, now, run });
  updates().check({ stateDir: m.stateDir, now: new Date(now.getTime() + 3600000), run });
  assert.equal(n, 1);
  updates().check({ stateDir: m.stateDir, now: new Date(now.getTime() + DAY), run });
  assert.equal(n, 2);
  // the run after a turn is the one that asks
  const asked = [];
  const env = { run: (cmd, args) => (asked.push([cmd, ...args].join(' ')), '') };
  const later = { ...env, now: new Date(now.getTime() + 9 * DAY) };
  await m.cli(A, later)('attention', '--refresh', '--quiet');
  assert.ok(asked.some((c) => /ls-remote --tags https:\/\/github\.com\/\S+\/mdv-second-brain/.test(c)), asked.join('\n'));
  asked.length = 0;
  write(m.cfgFile, JSON.stringify({ ...JSON.parse(read(m.cfgFile)), updateCheck: false }));
  await m.cli(A, { ...later, now: new Date(now.getTime() + 20 * DAY) })('attention', '--refresh', '--quiet');
  assert.ok(!asked.some((c) => /github\.com\/\S+\/mdv-second-brain/.test(c)));
});

test('after an update the first session gets three lines of what is new, once', () => {
  const m = setup();
  const log = '# Changelog\n\n## 0.20.0 — 2027-01-01\n\nIntro.\n\n- **Alpha**: one\n- **Beta**: two\n  more of it\n\n## 0.19.0 — 2026-12-31\n\n- **Gamma**: three\n- **Delta**: four\n\n## 0.18.0 — 2026-12-31\n\n- **Old**: five\n';
  const at = (h) => new Date(2027, 0, 5, h);
  const start = (sid, root, now) => said(m.fire('session-start', sid, {}, { root, now }));
  // the first version ever seen here is no update
  assert.doesNotMatch(start(A, pluginAt(m, '0.18.0', log), at(9)), /what is new/);
  const c = start(B, pluginAt(m, '0.20.0', log), at(10));
  assert.match(c, /mdv-second-brain updated from 0\.18\.0 to 0\.20\.0, what is new \(CHANGELOG\.md of the plugin has the rest\):\n- Alpha: one\n- Beta: two\n- Gamma: three(\n|$)/);
  assert.doesNotMatch(c, /Delta|Old/);
  assert.doesNotMatch(start(B, pluginAt(m, '0.20.0', log), at(11)), /what is new/);
  // a chat still open on the version before is no update either
  assert.doesNotMatch(start(A, pluginAt(m, '0.18.0', log), at(12)), /what is new/);
  assert.doesNotMatch(start(B, pluginAt(m, '0.20.0', log), at(13)), /what is new/);
});

// --- lessons and their destinations ---

test('distil --reports looks only where the lesson goes, and shows the sentence it found', async () => {
  const m = setup();
  fs.mkdirSync(join(m.code, 'app', '.git'), { recursive: true });
  await m.a('project', 'add', 'app');
  await m.a('issue', 'add', 'Shadows flicker when the light moves', '--project', 'app');
  await m.a('index');
  assert.match(read(join(m.vault, '20_Projects', 'app.md')), /Shadows flicker/);
  write(join(m.vault, '10_Notes', 'Lights.md'), '# Lights\n\n- Shadows flicker when the light moves too fast\n');
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'Shadows flicker when the light moves → [[app]]', '--distil', 'Shadows flicker when the light moves', '--distil', 'Shadows flicker if the light moves → Lights');
  const { text } = await m.a('distil', '--reports');
  assert.match(text, /^app: 1$|^\[\[app\]\]: 1$/m);
  assert.equal(text.match(/similar/g).length, 1, text);
  assert.match(text, /- Shadows flicker if the light moves \(One\) — similar in 10_Notes\/Lights\.md:3: "- Shadows flicker when the light moves too fast"/);
  // the search for one lesson leaves the generated lists out too
  assert.doesNotMatch((await m.a('distil', 'Shadows flicker when the light moves')).text, /20_Projects\/app\.md:\d/);
});

test('distil --reports looks in the files of a destination of the user', async () => {
  const m = setup();
  write(join(m.t, 'skill', 'SKILL.md'), '# S\n\nRotate the corner pieces before export.\n');
  await m.a('distil', '--target', 'builder', '--path', join(m.t, 'skill'), '--when', 'building');
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'Rotate the corner pieces before export -> builder');
  const { text } = await m.a('distil', '--reports');
  assert.match(text, /^builder: 1$/m);
  assert.match(text, /similar in .*SKILL\.md:3/);
  // a folder of the user's own named like one of the vault
  write(join(m.t, 'Tasks', 'skill', 'SKILL.md'), 'Always warm the oven before baking.\n');
  await m.a('distil', '--target', 'baker', '--path', join(m.t, 'Tasks', 'skill'), '--when', 'baking');
  await m.a('report', 'add', 'Two', '--text', 'x', '--distil', 'Always warm the oven before baking -> baker');
  assert.match((await m.a('distil', '--reports')).text, /similar in .*Tasks.*SKILL\.md:1/);
});

test('report add says at once that a destination is not known, and which are; "->" is an arrow too', async () => {
  const m = setup();
  write(join(m.t, 'skill', 'SKILL.md'), '# S\n');
  await m.a('distil', '--target', 'builder', '--path', join(m.t, 'skill'), '--when', 'building');
  const r = await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'Turn it off first → bilder', '--distil', 'Lock the file -> MEMORY.md', '--distil', 'Go from a -> b in one step, never in two or more of them, whatever the tool says');
  assert.equal(r.code, 0);
  assert.match(r.text, /no destination "bilder": the line is kept as it is; known: builder/);
  assert.equal(r.text.match(/no destination/g).length, 1, r.text);
  const { text } = await m.a('distil', '--reports');
  assert.match(text, /^MEMORY\.md: 1\n- Lock the file \(One\)$/m);
  assert.match(text, /^- Go from a -> b in one step/m);
  assert.match((await m.a('report', 'add', 'Two', '--text', 'x', '--distil', 'Lesson → [[Nowhere]]')).text, /no destination "\[\[Nowhere\]\]"/);
  assert.doesNotMatch((await m.a('report', 'add', 'By path', '--text', 'x', '--distil', 'Lesson → [[10_Notes/Reports/One|the first]]')).text, /no destination/);
  assert.doesNotMatch((await m.a('report', 'add', 'Three', '--text', 'x', '--distil', 'Lesson → builder')).text, /no destination/);
});

test('an empty link is an unknown destination, and the reports can still be read', async () => {
  const m = setup();
  const r = await m.a('report', 'add', 'Bad', '--text', 'x', '--distil', 'Something → [[ ]]');
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /no destination "\[\[ \]\]"/);
  for (const c of [['report', 'list'], ['distil', '--reports'], ['report', 'mark', 'Bad']]) assert.equal((await m.a(...c)).code, 0, c.join(' '));
});

test('a destination is the note of that name before a folder, and the note at that path before one of the same name', async () => {
  const m = setup();
  const line = 'Shadows flicker when the light moves';
  const put = (rel) => write(join(m.vault, rel), `# X\n\n- ${line} too fast\n`);
  put('10_Notes/Lights.md');
  fs.mkdirSync(join(m.code, 'Lights'));
  put('20_Projects/b/MEM.md');
  write(join(m.vault, '20_Projects', 'a', 'MEM.md'), '# X\n');
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', `${line} → Lights`, '--distil', `${line} → [[20_Projects/b/MEM]]`, '--distil', `${line} → 10_Notes/Lights`);
  const { text } = await m.a('distil', '--reports');
  assert.equal((text.match(/similar in 10_Notes\/Lights\.md:3/g) || []).length, 2, text);
  assert.match(text, /similar in 20_Projects\/b\/MEM\.md:3/);
});

test('a file that is nowhere is said too; "->" in a sentence is not read as a file', async () => {
  const m = setup();
  write(join(m.code, 'docs', 'order.md'), '# O\n');
  const r = await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'Lock it → MEMROY.md', '--distil', 'Sort first -> docs/order.md', '--distil', 'Convert the old and/or -> foo.bar');
  assert.match(r.text, /no destination "MEMROY\.md"/);
  assert.doesNotMatch(r.text, /no destination "docs/);
  const { text } = await m.a('distil', '--reports');
  assert.match(text, /^docs\/order\.md: 1$/m);
  assert.match(text, /^- Convert the old and\/or -> foo\.bar \(One\)$/m);
});

test('a private file given as a destination is never printed', async () => {
  const m = setup();
  write(join(m.t, 'mine.local.md'), 'The oven must always be warm before baking.\n');
  await m.a('distil', '--target', 'baker', '--path', join(m.t, 'mine.local.md'), '--when', 'baking');
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'The oven must be warm before baking → baker');
  assert.doesNotMatch((await m.a('distil', '--reports')).text, /similar/);
});

// --- what a commit says ---

test('commit says its sha, how many files it took and how many it left', { skip }, async () => {
  const m = setup({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
  await m.a('commit', '-m', 'first', '--all');
  await m.b('idea', 'add', 'of the other');
  write(join(m.vault, '10_Notes', 'Theirs.md'), '# Theirs\n');
  state.recordFiles(m.vault, B, [join(m.vault, '10_Notes', 'Theirs.md')]);
  await m.a('task', 'add', 'Mine');
  const r = await m.a('commit', '-m', 'second');
  assert.equal(r.code, 0, r.err);
  const head = git.run(m.vault, ['rev-parse', 'HEAD']);
  const n = git.run(m.vault, ['show', '--no-renames', '--name-only', '--format=', 'HEAD']).split('\n').filter(Boolean).length;
  const got = /^committed ([0-9a-f]{7,}): (\d+) files, (\d+) left out$/m.exec(r.text);
  assert.ok(got, r.text);
  assert.ok(head.startsWith(got[1]));
  assert.equal(Number(got[2]), n);
  assert.match(r.text, new RegExp(`left out \\(not in this commit\\): ${got[3]}\\n`));
  await m.a('task', 'add', 'More');
  const j = JSON.parse((await m.a('commit', '-m', 'third', '--json')).text);
  assert.equal(j.sha, git.run(m.vault, ['rev-parse', 'HEAD']));
  assert.ok(j.files > 0);
  // the sha it prints is one `task done` takes
  assert.equal((await m.a('task', 'done', 'Mine', '--commit', got[1])).code, 0);
  await m.a('commit', '-m', 'rest', '--all');
  assert.match((await m.a('commit', '-m', 'none', '--all')).text, /^nothing to commit/m);
});

// --- proofs left when a card is closed ---

test('task done --left keeps what is not proven in the card, in attention and in resume, until it is ticked', async () => {
  const m = setup();
  await m.a('task', 'add', 'Panel');
  const r = await m.a('task', 'done', 'Panel', '--left', 'small screen', '--left', 'slow network');
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /left to prove: 2/);
  const note = join(m.vault, '10_Notes', 'Tasks', 'Panel.md');
  assert.match(read(note), /## Proofs left\n\n- \[ \] small screen\n- \[ \] slow network\n/);
  // said again: not twice
  await m.a('task', 'done', 'Panel', '--left', 'Small  screen');
  assert.equal(read(note).match(/mall\s+screen/gi).length, 1);
  assert.match((await m.a('attention', '--refresh')).text, /Panel: done with 2 things left to prove — small screen; slow network/);
  assert.match((await m.a('resume', 'Panel')).text, /^left to prove: small screen; slow network$/m);
  // the feed's commands never carry the text of a note
  const it = JSON.parse((await m.a('attention', '--json')).text).items.find((i) => i.kind === 'left-to-prove');
  assert.equal(it.severity, 'info');
  await m.a('note', 'tick', 'Panel', 'small screen');
  const one = JSON.parse((await m.a('attention', '--refresh', '--json')).text).items.find((i) => i.kind === 'left-to-prove');
  assert.ok(![...it.actions, ...one.actions].some((x) => /slow network|Panel/.test(x.value || '')), JSON.stringify(one.actions));
  assert.match((await m.a('attention', '--refresh')).text, /Panel: done with 1 thing left to prove — slow network/);
  await m.a('note', 'tick', 'Panel', 'slow network');
  assert.doesNotMatch((await m.a('attention', '--refresh')).text, /Panel/);
});

test('a card with proofs left is not archived until they are ticked', async () => {
  const m = setup();
  await m.a('task', 'add', 'Panel');
  await m.a('task', 'add', 'Other');
  await m.a('task', 'done', 'Panel', '--left', 'small screen');
  await m.a('task', 'done', 'Other');
  const later = m.cli(A, { now: new Date(Date.now() + 40 * DAY) });
  assert.match((await later('index', '--plan')).text, /cards: 1 to move/);
  await later('index');
  const at = (n) => fs.existsSync(join(m.vault, '10_Notes', 'Tasks', `${n}.md`));
  assert.deepEqual([at('Panel'), at('Other')], [true, false]);
  await later('note', 'tick', 'Panel', 'small screen');
  await later('index');
  assert.equal(at('Panel'), false);
});

test('done says which boxes of the card are still open; --left needs a text and a card', async () => {
  const m = setup();
  await m.a('task', 'add', 'Panel');
  await m.a('note', 'append', 'Panel', '--section', 'TODO', '--text', '- [ ] try it on a phone\n- [x] write it');
  assert.match((await m.a('task', 'done', 'Panel')).text, /1 box still open in it: try it on a phone/);
  await m.a('task', 'add', 'Clean');
  assert.doesNotMatch((await m.a('task', 'done', 'Clean')).text, /still open|left to prove/);
  assert.equal((await m.a('task', 'done', 'Clean', '--left')).code, 2);
  assert.equal((await m.a('task', 'done', 'Clean', '--left', '  ')).code, 2);
});

test('--left counts under a heading of any level; a card where it would be lost is refused before anything is written', async () => {
  const m = setup();
  await m.a('task', 'add', 'Deep');
  await m.a('note', 'append', 'Deep', '--section', 'Notes', '--text', '### Proofs left\n\n- [ ] on paper\n\n### Other\n\n- [ ] not a proof');
  const r = await m.a('task', 'done', 'Deep', '--left', 'small screen');
  assert.match(r.text, /left to prove: 2 \(on paper; small screen\)/);
  assert.match(r.text, /1 box still open in it: not a proof/);
  await m.a('task', 'add', 'Fence');
  const note = join(m.vault, '10_Notes', 'Tasks', 'Fence.md');
  write(note, read(note) + '\n## Notes\n\n```js\nopen();\n');
  const before = read(note);
  const bad = await m.a('task', 'done', 'Fence', '--left', 'check on phone');
  assert.equal(bad.code, 2);
  assert.match(bad.err, /code block .* not closed/);
  assert.equal(read(note), before);
  assert.match(read(m.board), /- \[ \] \[\[Fence\]\]/);
});

test('a section the user called "Da provare" neither keeps a card from the archive nor fills attention', async () => {
  const m = setup({ lang: 'it' });
  await m.a('task', 'add', 'Vecchia');
  await m.a('note', 'append', 'Vecchia', '--section', 'Da provare', '--text', '- [ ] qualcosa');
  await m.a('task', 'done', 'Vecchia');
  assert.doesNotMatch((await m.a('attention', '--refresh')).text, /Vecchia/);
  await m.cli(A, { now: new Date(Date.now() + 40 * DAY) })('index');
  assert.ok(!fs.existsSync(join(m.vault, '10_Notes', 'Tasks', 'Vecchia.md')));
});

test('note tick takes the box that says exactly that, also when another one contains it', async () => {
  const m = setup();
  await m.a('task', 'add', 'Two');
  await m.a('task', 'done', 'Two', '--left', 'phone in landscape', '--left', 'phone');
  assert.equal((await m.a('note', 'tick', 'Two', 'phone')).code, 0);
  assert.match(read(join(m.vault, '10_Notes', 'Tasks', 'Two.md')), /- \[ \] phone in landscape\n- \[x\] phone\n/);
  await m.a('note', 'append', 'Two', '--section', 'TODO', '--text', '- [ ] red one\n- [ ] red two');
  assert.notEqual((await m.a('note', 'tick', 'Two', 'red')).code, 0);
});

test('--left in an Italian vault uses the words of the vault', async () => {
  const m = setup({ lang: 'it' });
  await m.a('issue', 'add', 'Pannello');
  await m.a('issue', 'done', 'Pannello', '--left', 'schermo piccolo');
  assert.match(read(join(m.vault, '10_Notes', 'Issues', 'Pannello.md')), /## Prove rimaste\n\n- \[ \] schermo piccolo/);
});

// --- code that reads a password ---

const kinds = (file, text) => secrets.scan(text, { file }).map((h) => h.kind);

test('in a code file a call or a variable after "password =" is no secret', () => {
  for (const l of [
    'password = re.search(pattern, text).group(1)',
    'password = os.environ["APP_PASSWORD"]',
    'const token = await readToken(file);',
    'this.apiKey = options.apiKey;',
    'def login(user, password: Optional[str] = None):',
    'let secret: String = loadSecret2Factor(path)',
    'password = config.password',
    'password = getpass("Password: ")',
    'password = input("Enter password: ")',
    'password = load_password(cfg)  # from the keyring',
    'const token = process.env["API_TOKEN_2"];',
    'token = cfg.get("db_token")',
    'secret = ENV.fetch("APP_SECRET")',
    'password: string;',
    'token = open("file-1.txt").read()',
  ]) assert.deepEqual(kinds('tools/read.py', l), [], l);
});

test('a literal in a code file still stops the commit', () => {
  for (const l of [
    'password = "hunter2secret"',
    "const token = 'abcdef123456';",
    'password = f"hunter2secret"',
    'password = os.environ.get("X") or "hunter2secret"',
    'const pw = { password: `hunter2secret` };',
    'const secret = process.env.S || "hunter2secret";',
    '# password: hunter2secret',
    'x = 1  // token = hunter2secret',
    'token = 1234567890',
    'password = load(); api_key = "hunter2secret"',
    'const k = "AKIAABCDEFGHIJKLMNOP";',
    'password = os.getenv("PW", "hunter2secret")',
    'password = getValue("hunter2secret")',
    'password = prefix + "hunter2secret"',
    'var cs = "Server=db;User Id=sa;Password=hunter2secret;";',
    'conn = connect("host=db user=app password=hunter2secret")',
    'fetch("https://x.example/a?api_key=abcdef0123456789abcdef0123456789")',
    'password: hunter2secret',
    'token: abcdef0123456789abcdef',
    'secret = []byte("hunter2secret")',
    'std::string password = std::string("hunter2secret");',
    'let password = String::from("hunter2secret");',
    'password = ("hunter2secret")',
    'tokens = 1; token = ["hunter2secret"]',
    'const secret = Buffer.from("aHVudGVyMnNlY3JldA==", "base64");',
    'password = ENV.fetch("PW", "hunter2secret")',
    '$password = getenv("PW") ?: "hunter2secret";',
    'auth({ token: readToken(), pass: "Hunter2Secret9" })',
    'auth({ token: readToken(), pw: "Hunter2Secret9" })',
    'password = load(cfg)  # password: hunter2secret',
    'password = load("a.txt", \'hunter2secret',
  ]) assert.notDeepEqual(kinds('tools/read.js', l), [], l);
});

test('notes and settings files are read as before', () => {
  for (const f of ['10_Notes/a.md', '.env', 'app.yaml', 'run.sh', 'run.ps1', undefined]) assert.deepEqual(kinds(f, 'password = hunter.two(secret)'), ['assignment'], String(f));
});

test('a line of code that only reads a password can still be a doubt', () => {
  const l = 'token = decode(key, Zk93kfPq20LmXw81Tz)';
  assert.deepEqual(kinds('tools/read.py', l), []);
  assert.deepEqual(secrets.doubts(l, { file: 'tools/read.py' }), [{ line: 1, kind: 'doubt' }]);
});

test('a very long line of code is scanned as fast as before', () => {
  const l = 'token:abcdef,'.repeat(20000);
  const t = Date.now();
  secrets.scan(l, { file: 'a.js' });
  assert.ok(Date.now() - t < 500, String(Date.now() - t));
});

test('commit takes a code file that reads a password and stops at one that holds it', { skip }, async () => {
  const m = setup({ gitMode: 'per-workspace', ws: { git: { mode: 'per-workspace', identity: { name: 'T', email: 't@example.com' } } } });
  write(join(m.vault, '80_Assets', 'read.py'), 'password = re.search(p, text).group(1)\n');
  assert.equal((await m.a('commit', '-m', 'x', '--all')).code, 0);
  write(join(m.vault, '80_Assets', 'read.py'), 'password = "hunter2secret"\n');
  assert.equal((await m.a('commit', '-m', 'x', '--all')).code, 5);
});
