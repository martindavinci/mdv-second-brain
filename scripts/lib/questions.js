'use strict';
// Questions for another group (a team, a client): collected while working, one note per group, exported as a
// self-contained markdown to send. Not the attention queue, which holds questions for the user.
// A line: `- [ ] <date> — <question>[ · project: <p>]`, once closed `- [x] …[ · answer: <a>][ · status: <s>]` (no status:
// answered; else superseded, or changes-released when the answer changes work already released).
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const notes = require('./notes');
const claims = require('./claims');
const lock = require('./lock');
const state = require('./state');
const { likeness } = require('./lessons');
const { noteName, ymd, parseYmd } = require('./names');
const { writeWhole } = require('./files');

const WORDS = {
  en: { note: 'Questions', for: 'Questions for', general: 'General', answer: 'Answer', urgent: 'urgent', other: 'Other' },
  it: { note: 'Domande', for: 'Domande per', general: 'Generale', answer: 'Risposta', urgent: 'urgente', other: 'Altro' },
};
const wordsOf = (lang) => WORDS[lang] || WORDS.en;
const LINE = /^- \[( |x|X)\] (\d{4}-\d{2}-\d{2}) — (.*)$/;
const PROJECT = ' · project: ';
const ABOUT = ' · about: ';
const TOPIC = ' · topic: ';
const URGENT = ' · urgent';
const ANSWER = ' · answer: ';
const STATUS = ' · status: ';
const STATUSES = ['answered', 'superseded', 'changes-released'];
const dir = (ctx) => path.join(ctx.vault, '10_Notes');
const plain = (s) => s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function groupFiles(ctx) {
  let names = [];
  try {
    names = fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.md'));
  } catch {}
  return names
    .map((f) => path.join(dir(ctx), f))
    .map((file) => ({ file, data: frontmatter.parse(fs.readFileSync(file, 'utf8')).data }))
    .filter((g) => g.data.type === 'questions' && g.data.to)
    .sort((a, b) => String(a.data.to).localeCompare(String(b.data.to)));
}

// The notes of a group (a group written by hand twice, in another case, has two).
function filesFor(ctx, to) {
  const want = String(to).trim().toLowerCase();
  return groupFiles(ctx).filter((g) => String(g.data.to).toLowerCase() === want).map((g) => g.file);
}

function touch(ctx, file, text) {
  const day = ymd(ctx.now || new Date());
  writeWhole(file, frontmatter.setKeys(text, { updated: day }));
  if (ctx.sid) state.markCliWrite(ctx.vault, ctx.sid, ctx.now || new Date());
}

