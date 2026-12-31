'use strict';
// Claims on shared resources (a build machine, an upload, a test device): one holder at a time, seen by every session
// of the workspace. Kept in .brain/resources.json (never in git). A holder is an agent id or `session:<short id>`.
const fs = require('node:fs');
const path = require('node:path');
const lock = require('./lock');
const { ymd } = require('./names');
const { writeWhole } = require('./files');

// "until done" still ends: a session that crashed does not hold a resource forever
const MAX_MS = 24 * 3600000;
const fileOf = (vault) => path.join(vault, '.brain', 'resources.json');
const keyOf = (name) => String(name).trim().normalize('NFC').toLowerCase();
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

function read(vault) {
  try {
    const data = JSON.parse(fs.readFileSync(fileOf(vault), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function write(vault, data) {
  fs.mkdirSync(path.dirname(fileOf(vault)), { recursive: true });
  writeWhole(fileOf(vault), JSON.stringify(data, null, 2) + '\n');
}

// the cap runs from the last claim by the holder (`refreshed`), the display keeps the first (`since`)
function endOf(c) {
  const cap = new Date(c.refreshed || c.since).getTime() + MAX_MS;
  return c.until ? Math.min(new Date(c.until).getTime(), cap) : cap;
}
const live = (c, now) => !!c && endOf(c) > now.getTime();

function claimedError(c) {
  return Object.assign(new Error('resource-claimed'), { name: c.name, holder: c.holder, since: c.since, until: c.until, note: c.note || null });
}

// `done` (null: until released), `HH:MM` (today, or tomorrow when already past), `<n>m`, `<n>h`.
function parseUntil(v, now = new Date()) {
  const s = String(v === undefined || v === true ? 'done' : v).trim().toLowerCase();
  if (s === 'done') return null;
  let m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m && Number(m[1]) < 24 && Number(m[2]) < 60) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(m[1]), Number(m[2]));
    if (d <= now) d.setDate(d.getDate() + 1);
    return d;
  }
  m = /^(\d+)(m|h)$/.exec(s);
  if (m && Number(m[1]) > 0 && Number(m[1]) * (m[2] === 'h' ? 60 : 1) <= 24 * 60) return new Date(now.getTime() + Number(m[1]) * (m[2] === 'h' ? 3600000 : 60000));
  throw Object.assign(new Error('bad-until'), { value: v });
}

function claim(vault, names, holder, { now = new Date(), until = null, note = null } = {}) {
  return lock.withLock(vault, () => {
    const data = read(vault);
    for (const [k, c] of Object.entries(data)) if (!live(c, now)) delete data[k];
    for (const n of names) {
      const c = data[keyOf(n)];
      if (c && !same(c.holder, holder)) throw claimedError(c);
    }
    const out = names.map((n) => {
      const prev = data[keyOf(n)];
      data[keyOf(n)] = { name: prev ? prev.name : String(n).trim(), holder, since: prev ? prev.since : now.toISOString(), refreshed: now.toISOString(), until: until ? until.toISOString() : null, ...(note || (prev && prev.note) ? { note: note || prev.note } : {}) };
      return data[keyOf(n)];
    });
    write(vault, data);
    return out;
  });
}

// The names released; another holder's claim only with `force` (the user's call).
function release(vault, names, holder, { now = new Date(), force = false } = {}) {
  return lock.withLock(vault, () => {
    const data = read(vault);
    for (const n of names) {
      const c = data[keyOf(n)];
      if (live(c, now) && !same(c.holder, holder) && !force) throw claimedError(c);
    }
    const done = [];
    for (const n of names) {
      const c = data[keyOf(n)];
      if (live(c, now)) done.push(c.name);
      delete data[keyOf(n)];
    }
    write(vault, data);
    return done;
  });
}

function list(vault, now = new Date()) {
  return Object.values(read(vault)).filter((c) => live(c, now)).sort((a, b) => a.name.localeCompare(b.name));
}

const whenOf = (iso, now) => {
  const d = new Date(iso);
  return ymd(d) === ymd(now) ? hhmm(d) : `${ymd(d)} ${hhmm(d)}`;
};

// "vm (session:ab12cd34 since 14:00, until done: deploy)"
function describe(c, now = new Date()) {
  return `${c.name} (${c.holder} since ${whenOf(c.since, now)}, until ${c.until ? whenOf(c.until, now) : 'done'}${c.note ? `: ${c.note}` : ''})`;
}

const mine = (vault, holder, now = new Date()) => list(vault, now).filter((c) => same(c.holder, holder));
const others = (vault, holder, now = new Date()) => list(vault, now).filter((c) => !same(c.holder, holder));

// One line for the session context and the prompt hook, or null.
function othersLine(vault, holder, now = new Date()) {
  const o = others(vault, holder, now);
  return o.length ? `held by others: ${o.map((c) => describe(c, now)).join('; ')} — do not use these; wait, or ask` : null;
}

module.exports = { claim, release, list, mine, others, othersLine, describe, parseUntil, whenOf, MAX_MS };
