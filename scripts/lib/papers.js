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
const { shortId } = require('./daily');
const { isPrivate, projectName, unwrapLink, ymd, parseYmd } = require('./names');
const { writeWhole } = require('./files');

const DIRS = { report: 'Reports', handoff: 'Hand-offs' };
const WORDS = {
  en: { distil: 'To distil', answer: 'Answer', by: 'session', accepted: 'accepted by session', released: 'given back by session', card: 'card' },
  it: { distil: 'Da distillare', answer: 'Risposta', by: 'sessione', accepted: 'accettata dalla sessione', released: 'restituita dalla sessione', card: 'scheda' },
};
const wordsOf = (ctx) => WORDS[ctx.lang] || WORDS.en;
const DISTIL = new Set(Object.values(WORDS).map((w) => w.distil.toLowerCase()));
const OPEN = /^\s*[-*+] \[ \] (.*)$/;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const nowOf = (ctx) => ctx.now || new Date();
const fail = (code, extra) => Object.assign(new Error(code), extra);

function add(ctx, type, { title, text = '', lines = [], to, project, template, targets, cwd }) {
  const plan = tasks.planNote(ctx, DIRS[type], { title, project });
  const day = ymd(nowOf(ctx));
  const model = template ? templates.own(ctx, template, { title: plan.title }) : { data: {}, body: `# ${plan.title}\n` };
  const data = { ...model.data, type, ...(plan.title !== plan.name ? { title: plan.title } : {}), ...(ctx.sid ? { session: shortId(ctx.sid) } : {}) };
  if (type === 'handoff') Object.assign(data, { status: 'open', ...(to ? { to } : {}) });
  else data.distilled = false;
  if (project) data.project = `[[${projectName(project)}]]`;
  Object.assign(data, { created: day, updated: day });
  const parts = [model.body.trimEnd()];
  if (text.trim()) parts.push(text.replace(/\r\n/g, '\n').trim());
  const todo = lines.map(oneLine).filter(Boolean);
  if (todo.length) parts.push(`## ${wordsOf(ctx).distil}`, todo.map((l) => `- [ ] ${l}`).join('\n'));
  const isPlace = places(ctx, targets, cwd);
  const unknown = [...new Set(todo.map((l) => splitDest(l, isPlace).unknown).filter(Boolean))];
  fs.mkdirSync(path.dirname(plan.file), { recursive: true });
  fs.writeFileSync(plan.file, frontmatter.stringify(data, `${parts.join('\n\n')}\n`), { flag: 'wx' });
  return { ...plan, to: to || null, ...(unknown.length ? { unknown } : {}) };
}

function files(vault, type) {
  const dirs = [path.join(vault, '10_Notes', DIRS[type])];
  try {
    for (const e of fs.readdirSync(path.join(vault, '20_Projects'), { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(vault, '20_Projects', e.name, DIRS[type]));
  } catch {}
  return dirs.flatMap((d) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((f) => !f.isDirectory() && f.name.endsWith('.md') && !isPrivate(path.join(d, f.name))).map((f) => path.join(d, f.name));
    } catch {
      return [];
    }
  });
}

const ARROW = / (?:→|->) /g;
const LINK = /^\[\[.+\]\]$/;
// the note a link names, given by name or by path
const linkedPath = (link) => (unwrapLink(link.replace(/\[\[\s*\]\]/, '')) || '').replace(/\.md$/, '');
const linkedName = (link) => path.posix.basename(linkedPath(link));
// "<lesson> → <destination>": what follows the last arrow is a destination when it is a link, a file, or a place
// `isPlace` knows. "->" is an arrow too, but common in a sentence: after it a file must be there. `unknown`: a short name
// after an arrow that is none of them, or a link or a file that is nowhere.
function splitDest(text, isPlace) {
  const last = [...text.matchAll(ARROW)].pop();
  const tail = last ? text.slice(last.index + last[0].length).trim() : '';
  const link = LINK.test(tail);
  const known = !!tail && isPlace(link ? linkedName(tail) : tail);
  const dest = tail && (link || known || (last[0] === ' → ' && /^\S*[./\\]\S*$/.test(tail))) ? tail : null;
  const lost = tail && !known && (!!dest || tail.length <= 40);
  return { lesson: (dest ? text.slice(0, last.index) : text).trim(), dest, ...(lost ? { unknown: tail } : {}) };
}

