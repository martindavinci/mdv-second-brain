'use strict';
// Which session works on which card: `task take` writes it in .brain/taken.json (never in git). A session with no sign of
// life for a day holds nothing any more.
const fs = require('node:fs');
const path = require('node:path');
const state = require('./state');
const { shortId, markerOf } = require('./daily');
const { writeWhole } = require('./files');

const fileOf = (vault) => path.join(vault, '.brain', 'taken.json');
// by name, which is one in the vault and stays when the card's project is renamed
const keyOf = (note) => path.basename(note, '.md').normalize('NFC').toLowerCase();

function read(vault) {
  try {
    const d = JSON.parse(fs.readFileSync(fileOf(vault), 'utf8'));
    return d && typeof d === 'object' ? Object.fromEntries(Object.entries(d).filter(([, c]) => c && typeof c.session === 'string')) : {};
  } catch {
    return {};
  }
}

function write(vault, data) {
  fs.mkdirSync(path.dirname(fileOf(vault)), { recursive: true });
  writeWhole(fileOf(vault), JSON.stringify(data, null, 2) + '\n');
}

// { session, since, seen, live } of a card, or null. `seen`: ms of the last sign of life, 0 when nothing is left of it.
function holder(vault, note, now = new Date()) {
  const all = read(vault);
  const c = Object.hasOwn(all, keyOf(note)) ? all[keyOf(note)] : null;
  if (!c) return null;
  const seen = state.lastSeen(vault).get(state.safeSid(c.session)) || 0;
  return { ...c, seen, live: now.getTime() - seen < state.LIVE_MS };
}

// The other session a card would be taken from, if any; throws `card-taken` when it is a live one, unless forced.
function check(vault, note, sid, { now = new Date(), force = false } = {}) {
  const h = holder(vault, note, now);
  const other = h && h.session !== sid ? h : null;
  if (other && other.live && !force) throw Object.assign(new Error('card-taken'), other);
  return other;
}

function take(vault, note, sid, now = new Date()) {
  const h = holder(vault, note, now);
  const data = read(vault);
  data[keyOf(note)] = { session: sid, since: h && h.session === sid ? h.since : now.toISOString() };
  write(vault, data);
}

// Whether a session may start on a card, before it is touched → { file, note, old }: `old`, who it is taken from.
function look(ctx, name, sid, { now = new Date(), force = false } = {}) {
  const tasks = require('./tasks');
  let file = tasks.findNote(ctx.vault, name);
  if (!file) {
    // a card typed on the board has no note until a sync
    tasks.syncFromBoard(ctx);
    file = tasks.findNote(ctx.vault, name);
  }
  if (!file) throw tasks.notFound(ctx.vault, name);
  const note = tasks.readNote(file);
  const kind = tasks.kindOf(file, note.data);
  if (!tasks.ITEM_KINDS.includes(kind)) throw new Error('not-an-item');
  const { status } = note.data;
  if (status === 'completed' || status === 'discarded') throw Object.assign(new Error('card-closed'), { name: path.basename(file, '.md'), kind, status, at: note.data.completed_at });
  // a card that is not in progress is nobody's, whatever was written before
  return { file, note, old: status === 'in-progress' ? check(ctx.vault, file, sid, { now, force }) : null };
}

// A session starts on a card: in progress, and its own.
function start(ctx, name, sid, { now = new Date(), force = false } = {}) {
  const { file, note, old } = look(ctx, name, sid, { now, force });
  const going = note.data.status === 'in-progress';
  const r = going ? { name: path.basename(file, '.md'), file } : require('./tasks').moveItem(ctx, name, 'in-progress');
  if (!going) drop(ctx.vault, r.file, now);
  take(ctx.vault, r.file, sid, now);
  state.markCliWrite(ctx.vault, sid, now);
  return { name: r.name, file: r.file, old };
}

// The last sign of life (ms) of a session known by its short name, 0 when nothing is left of it.
const seenByName = (vault, short) => Math.max(0, ...[...state.lastSeen(vault)].filter(([key]) => shortId(key) === short).map(([, at]) => at));

// The card left the work in progress: nobody holds it. Returns who did.
function drop(vault, note, now = new Date()) {
  const h = holder(vault, note, now);
  if (!h) return null;
  const data = read(vault);
  delete data[keyOf(note)];
  write(vault, data);
  return h;
}

// Every session seen in the last day (all of them with `all`), the latest first, with the cards it took or wrote that
// are still in progress or to do.
function sessions(ctx, { now = new Date(), all = false } = {}) {
  const open = new Map(require('./tasks').listItems(ctx).filter((i) => !['completed', 'discarded'].includes(i.status)).map((i) => [keyOf(i.file), i]));
  // only a card in progress is somebody's
  const taken = Object.entries(read(ctx.vault)).filter(([k]) => open.has(k) && open.get(k).status === 'in-progress');
  const out = [];
  const holders = new Set(require('./resources').list(ctx.vault, now).map((c) => c.holder));
  for (const [key, seen] of state.lastSeen(ctx.vault)) {
    if (!all && now.getTime() - seen >= state.LIVE_MS) continue;
    const own = taken.filter(([, c]) => state.safeSid(c.session) === key);
    const cards = own.map(([k, c]) => ({ name: open.get(k).name, project: open.get(k).project, taken: c.since }));
    for (const [file, at] of Object.entries(state.sessionCardTimes(ctx.vault, key))) {
      const k = keyOf(file);
      if (open.has(k) && !own.some(([o]) => o === k)) cards.push({ name: open.get(k).name, project: open.get(k).project, written: at });
    }
    out.push({ session: shortId(key), key, seen: new Date(seen).toISOString(), worked: cards.length > 0 || holders.has(markerOf(key)) || state.worked(ctx.vault, key), cards });
  }
  return out.sort((a, b) => b.seen.localeCompare(a.seen));
}

// Card (its key) → session (8 characters) for the cards live sessions other than `sid` hold.
function byOthers(vault, sid, now = new Date()) {
  const seen = state.lastSeen(vault);
  return new Map(Object.entries(read(vault)).filter(([, c]) => c.session !== sid && now.getTime() - (seen.get(state.safeSid(c.session)) || 0) < state.LIVE_MS).map(([k, c]) => [k, shortId(c.session)]));
}

module.exports = { fileOf, look, start, seenByName, check, take, drop, holder, sessions, byOthers, keyOf };
