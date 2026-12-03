'use strict';
const fs = require('node:fs');
const path = require('node:path');
const templates = require('./templates');
const markers = require('./markers');
const git = require('./git');
const lock = require('./lock');
const { ymd, parseYmd } = require('./names');

const dailyDir = (vault) => path.join(vault, '00_Inbox', 'Daily');
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const sid8 = (sid) => String(sid).slice(0, 8);
const CHECKPOINT = /^- (Status|Stato|Next|Open|Aperto):/i;

function dailyPath(vault, date) {
  return path.join(dailyDir(vault), `${ymd(date)}.md`);
}

// The most recent daily before `beforeYmd` (only 00_Inbox/Daily, never the archive) that holds this session's section.
function previousSessionDay(vault, sid, beforeYmd) {
  const marker = `session:${sid8(sid)}`;
  for (const f of dailyFiles(vault)) {
    const day = f.replace(/\.md$/, '');
    if (day >= beforeYmd) continue;
    if (markers.hasSection(fs.readFileSync(path.join(dailyDir(vault), f), 'utf8'), marker)) return day;
  }
  return null;
}

// This session's section in the daily of `date` (the day of the write, not the day the session started). A section
// opened on a later day than the session's previous one starts with a back-link to it.
function ensureSessionSection(vault, lang, sid, date, { startedAt } = {}) {
  const day = new Date(date);
  const file = dailyPath(vault, day);
  const marker = `session:${sid8(sid)}`;
  // read-modify-write under the vault lock: parallel sessions append to the same daily
  return lock.withLock(vault, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : templates.fill(templates.load(lang, 'daily.md'), { date: ymd(day) });
    if (markers.hasSection(text, marker)) return { file, marker, continuedFrom: null };
    const start = startedAt && ymd(new Date(startedAt)) === ymd(day) ? new Date(startedAt) : day;
    const continuedFrom = previousSessionDay(vault, sid, ymd(day));
    const [heading, ...rest] = templates.fill(templates.load(lang, 'session.md'), { time: hhmm(start) }).replace(/\n+$/, '').split('\n');
    if (continuedFrom) rest.unshift(`- continued from [[${continuedFrom}]]`);
    if (!text.endsWith('\n')) text += '\n';
    text += `\n${heading}\n${markers.open(marker)}\n${rest.join('\n')}\n${markers.close(marker)}\n`;
    fs.writeFileSync(file, text);
    return { file, marker, continuedFrom };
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
  const skip = sid8(excludeSid || '');
  for (const f of dailyFiles(vault)) {
    const sessions = sessionsIn(fs.readFileSync(path.join(dailyDir(vault), f), 'utf8')).reverse();
    const found = sessions.find((s) => s.id !== skip);
    if (!found) continue;
    const lines = found.body.split('\n').filter((l) => CHECKPOINT.test(l));
    const text = [`${f.replace(/\.md$/, '')} ${found.heading}`.trim(), ...lines].join('\n');
    return text.length > budget ? text.slice(0, budget - 1) + '…' : text;
  }
  return null;
}

function rollover(vault, now = new Date(), days = 7) {
  const today = parseYmd(ymd(now)).getTime();
  const moved = [];
  for (const f of dailyFiles(vault)) {
    const d = parseYmd(f);
    if (!d || Math.round((today - d.getTime()) / 86400000) <= days) continue;
    // same date already archived (a session resumed days later): keep both files
    let dest = path.join(vault, '90_Archive', 'Daily', f);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(vault, '90_Archive', 'Daily', f.replace(/\.md$/, ` (${n}).md`));
    git.moveFile(path.join(dailyDir(vault), f), dest);
    moved.push(dest);
  }
  return moved;
}

module.exports = { dailyPath, ensureSessionSection, previousSessionDay, checkpoint, lastSessionState, rollover, sessionsIn, sid8 };