// The open boxes of the section to distil, outside code blocks: { at, text, lesson, dest }.
function openLines(text, isPlace = () => false) {
  const out = [];
  const lines = text.split('\n');
  const { fenced } = notes.layout(lines);
  let on = false;
  lines.forEach((raw, at) => {
    if (fenced.has(at)) return;
    const l = notes.bare(raw);
    const h = /^##\s+(.*?)\s*$/.exec(l);
    if (h) on = DISTIL.has(h[1].toLowerCase());
    const m = on && OPEN.exec(l);
    if (!m) return;
    const { lesson, dest } = splitDest(m[1], isPlace);
    out.push({ at, text: m[1].trim(), lesson, dest });
  });
  return out;
}

// A file or folder of the vault, or of the folder `cwd`; a note's path may leave out its ".md".
const fileAt = (ctx, cwd, name) => (name ? [ctx.vault, ...(cwd ? [cwd] : [])].flatMap((d) => [path.resolve(d, `${name}.md`), path.resolve(d, name)]).find((f) => fs.existsSync(f)) : undefined);

// The notes of the vault and the destinations of the user, by name, and the files; read once, and only if a line needs it.
function places(ctx, names = [], cwd) {
  const own = new Set(names.map((n) => n.toLowerCase()));
  let idx = null;
  return (name) => !!name && (own.has(name.toLowerCase()) || (/[./\\]/.test(name) && !!fileAt(ctx, cwd, name)) || (idx = idx || tasks.scanNotes(ctx.vault)).has(name.normalize('NFC').toLowerCase()));
}

// Newest first. A report: { distilled, open }; a hand-off: { status, to }.
function list(ctx, type, { project, pending = false, targets, cwd } = {}) {
  const want = project ? projectName(project).toLowerCase() : null;
  const isPlace = places(ctx, targets, cwd);
  return files(ctx.vault, type)
    .flatMap((file) => {
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        return [];
      }
      const { data } = frontmatter.parse(text);
      // a note of the user in a folder with the same name
      if (data.type !== type) return [];
      const base = { name: path.basename(file, '.md'), file, project: unwrapLink(data.project) || null, session: data.session ? String(data.session) : null, date: String(data.created || '') };
      return type === 'report'
        ? { ...base, distilled: data.distilled && data.distilled !== 'false' ? String(data.distilled) : null, open: openLines(text, isPlace) }
        : { ...base, status: ['done', 'accepted'].includes(data.status) ? data.status : 'open', to: data.to ? String(data.to) : null, ...(data.status === 'accepted' ? { acceptedBy: String(data.accepted_by || ''), accepted: String(data.accepted_at || ''), ...(data.accepted_task ? { task: unwrapLink(data.accepted_task) } : {}) } : {}) };
    })
    .filter((n) => (!want || (n.project || '').toLowerCase() === want) && (!pending || (type === 'report' ? !n.distilled : n.status !== 'done')))
    .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

function pick(ctx, type, name) {
  const want = String(name).normalize('NFC').toLowerCase();
  const found = list(ctx, type).find((n) => n.name.normalize('NFC').toLowerCase() === want) || list(ctx, type).find((n) => n.file === tasks.findNote(ctx.vault, name));
  if (!found) throw fail('no-paper', { kind: type === 'report' ? 'report' : 'hand-off', name, names: list(ctx, type, { pending: true }).map((n) => n.name) });
  claims.check(ctx.vault, found.file, ctx.agent, nowOf(ctx));
  return found;
}

const setData = (ctx, file, values) => writeWhole(file, frontmatter.setKeys(fs.readFileSync(file, 'utf8'), { ...values, updated: ymd(nowOf(ctx)) }));

// Ticks one line to distil (its text or part of it), or all of them; with none left the report is closed.
function mark(ctx, name, query) {
  const r = pick(ctx, 'report', name);
  const q = query && oneLine(query).toLowerCase();
  let hits = r.open.filter((l) => !q || l.text.toLowerCase().includes(q));
  if (q && !hits.length) throw fail('no-match', { query, open: r.open.map((l) => l.text) });
  if (q && new Set(hits.map((l) => l.text)).size > 1) throw fail('ambiguous', { query, matches: hits.map((l) => l.text) });
  // the same line twice: one at a time
  if (q) hits = hits.slice(0, 1);
  const lines = fs.readFileSync(r.file, 'utf8').split('\n');
  for (const { at } of hits) lines[at] = lines[at].replace('[ ]', '[x]');
  writeWhole(r.file, lines.join('\n'));
  const left = r.open.length - hits.length;
  setData(ctx, r.file, left ? {} : { distilled: ymd(nowOf(ctx)) });
  return { name: r.name, file: r.file, ticked: hits.map((l) => l.text), left };
}

const relOf = (ctx, f) => path.relative(ctx.vault, f).replace(/\\/g, '/');

