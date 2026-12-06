'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { read, makeVault, io } = require('./helpers');
const questions = require('../scripts/lib/questions');
const frontmatter = require('../scripts/lib/frontmatter');
const { main } = require('../scripts/brain');

function setup(lang = 'en') {
  const m = makeVault({ lang });
  m.ctx.now = new Date(2026, 5, 2, 9, 0);
  return m;
}

test('questions for a group go to one note per group, open lines with date and project', () => {
  const { ctx, vault: v } = setup();
  const a = questions.add(ctx, { to: 'Data team', text: 'Which field holds the [[Order|order]] date?', project: 'shop' });
  questions.add(ctx, { to: 'Data team', text: 'Are refunds in the same table?' });
  questions.add(ctx, { to: 'Design', text: 'Dark mode colours?' });
  assert.equal(a.file, join(v, '10_Notes', 'Questions — Data team.md'));
  const { data, body } = frontmatter.parse(read(a.file));
  assert.equal(data.type, 'questions');
  assert.equal(data.to, 'Data team');
  assert.match(body, /# Questions — Data team\n\n- \[ \] 2026-06-02 — Which field holds the \[\[Order\|order\]\] date\? \(shop\)\n- \[ \] 2026-06-02 — Are refunds in the same table\?\n/);
  assert.deepEqual(questions.list(ctx, {}).map((q) => [q.to, q.text]), [
    ['Data team', 'Which field holds the [[Order|order]] date?'],
    ['Data team', 'Are refunds in the same table?'],
    ['Design', 'Dark mode colours?'],
  ]);
  assert.equal(questions.list(ctx, { to: 'design' }).length, 1);
});

test('done ticks one question and keeps the answer; export is self-contained markdown by project', () => {
  const { ctx } = setup();
  questions.add(ctx, { to: 'Data team', text: 'Which field holds the [[Order|order]] date?', project: 'shop' });
  questions.add(ctx, { to: 'Data team', text: 'Are refunds in the same table?' });
  questions.add(ctx, { to: 'Data team', text: 'Who owns the export job?', project: 'shop' });
  const d = questions.done(ctx, { to: 'Data team', query: 'refunds', answer: 'yes, flag column' });
  assert.match(d.line, /^- \[x\] 2026-06-02 — Are refunds in the same table\? → yes, flag column$/);
  assert.equal(questions.list(ctx, { to: 'Data team' }).length, 2);
  const md = questions.exportText(ctx, { to: 'Data team' });
  assert.equal(md, '# Questions for Data team — 2026-06-02\n\n## shop\n\n1. Which field holds the order date?\n2. Who owns the export job?\n');
  assert.throws(() => questions.exportText(ctx, { to: 'Nobody' }), /no-questions/);
});

test('Italian vault: Domande note and heading', () => {
  const { ctx, vault: v } = setup('it');
  const a = questions.add(ctx, { to: 'Team dati', text: 'Quale campo?' });
  assert.equal(a.file, join(v, '10_Notes', 'Domande — Team dati.md'));
  assert.match(questions.exportText(ctx, { to: 'Team dati' }), /^# Domande per Team dati — 2026-06-02\n\n## Generale\n\n1\. Quale campo\?\n$/);
});

test('cli question add / list / export --out / done', async () => {
  const m = setup();
  const run = async (args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, 'question', ...args], { cwd: m.code, ...o, now: m.ctx.now });
    return { code, out: o.text(), err: o.errText() };
  };
  let r = await run(['add', 'Is', 'the', 'API', 'versioned?', '--to', 'Backend']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /question for Backend queued → 10_Notes\/Questions — Backend\.md/);
  assert.equal((await run(['add', 'x'])).code, 2, '--to is required');
  r = await run(['list']);
  assert.match(r.out, /Backend: 1 open\n- 2026-06-02 — Is the API versioned\?/);
  r = await run(['export', '--to', 'Backend', '--out', 'to-backend.md']);
  assert.equal(r.code, 0, r.err);
  assert.match(read(join(m.code, 'to-backend.md')), /^# Questions for Backend/);
  r = await run(['done', 'API versioned', '--to', 'Backend', '--answer', 'v2']);
  assert.equal(r.code, 0, r.err);
  assert.match((await run(['list'])).out, /no open questions/);
});
