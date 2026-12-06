'use strict';
// Questions for another group (a team, a client): collected while working, one note per group, exported as a
// self-contained markdown to send. Not the attention queue, which holds questions for the user.
// A line: `- [ ] <date> — <question>[ · project: <p>]`, once answered `- [x] … · answer: <a>`.
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const notes = require('./notes');
const claims = require('./claims');
const lock = require('./lock');
const state = require('./state');
const { noteName, ymd } = require('./names');

const WORDS = {
  en: { note: 'Questions', for: 'Questions for', general: 'General' },
  it: { note: 'Domande', for: 'Domande per', general: 'Generale' },
};
const wordsOf = (lang) => WORDS[lang] || WORDS.en;
const LINE = /^- \[( |x|X)\] (\d{4}-\d{2}-\d{2}) — (.*)$/;
const PROJECT = ' · project: ';
const ANSWER = ' · answer: ';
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
  const q = oneLine(text);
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
    const line = `- [ ] ${day} — ${q}${project ? `${PROJECT}${project}` : ''}`;
    const raw = fs.readFileSync(file, 'utf8');
    const nl = raw.includes('\r\n') ? '\r\n' : '\n';
    const body = raw.replace(/(\r?\n)*$/, '');
    // a blank line after the heading, none between questions
    const sep = /(^|\n)- \[[ xX]\] [^\n]*$/.test(body.replace(/\r/g, '')) ? nl : nl + nl;
    touch(ctx, file, `${body}${sep}${line}${nl}`);
    return { file, line, to: group };
  });
}

function parse(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map((l) => LINE.exec(notes.bare(l))).filter(Boolean).map((m) => {
    let rest = m[3];
    let answer = null;
    let project = null;
    const a = rest.lastIndexOf(ANSWER);
    if (a >= 0 && m[1] !== ' ') [rest, answer] = [rest.slice(0, a), rest.slice(a + ANSWER.length)];
    const p = rest.lastIndexOf(PROJECT);
    if (p >= 0) [rest, project] = [rest.slice(0, p), rest.slice(p + PROJECT.length)];
    return { open: m[1] === ' ', date: m[2], text: rest, project, answer };
  });
}

function list(ctx, { to } = {}) {
  const want = to ? String(to).toLowerCase() : null;
  return groupFiles(ctx)
    .filter((g) => !want || String(g.data.to).toLowerCase() === want)
    .flatMap((g) => parse(g.file).filter((q) => q.open).map((q) => ({ to: String(g.data.to), file: g.file, ...q })));
}

function done(ctx, { to, query, answer }) {
  const files = filesFor(ctx, to);
  if (!files.length) throw Object.assign(new Error('no-questions'), { to });
  return lock.withLock(ctx.vault, () => {
    let last = null;
    for (const file of files) {
      claims.check(ctx.vault, file, ctx.agent, ctx.now || new Date());
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      let r;
      try {
        r = notes.tickLines(lines, query);
      } catch (e) {
        if (e.message !== 'no-match') throw e;
        last = e;
        continue;
      }
      const a = oneLine(answer);
      const cr = lines[r.i].endsWith('\r') ? '\r' : '';
      if (a) lines[r.i] = `${notes.bare(lines[r.i])}${ANSWER}${a}${cr}`;
      touch(ctx, file, lines.join('\n'));
      return { file, line: notes.bare(lines[r.i]) };
    }
    throw last;
  });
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
  for (const [k, qs] of groups) out.push(`## ${k}`, '', ...qs.map((q, i) => `${i + 1}. ${plain(q.text)}`), '');
  return out.join('\n');
}

module.exports = { add, list, done, exportText };
