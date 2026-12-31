'use strict';
// Where the time went: named steps a session starts and ends (build, upload, test run…), kept in .brain/steps.json
// (never in git, 30 days), and the timeline of them with the gaps between and the session's checkpoint lines.
const fs = require('node:fs');
const path = require('node:path');
const lock = require('./lock');
const { ymd } = require('./names');
const { writeWhole } = require('./files');

const KEEP_MS = 30 * 86400000;
const GAP_MS = 5 * 60000;
// a step still running after this long belongs to a session that ended without `step end`: not counted, also once the
// next step of the session starts (`left`: when)
const STALE_MS = 12 * 3600000;
const fileOf = (vault) => path.join(vault, '.brain', 'steps.json');
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const t = (iso) => new Date(iso).getTime();

function read(vault) {
  try {
    const data = JSON.parse(fs.readFileSync(fileOf(vault), 'utf8'));
    return Array.isArray(data) ? data.filter((s) => s && typeof s.name === 'string' && s.start) : [];
  } catch {
    return [];
  }
}

function write(vault, list) {
  fs.mkdirSync(path.dirname(fileOf(vault)), { recursive: true });
  writeWhole(fileOf(vault), JSON.stringify(list, null, 2) + '\n');
}

function closeOpen(list, session, now, { next = false } = {}) {
  const open = list.filter((s) => s.session === session && !s.end && !s.left);
  for (const s of open) s[next && now.getTime() - t(s.start) > STALE_MS ? 'left' : 'end'] = now.toISOString();
  return open[open.length - 1] || null;
}

// Starts a step; the session's step still running ends now. Returns { started, ended }.
function start(vault, { session, name, now = new Date() }) {
  return lock.withLock(vault, () => {
    const list = read(vault).filter((s) => now.getTime() - t(s.start) <= KEEP_MS);
    const ended = closeOpen(list, session, now, { next: true });
    const started = { session, name: String(name).replace(/\s+/g, ' ').trim(), start: now.toISOString(), end: null };
    list.push(started);
    write(vault, list);
    return { started, ended };
  });
}

function end(vault, { session, now = new Date() }) {
  return lock.withLock(vault, () => {
    const list = read(vault);
    const ended = closeOpen(list, session, now);
    if (ended) write(vault, list);
    return ended;
  });
}

function fmt(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return '<1m';
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}m`;
}

// Rows from `from` to now: the steps (oldest first), gaps over 5 minutes between two steps of one session as
// "untracked" (not across sessions), markers placed after the row they fall in, then totals by name.
function timeline(entries, { from, now = new Date(), markers = [], gaps = true }) {
  const steps = entries
    .filter((s) => (s.end || s.left ? t(s.end || s.left) : now.getTime()) > from.getTime())
    .sort((a, b) => t(a.start) - t(b.start))
    .map((s) => ({ name: s.name, session: s.session, start: t(s.start), end: s.end ? t(s.end) : null, ...(s.left ? { left: true } : {}) }));
  const rows = [];
  for (const s of steps) {
    const prev = rows.filter((r) => !r.gap && r.session === s.session).pop();
    if (gaps && prev && prev.end !== null && s.start - prev.end > GAP_MS) rows.push({ gap: true, name: 'untracked', session: s.session, start: prev.end, end: s.start });
    rows.push(s);
  }
  rows.sort((a, b) => a.start - b.start || (a.gap ? -1 : 1));
  for (const r of rows) {
    r.stale = r.end === null && (!!r.left || now.getTime() - r.start > STALE_MS);
    // a step begun before `from` counts from it
    r.ms = r.stale ? null : (r.end === null ? now.getTime() : r.end) - Math.max(r.start, from.getTime());
  }
  const totals = new Map();
  for (const r of rows) if (!r.stale) totals.set(r.name, (totals.get(r.name) || 0) + r.ms);
  const marks = markers.filter((m) => m.at.getTime() >= from.getTime()).sort((a, b) => a.at - b.at);
  return { rows, marks, now, totals: [...totals].sort((a, b) => b[1] - a[1]) };
}

function text(tl, { title, sessions = false } = {}) {
  const lines = [title];
  const marksAfter = (i) => tl.marks.filter((m) => {
    const at = m.at.getTime();
    const next = tl.rows[i + 1];
    return at >= tl.rows[i].start && (!next || at < next.start);
  });
  const before = tl.rows.length ? tl.marks.filter((m) => m.at.getTime() < tl.rows[0].start) : tl.marks;
  for (const m of before) lines.push(`  ${hhmm(m.at)} · ${m.text}`);
  tl.rows.forEach((r, i) => {
    const when = (ms) => {
      const d = new Date(ms);
      return ymd(d) === ymd(tl.now || new Date()) ? hhmm(d) : `${ymd(d).slice(5)} ${hhmm(d)}`;
    };
    const span = `${when(r.start)}–${r.stale ? '?' : r.end === null ? 'now' : when(r.end)}`.padEnd(11);
    lines.push(`${span}  ${r.stale ? '?' : fmt(r.ms)}  ${r.name}${r.stale ? ' (not ended)' : r.end === null ? ' (running)' : ''}${sessions && !r.gap ? ` · ${r.session}` : ''}`);
    for (const m of marksAfter(i)) lines.push(`  ${hhmm(m.at)} · ${m.text}`);
  });
  const total = tl.totals.reduce((a, [, ms]) => a + ms, 0);
  if (total > 0) lines.push(`by time: ${tl.totals.map(([n, ms]) => `${n} ${fmt(ms)} (${Math.round((ms / total) * 100)}%)`).join(', ')}`);
  if (!tl.rows.length && !tl.marks.length) lines.push('no steps: brain step start "<name>" before long work, brain step end after');
  return lines.join('\n');
}

// The session's checkpoint log lines ("- HH:MM text") in the dailies from `from` to now.
function checkpointMarks(vault, session, from, now = new Date()) {
  const { sessionsIn } = require('./daily');
  const out = [];
  for (let d = new Date(from.getFullYear(), from.getMonth(), from.getDate()); d <= now; d.setDate(d.getDate() + 1)) {
    let raw;
    try {
      raw = fs.readFileSync(path.join(vault, '00_Inbox', 'Daily', `${ymd(d)}.md`), 'utf8');
    } catch {
      continue;
    }
    for (const s of sessionsIn(raw.replace(/\r\n/g, '\n')).filter((x) => x.id === session)) {
      for (const line of s.body.split('\n')) {
        const m = /^- (\d{2}):(\d{2}) (.*)$/.exec(line);
        if (!m || /^(started|avviata|iniziata)$/i.test(m[3].trim())) continue;
        out.push({ at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(m[1]), Number(m[2])), text: m[3].trim() });
      }
    }
  }
  return out;
}

// `YYYY-MM-DD` (that day from midnight), `<n>m`, `<n>h`, `<n>d`; default today from midnight.
function parseSince(v, now = new Date()) {
  if (v === undefined) return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = /^(\d+)(m|h|d)$/.exec(s);
  if (m) return new Date(now.getTime() - Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2]]);
  throw Object.assign(new Error('bad-since'), { value: v });
}

module.exports = { read, start, end, timeline, text, fmt, checkpointMarks, parseSince, hhmm };