// A hand-off a session at work has accepted is that session's.
function notOthers(ctx, h, force) {
  if (force || h.status !== 'accepted' || (ctx.sid && h.acceptedBy === shortId(ctx.sid))) return;
  const seen = require('./taken').seenByName(ctx.vault, h.acceptedBy);
  if (nowOf(ctx).getTime() - seen < require('./state').LIVE_MS) throw fail('handoff-taken', { name: h.name, session: h.acceptedBy, since: h.accepted, seen });
}

// The hand-off, `others` (the files `then` writes) and what is in them: all, or none.
function together(h, others, write, then) {
  const before = [h.file, ...others].map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null]);
  try {
    write();
    return then();
  } catch (e) {
    require('./tasks').putBack(before);
    throw e;
  }
}

// This session takes the work of a hand-off, and with `card` the card too: both, or neither.
function accept(ctx, name, { card, force = false } = {}) {
  const taken = require('./taken');
  const h = pick(ctx, 'handoff', name);
  if (h.status === 'done') throw fail('handoff-done', { name: h.name });
  notOthers(ctx, h, force);
  const now = nowOf(ctx);
  const mine = shortId(ctx.sid);
  const tasks = require('./tasks');
  // what the boards say goes in the notes first, so that only the card's own move is left to undo
  if (card) tasks.syncFromBoard(ctx);
  const cardFile = card ? taken.look(ctx, card, ctx.sid, { now, force }).file : null;
  const on = card ? path.basename(cardFile, '.md') : null;
  const w = wordsOf(ctx);
  const from = h.status === 'accepted' && h.acceptedBy !== mine ? h.acceptedBy : null;
  const again = h.status === 'accepted' && !from && (!on || h.task === on);
  const write = () => {
    if (again) return;
    notes.append(ctx, relOf(ctx, h.file), { section: 'Log', text: `- ${ymd(now)} — ${w.accepted} ${mine}${on ? `, ${w.card} [[${on}]]` : ''}` });
    setData(ctx, h.file, { status: 'accepted', accepted_by: mine, accepted_at: ymd(now), ...(on ? { accepted_task: `[[${on}]]` } : from ? { accepted_task: '' } : {}) });
  };
  const others = on ? [cardFile, taken.fileOf(ctx.vault), ...tasks.openBoards(ctx).map((b) => b.file)] : [];
  const started = together(h, others, write, () => (on ? taken.start(ctx, card, ctx.sid, { now, force }) : null));
  // one hand-off, one card: the one accepted with it before is free again
  const was = on && h.task && h.task !== on ? taken.holder(ctx.vault, h.task, now) : null;
  const dropped = was && was.session === ctx.sid ? h.task : null;
  if (dropped) taken.drop(ctx.vault, dropped, now);
  return { name: h.name, file: h.file, session: mine, card: on, ...(dropped ? { dropped } : {}), ...(from ? { from } : {}), ...(started && started.old ? { cardFrom: shortId(started.old.session) } : {}) };
}

// Given back: open for everyone again, with its history; its card is nobody's.
function release(ctx, name, { force = false } = {}) {
  const taken = require('./taken');
  const h = pick(ctx, 'handoff', name);
  if (h.status !== 'accepted') throw fail(h.status === 'done' ? 'handoff-done' : 'handoff-open', { name: h.name });
  notOthers(ctx, h, force);
  const w = wordsOf(ctx);
  const held = h.task && taken.holder(ctx.vault, h.task, nowOf(ctx));
  const card = held && shortId(held.session) === h.acceptedBy ? h.task : null;
  together(h, [taken.fileOf(ctx.vault)], () => {
    notes.append(ctx, relOf(ctx, h.file), { section: 'Log', text: `- ${ymd(nowOf(ctx))} — ${w.released} ${ctx.sid ? shortId(ctx.sid) : h.acceptedBy}` });
    setData(ctx, h.file, { status: 'open', accepted_by: '', accepted_at: '', accepted_task: '' });
  }, () => card && taken.drop(ctx.vault, card, nowOf(ctx)));
  return { name: h.name, file: h.file, card };
}

function answer(ctx, name, text, { force = false } = {}) {
  const h = pick(ctx, 'handoff', name);
  notOthers(ctx, h, force);
  const w = wordsOf(ctx);
  notes.append(ctx, relOf(ctx, h.file), { section: w.answer, text: `- ${ymd(nowOf(ctx))}${ctx.sid ? `, ${w.by} ${shortId(ctx.sid)}` : ''}: ${oneLine(text)}` });
  setData(ctx, h.file, { status: 'done' });
  return { name: h.name, file: h.file };
}

