'use strict';
// Lists kept one line per entry in a note of 10_Notes: switches (what is ready but still off, or a value that is only a
// placeholder), rules (what must stay true, and how to see that it does), what is live (live.js) and the numbers taken
// (numbers.js). The CLI never runs what a rule says to check.
// A line: `- [ ] <date> — <text>[ · <field>: <value>]…`, `[x]` once closed; rules have no box while they hold.
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const claims = require('./claims');
const { bare } = require('./notes');
const { ymd, parseYmd } = require('./names');
const { writeWhole } = require('./files');

const KINDS = {
  switches: { en: 'Switches', it: 'Interruttori', box: '[ ] ', fields: ['decides', 'kind', 'project', 'closed'] },
  rules: { en: 'Rules', it: 'Regole', box: '', fields: ['check', 'link', 'checked', 'project', 'closed'] },
  // `log`: the same text may come back
  live: { en: 'Live', it: 'Online', box: '', log: true, fields: ['on', 'commit', 'cards', 'note', 'project', 'closed'] },
  numbers: { en: 'Numbers', it: 'Numeri', box: '', log: true, fields: ['for', 'session', 'project', 'closed'] },
};
const DAYS = { switches: 14, rules: 90 };
const LINE = /^- (?:\[( |x|X)\] )?(\d{4}-\d{2}-\d{2}) — (.*)$/;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const fail = (code, extra) => Object.assign(new Error(code), extra);
const nowOf = (ctx) => ctx.now || new Date();

function fileOf(ctx, kind) {
  const dir = path.join(ctx.vault, '10_Notes');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  } catch {}
  const typeOf = (f) => {
    try {
      return frontmatter.parse(fs.readFileSync(f, 'utf8')).data.type;
    } catch {
      return null;
    }
  };
  // its own name first: no need to open every note
  const usual = [KINDS[kind].en, KINDS[kind].it].map((n) => `${n}.md`).filter((n) => names.includes(n));
  const found = [...usual, ...names].map((f) => path.join(dir, f)).find((f) => typeOf(f) === kind);
  if (found) return found;
  // a note of the user with that name is not the list
  const other = require('./tasks').findNote(ctx.vault, KINDS[kind][ctx.lang] || KINDS[kind].en);
  if (other) throw fail('list-name-taken', { file: other, kind });
  return path.join(dir, `${KINDS[kind][ctx.lang] || KINDS[kind].en}.md`);
}

function parseLine(kind, raw) {
  const m = LINE.exec(bare(raw));
  if (!m) return null;
  const out = { open: !m[1] || m[1] === ' ', date: m[2], text: m[3] };
  // from the end, so a text with " · " in it stays whole
  for (let again = true; again; ) {
    again = false;
    for (const f of KINDS[kind].fields) {
      const k = out.text.lastIndexOf(` · ${f}: `);
      if (k < 0 || out[f] !== undefined || KINDS[kind].fields.some((g) => out.text.lastIndexOf(` · ${g}: `) > k)) continue;
      out[f] = out.text.slice(k + f.length + 5);
      out.text = out.text.slice(0, k);
      again = true;
    }
  }
  return out;
}

const lineOf = (kind, e) => `- ${e.open ? KINDS[kind].box : '[x] '}${e.date} — ${e.text}${KINDS[kind].fields.filter((f) => e[f]).map((f) => ` · ${f}: ${e[f]}`).join('')}`;

// The list's note under the name the plugin gives it, when it is there.
const pathOf = (ctx, kind) => [KINDS[kind].en, KINDS[kind].it].map((n) => path.join(ctx.vault, '10_Notes', `${n}.md`)).find((f) => fs.existsSync(f)) || null;

// Entries with their number (`n`): the position in the note, closed ones counted, so it never changes.
function entries(ctx, kind) {
  let file;
  try {
    file = fileOf(ctx, kind);
  } catch (e) {
    if (e.message !== 'list-name-taken') throw e;
    return [];
  }
  if (!fs.existsSync(file)) return [];
  let n = 0;
  return fs.readFileSync(file, 'utf8').split('\n').map((l, i) => ({ i, e: parseLine(kind, l) })).filter((x) => x.e).map(({ i, e }) => ({ n: ++n, i, file, ...e }));
}

const ageDays = (day, now) => Math.floor((now.getTime() - (parseYmd(day) || now).getTime()) / 86400000);
// a rule's age runs from the last time it was checked
const since = (e) => (/^\d{4}-\d{2}-\d{2}/.exec(e.checked || '') || [e.date])[0];

