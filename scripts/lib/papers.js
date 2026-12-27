'use strict';
// Notes one session writes for others: reports (what was done, with the lines still to distil) and hand-offs (work left
// to another session, waiting for an answer). One note each, in Reports/ and Hand-offs/ of the project or of 10_Notes.
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const notes = require('./notes');
const claims = require('./claims');
const tasks = require('./tasks');
const templates = require('./templates');
const { sid8 } = require('./daily');
const { projectName, unwrapLink, ymd } = require('./names');

const DIRS = { report: 'Reports', handoff: 'Hand-offs' };
const WORDS = {
  en: { distil: 'To distil', answer: 'Answer', by: 'session' },
  it: { distil: 'Da distillare', answer: 'Risposta', by: 'sessione' },
};
const wordsOf = (ctx) => WORDS[ctx.lang] || WORDS.en;
const DISTIL = new Set(Object.values(WORDS).map((w) => w.distil.toLowerCase()));
const OPEN = /^\s*[-*+] \[ \] (.*)$/;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const nowOf = (ctx) => ctx.now || new Date();
const fail = (code, extra) => Object.assign(new Error(code), extra);

function add(ctx, type, { title, text = '', lines = [], to, project, template }) {
  const plan = tasks.planNote(ctx, DIRS[type], { title, project });
  const day = ymd(nowOf(ctx));
  const model = template ? templates.own(ctx, template, { title: plan.title }) : { data: {}, body: `# ${plan.title}\n` };
  const data = { ...model.data, type, ...(plan.title !== plan.name ? { title: plan.title } : {}), ...(ctx.sid ? { session: sid8(ctx.sid) } : {}) };
  if (type === 'handoff') Object.assign(data, { status: 'open', ...(to ? { to } : {}) });
  else data.distilled = false;
  if (project) data.project = `[[${projectName(project)}]]`;
  Object.assign(data, { created: day, updated: day });
  const parts = [model.body.trimEnd()];
  if (text.trim()) parts.push(text.replace(/\r\n/g, '\n').trim());
  const todo = lines.map(oneLine).filter(Boolean);
  if (todo.length) parts.push(`## ${wordsOf(ctx).distil}`, todo.map((l) => `- [ ] ${l}`).join('\n'));
  fs.mkdirSync(path.dirname(plan.file), { recursive: true });
  fs.writeFileSync(plan.file, frontmatter.stringify(data, `${parts.join('\n\n')}\n`), { flag: 'wx' });
  return { ...plan, to: to || null };
}

