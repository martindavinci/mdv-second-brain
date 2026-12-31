'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeWhole } = require('./files');

const PENDING_TTL_MS = 10 * 60000;

const stateDirOf = (vault) => path.join(vault, '.brain', 'state');
const safeSid = (sid) => String(sid).replace(/[^A-Za-z0-9_-]/g, '_');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeWhole(file, JSON.stringify(data, null, 2) + '\n');
}

// --- CLI write stamps (per session, never shared) ---

function markCliWrite(vault, sid, now = new Date()) {
  if (!sid) return;
  fs.mkdirSync(stateDirOf(vault), { recursive: true });
  writeWhole(path.join(stateDirOf(vault), `${safeSid(sid)}.cli`), now.toISOString());
}

function cliLastWrite(vault, sid) {
  if (!sid) return null;
  try {
    const d = new Date(fs.readFileSync(path.join(stateDirOf(vault), `${safeSid(sid)}.cli`), 'utf8').trim());
    return isNaN(d) ? null : d;
  } catch {
    return null;
  }
}

// --- facts of a session (paths, commits live now, rules in force), read back after a compaction ---

const FACTS_MAX = 1500;
const FACTS = ['.facts.json', '.facts.md'];
const factsFile = (vault, sid, ext = FACTS[0]) => path.join(stateDirOf(vault), `${safeSid(sid)}${ext}`);

// { general, topics: [[topic, text]] }; up to 0.18.0 one text, in a file of its own.
function loadFacts(vault, sid) {
  const d = readJson(factsFile(vault, sid));
  if (d && Array.isArray(d.topics)) return { general: String(d.general || ''), topics: new Map(d.topics) };
  try {
    return { general: fs.readFileSync(factsFile(vault, sid, FACTS[1]), 'utf8').trim(), topics: new Map() };
  } catch {
    return { general: '', topics: new Map() };
  }
}

const factsText = ({ general, topics }) => [general, ...[...topics].map(([k, v]) => `\u2022 ${k}: ${v}`)].filter(Boolean).join('\n');
const readFacts = (vault, sid) => factsText(loadFacts(vault, sid)) || null;

// Changes only what is given, in order: "<topic>=<text>" that topic (several lines that all are topics: each), a text
// without one the part of no topic, "none" clears everything ("<topic>=none" that topic). `whole`: a text that takes the
// place of all of them. → the topics kept.
function changeFacts(vault, sid, said, { whole = false } = {}) {
  const TOPIC = /^(\p{L}[\p{L}\p{N}_-]{0,29})=([\s\S]*)$/u;
  return require('./lock').withLock(vault, () => {
    const facts = whole ? { general: said.join('\n').replace(/\r\n/g, '\n').trim().replace(/^none$/i, ''), topics: new Map() } : loadFacts(vault, sid);
    let fresh = true;
    const parts = whole ? [] : said.map((x) => x.replace(/\r\n/g, '\n').trim()).flatMap((x) => {
      const rows = x.split('\n').map((l) => l.replace(/^\s*[-*\u2022]\s+/, '').trim()).filter(Boolean);
      return rows.length && rows.every((l) => TOPIC.test(l)) ? rows : [x];
    });
    for (const x of parts) {
      const m = TOPIC.exec(x);
      if (m) {
        const key = [...facts.topics.keys()].find((k) => k.toLowerCase() === m[1].toLowerCase()) || m[1];
        if (/^(none)?$/i.test(m[2].trim())) facts.topics.delete(key);
        else facts.topics.set(key, m[2].trim());
      } else if (x.toLowerCase() === 'none') {
        facts.general = '';
        facts.topics.clear();
      } else {
        facts.general = fresh ? x : `${facts.general}\n${x}`;
        fresh = false;
      }
    }
    const text = factsText(facts);
    if (text.length > FACTS_MAX) throw Object.assign(new Error('facts-too-long'), { length: text.length, max: FACTS_MAX });
    if (text) writeJson(factsFile(vault, sid), { general: facts.general, topics: [...facts.topics] });
    else fs.rmSync(factsFile(vault, sid), { force: true });
    fs.rmSync(factsFile(vault, sid, FACTS[1]), { force: true });
    return [...facts.topics.keys()];
  });
}

// --- the vault files a session wrote and nobody committed yet, so that `commit` can leave the others' out ---

