'use strict';
// What the review of 0.15.0 found, before its release.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeVault, read, write, io, ymd, daysAgo } = require('./helpers');
const { main } = require('../scripts/brain');
const hook = require('../scripts/hook');

const A = 'aaaa1111-0000';
const B = 'bbbb2222-0000';
const today = ymd(new Date());

function setup(opts) {
  const m = makeVault(opts);
  const as = (sid, env = {}) => async (...args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', sid, ...args], { cwd: m.code, home: join(m.t, 'home'), ...o, ...env });
    return { code, text: o.text().trim(), err: o.errText().trim() };
  };
  const context = (sid, more = {}) => JSON.parse(hook.run('session-start', { session_id: sid, cwd: m.code }, { cli: '/x/brain.js', cfgFile: m.cfgFile, home: join(m.t, 'home'), ...more }).stdout || '{"hookSpecificOutput":{"additionalContext":""}}').hookSpecificOutput.additionalContext;
  const file = (rel) => join(m.vault, ...rel.split('/'));
  return { ...m, a: as(A), b: as(B), as, context, file, note: (rel) => read(file(rel)) };
}

// --- the short command ---

function withLauncher(m, bin) {
  const home = join(m.t, 'home');
  const plug = join(home, 'plug');
  write(join(plug, 'scripts', 'brain.js'), 'module.exports = { main: async (args) => { console.log(JSON.stringify(args)); return 3; } };');
  write(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'mdv-second-brain@x': [{ version: '1.0', installPath: join(home, 'none') }, { version: '1.0.1', installPath: plug }] } }));
  return { env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '' }, install: (...more) => m.as(A, { env: { PATH: bin, MDV_SECOND_BRAIN_CONFIG: m.cfgFile } })('launcher', bin, ...more) };
}

test('from PowerShell the short command gets a text of several lines whole, and works in a folder with accents', { skip: process.platform !== 'win32' }, async () => {
  const m = setup();
  const bin = join(m.t, 'bìn è (x) & y');
  const l = withLauncher(m, bin);
  assert.equal((await l.install()).code, 0);
  const ps = join(m.t, 'run.ps1');
  fs.writeFileSync(ps, `﻿& '${join(bin, 'brain.cmd')}' checkpoint --status "first line\`nsecond %TEMP% ^x è!" --next "what comes"\r\nexit $LASTEXITCODE\r\n`);
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps], { encoding: 'utf8', env: l.env });
  assert.deepEqual(JSON.parse(r.stdout), ['checkpoint', '--status', 'first line\nsecond %TEMP% ^x è!', '--next', 'what comes'], r.stderr);
  assert.equal(r.status, 3);
  const env = Object.fromEntries(Object.entries(l.env).filter(([k]) => k.toLowerCase() !== 'path'));
  const two = spawnSync('cmd', ['/d', '/c', 'brain', 'a', '&&', 'echo', 'no', '||', 'brain', 'b c'], { encoding: 'utf8', env: { ...env, Path: `${bin};${process.env.PATH}` } });
  assert.deepEqual(two.stdout.trim().split(/\r?\n/), ['["a"]', '["b c"]'], two.stderr);
});

test('the short command of a folder does not depend on another folder\'s, and never replaces a file of the user', async () => {
  const m = setup();
  const [one, two] = [join(m.t, 'one'), join(m.t, 'two')];
  const l = withLauncher(m, one);
  await l.install();
  const other = m.as(A, { env: { PATH: two, MDV_SECOND_BRAIN_CONFIG: m.cfgFile } });
  await other('launcher', two);
  assert.equal((await l.install('--remove')).code, 0);
  assert.deepEqual(fs.readdirSync(one), []);
  const js = fs.readdirSync(two).find((f) => f.endsWith('.js'));
  assert.equal(spawnSync(process.execPath, [join(two, js), 'x'], { encoding: 'utf8', env: l.env }).stdout.trim(), '["x"]');
  assert.match(m.context(A), /short form, same session/);
  assert.doesNotMatch(m.context(A, { host: 'codex' }), /short form/);
  await other('launcher', two, '--remove');
  assert.doesNotMatch(m.context(A), /short form/);
  write(join(one, js), 'mine');
  assert.equal((await l.install()).code, 2);
  assert.equal(read(join(one, js)), 'mine');
});

// --- entries by number ---