function files(vault, type) {
  const dirs = [path.join(vault, '10_Notes', DIRS[type])];
  try {
    for (const e of fs.readdirSync(path.join(vault, '20_Projects'), { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(vault, '20_Projects', e.name, DIRS[type]));
  } catch {}
  return dirs.flatMap((d) => {
    try {
      return fs.readdirSync(d).filter((f) => f.endsWith('.md') && !f.endsWith('.local.md')).map((f) => path.join(d, f));
    } catch {
      return [];
    }
  });
}

// The open boxes of the section to distil: { text, lesson, dest }. "<lesson> → <destination>"; the destination may be missing.
function openLines(body) {
  const out = [];
  let on = false;
  for (const raw of body.split('\n')) {
    const l = notes.bare(raw);
    const h = /^##\s+(.*?)\s*$/.exec(l);
    if (h) on = DISTIL.has(h[1].toLowerCase());
    const m = on && OPEN.exec(l);
    if (!m) continue;
    const k = m[1].lastIndexOf(' → ');
    out.push({ text: m[1].trim(), lesson: (k < 0 ? m[1] : m[1].slice(0, k)).trim(), dest: k < 0 ? null : m[1].slice(k + 3).trim() });
  }
  return out;
}

// Newest first. A report: { distilled, open }; a hand-off: { status, to }.
function list(ctx, type, { project, pending = false } = {}) {
  const want = project ? projectName(project).toLowerCase() : null;
  return files(ctx.vault, type)
    .map((file) => {
      const { data, body } = frontmatter.parse(fs.readFileSync(file, 'utf8'));
      const base = { name: path.basename(file, '.md'), file, project: unwrapLink(data.project) || null, session: data.session ? String(data.session) : null, date: String(data.created || '') };
      return type === 'report'
        ? { ...base, distilled: data.distilled && data.distilled !== 'false' ? String(data.distilled) : null, open: openLines(body) }
        : { ...base, status: data.status === 'done' ? 'done' : 'open', to: data.to ? String(data.to) : null };
    })
    .filter((n) => (!want || (n.project || '').toLowerCase() === want) && (!pending || (type === 'report' ? !n.distilled : n.status === 'open')))
    .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

function pick(ctx, type, name) {
  const want = String(name).normalize('NFC').toLowerCase();
  const found = list(ctx, type).find((n) => n.name.normalize('NFC').toLowerCase() === want) || list(ctx, type).find((n) => n.file === tasks.findNote(ctx.vault, name));
  if (!found) throw fail('no-paper', { kind: type === 'report' ? 'report' : 'hand-off', name, names: list(ctx, type, { pending: true }).map((n) => n.name) });
  claims.check(ctx.vault, found.file, ctx.agent, nowOf(ctx));
  return found;
}

const setData = (ctx, file, values) => fs.writeFileSync(file, frontmatter.setKeys(fs.readFileSync(file, 'utf8'), { ...values, updated: ymd(nowOf(ctx)) }));

// Ticks one line to distil (its text or part of it), or all of them; with none left the report is closed.
function mark(ctx, name, query) {
  const r = pick(ctx, 'report', name);
  const q = query && oneLine(query).toLowerCase();
  const hits = r.open.filter((l) => !q || l.text.toLowerCase().includes(q));
  if (q && !hits.length) throw fail('no-match', { query, open: r.open.map((l) => l.text) });
  if (q && hits.length > 1) throw fail('ambiguous', { query, matches: hits.map((l) => l.text) });
  const texts = new Set(hits.map((l) => l.text));
  let on = false;
  const lines = fs.readFileSync(r.file, 'utf8').split('\n').map((raw) => {
    const h = /^##\s+(.*?)\s*$/.exec(notes.bare(raw));
    if (h) on = DISTIL.has(h[1].toLowerCase());
    const m = on && OPEN.exec(notes.bare(raw));
    return m && texts.has(m[1].trim()) ? raw.replace('[ ]', '[x]') : raw;
  });
  fs.writeFileSync(r.file, lines.join('\n'));
  const left = r.open.length - hits.length;
  setData(ctx, r.file, left ? {} : { distilled: ymd(nowOf(ctx)) });
  return { name: r.name, file: r.file, ticked: hits.map((l) => l.text), left };
}

function answer(ctx, name, text) {
  const h = pick(ctx, 'handoff', name);
  const w = wordsOf(ctx);
  notes.append(ctx, path.relative(ctx.vault, h.file).replace(/\\/g, '/'), { section: w.answer, text: `- ${ymd(nowOf(ctx))}${ctx.sid ? `, ${w.by} ${sid8(ctx.sid)}` : ''}: ${oneLine(text)}` });
  setData(ctx, h.file, { status: 'done' });
  return { name: h.name, file: h.file };
}

// One line for the session context: the open hand-offs of the other sessions, those of the folder's project first.
function waitingLine(ctx, sid, project) {
  const mine = sid8(sid);
  const rank = (h) => (project && (h.project || '').toLowerCase() === project.toLowerCase() ? 0 : 1);
  const all = list(ctx, 'handoff', { pending: true }).filter((h) => h.session !== mine).sort((a, b) => rank(a) - rank(b));
  if (!all.length) return null;
  const some = all.slice(0, 3).map((h) => `"${h.name}"${h.session ? ` (session ${h.session}${h.to ? `, for ${h.to}` : ''})` : ''}`);
  return `hand-offs waiting: ${some.join(', ')}${all.length > 3 ? `, +${all.length - 3} more (hand-off list)` : ''} — \`show "<name>"\`, then \`hand-off done "<name>" --answer "…"\``;
}

// Every line still to distil, by destination, with where it is already written; and the reports with nothing left.
function toDistil(ctx, { project } = {}) {
  const { duplicates } = require('./lessons');
  const pending = list(ctx, 'report', { project, pending: true }).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const own = new Set(files(ctx.vault, 'report').map((f) => path.relative(ctx.vault, f).replace(/\\/g, '/')));
  const groups = new Map();
  for (const r of pending) {
    for (const l of r.open) {
      const key = l.dest ? l.dest.toLowerCase() : '';
      if (!groups.has(key)) groups.set(key, { dest: l.dest, lines: [] });
      const there = duplicates(l.lesson, { vault: ctx.vault, max: 50 }).find((d) => !own.has(d.file));
      groups.get(key).lines.push({ report: r.name, lesson: l.lesson, ...(there ? { there: `${there.file}:${there.line}` } : {}) });
    }
  }
  return { groups: [...groups.values()].sort((a, b) => !a.dest - !b.dest || b.lines.length - a.lines.length), closable: pending.filter((r) => !r.open.length).map((r) => r.name) };
}

module.exports = { DIRS, add, list, mark, answer, waitingLine, toDistil };
