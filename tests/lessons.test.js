'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, io, write } = require('./helpers');
const lessons = require('../scripts/lib/lessons');
const { main } = require('../scripts/brain');

function setup() {
  const m = makeVault();
  const repo = join(m.code, 'app');
  fs.mkdirSync(join(repo, '.git'), { recursive: true });
  write(join(repo, 'CLAUDE.md'), '# app\n\n- Run the unit tests with npm test before every commit.\n');
  write(join(repo, '.agents', 'skills', 'deploy', 'SKILL.md'), '# deploy\n');
  write(join(repo, '.claude', 'skills', 'release', 'SKILL.md'), '# release\n\n- Tag after the changelog.\n');
  const home = join(m.t, 'home');
  write(join(home, '.claude', 'CLAUDE.md'), '# me\n\n- Never push without asking.\n');
  const memory = join(home, '.claude', 'projects', lessons.claudeProjectDir(repo), 'memory');
  write(join(memory, 'MEMORY.md'), '- [tests](tests.md) — the user wants tests first\n');
  write(join(m.vault, '20_Projects', 'app.md'), '---\ntype: project\n---\n# app\n\n## Lessons\n- The export job needs the night window, not the day one.\n');
  write(join(m.vault, 'DECISIONS.md'), '# Decisions\n');
  return { ...m, repo, home, memory };
}

test('claudeProjectDir turns a folder into the name Claude Code gives its project folder', () => {
  assert.equal(lessons.claudeProjectDir('D:\\work\\git\\_X\\my-app'), 'D--work-git--X-my-app');
  assert.equal(lessons.claudeProjectDir('/srv/code/my.app'), '-srv-code-my-app');
});

test('destinations that exist, by kind; duplicates sharing most words', () => {
  const m = setup();
  const d = lessons.destinations({ cwd: m.repo, home: m.home, vault: m.vault, project: 'app' });
  assert.deepEqual(d.repo, [join(m.repo, 'CLAUDE.md'), join(m.repo, '.claude', 'skills', 'release', 'SKILL.md'), join(m.repo, '.agents', 'skills', 'deploy', 'SKILL.md')]);
  assert.deepEqual(d.memory, [m.memory]);
  assert.deepEqual(d.vault, ['20_Projects/app.md', 'DECISIONS.md', 'MEMORY.md']);
  assert.deepEqual(d.machine, [join(m.home, '.claude', 'CLAUDE.md')]);
  const dup = lessons.duplicates('the night window is needed by the export job', { vault: m.vault, files: [join(m.repo, 'CLAUDE.md')] });
  assert.deepEqual(dup.map((x) => [x.file, x.line]), [['20_Projects/app.md', 7]]);
  assert.deepEqual(lessons.duplicates('rename the database tables', { vault: m.vault, files: [] }), []);
});

