'use strict';
// Questions for another group (a team, a client): collected while working, one note per group, exported as a
// self-contained markdown to send. Not the attention queue, which holds questions for the user.
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const notes = require('./notes');
const lock = require('./lock');
const state = require('./state');
const { noteName, ymd } = require('./names');

const WORDS = {
  en: { note: 'Questions', for: 'Questions for', general: 'General' },
  it: { note: 'Domande', for: 'Domande per', general: 'Generale' },
};
const wordsOf = (lang) => WORDS[lang] || WORDS.en;
const LINE = /^- \[( |x|X)\] (\d{4}-\d{2}-\d{2}) — (.*?)(?: \(([^()]+)\))?(?: → (.*))?$/;
const dir = (ctx) => path.join(ctx.vault, '10_Notes');
const plain = (s) => s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');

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

function fileFor(ctx, to) {
  const want = String(to).trim().toLowerCase();
  const found = groupFiles(ctx).find((g) => String(g.data.to).toLowerCase() === want);
  return found ? found.file : null;
}

function touch(ctx, file, text) {
  const day = ymd(ctx.now || new Date());
  fs.writeFileSync(file, frontmatter.setKeys(text, { updated: day }));
  if (ctx.sid) state.markCliWrite(ctx.vault, ctx.sid, ctx.now || new Date());
}

function add(ctx, { to, text, project }) {
  const group = String(to || '').trim();
  const q = String(text || '').replace(/\s+/g, ' ').trim();
  if (!group || !q) throw new Error('empty-question');
  return lock.withLock(ctx.vault, () => {
    const day = ymd(ctx.now || new Date());
    let file = fileFor(ctx, group);
    if (!file) {
      file = path.join(dir(ctx), `${wordsOf(ctx.lang).note} — ${noteName(group)}.md`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, frontmatter.stringify({ type: 'questions', to: group, created: day, updated: day }, `# ${wordsOf(ctx.lang).note} — ${group}\n\n`), { flag: 'wx' });
    }
    const line = `- [ ] ${day} — ${q}${project ? ` (${project})` : ''}`;
    const raw = fs.readFileSync(file, 'utf8').replace(/\n*$/, '');
    // a blank line after the heading, none between questions
    touch(ctx, file, `${raw}${/\n- \[[ xX]\] [^\n]*$/.test(raw) ? '\n' : '\n\n'}${line}\n`);
    return { file, line, to: group };
  });
}

function parse(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map((l) => LINE.exec(l)).filter(Boolean)
    .map((m) => ({ open: m[1] === ' ', date: m[2], text: m[3], project: m[4] || null, answer: m[5] || null }));
}

function list(ctx, { to } = {}) {
  const want = to ? String(to).toLowerCase() : null;
  return groupFiles(ctx)
    .filter((g) => !want || String(g.data.to).toLowerCase() === want)
    .flatMap((g) => parse(g.file).filter((q) => q.open).map((q) => ({ to: String(g.data.to), ...q })));
}

function done(ctx, { to, query, answer }) {
  const file = fileFor(ctx, to);
  if (!file) throw Object.assign(new Error('no-questions'), { to });
  return lock.withLock(ctx.vault, () => {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const r = notes.tickLines(lines, query);
    const i = lines.indexOf(r.line);
    const a = String(answer || '').replace(/\s+/g, ' ').trim();
    if (a) lines[i] = `${lines[i]} → ${a}`;
    touch(ctx, file, lines.join('\n'));
    return { file, line: lines[i] };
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
