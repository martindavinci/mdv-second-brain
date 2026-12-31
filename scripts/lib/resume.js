'use strict';
// One card to go back to, with only what is tied to it by a link or by its own name in the vault's records: its state,
// the first open box, the last proof, who holds it, the hand-offs and checkpoint lines that link it. Reads only.
const fs = require('node:fs');
const path = require('node:path');
const daily = require('./daily');
const notes = require('./notes');
const papers = require('./papers');
const taken = require('./taken');
const tasks = require('./tasks');
const { projectName } = require('./names');

const lower = (s) => String(s).normalize('NFC').toLowerCase();
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const fail = (code, extra) => Object.assign(new Error(code), extra);

// The names a text links, lower case.
const linksOf = (text) => [...String(text).matchAll(/\[\[([^\]|#]+)/g)].map((m) => lower(m[1].trim().split('/').pop()));

function pickCard(ctx, name, project) {
  const { isPrivate } = require('./names');
  // the path the error for two notes of one name gives
  const asPath = path.join(ctx.vault, `${String(name).replace(/\.md$/, '')}.md`);
  const inside = /[\\/]/.test(name) && !path.relative(ctx.vault, asPath).startsWith('..') && fs.existsSync(asPath);
  const found = inside ? [asPath] : tasks.findNotes(ctx.vault, name);
  if (!found.length) {
    const byTitle = tasks.findNote(ctx.vault, name);
    if (!byTitle) throw tasks.notFound(ctx.vault, name);
    found.push(byTitle);
  }
  const open = found.filter((f) => !isPrivate(f));
  if (!open.length) throw fail('private-note', { file: found[0] });
  const cards = open.filter((f) => tasks.ITEM_KINDS.includes(tasks.kindOf(f, tasks.readNote(f).data)));
  const all = cards.length ? cards : open;
  const want = project && lower(projectName(project));
  const of = (f) => tasks.projectOfNote(f, tasks.readNote(f).data);
  const own = want ? all.filter((f) => lower(of(f) || '') === want) : all;
  if (!own.length) throw fail('other-project', { name: path.basename(all[0], '.md'), project: of(all[0]), asked: projectName(project) });
  if (own.length > 1) throw fail('ambiguous-note', { files: own.map((f) => path.relative(ctx.vault, f).replace(/\\/g, '/')) });
  return own[0];
}

const STAGE = /^- (\d{4}-\d{2}-\d{2}) — (?:stage|stadio): (.+? — .*)$/;
const VERIFIED = /^(.*) — (?:verified|verificato il) (\d{4}-\d{2}-\d{2}): (.*)$/;

// The last dated proof the card itself records: a stage with what shows it, or a line marked verified.
function lastProof(lines) {
  let last = null;
  for (const l of lines) {
    const s = STAGE.exec(l);
    const v = s ? null : VERIFIED.exec(l);
    const p = s ? { date: s[1], text: s[2] } : v ? { date: v[2], text: `${v[1].replace(/^\s*[-*+] (\[.\] )?/, '')} — ${v[3]}` } : null;
    if (p && (!last || p.date >= last.date)) last = p;
  }
  return last;
}

function build(ctx, name, { project, now = new Date() } = {}) {
  const file = pickCard(ctx, name, project);
  const note = tasks.readNote(file);
  if (!tasks.ITEM_KINDS.includes(tasks.kindOf(file, note.data))) throw new Error('not-an-item');
  const card = path.basename(file, '.md');
  const me = lower(card);
  const lines = note.body.split('\n').map(notes.bare);
  const { fenced } = notes.layout(lines);
  const free = lines.filter((_, i) => !fenced.has(i));
  const state = tasks.sectionOf(note.body, 'Status') || tasks.sectionOf(note.body, 'Stato') || '';
  const box = free.map((l) => /^\s*[-*+] \[ \] (.*)$/.exec(l)).find(Boolean);
  const { status } = note.data;
  const destinations = tasks.destinationsOf(note);
  // a card that is not in progress is nobody's
  const h = status === 'in-progress' ? taken.holder(ctx.vault, file, now) : null;
  const linkedHere = linksOf(note.body);
  const all = papers.list(ctx, 'handoff').filter((p) => lower(p.task || '') === me || linkedHere.includes(lower(p.name)) || linksOf(tasks.readNote(p.file).raw).includes(me));
  const open = all.filter((p) => p.status !== 'done');
  // a line that links another card too speaks of both
  const cards = new Set(tasks.listItems(ctx).map((i) => lower(i.name)));
  const checkpoint = daily.lastLines(ctx.vault, (l) => {
    const to = linksOf(l);
    return to.includes(me) && !to.some((t) => t !== me && cards.has(t));
  });
  const v = {
    name: card,
    project: tasks.projectOfNote(file, note.data),
    status: status || null,
    stage: !destinations && tasks.STAGES.includes(note.data.stage) ? note.data.stage : null,
    ...(destinations ? { destinations } : {}),
    blocked: note.data.blocked === true,
    file: path.relative(ctx.vault, file).replace(/\\/g, '/'),
    state: oneLine(state.split('\n').slice(1).join(' ')) || null,
    todo: box ? { text: oneLine(box[1]) } : null,
    ...(note.data.todo ? { from: String(note.data.todo) } : {}),
    left: tasks.leftToProve(note),
    proof: lastProof(free),
    commits: [].concat(note.data.commits || []).map(String),
    holder: h ? { session: daily.shortId(h.session), since: h.since, live: h.live, mine: h.session === ctx.sid } : null,
    handoffs: (open.length ? open : all).slice(0, 3).map((p) => ({ name: p.name, status: p.status, ...(p.acceptedBy ? { acceptedBy: p.acceptedBy } : {}) })),
    checkpoint,
  };
  const missing = { state: v.state, todo: v.todo, proof: v.proof || (destinations || []).some((d) => d.stage), holder: v.holder, handoff: v.handoffs.length, checkpoint };
  return { ...v, missing: Object.keys(missing).filter((k) => !missing[k]) };
}

function render(v, n) {
  const t = (s, k = 1) => clip(oneLine(s), Math.max(20, Math.floor(n * k)));
  const holder = !v.holder ? 'nobody' : v.holder.mine ? 'this session' : v.holder.live ? `session ${v.holder.session}, at work: read only here` : `session ${v.holder.session}, silent for over a day`;
  return [
    [v.name, v.project, v.status, v.stage, v.blocked && 'blocked'].filter(Boolean).join(' · '),
    `state: ${v.state ? t(v.state, 3) : 'none written'}`,
    `first open: ${v.todo ? t(v.todo.text) : 'no open box in the card'}${v.from ? ` (the card comes from ${v.from})` : ''}`,
    ...(v.left.length ? [`left to prove: ${t(v.left.join('; '), 2)}`] : []),
    ...(v.destinations ? ['proven where:', ...v.destinations.slice(0, 8).map((d) => `  ${t(tasks.destinationLine(d))}`), ...(v.destinations.length > 8 ? [`  +${v.destinations.length - 8} more (brain task destinations "${v.name}")`] : [])] : []),
    ...(v.proof || !v.destinations ? [`last proof: ${v.proof ? `${v.proof.date} ${t(v.proof.text)}` : 'none recorded'}`] : []),
    ...(v.commits.length ? [`commits: ${v.commits.slice(-3).join(', ')}`] : []),
    `held by: ${holder}`,
    `hand-off: ${v.handoffs.map((h) => `"${h.name}" ${h.status}${h.acceptedBy ? ` by session ${h.acceptedBy}` : ''}`).join(', ') || 'none linked'}`,
    ...(v.checkpoint ? [`checkpoint: ${v.checkpoint.day}, session ${v.checkpoint.session}`, ...v.checkpoint.lines.map((l) => `  ${t(l)}`)] : [`checkpoint: none that links [[${v.name}]]`]),
    `card: ${v.file}${v.holder && v.holder.mine ? '' : ' — not taken by reading it: brain task take starts on it'}`,
  ].join('\n');
}

// The texts are cut first, the references last.
function text(v, max) {
  for (const n of [500, 300, 200, 120, 60, 20]) {
    const s = render(v, n);
    if (s.length <= max || n === 20) return clip(s, max);
  }
  return '';
}

module.exports = { build, text, linksOf };