test('cli distil prints duplicates and destinations, writes nothing', async () => {
  const m = setup();
  const before = fs.readFileSync(join(m.repo, 'CLAUDE.md'), 'utf8');
  const o = io();
  const code = await main(['--config', m.cfgFile, 'distil', 'Run unit tests with npm test before each commit'], { cwd: m.repo, ...o, home: m.home });
  assert.equal(code, 0, o.errText());
  const out = o.text();
  assert.match(out, /^lesson: Run unit tests with npm test before each commit\npossible duplicates:\n- .*CLAUDE\.md:3 — - Run the unit tests with npm test before every commit\.\n/);
  assert.match(out, /- repo \(how to build, test and work in this repo\): .*CLAUDE\.md, .*SKILL\.md/);
  assert.match(out, /- agent memory \(the user's preferences, how the agent should work\): .*memory/);
  assert.match(out, /- vault \(project knowledge, decisions, history\): 20_Projects\/app\.md, DECISIONS\.md, MEMORY\.md, or a feature note's Lessons — brain note append/);
  assert.match(out, /- this machine \(paths, installed tools; never secrets\): .*CLAUDE\.md/);
  assert.equal(fs.readFileSync(join(m.repo, 'CLAUDE.md'), 'utf8'), before);
  write(join(m.t, 'l.txt'), '- first lesson about deploys\n\n- second lesson about tests\n');
  const p = io();
  await main(['--config', m.cfgFile, 'distil', '--text-file', join(m.t, 'l.txt')], { cwd: m.repo, ...p, home: m.home });
  assert.equal(p.text().match(/^lesson: /gm).length, 2);
});

const run = async (m, args, more = {}) => {
  const o = io();
  const code = await main(['--config', m.cfgFile, ...args], { cwd: m.repo, ...o, home: m.home, ...more });
  return { code, out: o.text(), err: o.errText() };
};

test('destinations of the user: saved, listed, searched for duplicates, removed', async () => {
  const m = setup();
  const src = join(m.t, 'plugin-src');
  write(join(src, 'skills', 'image', 'SKILL.md'), '# image\n\n- Export the images in two sizes before packing them together.\n');
  const add = await run(m, ['distil', '--target', 'image plugin', '--path', src, '--when', 'how to use the image tool']);
  assert.equal(add.code, 0, add.err);
  assert.equal(add.out, `destination saved: image plugin → ${src}\n`);
  const d = await run(m, ['distil', 'export the images in two sizes before packing']);
  assert.match(d.out, /possible duplicates:\n- .*SKILL\.md:3 — /);
  assert.ok(d.out.includes(`- image plugin (how to use the image tool): ${src}\n`) || d.out.endsWith(`- image plugin (how to use the image tool): ${src}\n`), d.out);
  // only the text changes: the folder stays
  await run(m, ['distil', '--target', 'Image Plugin', '--when', 'images']);
  assert.equal((await run(m, ['distil', '--target'])).out, `- image plugin (images): ${src}\n`);
  assert.equal((await run(m, ['distil', '--target', 'image plugin', '--forget', '--all'])).code, 2);
  assert.equal((await run(m, ['distil', '--target', 'image plugin', '--forget'])).code, 0);
  assert.equal((await run(m, ['distil', '--target'])).out, 'no destinations of yours\n');
});

test('a destination for every workspace; an installed copy, a missing folder and a lesson with it are refused', async () => {
  const m = setup();
  const src = join(m.t, 'src');
  fs.mkdirSync(src);
  assert.match((await run(m, ['distil', '--target', 'tools', '--path', src, '--all'])).out, /saved for every workspace/);
  assert.equal(JSON.parse(fs.readFileSync(m.cfgFile, 'utf8')).distilTargets.length, 1);
  assert.match((await run(m, ['distil', 'rename the tables'])).out, /- tools: .*src/);
  const copy = join(m.home, '.claude', 'plugins', 'cache', 'x', '1.0.0');
  fs.mkdirSync(copy, { recursive: true });
  assert.match((await run(m, ['distil', '--target', 'x', '--path', copy])).err, /installed copy, replaced at the next update/);
  assert.equal((await run(m, ['distil', '--target', 'x', '--path', join(m.t, 'nowhere')])).code, 2);
  assert.match((await run(m, ['distil', 'a lesson', '--target', 'x', '--path', src])).err, /two commands/);
  assert.equal((await run(m, ['distil', '--path', src])).code, 2);
});

test('a lesson another session is placing is shown, the own one is not; it is forgotten after a day', async () => {
  const m = setup();
  const now = new Date(2026, 9, 21, 10, 0);
  const ask = (sid, text, hours = 0) => run(m, ['--session', sid, 'distil', text], { now: new Date(now.getTime() + hours * 3600000) });
  assert.doesNotMatch((await ask('aaaaaaaa-0000-4000-8000-000000000000', 'restart the worker after changing the message format')).out, /another session/);
  assert.doesNotMatch((await ask('aaaaaaaa-0000-4000-8000-000000000000', 'restart the worker after changing the message format')).out, /another session/);
  assert.match((await ask('bbbbbbbb-0000-4000-8000-000000000000', 'after a message format change restart the worker', 1)).out, /another session is placing much the same \(look where it went before writing\):\n- session:aaaaaaaa at 10:00 — restart the worker/);
  assert.doesNotMatch((await ask('cccccccc-0000-4000-8000-000000000000', 'the invoices need a page number', 1)).out, /another session/);
  assert.doesNotMatch((await ask('dddddddd-4', 'restart the worker after changing the message format', 26)).out, /another session/);
});

test('a claimed destination is named: a vault note another agent holds, a resource with its file name', async () => {
  const m = setup();
  require('../scripts/lib/claims').claim(m.vault, join(m.vault, 'DECISIONS.md'), 'helper');
  require('../scripts/lib/resources').claim(m.vault, ['CLAUDE.md', 'vm'], 'session:other-ss');
  const d = await run(m, ['--session', 'aaaaaaaa-0000-4000-8000-000000000000', 'distil', 'rename the database tables']);
  assert.match(d.out, /being written now \(wait, or pick another\):\n- DECISIONS\.md — helper until .*\n- CLAUDE\.md \(session:other-ss since /);
  assert.doesNotMatch(d.out, /- vm/);
});

test('a flag without its value is an error, never the value of the one before', async () => {
  const m = setup();
  const c = await run(m, ['--session', 's1', 'checkpoint', '--facts', '--status', 'x']);
  assert.equal(c.code, 2);
  assert.match(c.err, /missing --facts value/);
  assert.match((await run(m, ['distil', '--target', 'a', '--path', '--when', 'x'])).err, /missing --path value/);
  assert.match((await run(m, ['distil', '--target', 'a', '--target', 'b', '--path', m.t])).err, /one --target at a time/);
});