const LIVE_MS = 24 * 3600000;
const MAX_CARDS = 20;
const filesFile = (vault, sid) => path.join(stateDirOf(vault), `${safeSid(sid)}.files.json`);
const relKey = (vault, f) => path.relative(vault, f).replace(/\\/g, '/').normalize('NFC');
// The same with the name the file has on disk: a tool may be given another case.
function onDisk(vault, f) {
  try {
    const rel = relKey(fs.realpathSync.native(vault), fs.realpathSync.native(f));
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  } catch {}
  return relKey(vault, f);
}
const isCard = (rel) => /(^|\/)(Tasks|Issues)\/[^/]+\.md$/.test(rel) && !rel.startsWith('90_Archive/');

const notedFile = (vault, sid) => path.join(stateDirOf(vault), `${safeSid(sid)}.files.log`);
const isListed = (r) => r && !r.startsWith('..') && !r.startsWith('.brain/') && !r.endsWith('.local.md');

function readNoted(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function addFiles(d, rels, at, upkeep) {
  for (const r of rels) {
    d.files[r] = at;
    if (!upkeep && isCard(r)) d.cards[r] = at;
  }
  return d;
}

function readFiles(vault, sid) {
  const d = readJson(filesFile(vault, sid));
  const all = { files: (d && d.files) || {}, cards: (d && d.cards) || {} };
  for (const { file, at } of readNoted(notedFile(vault, sid))) addFiles(all, [file], at);
  return all;
}

// A file a tool wrote. A hook never waits for the vault: it adds a line to a file of its own, which the next command
// takes in.
function noteFile(vault, sid, file, now = new Date()) {
  const rel = onDisk(vault, file);
  if (!sid || !isListed(rel)) return;
  fs.mkdirSync(stateDirOf(vault), { recursive: true });
  fs.appendFileSync(notedFile(vault, sid), JSON.stringify({ file: rel, at: now.toISOString() }) + '\n');
}

// Under the lock: the lines of the hooks into the list. Moved aside first, so a line written meanwhile is not lost.
function takeNoted(vault, sid) {
  const file = notedFile(vault, sid);
  const aside = `${file}.taken`;
  try {
    if (!fs.existsSync(aside)) fs.renameSync(file, aside);
  } catch {
    return;
  }
  const timeOf = (f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
  // the time of the list says when the session was last at work
  const seen = new Date(Math.max(timeOf(aside), timeOf(filesFile(vault, sid))));
  const d = readJson(filesFile(vault, sid)) || {};
  const all = { files: d.files || {}, cards: d.cards || {} };
  for (const { file: f, at } of readNoted(aside)) addFiles(all, [f], at);
  writeJson(filesFile(vault, sid), all);
  fs.utimesSync(filesFile(vault, sid), seen, seen);
  fs.rmSync(aside, { force: true });
}

const sessionFiles = (vault, sid) => readFiles(vault, sid).files;
// The cards the session wrote, the latest first; a commit does not empty this list.
const sessionCards = (vault, sid) => Object.entries(readFiles(vault, sid).cards).sort((a, b) => b[1].localeCompare(a[1])).map(([rel]) => rel);

// `upkeep`: files the index moved or rebuilt, which say nothing about the cards the session works on.
function recordFiles(vault, sid, files, now = new Date(), { upkeep = false } = {}) {
  const rels = files.map((f) => relKey(vault, f)).filter(isListed);
  if (!sid || !rels.length) return;
  require('./lock').withLock(vault, () => {
    takeNoted(vault, sid);
    const d = addFiles(readFiles(vault, sid), rels, now.toISOString(), upkeep);
    d.cards = Object.fromEntries(Object.entries(d.cards).sort((a, b) => b[1].localeCompare(a[1])).slice(0, MAX_CARDS));
    writeJson(filesFile(vault, sid), d);
  });
}

// Session (as in its file names) → ms of the last thing it wrote in .brain/state.
function lastSeen(vault) {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync(stateDirOf(vault));
  } catch {}
  for (const f of names) {
    try {
      const sid = f.split('.')[0];
      out.set(sid, Math.max(out.get(sid) || 0, fs.statSync(path.join(stateDirOf(vault), f)).mtimeMs));
    } catch {}
  }
  return out;
}
const sessionCardTimes = (vault, sid) => readFiles(vault, sid).cards;

// Every session with files here: { sid, files, live }; live = it wrote its state in the last day.
function fileOwners(vault, now = new Date()) {
  let names = [];
  try {
    names = fs.readdirSync(stateDirOf(vault));
  } catch {}
  const sids = new Set(names.filter((n) => /\.files\.(json|log)$/.test(n)).map((n) => n.replace(/\.files\.(json|log)$/, '')));
  const seen = lastSeen(vault);
  return [...sids].map((sid) => {
    return { sid, files: sessionFiles(vault, sid), live: now.getTime() - (seen.get(sid) || 0) < LIVE_MS };
  });
}

// After a commit: only the files still to commit stay on a session's list. The time of the list is kept: it says when
// the session was last at work.
function keepFiles(vault, pending) {
  for (const { sid, files } of fileOwners(vault)) {
    takeNoted(vault, sid);
    const left = Object.fromEntries(Object.entries(files).filter(([r]) => pending.has(r)));
    if (Object.keys(left).length === Object.keys(files).length) continue;
    const file = filesFile(vault, sid);
    if (!fs.existsSync(file)) continue;
    const { atime, mtime } = fs.statSync(file);
    writeJson(file, { ...readFiles(vault, sid), files: left });
    fs.utimesSync(file, atime, mtime);
  }
}

// --- per-vault session state ---

const stateFile = (vault, sid) => path.join(stateDirOf(vault), `${safeSid(sid)}.json`);

function load(vault, sid) {
  return readJson(stateFile(vault, sid));
}

function save(vault, sid, s) {
  writeJson(stateFile(vault, sid), s);
  return s;
}

function fresh(sid, workspace, now) {
  return { sessionId: sid, workspace, startedAt: now.toISOString(), turnStartedAt: null, dirtyAt: null, flushedAt: null, lastBlockAt: null, dailyFile: null, announced: false, captured: [] };
}

function update(vault, sid, workspace, now, fn) {
  const s = load(vault, sid) || fresh(sid, workspace, now);
  fn(s);
  return save(vault, sid, s);
}

const markDirty = (vault, sid, now, workspace) => update(vault, sid, workspace, now, (s) => (s.dirtyAt = now.toISOString()));
const markFlushed = (vault, sid, now, workspace) => update(vault, sid, workspace, now, (s) => (s.flushedAt = now.toISOString()));

const ms = (v) => (v === null || v === undefined || v === '' ? null : new Date(v).getTime());

function shouldBlock(s, cliLast, now, thresholdMin = 0) {
  if (!s || !ms(s.dirtyAt)) return false;
  const flushes = [ms(s.flushedAt), ms(cliLast)].filter((x) => x !== null);
  const lastFlush = flushes.length ? Math.max(...flushes) : null;
  if (lastFlush !== null && lastFlush >= ms(s.dirtyAt)) return false;
  // one reminder per batch of writes: writes made before the last reminder never block again
  const blocked = ms(s.lastBlockAt);
  if (blocked !== null && blocked >= ms(s.dirtyAt)) return false;
  // soon after a write to the vault the reminder waits; a session that never wrote there has nothing recent
  return lastFlush === null || ms(now) - lastFlush >= thresholdMin * 60000;
}

// Whether another session wrote its state in this vault since `since`.
function othersActive(vault, sid, since) {
  try {
    return fs.readdirSync(stateDirOf(vault)).some((f) => !f.startsWith(`${safeSid(sid)}.`) && fs.statSync(path.join(stateDirOf(vault), f)).mtimeMs >= since.getTime());
  } catch {
    return false;
  }
}

// --- session index: which workspaces a session is bound to (outside every vault) ---

const indexFile = (stateDir, sid) => path.join(stateDir, 'sessions', `${safeSid(sid)}.json`);

function readIndex(stateDir, sid) {
  return readJson(indexFile(stateDir, sid));
}

function writeIndex(stateDir, sid, idx) {
  writeJson(indexFile(stateDir, sid), idx);
  return idx;
}

function bindSession(stateDir, sid, ws, { attached = false, contextSent = false } = {}) {
  const old = readIndex(stateDir, sid) || {};
  const workspaces = [...new Set([ws, ...(old.workspaces || [])])];
  // current = workspace whose instructions the model saw last (transitions are announced against it)
  return writeIndex(stateDir, sid, { origin: ws, current: ws, workspaces, attached, detached: false, inactive: false, contextSent });
}

function detachSession(stateDir, sid) {
  const old = readIndex(stateDir, sid) || { origin: null, workspaces: [] };
  return writeIndex(stateDir, sid, { ...old, detached: true });
}

function addWorkspace(stateDir, sid, ws) {
  const idx = readIndex(stateDir, sid);
  if (!idx || idx.workspaces.includes(ws)) return idx;
  idx.workspaces.push(ws);
  return writeIndex(stateDir, sid, idx);
}

// --- pending activation, for when the skill could not learn the session id ---

const pendingFile = (stateDir, cwd) => {
  const { normalize } = require('./paths');
  return path.join(stateDir, 'pending', crypto.createHash('sha1').update(normalize(cwd)).digest('hex') + '.json');
};

function writePending(stateDir, cwd, ws, now = new Date()) {
  writeJson(pendingFile(stateDir, cwd), { ws, at: now.toISOString() });
}

function consumePending(stateDir, cwd, now = new Date()) {
  const file = pendingFile(stateDir, cwd);
  const p = readJson(file);
  if (!p) return null;
  fs.rmSync(file, { force: true });
  return ms(now) - ms(p.at) <= PENDING_TTL_MS ? p.ws : null;
}

// Which workspace a session writes to, or null when the plugin must stay inert.
function activeWorkspace(cfg, sid, cwd, { atStart = false, now = new Date(), stateDir }) {
  const { vaultPathFor } = require('./config');
  const pick = (name) => (name && cfg.workspaces[name] ? { name, vault: vaultPathFor(cfg, name), index: readIndex(stateDir, sid) } : null);
  const idx = readIndex(stateDir, sid);
  if (idx && idx.detached) return null;
  // an explicit "only this chat" binding holds wherever the chat is
  if (idx && idx.attached) return pick(idx.origin);
  const pendingWs = fs.existsSync(path.join(stateDir, 'pending')) ? consumePending(stateDir, cwd, now) : null;
  if (pendingWs && cfg.workspaces[pendingWs]) {
    bindSession(stateDir, sid, pendingWs, { attached: true, contextSent: false });
    return pick(pendingWs);
  }
  if (atStart) {
    // start / resume / compact: the folder decides again (a session resumed elsewhere goes inert)
    const { resolveWorkspace } = require('./resolve');
    const r = resolveWorkspace(cfg, cwd);
    if (r.status === 'mapped') {
      bindSession(stateDir, sid, r.name, { attached: false, contextSent: true });
      return pick(r.name);
    }
    if (idx && !idx.inactive) writeIndex(stateDir, sid, { ...idx, inactive: true });
    return null;
  }
  return idx && !idx.inactive ? pick(idx.origin) : null;
}

// Whether a session did something here: wrote with the CLI or a tool, kept facts, or changed files of the work. One that
// only opened (or only read) leaves its state file and nothing else.
function worked(vault, sid) {
  const own = (ext) => fs.existsSync(path.join(stateDirOf(vault), `${safeSid(sid)}${ext}`));
  if (['.cli', ...FACTS, '.files.json', '.files.log', '.files.log.taken'].some(own)) return true;
  const s = load(vault, sid);
  return !!s && !!(s.dirtyAt || s.flushedAt);
}

const IDLE_MS = 24 * 3600000;
// The state of sessions that did nothing, a day after their last sign of life. A chat that comes back gets a new one at
// its next prompt; the index outside the vault stays, it is what says which workspace the chat is in.
function pruneIdle(vault, now) {
  let removed = 0;
  for (const [sid, seen] of lastSeen(vault)) {
    if (ms(now) - seen < IDLE_MS || worked(vault, sid)) continue;
    try {
      fs.rmSync(stateFile(vault, sid), { force: true });
      removed++;
    } catch {}
  }
  return removed;
}

// Session files untouched for `days` (finished sessions) are removed: they are plugin state, not notes.
function prune(vault, stateDir, now = new Date(), days = 30) {
  const cutoff = ms(now) - days * 86400000;
  let removed = pruneIdle(vault, now);
  for (const dir of [stateDirOf(vault), path.join(stateDir, 'sessions'), path.join(stateDir, 'pending')]) {
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      const full = path.join(dir, f);
      try {
        if (fs.statSync(full).isFile() && fs.statSync(full).mtimeMs < cutoff) {
          fs.rmSync(full, { force: true });
          removed++;
        }
      } catch {}
    }
  }
  return removed;
}

module.exports = {
  LIVE_MS, safeSid, relKey, lastSeen, sessionCardTimes,
  sessionFiles, sessionCards, recordFiles, noteFile, fileOwners, keepFiles,
  worked, prune, othersActive, readFacts, changeFacts, FACTS_MAX,
  PENDING_TTL_MS, stateDirOf, markCliWrite, cliLastWrite, load, save, fresh, update, markDirty, markFlushed, shouldBlock,
  readIndex, writeIndex, bindSession, detachSession, addWorkspace, writePending, consumePending, activeWorkspace,
};