function add(ctx, { to, text, project, topic, urgent = false, about: value }) {
  const group = String(to || '').trim();
  // the line's own markers never appear inside the question, so it always reads back whole
  const q = oneLine(text).replace(/ · (?=(?:project|answer|status|topic|about): |urgent$)/g, ' - ');
  const about = oneLine(topic).replace(/ · /g, ' - ');
  if (!group || !q) throw new Error('empty-question');
  return lock.withLock(ctx.vault, () => {
    const day = ymd(ctx.now || new Date());
    let file = filesFor(ctx, group)[0];
    if (!file) {
      file = path.join(dir(ctx), `${wordsOf(ctx.lang).note} — ${noteName(group)}.md`);
      if (fs.existsSync(file)) throw Object.assign(new Error('questions-file-taken'), { file: path.relative(ctx.vault, file).replace(/\\/g, '/') });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, frontmatter.stringify({ type: 'questions', to: group, created: day, updated: day }, `# ${wordsOf(ctx.lang).note} — ${group}\n\n`), { flag: 'wx' });
    }
    claims.check(ctx.vault, file, ctx.agent, ctx.now || new Date());
    const open = filesFor(ctx, group).flatMap(parse).filter((x) => x.open);
    const twin = open.find((x) => norm(x.text) === norm(q) && (x.project || '').toLowerCase() === (project || '').toLowerCase());
    if (twin) throw Object.assign(new Error('question-open'), { to: group, date: twin.date, text: twin.text });
    const similar = open.map((x) => ({ text: x.text, score: likeness(q, x.text) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.text);
    const line = lineOf({ open: true, date: day, text: q, urgent, topic: about, about: value, project });
    const raw = fs.readFileSync(file, 'utf8');
    const nl = raw.includes('\r\n') ? '\r\n' : '\n';
    const body = raw.replace(/(\r?\n)*$/, '');
    // a blank line after the heading, none between questions
    const sep = /(^|\n)- \[[ xX]\] [^\n]*$/.test(body.replace(/\r/g, '')) ? nl : nl + nl;
    touch(ctx, file, `${body}${sep}${line}${nl}`);
    return { file, line, to: group, similar, n: numbered(filesFor(ctx, group)).filter((x) => x.file === file).pop().n };
  });
}

function parseLine(line) {
  const m = LINE.exec(notes.bare(line));
  if (!m) return null;
  const open = m[1] === ' ';
  let rest = m[3];
  let answer = null;
  let project = null;
  let status = open ? 'open' : 'answered';
  const cut = (tag) => {
    const k = rest.lastIndexOf(tag);
    if (k < 0) return null;
    const v = rest.slice(k + tag.length);
    rest = rest.slice(0, k);
    return v;
  };
  if (!open) {
    const st = rest.lastIndexOf(STATUS);
    if (st >= 0 && STATUSES.includes(rest.slice(st + STATUS.length).trim())) status = cut(STATUS).trim();
    answer = cut(ANSWER);
  }
  project = cut(PROJECT);
  const about = cut(ABOUT);
  const topic = cut(TOPIC);
  const urgent = rest.endsWith(URGENT);
  if (urgent) rest = rest.slice(0, -URGENT.length);
  return { open, date: m[2], text: rest, project, answer, status, ...(topic ? { topic } : {}), ...(about ? { about } : {}), ...(urgent ? { urgent } : {}) };
}

const lineOf = (q) => `- [${q.open ? ' ' : 'x'}] ${q.date} — ${q.text}${q.urgent ? URGENT : ''}${q.topic ? `${TOPIC}${q.topic}` : ''}${q.about ? `${ABOUT}${q.about}` : ''}${q.project ? `${PROJECT}${q.project}` : ''}${q.answer ? `${ANSWER}${q.answer}` : ''}${!q.open && q.status && q.status !== 'answered' ? `${STATUS}${q.status}` : ''}`;

function parse(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map(parseLine).filter(Boolean);
}

// The text of a questions note with the ones of a project under its new name.
function renameProject(text, from, to) {
  return text.split('\n').map((l) => {
    const q = parseLine(l);
    return q && q.project && q.project.toLowerCase() === from.toLowerCase() ? lineOf({ ...q, project: to }) + (l.endsWith('\r') ? '\r' : '') : l;
  }).join('\n');
}

// The questions of a group with their number: the position in the note, closed ones counted, so it never changes ("2.5"
// is the fifth of the group's second note, if there are two).
function numbered(files) {
  return files.flatMap((file, k) => {
    let n = 0;
    return fs.readFileSync(file, 'utf8').split('\n').map((l, i) => ({ file, i, q: parseLine(l) })).filter((h) => h.q).map((h) => ({ ...h, n: `${k ? `${k + 1}.` : ''}${++n}` }));
  });
}

// The open questions (with `all`, the closed ones too); `match`: only the ones holding the text; `older`: days.
function list(ctx, { to, all = false, match, older } = {}) {
  const now = ctx.now || new Date();
  const age = (q) => Math.floor((now.getTime() - (parseYmd(q.date) || now).getTime()) / 86400000);
  const seen = new Map();
  const want = to ? String(to).toLowerCase() : null;
  return groupFiles(ctx)
    .filter((g) => !want || String(g.data.to).toLowerCase() === want)
    .flatMap((g) => {
      const key = String(g.data.to).toLowerCase();
      if (seen.has(key)) return [];
      seen.set(key, true);
      return numbered(filesFor(ctx, g.data.to)).map(({ file, n, q }) => ({ to: String(g.data.to), file, n, ...q }));
    })
    .filter((q) => (all || q.open) && (!match || norm(`${q.text} ${q.topic || ''}`).includes(norm(match))) && (older === undefined || age(q) >= older));
}

// The question as it is exported: with the value it is about, and what it is now when it changed.
const sent = (q, now) => `${plain(q.text)}${q.about ? ` (${q.about}${now ? `, now ${now}` : ''})` : ''}`;
// Whether a line of an export is this question (`line` already through norm).
const isSent = (q, line) => norm(sent(q)) === line || norm(q.text) === line || (!!q.about && line.startsWith(`${norm(`${plain(q.text)} (${q.about}`)}, now `) && line.endsWith(')'));
const norm = (s) => plain(String(s)).toLowerCase().replace(/\s+/g, ' ').trim();

// The one question line containing the text: an open one first, else a closed one (to change its status).
function findLine(files, query) {
  const q = norm(query);
  const num = /^#?(\d+(?:\.\d+)?)$/.exec(String(query).trim());
  const byNumber = num && numbered(files).find((h) => h.n === num[1]);
  if (byNumber) return byNumber;
  const hits = [];
  // a number nothing has is not a text to look for
  for (const file of num ? [] : files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((l, i) => {
      const p = parseLine(l);
      if (p && norm(p.text).includes(q)) hits.push({ file, i, q: p });
    });
  }
  const open = hits.filter((h) => h.q.open);
  const pick = open.length ? open : hits;
  if (!pick.length) {
    const openTexts = files.flatMap((f) => parse(f).filter((x) => x.open).map((x) => x.text));
    throw Object.assign(new Error('no-match'), { query, open: openTexts });
  }
  if (pick.length > 1) throw Object.assign(new Error('ambiguous'), { query, matches: pick.map((h) => h.q.text) });
  return pick[0];
}

function close(ctx, hit, { answer, status }) {
  claims.check(ctx.vault, hit.file, ctx.agent, ctx.now || new Date());
  const lines = fs.readFileSync(hit.file, 'utf8').split('\n');
  const cr = lines[hit.i].endsWith('\r') ? '\r' : '';
  const a = oneLine(answer);
  const q = { ...hit.q, open: false, answer: a || hit.q.answer, status: status || (hit.q.open ? 'answered' : hit.q.status) };
  lines[hit.i] = lineOf(q) + cr;
  touch(ctx, hit.file, lines.join('\n'));
  return { file: hit.file, line: lineOf(q), status: q.status, project: q.project, ...(q.about ? { about: q.about } : {}) };
}

// Closes one question (answered by default), or changes the status or answer of a closed one.
function done(ctx, { to, query, answer, status }) {
  if (status !== undefined && !STATUSES.includes(status)) throw Object.assign(new Error('bad-question-status'), { status });
  const files = filesFor(ctx, to);
  if (!files.length) throw Object.assign(new Error('no-questions'), { to });
  return lock.withLock(ctx.vault, () => close(ctx, findLine(files, query), { answer, status }));
}

// The open questions for a group, or the `top` to ask first: the urgent ones, then those about something that is still off
// (`brain switch`), then the oldest. → { questions (as the note has them), left }
function first(ctx, { to, top }) {
  const open = list(ctx, { to });
  if (!open.length) throw Object.assign(new Error('no-questions'), { to });
  if (top === undefined || top >= open.length) return { questions: open, left: 0 };
  const off = require('./registers').list(ctx, 'switches');
  const linked = (s) => [...s.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim().toLowerCase());
  const waits = (q) => off.some((s) => (!s.project || !q.project || s.project.toLowerCase() === q.project.toLowerCase()) && (likeness(`${plain(q.text)} ${q.topic || ''}`, plain(s.text)) > 0 || linked(s.text).some((l) => linked(q.text).includes(l))));
  const rank = open.map((q, i) => ({ q, i, r: q.urgent ? 0 : waits(q) ? 1 : 2 }));
  const picked = new Set(rank.sort((a, b) => a.r - b.r || a.q.date.localeCompare(b.q.date) || a.i - b.i).slice(0, top).map((x) => x.q));
  return { questions: open.filter((q) => picked.has(q)), left: open.length - top };
}

// The open questions for a group as markdown to send: no vault links, grouped by project and, where given, by topic;
// the groups with something urgent come first, and the urgent questions first in them.
function exportText(ctx, { to, changed = () => null, top }) {
  const open = first(ctx, { to, top }).questions;
  const w = wordsOf(ctx.lang);
  const groups = new Map();
  for (const q of open) {
    const k = q.project || w.general;
    groups.set(k, [...(groups.get(k) || []), q]);
  }
  const out = [`# ${w.for} ${open[0].to} — ${ymd(ctx.now || new Date())}`, ''];
  const urgentFirst = (a, b) => !a.some((q) => q.urgent) - !b.some((q) => q.urgent);
  const lines = (qs) => [...qs].sort((a, b) => !a.urgent - !b.urgent).flatMap((q, i) => [`${i + 1}. ${q.urgent ? `[${w.urgent}] ` : ''}${sent(q, changed(q))}`, `   ${w.answer}:`]);
  for (const [k, qs] of [...groups].sort((a, b) => urgentFirst(a[1], b[1]))) {
    out.push(`## ${k}`, '');
    if (!qs.some((q) => q.topic)) {
      out.push(...lines(qs), '');
      continue;
    }
    const topics = new Map();
    for (const q of qs) topics.set(q.topic || '', [...(topics.get(q.topic || '') || []), q]);
    for (const [t, ts] of [...topics].sort((a, b) => !a[0] - !b[0] || urgentFirst(a[1], b[1]))) out.push(`### ${t || w.other}`, '', ...lines(ts), '');
  }
  return out.join('\n');
}

// A new file in the folder each time (never an old one rewritten): "<Questions for g> — <date>.md", " (2)" when taken.
function exportFile(ctx, { to, dir, changed, top }) {
  const md = exportText(ctx, { to, changed, top });
  const w = wordsOf(ctx.lang);
  const base = noteName(`${w.for} ${list(ctx, { to })[0].to} — ${ymd(ctx.now || new Date())}`);
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${base}${n > 1 ? ` (${n})` : ''}.md`);
    try {
      fs.writeFileSync(file, md, { flag: 'wx' });
      return file;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

// The items of a filled export: "1. <question>" and the text after it (an "Answer:" label dropped) up to the next one.
// A numbered line at the start of a line is a question, unless it comes after the current question's "Answer:" label
// and is not one of the questions (an answer written as a list). Each item keeps the "## <project>" it is under.
const MARK = /^\[(urgent|urgente)\]\s*/i;
const LABEL = /^[-*]?\s*\**(answer|risposta)\**\s*:\s*/i;
function readFilled(text, isQuestion = () => false) {
  const items = [];
  let cur = null;
  let section = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const item = /^\d+[.)]\s+(.*)$/.exec(raw);
    // the mark is the export's, unless the question itself starts like that
    if (item && !isQuestion(item[1])) item[1] = item[1].replace(MARK, '');
    const heading = /^#{1,6}\s+(.*)$/.exec(raw);
    if (item && (!cur || !cur.labelled || isQuestion(item[1]))) {
      cur = { text: item[1].trim(), answer: [], section, labelled: false };
      items.push(cur);
    } else if (heading) {
      cur = null;
      // a topic (###) is inside its project's section
      if (!raw.startsWith('###')) section = heading[1].trim();
    } else if (cur && line) {
      if (LABEL.test(line)) cur.labelled = true;
      const t = line.replace(LABEL, '');
      if (t) cur.answer.push(t);
    }
  }
  return items.map((i) => ({ text: i.text, section: i.section, answer: oneLine(i.answer.join(' ')) }));
}

// The question an item of a filled export is about: { hit }, or { projects } when it could be of more than one. The heading
// it is under says the project; only without one the project knows (none, or a project renamed since) the text alone does.
function pick(hits, section, known) {
  const of = (q) => (q.project || '').toLowerCase();
  const own = section !== null && (section === '' || known.has(section));
  const found = own ? hits.filter((h) => of(h.q) === section) : hits;
  if (new Set(found.map((h) => of(h.q))).size > 1) return { projects: [...new Set(found.map((h) => h.q.project))] };
  return { hit: found.find((h) => h.q.open) || found[0] };
}

// Answers from a filled export back into the questions note: non-empty ones close their question (answered).
function importAnswers(ctx, { to, text, dryRun = false }) {
  const files = filesFor(ctx, to);
  if (!files.length) throw Object.assign(new Error('no-questions'), { to });
  const res = { answered: [], open: [], unmatched: [], already: [], unclear: [] };
  const run = () => {
    const known = files.flatMap(parse);
    const general = new Set(Object.values(WORDS).map((w) => w.general.toLowerCase()));
    const projects = new Set(known.filter((q) => q.project).map((q) => q.project.toLowerCase()));
    for (const it of readFilled(text, (t) => known.some((q) => isSent(q, norm(t))))) {
      const want = norm(it.text);
      // '': the questions of no project; a project may have that name itself
      const heading = it.section && it.section.toLowerCase();
      const section = heading && general.has(heading) && !projects.has(heading) ? '' : heading;
      const hits = [];
      for (const file of files) {
        fs.readFileSync(file, 'utf8').split('\n').forEach((l, i) => {
          const p = parseLine(l);
          if (p && isSent(p, want)) hits.push({ file, i, q: p });
        });
      }
      const { hit, projects: several } = pick(hits, section, projects);
      if (several) res.unclear.push({ text: it.text, projects: several });
      else if (!hit) res.unmatched.push(it.text);
      else if (!hit.q.open) res.already.push(hit.q.text);
      else if (!it.answer) res.open.push(hit.q.text);
      else {
        res.answered.push({ text: hit.q.text, answer: it.answer, project: hit.q.project });
        if (!dryRun) close(ctx, hit, { answer: it.answer, status: 'answered' });
      }
    }
    return res;
  };
  return dryRun ? run() : lock.withLock(ctx.vault, run);
}

module.exports = { renameProject, add, list, first, done, exportText, exportFile, importAnswers, STATUSES };
