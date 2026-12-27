'use strict';
// Which session works on which card: `task take` writes it in .brain/taken.json (never in git). A session with no sign of
// life for a day holds nothing any more.
const fs = require('node:fs');
const path = require('node:path');
const state = require('./state');
const { sid8 } = require('./daily');

const fileOf = (vault) => path.join(vault, '.brain', 'taken.json');
const keyOf = (vault, note) => path.relative(vault, note).replace(/\\/g, '/').normalize('NFC');

function read(vault) {
  try {
    const d = JSON.parse(fs.readFileSync(fileOf(vault), 'utf8'));
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

function write(vault, data) {
  fs.mkdirSync(path.dirname(fileOf(vault)), { recursive: true });
  fs.writeFileSync(fileOf(vault), JSON.stringify(data, null, 2) + '\n');
}

// { session, since, seen, live } of a card, or null. `seen`: ms of the last sign of life, 0 when nothing is left of it.
function holder(vault, note, now = new Date()) {
  const c = read(vault)[keyOf(vault, note)];
  if (!c) return null;
  const seen = state.lastSeen(vault).get(state.safeSid(c.session)) || 0;
  return { ...c, seen, live: now.getTime() - seen < state.LIVE_MS };
}

// Throws `card-taken` when another live session has it, unless forced. Returns the holder it replaces, if any.
function take(vault, note, sid, { now = new Date(), force = false } = {}) {
  const h = holder(vault, note, now);
  const other = h && h.session !== sid ? h : null;
  if (other && other.live && !force) throw Object.assign(new Error('card-taken'), other);
  const data = read(vault);
  data[keyOf(vault, note)] = { session: sid, since: h && !other ? h.since : now.toISOString() };
  write(vault, data);
  return other;
}

// The card left the work in progress: nobody holds it. Returns who did.
function drop(vault, note, now = new Date()) {
  const h = holder(vault, note, now);
  if (!h) return null;
  const data = read(vault);
  delete data[keyOf(vault, note)];
  write(vault, data);
  return h;
}

// Every session seen in the last day (all of them with `all`), the latest first, with the cards it took or wrote that
// are still in progress or to do.
function sessions(ctx, { now = new Date(), all = false } = {}) {
  const open = new Map(require('./tasks').listItems(ctx).filter((i) => !['completed', 'discarded'].includes(i.status)).map((i) => [keyOf(ctx.vault, i.file), i]));
  const taken = Object.entries(read(ctx.vault)).filter(([k]) => open.has(k));
  const out = [];
  for (const [key, seen] of state.lastSeen(ctx.vault)) {
    if (!all && now.getTime() - seen >= state.LIVE_MS) continue;
    const own = taken.filter(([, c]) => state.safeSid(c.session) === key);
    const cards = own.map(([k, c]) => ({ name: open.get(k).name, project: open.get(k).project, taken: c.since }));
    for (const [k, at] of Object.entries(state.sessionCardTimes(ctx.vault, key))) {
      if (open.has(k) && !own.some(([o]) => o === k)) cards.push({ name: open.get(k).name, project: open.get(k).project, written: at });
    }
    out.push({ session: sid8(key), key, seen: new Date(seen).toISOString(), cards });
  }
  return out.sort((a, b) => b.seen.localeCompare(a.seen));
}

// Card file → session (8 characters) for the cards live sessions other than `sid` hold.
function byOthers(vault, sid, now = new Date()) {
  const seen = state.lastSeen(vault);
  return new Map(Object.entries(read(vault)).filter(([, c]) => c.session !== sid && now.getTime() - (seen.get(state.safeSid(c.session)) || 0) < state.LIVE_MS).map(([k, c]) => [k, sid8(c.session)]));
}

module.exports = { take, drop, holder, sessions, byOthers, keyOf };
