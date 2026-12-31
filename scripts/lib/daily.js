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
const { writeWhole } = require('./files');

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
  for (const f of everyDaily(vault, (day) => day < beforeYmd && day >= fromYmd)) {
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
    writeWhole(file, text);
    return { file, marker, continuedFrom: previous ? previous.name : null, created: true };
  });
}

// Updates this session's checkpoint in today's daily (Status / Next / Open overwritten, one log line appended) without
// touching other sessions. Read back before it ends: all of it is there, or nothing is.
// → { file, marker, day, section, changed, unchanged, logLines }
function checkpoint(vault, lang, sid, { status, next, open, log }, now = new Date(), { startedAt } = {}) {
  return lock.withLock(vault, () => {
    const { file, marker } = ensureSessionSection(vault, lang, sid, now, { startedAt });
    const text = fs.readFileSync(file, 'utf8');
    const sectionLines = () => (markers.getSection(fs.readFileSync(file, 'utf8'), marker) || '').split('\n');
    const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
    const lines = sectionLines();
    const wanted = {};
    const [changed, unchanged, lost] = [[], [], []];
    for (const [key, value] of Object.entries({ status, next, open })) {
      if (value === undefined || value === true) continue;
      const i = lines.findIndex((l) => fieldOf(l) === key);
      if (i < 0) {
        lost.push(key);
        continue;
      }
      const line = `- ${CHECKPOINT.exec(lines[i])[1]}: ${oneLine(value)}`;
      (lines[i].trimEnd() === line.trimEnd() ? unchanged : changed).push(key);
      wanted[key] = lines[i] = line;
    }
    if (lost.length) throw Object.assign(new Error('checkpoint-lost'), { fields: lost, file });
    const added = [].concat(log === undefined ? [] : log).filter((l) => typeof l === 'string' && l.trim()).map((l) => `- ${hhmm(now)} ${oneLine(l)}`);
    if (added.length) {
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      lines.push(...added);
    }
    writeWhole(file, markers.setSection(text, marker, lines.join('\n')));
    const back = sectionLines();
    for (const [key, line] of Object.entries(wanted)) if (back.find((l) => fieldOf(l) === key) !== line) lost.push(key);
    if (back.join('\n') !== lines.join('\n') && !lost.length) lost.push('log');
    if (lost.length) {
      writeWhole(file, text);
      throw Object.assign(new Error('checkpoint-lost'), { fields: lost, file });
    }
    return { file, marker, day: path.basename(file, '.md'), section: marker, changed, unchanged, logLines: added.length };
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

// The dailies before (or of) a day, the archived ones too, newest first: [{ file, day, n }].
function everyDaily(vault, keep = () => true) {
  const found = [];
  for (const dir of [dailyDir(vault), archiveDir(vault)]) {
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch {}
    for (const f of files) {
      const m = /^(\d{4}-\d{2}-\d{2})(?: \((\d+)\))?\.md$/.exec(f);
      if (m && keep(m[1])) found.push({ file: path.join(dir, f), day: m[1], n: Number(m[2] || 1) });
    }
  }
  return found.sort((x, y) => y.day.localeCompare(x.day) || y.n - x.n);
}

// The latest checkpoint lines `keep` accepts, of one session: { day, session, lines }. Of the sessions of a day, the one
// that wrote such a line last, not the one that began last.
function lastLines(vault, keep, max = 3) {
  for (const { file, day } of everyDaily(vault)) {
    let best = null;
    for (const s of sessionsIn(fs.readFileSync(file, 'utf8'))) {
      const lines = s.body.split(/\r?\n/).filter((l) => l.trim() && keep(l)).map((l) => l.replace(/^- /, ''));
      const at = lines.map((l) => (/^\d{2}:\d{2}(?= )/.exec(l) || [''])[0]).sort().pop();
      if (lines.length && (!best || at >= best.at)) best = { at, session: s.id, lines: lines.slice(-max) };
    }
    if (best) return { day, session: best.session, lines: best.lines };
  }
  return null;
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

// The dailies older than `days`, by file name.
function oldDailies(vault, now, days) {
  const today = parseYmd(ymd(now)).getTime();
  return dailyFiles(vault).filter((f) => parseYmd(f) && Math.round((today - parseYmd(f).getTime()) / 86400000) > days);
}

function rollover(vault, now = new Date(), days = 7) {
  const moved = [];
  for (const f of oldDailies(vault, now, days)) {
    // same date already archived (a session resumed days later): keep both files
    let dest = path.join(archiveDir(vault), f);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(archiveDir(vault), f.replace(/\.md$/, ` (${n}).md`));
    git.moveFile(path.join(dailyDir(vault), f), dest);
    moved.push(dest);
  }
  return moved;
}

module.exports = { dailyPath, ensureSessionSection, previousSection, checkpoint, lastLines, lastSessionState, ownState, archiveDir, oldDailies, rollover, sessionsIn, shortId, markerOf };
