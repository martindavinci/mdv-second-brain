'use strict';
// What happened in a day, week or month: the items closed in it and each session's state, from the dailies (archived
// ones included) and the task and issue notes.
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const { sessionsIn } = require('./daily');
const { isPrivate, projectName, ymd, parseYmd, unwrapLink } = require('./names');

const STATUS = /^- (Status|Stato):\s*(.*)$/i;
const LOG = /^- (\d{2}:\d{2}) (.*)$/;

function range(period, date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (period === 'week') {
    const from = new Date(d);
    from.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const to = new Date(from);
    to.setDate(from.getDate() + 6);
    return [ymd(from), ymd(to)];
  }
  if (period === 'month') return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
  return [ymd(d), ymd(d)];
}

function mdFiles(dir, keep, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) mdFiles(full, keep, out);
    else if (e.name.endsWith('.md') && !isPrivate(full) && keep(full)) out.push(full);
  }
  return out;
}

const inside = (from, to) => (d) => d >= from && d <= to;

const placesOf = (destinations) => (destinations ? { destinations } : {});
// Under its card, each place its work goes to: closing it says nothing of them.
const placeLines = (i) => (i.destinations || []).map((d) => `  - ${require('./tasks').destinationLine(d)}`);

// The tasks and issues, the archived ones too.
function itemNotes(vault) {
  const inItems = (f) => ['Tasks', 'Issues'].includes(path.basename(path.dirname(f)));
  return [vault, path.join(vault, '90_Archive')].flatMap((root) => ['10_Notes', '20_Projects'].flatMap((top) => mdFiles(path.join(root, top), inItems)));
}

function closedItems(vault, within) {
  const files = itemNotes(vault);
  const out = [];
  for (const f of files) {
    let note;
    try {
      note = frontmatter.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      continue;
    }
    const { data } = note;
    const date = String(data.completed_at || '').slice(0, 10);
    if (!['completed', 'discarded'].includes(data.status) || !parseYmd(date) || !within(date)) continue;
    // the project: frontmatter, else the folder (20_Projects/<p>/Tasks, archived ones under 90_Archive/<p>/Tasks)
    const folder = path.basename(path.dirname(path.dirname(f)));
    const fromFolder = ['10_Notes', '90_Archive', path.basename(vault)].includes(folder) ? null : folder;
    out.push({ name: path.basename(f, '.md'), kind: data.type || (path.basename(path.dirname(f)) === 'Issues' ? 'issue' : 'task'), status: data.status, project: unwrapLink(data.project) || fromFolder, date, ...placesOf(require('./tasks').destinationsOf(note)) });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

function sessionDays(vault, within) {
  const byDate = new Map();
  for (const dir of [path.join(vault, '00_Inbox', 'Daily'), path.join(vault, '90_Archive', 'Daily')]) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {}
    for (const f of names) {
      const m = /^(\d{4}-\d{2}-\d{2})( \(\d+\))?\.md$/.exec(f);
      if (!m || !within(m[1])) continue;
      const sessions = sessionsIn(fs.readFileSync(path.join(dir, f), 'utf8')).map((s) => {
        const lines = s.body.split('\n');
        const st = lines.map((l) => STATUS.exec(l)).find(Boolean);
        const log = lines.map((l) => LOG.exec(l)).filter((x) => x && !/^(started|avviata|iniziata)$/i.test(x[2].trim())).map((x) => `${x[1]} ${x[2]}`);
        return { id: s.id, heading: s.heading, status: st ? st[2].trim() : '', log };
      });
      byDate.set(m[1], [...(byDate.get(m[1]) || []), ...sessions]);
    }
  }
  return [...byDate.entries()].filter(([, s]) => s.length).sort((a, b) => b[0].localeCompare(a[0])).map(([date, sessions]) => ({ date, sessions }));
}

// Work still open: in progress, then blocked (what a reader outside the vault asks next).
function openItems(ctx, project) {
  const items = require('./tasks').listItems(ctx, { project });
  return items
    .filter((i) => i.status === 'in-progress' || (i.blocked && !['completed', 'discarded'].includes(i.status)))
    .sort((a, b) => (a.status === 'in-progress' ? 0 : 1) - (b.status === 'in-progress' ? 0 : 1))
    .map((i) => ({ name: i.name, kind: i.kind, status: i.status, blocked: i.blocked, project: i.project, ...placesOf(i.destinations) }));
}

// The subjects of the commits after a ref (`ref..HEAD`) or since a date, first line only, merges left out.
function commitsSince(dir, { ref, from, max = 50 }) {
  const git = require('./git');
  const args = ['log', '--no-merges', '--format=%s', `--max-count=${max}`, ...(ref ? [`${ref}..HEAD`] : [`--since=${from.toISOString()}`, 'HEAD']), '--'];
  try {
    return git.run(dir, args).split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

// The commit date of a tag or commit of the repo, or null.
function refDate(dir, ref) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/+@-]*$/.test(ref)) return null;
  try {
    const d = new Date(require('./git').run(dir, ['log', '-1', '--format=%cI', ref, '--']).trim());
    return isNaN(d) ? null : d;
  } catch {
    return null;
  }
}

const GENERATED = /^<!-- (Generated by|Generato da) mdv-second-brain/;

// The project a note says it is of, else the one whose hub or folder it is (its split board too), or null.
function projectOf(rel, text) {
  const [top, name, more] = rel.split('/');
  const folder = top === '20_Projects' ? name.replace(/\.md$/, '') : top === '00_Inbox' && more ? name : null;
  return unwrapLink(frontmatter.parse(text).data.project) || folder;
}

