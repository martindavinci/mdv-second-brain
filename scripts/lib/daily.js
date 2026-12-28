'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const templates = require('./templates');
const markers = require('./markers');
const git = require('./git');
const lock = require('./lock');
const state = require('./state');
const { ymd, parseYmd } = require('./names');

const dailyDir = (vault) => path.join(vault, '00_Inbox', 'Daily');
const archiveDir = (vault) => path.join(vault, '90_Archive', 'Daily');
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
// The name of a session in the notes and in what the sessions share. The first 8 characters say who it is only when they
// are random, as in Claude Code's ids (UUID version 4). Codex's start with the time (version 7), the same for two sessions
// opened within a minute: those, and ids of any other form, get a piece of a hash too.
const RANDOM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function shortId(sid) {
  const id = state.safeSid(sid);
  if (id.length <= 8 || RANDOM_ID.test(id)) return id.slice(0, 8);
  return `${id.slice(0, 8)}-${crypto.createHash('sha1').update(id).digest('hex').slice(0, 6)}`;
}
const markerOf = (sid) => `session:${shortId(sid)}`;

// The markers a session's section may have: its own, and the first 8 characters alone, as every session's was up to
// 0.16.0, when no other session known here begins with them (it could be either's).
function markersOf(vault, sid) {
  const own = markerOf(sid);
  const start = state.safeSid(sid).slice(0, 8);
  if (own === `session:${start}`) return [own];
  const alike = [...state.lastSeen(vault).keys()].filter((k) => k !== state.safeSid(sid) && k.startsWith(start));
  return alike.length ? [own] : [own, `session:${start}`];
}
const CHECKPOINT = /^- (Status|Stato|Next|Open|Aperto):/i;
// the field of a checkpoint line whatever the vault's language
const FIELDS = { status: 'status', stato: 'status', next: 'next', open: 'open', aperto: 'open' };
const fieldOf = (line) => {
  const m = CHECKPOINT.exec(line);
  return m ? FIELDS[m[1].toLowerCase()] : null;
};

function dailyPath(vault, date) {
  return path.join(dailyDir(vault), `${ymd(date)}.md`);
}

// This session's most recent section before `beforeYmd`: { name, body }, name = the daily's note name. The archive is
// looked at too (a session resumed after its daily was rolled over); of the copies of one day the last is the newest.
// Days before `fromYmd` (the one the session started) are not read.
function previousSection(vault, sid, beforeYmd, fromYmd = '') {
  const names = markersOf(vault, sid);
  const found = [];
  for (const dir of [dailyDir(vault), archiveDir(vault)]) {
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch {}
    for (const f of files) {
      const m = /^(\d{4}-\d{2}-\d{2})(?: \((\d+)\))?\.md$/.exec(f);
      if (m && m[1] < beforeYmd && m[1] >= fromYmd) found.push({ file: path.join(dir, f), day: m[1], n: Number(m[2] || 1) });
    }
  }
  found.sort((x, y) => y.day.localeCompare(x.day) || y.n - x.n);
  for (const f of found) {
    const text = fs.readFileSync(f.file, 'utf8');
    const marker = names.find((m) => markers.hasSection(text, m));
    if (marker) return { name: path.basename(f.file, '.md'), body: markers.getSection(text, marker) };
  }
  return null;
}

// This session's section in the daily of `date` (the day of the write, not the day the session started). A section
// opened on a later day than the session's previous one starts with a back-link to it and carries its Status, Next and
// Open: the state is still true, only the Log starts again.
function ensureSessionSection(vault, lang, sid, date, { startedAt } = {}) {
  const day = new Date(date);
  const file = dailyPath(vault, day);
  const marker = markerOf(sid);
  // read-modify-write under the vault lock: parallel sessions append to the same daily
  return lock.withLock(vault, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : templates.fill(templates.load(lang, 'daily.md'), { date: ymd(day) });
    const there = markersOf(vault, sid).find((m) => markers.hasSection(text, m));
    if (there) return { file, marker: there, continuedFrom: null };
    const start = startedAt && ymd(new Date(startedAt)) === ymd(day) ? new Date(startedAt) : day;
    const previous = previousSection(vault, sid, ymd(day), startedAt ? ymd(new Date(startedAt)) : undefined);
    const [heading, ...rest] = templates.fill(templates.load(lang, 'session.md'), { time: hhmm(start) }).replace(/\n+$/, '').split('\n');
    if (previous) {
      const fields = previous.body.split(/\r?\n/).filter((l) => CHECKPOINT.test(l));
      rest.forEach((l, i) => {
        const key = fieldOf(l);
        const own = key && fields.find((x) => fieldOf(x) === key);
        if (own) rest[i] = own;
      });
      rest.unshift(`- continued from [[${previous.name}]]`);
    }
    if (!text.endsWith('\n')) text += '\n';
    text += `\n${heading}\n${markers.open(marker)}\n${rest.join('\n')}\n${markers.close(marker)}\n`;
    fs.writeFileSync(file, text);
    return { file, marker, continuedFrom: previous ? previous.name : null, created: true };
  });
}

