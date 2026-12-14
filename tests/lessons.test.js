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
