'use strict';
// Claims on notes, for agents writing the same vault in parallel: one agent holds a note for a while, CLI writes from
// any other agent are refused until it releases it or the claim expires. Kept in .brain/ (never in git).
const fs = require('node:fs');
const path = require('node:path');
const lock = require('./lock');
const { writeWhole } = require('./files');

const MAIN = 'main';
const DEFAULT_MINUTES = 120;
const fileOf = (vault) => path.join(vault, '.brain', 'claims.json');
const keyOf = (vault, note) => path.relative(vault, note).replace(/\\/g, '/').normalize('NFC').toLowerCase();
const relOf = (vault, note) => path.relative(vault, note).replace(/\\/g, '/');

function read(vault) {
  try {
    const data = JSON.parse(fs.readFileSync(fileOf(vault), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function write(vault, data) {
  fs.mkdirSync(path.dirname(fileOf(vault)), { recursive: true });
  writeWhole(fileOf(vault), JSON.stringify(data, null, 2) + '\n');
}

const live = (c, now) => c && new Date(c.until).getTime() > now.getTime();
// agent ids compare without case: `Helper` and `helper` are one agent
const other = (c, agent) => String(c.agent).toLowerCase() !== String(agent || MAIN).toLowerCase();

function claimedError(c) {
  const e = new Error('claimed');
  e.by = c.agent;
  e.until = c.until;
  e.file = c.file;
  return e;
}

// Throws `claimed` when another agent holds the note now.
function check(vault, note, agent = MAIN, now = new Date()) {
  const c = read(vault)[keyOf(vault, note)];
  if (live(c, now) && other(c, agent)) throw claimedError(c);
}

function claim(vault, note, agent = MAIN, { minutes = DEFAULT_MINUTES, now = new Date(), session } = {}) {
  return lock.withLock(vault, () => {
    const data = read(vault);
    const key = keyOf(vault, note);
    if (live(data[key], now) && other(data[key], agent)) throw claimedError(data[key]);
    for (const [k, c] of Object.entries(data)) if (!live(c, now)) delete data[k];
    data[key] = { file: relOf(vault, note), agent: agent || MAIN, until: new Date(now.getTime() + minutes * 60000).toISOString(), ...(session ? { session } : {}) };
    write(vault, data);
    return data[key];
  });
}

function release(vault, note, agent = MAIN, now = new Date()) {
  return lock.withLock(vault, () => {
    const data = read(vault);
    const key = keyOf(vault, note);
    const c = data[key];
    if (!c) return false;
    if (live(c, now) && other(c, agent)) throw claimedError(c);
    delete data[key];
    write(vault, data);
    return true;
  });
}

function list(vault, now = new Date()) {
  return Object.values(read(vault)).filter((c) => live(c, now)).sort((a, b) => a.file.localeCompare(b.file));
}

module.exports = { MAIN, DEFAULT_MINUTES, check, claim, release, list };