// Updates this session's checkpoint in today's daily (Status / Next / Open overwritten, one log line appended) without
// touching other sessions.
function checkpoint(vault, lang, sid, { status, next, open, log }, now = new Date(), { startedAt } = {}) {
  return lock.withLock(vault, () => {
    const { file, marker } = ensureSessionSection(vault, lang, sid, now, { startedAt });
    const text = fs.readFileSync(file, 'utf8');
    const lines = (markers.getSection(text, marker) || '').split('\n');
    const set = (re, value) => {
      if (value === undefined || value === true) return;
      const i = lines.findIndex((l) => re.test(l));
      const label = i >= 0 ? re.exec(lines[i])[1] : null;
      if (i >= 0) lines[i] = `- ${label}: ${String(value).replace(/\s+/g, ' ').trim()}`;
    };
    set(/^- (Status|Stato):/i, status);
    set(/^- (Next):/i, next);
    set(/^- (Open|Aperto):/i, open);
    if (typeof log === 'string' && log.trim()) {
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      lines.push(`- ${hhmm(now)} ${log.replace(/\s+/g, ' ').trim()}`);
    }
    fs.writeFileSync(file, markers.setSection(text, marker, lines.join('\n')));
    return { file, marker };
  });
}

function sessionsIn(text) {
  const out = [];
  const re = /<!-- brain:session:([^ ]+) -->/g;
  let m;
  while ((m = re.exec(text))) {
    const before = text.slice(0, m.index).split('\n');
    const heading = (before[before.length - 2] || '').replace(/^#+\s*/, '');
    out.push({ id: m[1], heading, body: markers.getSection(text, `session:${m[1]}`) || '' });
  }
  return out;
}

function dailyFiles(vault) {
  try {
    return fs.readdirSync(dailyDir(vault)).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse();
  } catch {
    return [];
  }
}

function lastSessionState(vault, excludeSid, budget = 600) {
  const skip = excludeSid ? markersOf(vault, excludeSid) : [];
  for (const f of dailyFiles(vault)) {
    const sessions = sessionsIn(fs.readFileSync(path.join(dailyDir(vault), f), 'utf8')).reverse();
    const found = sessions.find((s) => !skip.includes(`session:${s.id}`));
    if (!found) continue;
    const lines = found.body.split('\n').filter((l) => CHECKPOINT.test(l));
    const text = [`${f.replace(/\.md$/, '')} ${found.heading}`.trim(), ...lines].join('\n');
    return text.length > budget ? text.slice(0, budget - 1) + '…' : text;
  }
  return null;
}

// This session's own checkpoint, for when its context was cut (a compaction, a resume): Status, Next, Open and the last
// log lines of its latest section. null while nothing was written there yet.
function ownState(vault, lang, sid, now = new Date(), { startedAt, budget = 600 } = {}) {
  const from = startedAt ? ymd(new Date(startedAt)) : undefined;
  const tomorrow = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const sec = previousSection(vault, sid, tomorrow, from);
  if (!sec) return null;
  const blank = templates.load(lang, 'session.md').split(/\r?\n/);
  const lines = sec.body.split(/\r?\n/);
  const fields = lines.filter((l) => CHECKPOINT.test(l) && !blank.includes(l));
  // the first log line only says when the session started
  const log = lines.filter((l) => /^- \d{2}:\d{2} /.test(l)).slice(1).slice(-3);
  if (!fields.length && !log.length) return null;
  const text = [sec.name, ...fields, ...log].join('\n');
  return text.length > budget * 2 ? text.slice(0, budget * 2 - 1) + '…' : text;
}

function rollover(vault, now = new Date(), days = 7) {
  const today = parseYmd(ymd(now)).getTime();
  const moved = [];
  for (const f of dailyFiles(vault)) {
    const d = parseYmd(f);
    if (!d || Math.round((today - d.getTime()) / 86400000) <= days) continue;
    // same date already archived (a session resumed days later): keep both files
    let dest = path.join(archiveDir(vault), f);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(archiveDir(vault), f.replace(/\.md$/, ` (${n}).md`));
    git.moveFile(path.join(dailyDir(vault), f), dest);
    moved.push(dest);
  }
  return moved;
}

module.exports = { dailyPath, ensureSessionSection, previousSection, checkpoint, lastSessionState, ownState, rollover, sessionsIn, shortId, markerOf };
