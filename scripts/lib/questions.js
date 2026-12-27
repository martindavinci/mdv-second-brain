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
const { noteName, ymd } = require('./names');

const WORDS = {
  en: { note: 'Questions', for: 'Questions for', general: 'General', answer: 'Answer' },
  it: { note: 'Domande', for: 'Domande per', general: 'Generale', answer: 'Risposta' },
};
const wordsOf = (lang) => WORDS[lang] || WORDS.en;
const LINE = /^- \[( |x|X)\] (\d{4}-\d{2}-\d{2}) — (.*)$/;
const PROJECT = ' · project: ';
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
  fs.writeFileSync(file, frontmatter.setKeys(text, { updated: day }));
  if (ctx.sid) state.markCliWrite(ctx.vault, ctx.sid, ctx.now || new Date());
}

function add(ctx, { to, text, project }) {
  const group = String(to || '').trim();
  // the line's own markers never appear inside the question, so it always reads back whole
  const q = oneLine(text).replace(/ · (?=(?:project|answer|status): )/g, ' - ');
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
    const line = `- [ ] ${day} — ${q}${project ? `${PROJECT}${project}` : ''}`;
    const raw = fs.readFileSync(file, 'utf8');
    const nl = raw.includes('\r\n') ? '\r\n' : '\n';
    const body = raw.replace(/(\r?\n)*$/, '');
    // a blank line after the heading, none between questions
    const sep = /(^|\n)- \[[ xX]\] [^\n]*$/.test(body.replace(/\r/g, '')) ? nl : nl + nl;
    touch(ctx, file, `${body}${sep}${line}${nl}`);
    return { file, line, to: group, similar };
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
  return { open, date: m[2], text: rest, project, answer, status };
}

const lineOf = (q) => `- [${q.open ? ' ' : 'x'}] ${q.date} — ${q.text}${q.project ? `${PROJECT}${q.project}` : ''}${q.answer ? `${ANSWER}${q.answer}` : ''}${!q.open && q.status && q.status !== 'answered' ? `${STATUS}${q.status}` : ''}`;

function parse(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map(parseLine).filter(Boolean);
}

// The open questions (with `all`, the closed ones too).
function list(ctx, { to, all = false } = {}) {
  const want = to ? String(to).toLowerCase() : null;
  return groupFiles(ctx)
    .filter((g) => !want || String(g.data.to).toLowerCase() === want)
    .flatMap((g) => parse(g.file).filter((q) => all || q.open).map((q) => ({ to: String(g.data.to), file: g.file, ...q })));
}

const norm = (s) => plain(String(s)).toLowerCase().replace(/\s+/g, ' ').trim();

// The one question line containing the text: an open one first, else a closed one (to change its status).
function findLine(files, query) {
  const q = norm(query);
  const hits = [];
  for (const file of files) {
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
  return { file: hit.file, line: lineOf(q), status: q.status };
}

// Closes one question (answered by default), or changes the status or answer of a closed one.
function done(ctx, { to, query, answer, status }) {
  if (status !== undefined && !STATUSES.includes(status)) throw Object.assign(new Error('bad-question-status'), { status });
  const files = filesFor(ctx, to);
  if (!files.length) throw Object.assign(new Error('no-questions'), { to });
  return lock.withLock(ctx.vault, () => close(ctx, findLine(files, query), { answer, status }));
}

// The open questions for a group as markdown to send: no vault links, grouped by project.
function exportText(ctx, { to }) {
  const open = list(ctx, { to });
  if (!open.length) throw Object.assign(new Error('no-questions'), { to });
  const w = wordsOf(ctx.lang);
  const groups = new Map();
  for (const q of open) {
    const k = q.project || w.general;
    groups.set(k, [...(groups.get(k) || []), q]);
  }
  const out = [`# ${w.for} ${open[0].to} — ${ymd(ctx.now || new Date())}`, ''];
  for (const [k, qs] of groups) out.push(`## ${k}`, '', ...qs.flatMap((q, i) => [`${i + 1}. ${plain(q.text)}`, `   ${w.answer}:`]), '');
  return out.join('\n');
}

// A new file in the folder each time (never an old one rewritten): "<Questions for g> — <date>.md", " (2)" when taken.
function exportFile(ctx, { to, dir }) {
  const md = exportText(ctx, { to });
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
const LABEL = /^[-*]?\s*\**(answer|risposta)\**\s*:\s*/i;
function readFilled(text, isQuestion = () => false) {
  const items = [];
  let cur = null;
  let section = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const item = /^\d+[.)]\s+(.*)$/.exec(raw);
    const heading = /^#{1,6}\s+(.*)$/.exec(raw);
    if (item && (!cur || !cur.labelled || isQuestion(item[1]))) {
      cur = { text: item[1].trim(), answer: [], section, labelled: false };
      items.push(cur);
    } else if (heading) {
      cur = null;
      section = heading[1].trim();
    } else if (cur && line) {
      if (LABEL.test(line)) cur.labelled = true;
      const t = line.replace(LABEL, '');
      if (t) cur.answer.push(t);
    }
  }
  return items.map((i) => ({ text: i.text, section: i.section, answer: oneLine(i.answer.join(' ')) }));
}

// Answers from a filled export back into the questions note: non-empty ones close their question (answered).
function importAnswers(ctx, { to, text, dryRun = false }) {
  const files = filesFor(ctx, to);
  if (!files.length) throw Object.assign(new Error('no-questions'), { to });
  const res = { answered: [], open: [], unmatched: [], already: [] };
  const run = () => {
    const known = new Set(files.flatMap((f) => parse(f).map((q) => norm(q.text))));
    const general = new Set(Object.values(WORDS).map((w) => w.general.toLowerCase()));
    for (const it of readFilled(text, (t) => known.has(norm(t)))) {
      const want = norm(it.text);
      const section = it.section && !general.has(it.section.toLowerCase()) ? it.section.toLowerCase() : null;
      const hits = [];
      for (const file of files) {
        fs.readFileSync(file, 'utf8').split('\n').forEach((l, i) => {
          const p = parseLine(l);
          if (p && norm(p.text) === want) hits.push({ file, i, q: p });
        });
      }
      // an open one under the same project heading first
      const rank = (h) => (h.q.open ? 2 : 0) + ((h.q.project ? h.q.project.toLowerCase() : null) === section ? 1 : 0);
      const hit = hits.sort((a, b) => rank(b) - rank(a))[0];
      if (!hit) res.unmatched.push(it.text);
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

module.exports = { add, list, done, exportText, exportFile, importAnswers, STATUSES };
