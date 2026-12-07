'use strict';
// Fixes from the 0.12.0 review.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, io, read } = require('./helpers');
const { main, parseArgs } = require('../scripts/brain');
const resources = require('../scripts/lib/resources');
const questions = require('../scripts/lib/questions');
const steps = require('../scripts/lib/steps');

test('--all and --force never take the next argument as their value', () => {
  assert.deepEqual(parseArgs(['release', '--force', 'vm', 'device2']), { flags: { force: true }, pos: ['release', 'vm', 'device2'] });
  assert.deepEqual(parseArgs(['question', 'list', '--all', '--to', 'Ops']).flags, { all: true, to: 'Ops' });
});

test('refreshing a claim restarts its 24 h cap', () => {
  const { vault } = makeVault();
  resources.claim(vault, ['vm'], 'a', { now: new Date(2026, 11, 1, 14) });
  const until = resources.parseUntil('2h', new Date(2026, 11, 2, 13, 50));
  resources.claim(vault, ['vm'], 'a', { now: new Date(2026, 11, 2, 13, 50), until });
  assert.equal(resources.list(vault, new Date(2026, 11, 2, 14, 30)).length, 1);
  assert.equal(resources.list(vault, new Date(2026, 11, 2, 14, 30))[0].since, new Date(2026, 11, 1, 14).toISOString());
  assert.throws(() => resources.claim(vault, ['vm'], 'b', { now: new Date(2026, 11, 2, 14, 30) }), /resource-claimed/);
});

test('recap --since --project of another project never shows the cwd repo', async () => {
  const m = makeVault();
  const repo = join(m.code, 'app');
  fs.mkdirSync(repo, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = (args) => require('node:child_process').execFileSync('git', args, { cwd: repo, env, stdio: 'ignore' });
  g(['init', '-q', '-b', 'main']);
  g(['commit', '-q', '--allow-empty', '-m', 'first']);
  g(['tag', 'v1']);
  g(['commit', '-q', '--allow-empty', '-m', 'second']);
  const o = io();
  const code = await main(['--config', m.cfgFile, 'recap', '--since', 'v1', '--project', 'other'], { cwd: repo, ...o });
  assert.equal(code, 2);
  const p = io();
  await main(['--config', m.cfgFile, 'recap', '--since', '2026-12-01', '--project', 'other'], { cwd: repo, ...p, now: new Date(2026, 11, 7) });
  assert.doesNotMatch(p.text(), /commits:/);
});

test('a question holding " · answer: " or " · project: " stays whole', () => {
  const m = makeVault();
  const ctx = { ...m.ctx, now: new Date(2026, 5, 2) };
  questions.add(ctx, { to: 'Ops', text: 'Is "key · answer: value" the format?', project: 'shop' });
  questions.done(ctx, { to: 'Ops', query: 'the format' });
  const [q] = questions.list(ctx, { to: 'Ops', all: true });
  assert.equal(q.project, 'shop');
  assert.match(q.text, /^Is "key .* value" the format\?$/);
  const r = questions.done(ctx, { to: 'Ops', query: 'the format', answer: 'yes' });
  assert.match(r.line, /the format\? · project: shop · answer: yes$/);
});

test('import: "#" inside an answer, numbered answers, same text in two projects', () => {
  const m = makeVault();
  const ctx = { ...m.ctx, now: new Date(2026, 5, 2) };
  questions.add(ctx, { to: 'Ops', text: 'Which format?', project: 'shop' });
  questions.add(ctx, { to: 'Ops', text: 'Who owns it?', project: 'shop' });
  questions.add(ctx, { to: 'Ops', text: 'Who owns it?', project: 'site' });
  const filled = [
    '# Questions for Ops — 2026-06-02', '',
    '## shop', '',
    '1. Which format?', '   Answer: two options', '1. JSON', '2. CSV', '#4521 tracks it',
    '2. Who owns it?', '   Answer:', '',
    '## site', '',
    '1. Who owns it?', '   Answer: the web team', '',
  ].join('\n');
  const r = questions.importAnswers(ctx, { to: 'Ops', text: filled });
  assert.deepEqual(r.answered.map((a) => [a.text, a.project, a.answer]), [
    ['Which format?', 'shop', 'two options 1. JSON 2. CSV #4521 tracks it'],
    ['Who owns it?', 'site', 'the web team'],
  ]);
  assert.deepEqual(r.unmatched, []);
  assert.deepEqual(questions.list(ctx, { to: 'Ops' }).map((q) => [q.text, q.project]), [['Who owns it?', 'shop']]);
  assert.match(read(join(m.vault, '10_Notes', 'Questions — Ops.md')), /Who owns it\? · project: site · answer: the web team/);
});

test('timeline: a step left running for over 12 h is not ended, not counted; a step begun before --since counts from it', () => {
  const at = (d, h, mi = 0) => new Date(2026, 11, d, h, mi);
  const entries = [
    { session: 'dead', name: 'build', start: at(1, 9).toISOString(), end: null },
    { session: 's', name: 'deploy', start: at(7, 8).toISOString(), end: at(7, 10).toISOString() },
    { session: 's', name: 'tests', start: at(7, 10).toISOString(), end: null },
  ];
  const tl = steps.timeline(entries, { from: at(7, 9), now: at(7, 11), gaps: false });
  const out = steps.text(tl, { title: 't', sessions: true });
  assert.match(out, /12-01 09:00–\?\s+\?\s+build \(not ended\) · dead/);
  assert.match(out, /08:00–10:00\s+1h00m\s+deploy · s/);
  assert.match(out, /by time: deploy 1h00m \(50%\), tests 1h00m \(50%\)$/);
});