test('a number nothing has is not looked for in the texts', async () => {
  const m = setup();
  await m.a('rule', 'add', 'Keep 3 replicas');
  assert.equal((await m.a('rule', 'done', '3')).code, 2);
  assert.equal((await m.a('rule', 'list')).text.includes('Keep 3 replicas'), true);
  await m.a('question', 'add', 'Does version 7 still matter?', '--to', 'design');
  const r = await m.a('question', 'done', '7', '--to', 'design', '--answer', 'blue');
  assert.equal(r.code, 2, r.text);
  assert.match((await m.a('question', 'list')).text, /version 7/);
});

// --- cards taken ---

test('a take that was refused leaves the card to whoever had it', async () => {
  const m = setup();
  await m.a('task', 'add', 'Shared');
  await m.a('note', 'claim', 'Shared', '--agent', 'x');
  assert.equal((await m.b('task', 'take', 'Shared', '--agent', 'y')).code, 9);
  const r = await m.a('task', 'take', 'Shared', '--agent', 'x');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.text, 'taken: Shared');
});

test('who took a card is known after its project is renamed, and forgotten when the card is archived', async () => {
  const m = setup();
  await m.a('project', 'add', 'shop');
  await m.a('task', 'add', 'Till', '--project', 'shop');
  await m.a('task', 'take', 'Till');
  assert.equal((await m.a('project', 'rename', 'shop', 'store')).code, 0);
  assert.equal((await m.b('task', 'take', 'Till')).code, 9);
  assert.match((await m.a('sessions')).text, /Till \(store\) — taken since/);
  await m.a('task', 'delete', 'Till', '--yes');
  await m.b('task', 'add', 'Till', '--status', 'in-progress');
  assert.equal((await m.b('task', 'take', 'Till')).code, 0);
});

test('a closed card is not taken', async () => {
  const m = setup();
  await m.a('task', 'add', 'Over');
  await m.a('task', 'done', 'Over');
  const r = await m.a('task', 'take', 'Over');
  assert.equal(r.code, 2);
  assert.match(r.err, /completed .*task move "Over" in-progress/);
  assert.match(m.note('10_Notes/Tasks/Over.md'), /^status: completed$/m);
});

// --- a file that cannot be read ---

test('what cannot be read never empties the session context', async () => {
  const m = setup();
  await m.a('hand-off', 'add', 'Good one', '--text', 'x');
  fs.mkdirSync(m.file('10_Notes/Hand-offs/x.md'), { recursive: true });
  write(m.file('.brain/taken.json'), '{"a": null, "b": {"session": 3}}');
  await m.a('task', 'add', 'Work', '--status', 'in-progress');
  assert.match(m.context(B), /hand-offs waiting: "Good one"[\s\S]*- Work/);
  assert.equal((await m.b('hand-off', 'list')).code, 0);
  assert.equal((await m.b('recap', '--by-session')).code, 0);
});

// --- notes of the user ---

test('a note of the user named like a list is never written into', async () => {
  const m = setup();
  const own = '# Rules\r\n\r\n- 2024-01-05 — bought the domain\r\n';
  write(m.file('10_Notes/Rules.md'), own);
  const r = await m.a('rule', 'add', 'Always two copies');
  assert.equal(r.code, 2);
  assert.match(r.err, /type: rules/);
  assert.equal((await m.a('rule', 'list')).text, 'no rules');
  assert.equal((await m.a('rule', 'done', '1')).code, 2);
  assert.equal(m.note('10_Notes/Rules.md'), own);
  write(m.file('30_Resources/Switches.md'), '# Switches\n');
  assert.equal((await m.a('switch', 'add', 'New search')).code, 2);
  assert.ok(!fs.existsSync(m.file('10_Notes/Switches.md')));
});

test('only notes with their type count as reports and hand-offs', async () => {
  const m = setup();
  write(m.file('10_Notes/Hand-offs/Old note.md'), '# Old\n');
  write(m.file('10_Notes/Reports/Numbers.md'), '# Numbers\n');
  assert.doesNotMatch(m.context(B), /hand-offs waiting/);
  assert.equal((await m.a('report', 'list')).text, 'no reports');
  assert.equal((await m.a('report', 'mark', 'Numbers')).code, 2);
});

// --- lines to distil ---

test('an arrow in a lesson is a destination only when it names a place', async () => {
  const m = setup();
  write(m.file('10_Notes/Build notes.md'), '# Build notes\n');
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'Rename foo → bar in the config', '--distil', 'Order a → b → docs/order.md', '--distil', 'Cache first → Build notes', '--distil', 'Retry → my skills');
  await m.a('distil', '--target', 'my skills', '--path', m.code, '--when', 'always');
  const { text } = await m.a('distil', '--reports');
  assert.match(text, /^no destination: 1\n- Rename foo → bar in the config \(One\)$/m);
  assert.match(text, /^docs\/order\.md: 1\n- Order a → b \(One\)/m);
  assert.match(text, /^Build notes: 1\n- Cache first \(One\)/m);
  assert.match(text, /^my skills: 1\n- Retry \(One\)/m);
});

