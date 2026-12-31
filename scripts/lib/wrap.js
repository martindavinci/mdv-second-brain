'use strict';
// What a card still misses before it is left (`brain wrap`): the check of what was forgotten, by reading what the vault
// knows of it. Writes nothing. `missing`: to do; `open`: said elsewhere about it and still open; `consider`: not there,
// which is fine when there is nothing to say.
const path = require('node:path');
const daily = require('./daily');
const papers = require('./papers');
const questions = require('./questions');
const registers = require('./registers');
const resume = require('./resume');
const state = require('./state');
const tasks = require('./tasks');
const { unwrapLink } = require('./names');

const lower = (s) => String(s).normalize('NFC').toLowerCase();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const some = (all, max = 4) => `${all.slice(0, max).join('; ')}${all.length > max ? `; +${all.length - max} more` : ''}`;

function build(ctx, name, { project, now = new Date(), git = false } = {}) {
  const v = resume.build(ctx, name, { project, now });
  const file = path.join(ctx.vault, v.file);
  const note = tasks.readNote(file);
  const kind = tasks.kindOf(file, note.data);
  const me = lower(v.name);
  // linked, or named whole: "UI" is not in "build"
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])${me.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');
  const names = (text) => resume.linksOf(text).includes(me) || whole.test(lower(text));
  const q = `"${v.name}"`;
  const missing = [];
  const open = [];
  const consider = [];
  const miss = (id, text, run) => missing.push({ id, text, ...(run ? { run } : {}) });

  const left = new Set(v.left.map(lower));
  const boxes = tasks.openBoxes(note.body).filter((b) => !left.has(lower(b)));
  if (boxes.length) miss('boxes', `${plural(boxes.length, 'open box', 'open boxes')}: ${some(boxes)}`, `brain note tick ${q} "<text>"`);
  if (v.left.length) miss('left', `left to prove: ${some(v.left)}`, `brain note tick ${q} "<text>"`);
  const unproven = v.destinations ? v.destinations.filter((d) => !['tested', 'live'].includes(d.stage)).map(tasks.destinationName) : [];
  if (unproven.length) miss('proof', `not proven on ${some(unproven)}`, `brain ${kind} stage ${q} tested --component <c> --env <e> --proof "<what shows it>"`);
  else if (!v.destinations && !['tested', 'live'].includes(v.stage)) miss('proof', 'nothing says it was tried', `brain ${kind} stage ${q} tested --proof "<what shows it>"`);
  if (!v.commits.length) miss('commit', 'no commit recorded (fine if no repo changed)', `brain ${kind} done ${q} --commit <sha>`);

  const reports = papers.list(ctx, 'report').filter((r) => names(tasks.readNote(r.file).raw));
  for (const r of reports) if (r.open.length) miss('distil', `${plural(r.open.length, 'line')} to distil in the report "${r.name}": ${some(r.open.map((l) => l.lesson))}`, 'brain distil --reports');
  for (const h of v.handoffs) if (h.status !== 'done') miss('handoff', `hand-off "${h.name}" is ${h.status}`, `brain hand-off done "${h.name}" --answer "…"`);

  const feature = note.data.feature && tasks.findNote(ctx.vault, unwrapLink(note.data.feature));
  if (!feature) consider.push({ id: 'feature', text: 'no feature note linked: what lasts of it goes in one (brain feature add)' });
  else {
    const changed = String(tasks.readNote(feature).data.updated || '');
    if (changed && note.data.created && changed < String(note.data.created)) miss('feature', `[[${path.basename(feature, '.md')}]] was not touched since this card began (${note.data.created})`);
  }
  if (ctx.sid) {
    const mine = daily.ownState(ctx.vault, ctx.lang, ctx.sid, now) || '';
    if (!/^- Next: (?!—\s*$)\S/m.test(mine)) miss('next', 'this session has not said what comes next', 'brain checkpoint --next "…"');
    const files = (state.fileOwners(ctx.vault, now).find((o) => o.sid === state.safeSid(ctx.sid)) || { files: {} }).files;
    const n = Object.keys(files).length;
    if (git && n) miss('vault', `${plural(n, 'note')} of this session not committed in the vault`, 'brain commit -m "…"');
  }

  for (const x of questions.list(ctx)) if (names(x.text)) open.push({ id: 'question', text: `question for ${x.to}: ${x.text}` });
  const off = registers.list(ctx, 'switches').filter((s) => names(s.text));
  for (const s of off) open.push({ id: 'switch', text: `off: ${s.text}${s.decides ? ` (decides: ${s.decides})` : ''}` });
  if (!reports.length) consider.push({ id: 'report', text: 'no report names it: what the next one must know goes in one (brain report add)' });
  if (!off.length) consider.push({ id: 'switch', text: 'nothing said to be ready but off (brain switch add)' });
  return { name: v.name, kind, project: v.project, status: v.status, missing, open, consider };
}

function render(w) {
  const closed = w.status === 'completed' || w.status === 'discarded';
  return [
    [w.name, w.project, w.status].filter(Boolean).join(' · '),
    ...(w.missing.length ? [`missing: ${w.missing.length}`, ...w.missing.map((m) => `- ${m.text}${m.run ? ` → ${m.run}` : ''}`)] : [`nothing missing${closed ? '' : `: brain ${w.kind} done "${w.name}"`}`]),
    ...(w.open.length ? ['still open about it:', ...w.open.map((o) => `- ${o.text}`)] : []),
    ...(w.consider.length ? ['not there, fine if there is nothing to say:', ...w.consider.map((c) => `- ${c.text}`)] : []),
  ].join('\n');
}

module.exports = { build, render };