// One line for the session context: the hand-offs of the other sessions nobody at work has accepted, those of the folder's project first.
function waitingLine(ctx, sid, project) {
  const mine = shortId(sid);
  const rank = (h) => (project && (h.project || '').toLowerCase() === project.toLowerCase() ? 0 : 1);
  const gone = (h) => h.status === 'accepted' && nowOf(ctx).getTime() - require('./taken').seenByName(ctx.vault, h.acceptedBy) >= require('./state').LIVE_MS;
  const all = list(ctx, 'handoff', { pending: true }).filter((h) => h.session !== mine && (h.status === 'open' || gone(h))).sort((a, b) => rank(a) - rank(b));
  if (!all.length) return null;
  const some = all.slice(0, 3).map((h) => `"${h.name}"${h.session ? ` (session ${h.session}${h.to ? `, for ${h.to}` : ''})` : ''}`);
  return `hand-offs waiting: ${some.join(', ')}${all.length > 3 ? `, +${all.length - 3} more (hand-off list)` : ''} — \`show "<name>"\`, \`hand-off accept "<name>"\` to start, \`hand-off done "<name>" --answer "…"\` to close`;
}

// The files a destination stands for: a destination of the user (`targets`: { name, path }), a note, a file of the vault
// or of the folder `cwd`. None when it is not there.
function filesOf(ctx, dest, targets, cwd) {
  const { targetFiles } = require('./lessons');
  const own = targets.find((t) => t.name.toLowerCase() === dest.toLowerCase());
  const open = (all) => all.filter((f) => !isPrivate(f));
  if (own) return open(targetFiles(own.path));
  const link = LINK.test(dest);
  const name = link ? linkedPath(dest) : dest;
  if (!name) return [];
  // a path is that file; a bare name is a note, before a folder called the same
  const at = /[./\\]/.test(name) ? fileAt(ctx, link ? null : cwd, name) : null;
  const note = at ? null : tasks.findNote(ctx.vault, link ? linkedName(dest) : name);
  const file = at || note || (link ? null : fileAt(ctx, cwd, name));
  return file ? open(targetFiles(file)) : [];
}

// Every line still to distil, by destination, with what its destination already says much the same; and the reports with
// nothing left. A line without a destination is compared with nothing: `brain distil "<lesson>"` looks everywhere.
function toDistil(ctx, { project, targets = [], cwd } = {}) {
  const { duplicates } = require('./lessons');
  const pending = list(ctx, 'report', { project, pending: true, targets: targets.map((t) => t.name), cwd }).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  // work in progress says it too, but that is not where it lasts
  const passing = /(^|\/)(Reports|Hand-offs|Tasks|Issues|Daily)\/|^00_Inbox\//;
  const groups = new Map();
  const places = new Map();
  const shown = (f) => (require('./paths').isInside(f, ctx.vault) ? relOf(ctx, f) : f);
  for (const r of pending) {
    for (const l of r.open) {
      const key = l.dest ? l.dest.toLowerCase() : '';
      if (!groups.has(key)) groups.set(key, { dest: l.dest, lines: [] });
      if (l.dest && !places.has(key)) places.set(key, filesOf(ctx, l.dest, targets, cwd).filter((f) => shown(f) === f || !passing.test(shown(f))));
      const [near] = l.dest ? duplicates(l.lesson, { files: places.get(key), max: 1 }) : [];
      groups.get(key).lines.push({ report: r.name, lesson: l.lesson, ...(near ? { similar: { at: `${shown(near.file)}:${near.line}`, text: near.text } } : {}) });
    }
  }
  return { groups: [...groups.values()].sort((a, b) => !a.dest - !b.dest || b.lines.length - a.lines.length), closable: pending.filter((r) => !r.open.length).map((r) => r.name) };
}

// Hand-offs answered more than `days` ago go to the archive, like finished cards.
const answeredBefore = (ctx, now, days) =>
  files(ctx.vault, 'handoff').filter((f) => {
    try {
      const { data } = frontmatter.parse(fs.readFileSync(f, 'utf8'));
      const at = data.type === 'handoff' && data.status === 'done' && parseYmd(String(data.updated));
      return at && at.getTime() < now.getTime() - days * 86400000;
    } catch {
      return false;
    }
  });

function archiveAnswered(ctx, now = new Date(), days = 14) {
  const old = answeredBefore(ctx, now, days);
  for (const f of old) tasks.moveToArchive(ctx, f);
  return old.length;
}

module.exports = { answeredBefore, archiveAnswered, DIRS, add, list, mark, accept, release, answer, waitingLine, toDistil };
