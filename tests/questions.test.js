'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { read, write, makeVault, io } = require('./helpers');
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
  assert.match(body, /# Questions — Data team\n\n- \[ \] 2026-06-02 — Which field holds the \[\[Order\|order\]\] date\? · project: shop\n- \[ \] 2026-06-02 — Are refunds in the same table\?\n/);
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
  assert.match(d.line, /^- \[x\] 2026-06-02 — Are refunds in the same table\? · answer: yes, flag column$/);
  assert.equal(questions.list(ctx, { to: 'Data team' }).length, 2);
  const md = questions.exportText(ctx, { to: 'Data team' });
  assert.equal(md, '# Questions for Data team — 2026-06-02\n\n## shop\n\n1. Which field holds the order date?\n   Answer:\n2. Who owns the export job?\n   Answer:\n');
  assert.throws(() => questions.exportText(ctx, { to: 'Nobody' }), /no-questions/);
});

test('Italian vault: Domande note and heading', () => {
  const { ctx, vault: v } = setup('it');
  const a = questions.add(ctx, { to: 'Team dati', text: 'Quale campo?' });
  assert.equal(a.file, join(v, '10_Notes', 'Domande — Team dati.md'));
  assert.match(questions.exportText(ctx, { to: 'Team dati' }), /^# Domande per Team dati — 2026-06-02\n\n## Generale\n\n1\. Quale campo\?\n   Risposta:\n$/);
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
  assert.match(r.out, /question #1 for Backend queued → 10_Notes\/Questions — Backend\.md/);
  assert.equal((await run(['add', 'x'])).code, 2, '--to is required');
  r = await run(['list']);
  assert.match(r.out, /Backend: 1 open\n- #1 2026-06-02 — Is the API versioned\?/);
  r = await run(['export', '--to', 'Backend', '--out', 'to-backend.md']);
  assert.equal(r.code, 0, r.err);
  assert.match(read(join(m.code, 'to-backend.md')), /^# Questions for Backend/);
  r = await run(['done', 'API versioned', '--to', 'Backend', '--answer', 'v2']);
  assert.equal(r.code, 0, r.err);
  assert.match((await run(['list'])).out, /no open questions/);
});

test('questions with parentheses or arrows stay whole; CRLF notes, case twins and a taken file name', () => {
  const { ctx, vault: v } = setup();
  questions.add(ctx, { to: 'Ops', text: 'Which export format (CSV or PDF)?' });
  questions.add(ctx, { to: 'Ops', text: 'Does state A → B need a migration?', project: 'shop' });
  assert.deepEqual(questions.list(ctx, { to: 'Ops' }).map((q) => [q.text, q.project]), [
    ['Which export format (CSV or PDF)?', null],
    ['Does state A → B need a migration?', 'shop'],
  ]);
  const f = join(v, '10_Notes', 'Questions — Ops.md');
  write(f, read(f).replace(/\n/g, '\r\n'));
  assert.equal(questions.list(ctx, { to: 'ops' }).length, 2);
  questions.add(ctx, { to: 'ops', text: 'Third?' });
  assert.match(read(f), /need a migration\? · project: shop\r\n- \[ \] 2026-06-02 — Third\?\r\n$/);
  write(join(v, '10_Notes', 'Ops twin.md'), '---\ntype: questions\nto: OPS\n---\n# twin\n\n- [ ] 2026-06-01 — Only in the twin?\n');
  questions.done(ctx, { to: 'Ops', query: 'only in the twin', answer: 'yes' });
  assert.match(read(join(v, '10_Notes', 'Ops twin.md')), /- \[x\] 2026-06-01 — Only in the twin\? · answer: yes/);
  write(join(v, '10_Notes', 'Questions — Legal.md'), '# my own note\n');
  assert.throws(() => questions.add(ctx, { to: 'Legal', text: 'x?' }), (e) => e.message === 'questions-file-taken' && e.file === '10_Notes/Questions — Legal.md');
});

test('a claimed questions note refuses other agents', () => {
  const claims = require('../scripts/lib/claims');
  const { ctx } = setup();
  const a = questions.add(ctx, { to: 'Ops', text: 'First?' });
  claims.claim(ctx.vault, a.file, 'helper', { now: ctx.now });
  assert.throws(() => questions.add(ctx, { to: 'Ops', text: 'Second?' }), /claimed/);
  assert.throws(() => questions.done(ctx, { to: 'Ops', query: 'first' }), /claimed/);
  questions.add({ ...ctx, agent: 'helper' }, { to: 'Ops', text: 'Second?' });
});

test('a question closes as answered, superseded or changes-released; a closed one can change status', () => {
  const { ctx } = setup();
  questions.add(ctx, { to: 'Ops', text: 'Keep the old export?', project: 'shop' });
  questions.add(ctx, { to: 'Ops', text: 'Move the job to night?' });
  questions.add(ctx, { to: 'Ops', text: 'Rename the field?' });
  questions.done(ctx, { to: 'Ops', query: 'old export', answer: 'no', status: 'changes-released' });
  questions.done(ctx, { to: 'Ops', query: 'night', status: 'superseded' });
  const all = questions.list(ctx, { to: 'Ops', all: true });
  assert.deepEqual(all.map((q) => [q.text, q.project, q.open, q.answer, q.status]), [
    ['Keep the old export?', 'shop', false, 'no', 'changes-released'],
    ['Move the job to night?', null, false, null, 'superseded'],
    ['Rename the field?', null, true, null, 'open'],
  ]);
  // a closed question changes status (and answer) by its text
  const r = questions.done(ctx, { to: 'Ops', query: 'old export', status: 'answered', answer: 'no, drop it' });
  assert.match(r.line, /^- \[x\] 2026-06-02 — Keep the old export\? · project: shop · answer: no, drop it$/);
  assert.throws(() => questions.done(ctx, { to: 'Ops', query: 'field', status: 'maybe' }), /bad-question-status/);
  assert.equal(questions.list(ctx, { to: 'Ops' }).length, 1);
});

test('export to a folder writes a new dated file each time; import reads the answers back', () => {
  const { ctx, vault: v, code } = setup();
  questions.add(ctx, { to: 'Ops', text: 'Which export format (CSV or PDF)?', project: 'shop' });
  questions.add(ctx, { to: 'Ops', text: 'Who owns the [[Job|night job]]?' });
  questions.add(ctx, { to: 'Ops', text: 'Is the archive kept?' });
  const out = join(code, 'outbox');
  fs.mkdirSync(out);
  const f1 = questions.exportFile(ctx, { to: 'Ops', dir: out });
  const f2 = questions.exportFile(ctx, { to: 'Ops', dir: out });
  assert.equal(f1, join(out, 'Questions for Ops — 2026-06-02.md'));
  assert.equal(f2, join(out, 'Questions for Ops — 2026-06-02 (2).md'));
  const filled = read(f1)
    .replace('Which export format (CSV or PDF)?\n   Answer:', 'Which export format (CSV or PDF)?\n   Answer: CSV,\n   with a header row')
    .replace('Who owns the night job?\n   Answer:', 'Who owns the night job?\n   Answer: the platform team')
    .replace('## General', '## General\n\n1. A question we never asked?\n   Answer: surprise');
  write(join(out, 'back.md'), filled.replace(/\n/g, '\r\n'));
  const dry = questions.importAnswers(ctx, { to: 'Ops', text: read(join(out, 'back.md')), dryRun: true });
  assert.deepEqual(dry.answered.map((a) => [a.text, a.answer]), [['Which export format (CSV or PDF)?', 'CSV, with a header row'], ['Who owns the [[Job|night job]]?', 'the platform team']]);
  assert.deepEqual(dry.open, ['Is the archive kept?']);
  assert.deepEqual(dry.unmatched, ['A question we never asked?']);
  assert.equal(questions.list(ctx, { to: 'Ops' }).length, 3, 'dry run writes nothing');
  questions.importAnswers(ctx, { to: 'Ops', text: read(join(out, 'back.md')) });
  assert.deepEqual(questions.list(ctx, { to: 'Ops' }).map((q) => q.text), ['Is the archive kept?']);
  assert.match(read(join(v, '10_Notes', 'Questions — Ops.md')), /- \[x\] 2026-06-02 — Which export format \(CSV or PDF\)\? · project: shop · answer: CSV, with a header row\n/);
  // a second import of the same file finds them already closed
  assert.deepEqual(questions.importAnswers(ctx, { to: 'Ops', text: read(join(out, 'back.md')) }).already, ['Which export format (CSV or PDF)?', 'Who owns the [[Job|night job]]?']);
});

test('cli question export --out <folder>, import, done --status, list --all', async () => {
  const m = setup();
  const run = async (args) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, 'question', ...args], { cwd: m.code, ...o, now: m.ctx.now });
    return { code, out: o.text(), err: o.errText() };
  };
  await run(['add', 'Ship on Friday?', '--to', 'QA']);
  await run(['add', 'Need a freeze?', '--to', 'QA']);
  let r = await run(['export', '--to', 'QA', '--out', 'outbox/']);
  assert.equal(r.code, 0, r.err);
  const file = join(m.code, 'outbox', 'Questions for QA — 2026-06-02.md');
  assert.match(r.out, /written: .*Questions for QA — 2026-06-02\.md/);
  write(file, read(file).replace('Ship on Friday?\n   Answer:', 'Ship on Friday?\n   Answer: yes'));
  r = await run(['import', file, '--to', 'QA']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /answered: 1\n- Ship on Friday\? → yes\nstill open: 1\n- Need a freeze\?\n/);
  assert.match(r.out, /compare each answer with the work already released: brain question done "<text>" --to QA --status superseded\|changes-released/);
  r = await run(['done', 'freeze', '--to', 'QA', '--status', 'superseded']);
  assert.equal(r.code, 0, r.err);
  r = await run(['list', '--all']);
  assert.match(r.out, /QA: 0 open, 2 closed\n- #1 2026-06-02 — Ship on Friday\? → yes\n- #2 2026-06-02 — Need a freeze\? \[superseded\]/);
  assert.equal((await run(['done', 'x', '--to', 'QA', '--status', 'maybe'])).code, 2);
});
