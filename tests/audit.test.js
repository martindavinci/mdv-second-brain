'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { write, makeVault, io } = require('./helpers');
const audit = require('../scripts/lib/audit');
const git = require('../scripts/lib/git');
const { main } = require('../scripts/brain');

const hasGit = git.available();

function g(dir, args) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  execFileSync('git', args, { cwd: dir, env, stdio: 'ignore' });
}

const FEATURE = (updated, extra = '') => `---\ntype: feature\nproject: "[[alpha]]"\nupdated: ${updated}\n---\n# CSV export\n\n| Part | State |\n|---|---|\n| Writer | ❌ |\n| Header | 🟡 |\n| Escaping | ❓ |\n\n## TODO\n- [ ] Quote fields\n- [x] Done one\n${extra}`;

function setup() {
  const m = makeVault();
  m.ctx.now = new Date(2026, 5, 2, 9, 0);
  write(join(m.vault, '20_Projects', 'alpha', 'Features', 'CSV export.md'), FEATURE('2026-01-10', 'Branches: `feature/csv`, `feature/open`, `feature/here`\n'));
  write(join(m.vault, '10_Notes', 'Newer.md'), '---\nupdated: 2026-05-30\n---\n# Newer\n\n- [ ] one open\n');
  write(join(m.vault, '10_Notes', 'Clean.md'), '---\nupdated: 2026-01-01\n---\n# Clean\n\nNothing open. ✅\n');
  write(join(m.vault, '20_Projects', 'alpha', 'Tasks', 'A task.md'), '---\ntype: task\nupdated: 2026-01-01\n---\n# A task\n\n- [ ] not audited\n');
  return m;
}

test('audit lists notes with open markers, oldest first, with counts; tasks and clean notes are skipped', () => {
  const { ctx } = setup();
  const r = audit.run(ctx, {});
  assert.deepEqual(r.map((x) => x.file), ['20_Projects/alpha/Features/CSV export.md', '10_Notes/Newer.md']);
  assert.deepEqual(r[0].counts, { '❌': 1, '🟡': 1, '❓': 1, todo: 1 });
  assert.equal(r[0].updated, '2026-01-10');
  assert.equal(r[0].days, 143);
  assert.equal(r[0].project, 'alpha');
  assert.deepEqual(audit.run(ctx, { days: 30 }).map((x) => x.file), ['20_Projects/alpha/Features/CSV export.md']);
  assert.deepEqual(audit.run(ctx, { project: 'alpha' }).map((x) => x.file), ['20_Projects/alpha/Features/CSV export.md']);
  assert.equal(audit.run(ctx, { max: 1 }).length, 1);
});

test('audit hints: commits naming the note since its date, and merged branches it mentions', { skip: !hasGit }, () => {
  const { ctx, code } = setup();
  const repo = join(code, 'alpha');
  fs.mkdirSync(repo, { recursive: true });
  g(repo, ['init', '-q', '-b', 'main']);
  g(repo, ['commit', '-q', '--allow-empty', '-m', 'start']);
  g(repo, ['checkout', '-q', '-b', 'feature/csv']);
  g(repo, ['commit', '-q', '--allow-empty', '-m', 'finish the csv export writer']);
  g(repo, ['checkout', '-q', 'main']);
  g(repo, ['merge', '-q', '--ff-only', 'feature/csv']);
  g(repo, ['branch', '-q', 'feature/open']);
  g(repo, ['checkout', '-q', 'feature/open']);
  g(repo, ['commit', '-q', '--allow-empty', '-m', 'not merged']);
  g(repo, ['checkout', '-q', 'main']);
  g(repo, ['checkout', '-q', '-b', 'feature/here']);
  const r = audit.run(ctx, { repos: [{ project: 'alpha', dir: repo }] });
  const f = r.find((x) => x.project === 'alpha');
  assert.equal(f.commits.length, 1);
  assert.match(f.commits[0], /^[0-9a-f]{7,} finish the csv export writer$/);
  assert.deepEqual(f.merged, ['feature/csv']);
});

test('audit reads CRLF notes', () => {
  const { ctx, vault: v } = setup();
  const f = join(v, '10_Notes', 'Newer.md');
  write(f, '---\r\nupdated: 2026-05-30\r\n---\r\n# Newer\r\n\r\n- [ ] one open\r\n| a | ❌ |\r\n');
  const n = audit.run(ctx, {}).find((x) => x.file === '10_Notes/Newer.md');
  assert.deepEqual(n.counts, { '❌': 1, '🟡': 0, '❓': 0, todo: 1 });
});

test('brain audit prints the list and the verify hint', async () => {
  const m = setup();
  const o = io();
  assert.equal(await main(['--config', m.cfgFile, 'audit'], { cwd: m.code, ...o, now: m.ctx.now }), 0, o.errText());
  assert.match(o.text(), /audit: 2 notes with open markers \(oldest first\)/);
  assert.match(o.text(), /- 20_Projects\/alpha\/Features\/CSV export\.md — updated 2026-01-10 \(\d+ days\) — ❌ 1 · 🟡 1 · ❓ 1 · TODO 1/);
  assert.match(o.text(), /brain note verify "<note>" "<line>" --proof "<proof>"/);
});
