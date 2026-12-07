'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeVault, io, write } = require('./helpers');
const git = require('../scripts/lib/git');
const recap = require('../scripts/lib/recap');
const { main } = require('../scripts/brain');

const hasGit = git.available();

function g(dir, args, date) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  if (date) Object.assign(env, { GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() });
  return execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function setup() {
  const m = makeVault();
  const repo = join(m.code, 'game');
  fs.mkdirSync(repo, { recursive: true });
  g(repo, ['init', '-q', '-b', 'main']);
  g(repo, ['commit', '-q', '--allow-empty', '-m', 'first'], new Date(2026, 11, 1, 10));
  g(repo, ['tag', 'v1']);
  g(repo, ['commit', '-q', '--allow-empty', '-m', 'Faster loading of the map'], new Date(2026, 11, 3, 10));
  g(repo, ['checkout', '-q', '-b', 'side']);
  g(repo, ['commit', '-q', '--allow-empty', '-m', 'New shop window\n\nlong body'], new Date(2026, 11, 4, 10));
  g(repo, ['checkout', '-q', 'main']);
  g(repo, ['merge', '-q', '--no-ff', '-m', 'Merge branch side', 'side'], new Date(2026, 11, 5, 10));
  write(join(m.vault, '20_Projects', 'game.md'), '---\ntype: project\n---\n# game\n');
  return { ...m, repo };
}

test('commitsSince: subjects after a ref or a date, merges left out', { skip: !hasGit }, () => {
  const { repo } = setup();
  assert.deepEqual(recap.commitsSince(repo, { ref: 'v1' }), ['New shop window', 'Faster loading of the map']);
  assert.deepEqual(recap.commitsSince(repo, { from: new Date(2026, 11, 4) }), ['New shop window']);
  assert.equal(recap.refDate(repo, 'v1').getDate(), 1);
  assert.equal(recap.refDate(repo, 'nope'), null);
});

test('recap --since <tag> --audience: commits, changed notes, the audience line', { skip: !hasGit }, async () => {
  const m = setup();
  const note = join(m.vault, '20_Projects', 'game', 'Features', 'Shop.md');
  write(note, '---\ntype: feature\n---\n# Shop\n');
  const old = join(m.vault, '10_Notes', 'Old.md');
  write(old, '# Old\n');
  fs.utimesSync(old, new Date(2026, 10, 1), new Date(2026, 10, 1));
  const o = io();
  const code = await main(['--config', m.cfgFile, 'recap', '--since', 'v1', '--audience', 'the players'], { cwd: m.repo, ...o, now: new Date(2026, 11, 7, 9) });
  assert.equal(code, 0, o.errText());
  const out = o.text();
  assert.match(out, /^recap 2026-12-01 → 2026-12-07 \(since v1, project game\)\n/);
  assert.match(out, /\nfor the players: write only what they notice \(effects, not how\), then what comes next and what is needed from them; no file names, commits or internal terms\n/);
  assert.match(out, /\ncommits: 2\n- New shop window\n- Faster loading of the map\n/);
  assert.match(out, /\nnotes changed: \d+\n(- .*\n)*- 20_Projects\/game\/Features\/Shop\.md\n/);
  assert.doesNotMatch(out, /Old\.md/);
  const bad = io();
  assert.equal(await main(['--config', m.cfgFile, 'recap', '--since', 'nope'], { cwd: m.repo, ...bad }), 2);
  assert.match(bad.errText(), /bad --since: YYYY-MM-DD, or a tag or commit of the project's repo/);
});

test('recap --since <date> without a repo: closed items and notes only', async () => {
  const m = makeVault();
  const o = io();
  const code = await main(['--config', m.cfgFile, 'recap', '--since', '2026-12-05'], { cwd: m.code, ...o, now: new Date(2026, 11, 7, 9) });
  assert.equal(code, 0, o.errText());
  assert.match(o.text(), /^recap 2026-12-05 → 2026-12-07 \(since 2026-12-05\)\n/);
  assert.doesNotMatch(o.text(), /commits:/);
});