// Vault notes changed since `from` (not dailies, archive or generated files), newest first; with a project only its own.
function notesChanged(vault, from, { max = 30, project } = {}) {
  const want = project ? projectName(project).toLowerCase() : null;
  const files = require('./lessons').vaultNotes(vault, true);
  const out = [];
  for (const file of files) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    if (st.mtimeMs < from.getTime()) continue;
    const rel = path.relative(vault, file).replace(/\\/g, '/');
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (GENERATED.test(text) || (want && (projectOf(rel, text) || '').toLowerCase() !== want)) continue;
    } catch {
      continue;
    }
    out.push({ path: rel, mtime: st.mtimeMs });
  }
  return out.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path)).slice(0, max).map((x) => x.path);
}

// With a project: its closed items and open work only; the sessions are left out (dailies are not per project).
// `since`: { from: Date, label, commits }, from that day to `date` (today), with the commits and changed notes.
function build(ctx, { period = 'day', date = new Date(), project, since, audience, bySession = false } = {}) {
  const [from, to] = since ? [ymd(since.from), ymd(date)] : range(period, date);
  const within = inside(from, to);
  const want = project ? String(project).toLowerCase() : null;
  const closed = closedItems(ctx.vault, within).filter((i) => !want || (i.project && i.project.toLowerCase() === want));
  const r = { period: since ? 'since' : period, from, to, project: project || null, closed, open: openItems(ctx, project), days: want ? [] : sessionDays(ctx.vault, within) };
  if (since) Object.assign(r, { since: since.label, commits: since.commits || null, notes: notesChanged(ctx.vault, parseYmd(from), { project }) });
  if (audience) r.audience = audience;
  if (bySession) r.sessions = perSession(ctx, r.days, within);
  return r;
}

// Who did what: each session's states and log, the cards it wrote (known while its state is kept, a month), its reports
// and hand-offs.
function perSession(ctx, days, within) {
  const state = require('./state');
  const papers = require('./papers');
  const { shortId } = require('./daily');
  const all = new Map();
  const of = (id) => {
    if (!all.has(id)) all.set(id, { session: id, days: [], cards: [], reports: [], handoffs: [] });
    return all.get(id);
  };
  for (const d of [...days].reverse()) for (const s of d.sessions) of(s.id).days.push({ date: d.date, ...s });
  for (const key of state.lastSeen(ctx.vault).keys()) {
    const cards = Object.entries(state.sessionCardTimes(ctx.vault, key)).filter(([, at]) => within(ymd(new Date(at)))).map(([f]) => path.basename(f, '.md'));
    if (cards.length) of(shortId(key)).cards.push(...cards);
  }
  for (const [type, k] of [['report', 'reports'], ['handoff', 'handoffs']]) for (const p of papers.list(ctx, type)) if (p.session && within(p.date)) of(p.session)[k].push(p.name);
  return [...all.values()];
}

// Log lines go first when the text is over budget, then whole sessions from the oldest day.
function text(r, maxChars = 6000) {
  const render = (withLog) => {
    const lines = [`recap ${r.from}${r.to !== r.from ? ` → ${r.to}` : ''} (${r.since ? `since ${r.since}` : r.period}${r.project ? `, project ${r.project}` : ''})`];
    if (r.audience) lines.push(`for ${r.audience}: write only what they notice (effects, not how), then what comes next and what is needed from them; no file names, commits or internal terms`);
    if (r.commits && r.commits.length) lines.push(`commits: ${r.commits.length}`, ...r.commits.map((c) => `- ${c}`));
    if (r.notes && r.notes.length) lines.push(`notes changed: ${r.notes.length}`, ...r.notes.map((n) => `- ${n}`));
    if (r.closed.length) lines.push(`closed: ${r.closed.length}`, ...r.closed.flatMap((i) => [`- ${i.kind} ${i.name}${i.project ? ` (${i.project})` : ''} — ${i.status} ${i.date}`, ...placeLines(i)]));
    const open = r.open || [];
    if (open.length) lines.push(`open: ${open.length}`, ...open.flatMap((i) => [`- ${i.kind} ${i.name}${i.project ? ` (${i.project})` : ''} — ${i.status}${i.blocked ? ', blocked' : ''}`, ...placeLines(i)]));
    for (const s of r.sessions || []) {
      lines.push(`session ${s.session}`);
      for (const d of s.days) {
        lines.push(`- ${d.date} ${d.heading}${d.status ? `: ${d.status}` : ''}`);
        if (withLog) lines.push(...d.log.map((l) => `  - ${l}`));
      }
      for (const [k, label] of [['cards', 'cards'], ['reports', 'reports'], ['handoffs', 'hand-offs']]) if (s[k].length) lines.push(`- ${label}: ${s[k].join(', ')}`);
    }
    for (const d of r.sessions ? [] : r.days) {
      lines.push(d.date);
      for (const s of d.sessions) {
        lines.push(`- ${s.heading}${s.status ? `: ${s.status}` : ''}`);
        if (withLog) lines.push(...s.log.map((l) => `  - ${l}`));
      }
    }
    if (!r.closed.length && !open.length && !r.days.length && !(r.sessions || []).length && !(r.commits || []).length && !(r.notes || []).length) lines.push('nothing recorded');
    return lines.join('\n');
  };
  let out = render(true);
  if (out.length > maxChars) out = render(false);
  return out.length > maxChars ? out.slice(0, maxChars - 1) + '…' : out;
}

module.exports = { itemNotes, build, text, range, commitsSince, refDate, notesChanged };