function list(ctx, kind, { project, all = false, placeholders = false, days } = {}) {
  const want = project ? project.toLowerCase() : null;
  return entries(ctx, kind).filter((e) => (all || e.open) && (!want || (e.project || '').toLowerCase() === want) && (!placeholders || e.kind === 'placeholder') && (days === undefined || ageDays(since(e), nowOf(ctx)) >= days));
}

// Values never hold another field's marker, so a line reads back as it was written.
const clean = (s) => oneLine(s).replace(/ · (?=[a-z]+: )/g, ' - ');

function add(ctx, kind, text, fields = {}) {
  const t = clean(text);
  if (!t) throw fail('empty-title');
  const twin = !KINDS[kind].log && list(ctx, kind).find((e) => e.text.toLowerCase() === t.toLowerCase() && (e.project || '') === (fields.project || ''));
  if (twin) throw fail('entry-open', { date: twin.date, text: twin.text, n: twin.n });
  const file = fileOf(ctx, kind);
  const day = ymd(nowOf(ctx));
  claims.check(ctx.vault, file, ctx.agent, nowOf(ctx));
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, frontmatter.stringify({ type: kind, created: day, updated: day }, `# ${KINDS[kind][ctx.lang] || KINDS[kind].en}\n\n`), { flag: 'wx' });
  }
  const line = lineOf(kind, { open: true, date: day, text: t, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v).map(([k, v]) => [k, clean(v)])) });
  const raw = fs.readFileSync(file, 'utf8');
  const nl = raw.includes('\r\n') ? '\r\n' : '\n';
  const body = raw.replace(/(\r?\n)*$/, '');
  const last = body.slice(body.lastIndexOf('\n') + 1);
  writeWhole(file, frontmatter.setKeys(`${body}${parseLine(kind, last) ? nl : nl + nl}${line}${nl}`, { updated: day }));
  return { file, line, n: entries(ctx, kind).length };
}

// The text of a list with the entries of a project under its new name.
function renameProject(kind, text, from, to) {
  return text.split('\n').map((l) => {
    const e = parseLine(kind, l);
    return e && e.project && e.project.toLowerCase() === from.toLowerCase() ? lineOf(kind, { ...e, project: to }) + (l.endsWith('\r') ? '\r' : '') : l;
  }).join('\n');
}

// Changes the one open entry with this number, or holding this text.
function change(ctx, kind, query, fn) {
  const open = list(ctx, kind);
  const num = /^#?(\d+)$/.exec(String(query).trim());
  const q = oneLine(query).toLowerCase();
  let hits = num ? open.filter((e) => e.n === Number(num[1])) : [];
  if (!num) hits = open.filter((e) => e.text.toLowerCase().includes(q));
  if (!hits.length) throw fail('no-entry', { query, open: open.map((e) => `#${e.n} ${e.text}`) });
  if (hits.length > 1) throw fail('ambiguous', { query, matches: hits.map((e) => `#${e.n} ${e.text}`) });
  const { i, file, n, ...e } = hits[0];
  claims.check(ctx.vault, file, ctx.agent, nowOf(ctx));
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  fn(e);
  lines[i] = lineOf(kind, e) + (lines[i].endsWith('\r') ? '\r' : '');
  writeWhole(file, frontmatter.setKeys(lines.join('\n'), { updated: ymd(nowOf(ctx)) }));
  return { n, file, line: lineOf(kind, e) };
}

const stamp = (ctx, text) => `${ymd(nowOf(ctx))}${text ? `: ${clean(text)}` : ''}`;
const close = (ctx, kind, query, note) => change(ctx, kind, query, (e) => Object.assign(e, { open: false, closed: stamp(ctx, note) }));
const verify = (ctx, query, proof) => change(ctx, 'rules', query, (e) => Object.assign(e, { checked: stamp(ctx, proof) }));

function text(kind, e) {
  const head = `- #${e.n} ${e.date} — ${e.text}${e.project ? ` (${e.project})` : ''}`;
  const note = (v) => v.replace(/^\d{4}-\d{2}-\d{2}:? ?/, '') || v;
  if (kind === 'switches') return `${head}${e.kind ? ` [${e.kind}]` : ''}${e.decides ? ` — decides: ${e.decides}` : ''}${e.closed ? ` → ${note(e.closed)}` : ''}`;
  return `${head}${e.checked ? ` — checked ${e.checked}` : ' — never checked'}${e.closed ? ` → ${note(e.closed)}` : ''}${e.link ? `\n  connection: ${e.link}` : ''}${e.check ? `\n  check: ${e.check}` : ''}`;
}

module.exports = { KINDS, DAYS, pathOf, parseLine, renameProject, add, list, close, verify, text, since };