test('a lesson is not "already there" in a hand-off or a card', async () => {
  const m = setup();
  await m.a('hand-off', 'add', 'Half way', '--text', '- The importer needs the header row in every file');
  await m.a('task', 'add', 'The importer needs the header row in every file');
  await m.a('report', 'add', 'One', '--text', 'x', '--distil', 'The importer needs the header row in every file → MEMORY.md');
  assert.doesNotMatch((await m.a('distil', '--reports')).text, /already there/);
});

test('boxes in a code block are not lines to distil, and equal lines are ticked one at a time', async () => {
  const m = setup();
  const sample = '```md\n## To distil\n\n- [ ] sample\n```';
  await m.a('report', 'add', 'One', '--text', sample, '--distil', 'Same', '--distil', 'Same');
  assert.match((await m.a('report', 'mark', 'One', 'Same')).text, /1 left/);
  assert.match((await m.a('report', 'mark', 'One', 'Same')).text, /^distilled/);
  assert.ok(m.note('10_Notes/Reports/One.md').includes(sample));
});

// --- templates ---

test('a template never sets what the plugin keeps, and is filled like in Obsidian', async () => {
  const m = setup();
  write(m.file('80_Assets/Templates/Mine.md'), '﻿---\ntype: task\ntitle: Other title\nproject: "[[Other]]"\nstatus: completed\naliases: [{{title}}]\ncolour: red\n---\n# {{title}}\n\n{{date:YYYY-MM-DD}} · {{date:DD/MM/YY}} · {{time:HH}}h\n');
  await m.a('task', 'add', 'Fix a, then b', '--template', 'Mine');
  const card = m.note('10_Notes/Tasks/Fix a, then b.md');
  assert.doesNotMatch(card, /Other|completed$/m);
  assert.match(card, /^aliases: \["Fix a, then b"\]$/m);
  assert.match(card, /^colour: red$/m);
  assert.match(card, new RegExp(`\n${today} · ${today.slice(8)}/${today.slice(5, 7)}/${today.slice(2, 4)} · \\d\\dh\n`));
  await m.a('note', 'add', 'Loose', '--template', 'Mine');
  assert.match(m.note('10_Notes/Loose.md'), /^type: note$/m);
});

// --- questions ---

test('a question that starts with a word in brackets gets its own answer back', async () => {
  const m = setup();
  await m.a('question', 'add', 'Which colour?', '--to', 'design');
  await m.a('question', 'add', '[urgent] is this text kept?', '--to', 'design');
  await m.a('question', 'add', 'When?', '--to', 'design', '--urgent');
  const file = join(m.t, 'q.md');
  const sent = (await m.a('question', 'export', '--to', 'design')).text;
  write(file, sent.replace(/(Which colour\?\n\s+Answer:)/, '$1 blue').replace(/(kept\?\n\s+Answer:)/, '$1 yes').replace(/(When\?\n\s+Answer:)/, '$1 now'));
  await m.a('question', 'import', file, '--to', 'design');
  const { text } = await m.a('question', 'list', '--all');
  for (const [q, a] of [['colour\\?', 'blue'], ['kept\\?', 'yes'], ['When\\?', 'now']]) assert.match(text, new RegExp(`${q}[^\\n]{0,12}${a}$`, 'm'));
});

// --- old hand-offs ---

test('an answered hand-off goes to the archive like a finished card', async () => {
  const m = setup();
  for (const n of ['Old', 'New', 'Open']) await m.a('hand-off', 'add', n, '--text', 'x');
  for (const n of ['Old', 'New']) await m.b('hand-off', 'done', n, '--answer', 'done');
  for (const n of ['Old', 'Open']) write(m.file(`10_Notes/Hand-offs/${n}.md`), m.note(`10_Notes/Hand-offs/${n}.md`).replace(/^(created|updated): .*$/gm, `$1: ${ymd(daysAgo(20))}`));
  const r = await m.a('index');
  assert.match(r.text, /1 hand-offs archived/);
  assert.deepEqual(fs.readdirSync(m.file('10_Notes/Hand-offs')).sort(), ['New.md', 'Open.md']);
});
