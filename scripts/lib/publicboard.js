'use strict';
// The board for people without the vault: which cards may leave it, what of them shows, what to fix first, and what
// was published last. This module only writes files: publishing the page is the agent's job (its artifact tool).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const board = require('./board');
const { isPrivate, projectName, unwrapLink, ymd } = require('./names');
const { writeWhole } = require('./files');

const DEFAULTS = { title: null, lang: null, accent: '#0b5d63', doneMax: 12, staleDays: 14, skipColumns: ['Discarded', 'Archive'], skipTags: ['internal'], lintWords: [] };
// tags for who works in the vault: the card shows, they do not
const HIDDEN_TAGS = ['area', 'status'];
// out whatever the lists say
const ALWAYS_TAG = 'internal';
const ALWAYS_COLUMN = 'Archive';
const lower = (s) => String(s).normalize('NFC').toLowerCase();
const isList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const CHECKS = {
  title: [(v) => typeof v === 'string' && v.trim(), 'a text'],
  lang: [(v) => typeof v === 'string' && /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(v), 'a language code'],
  accent: [(v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v), 'a colour like #0b5d63'],
  doneMax: [(v) => Number.isInteger(v) && v > 0, 'a whole number, 1 or more'],
  staleDays: [(v) => Number.isInteger(v) && v > 0, 'a whole number of days, 1 or more'],
  skipColumns: [isList, 'a list of column names'],
  skipTags: [isList, 'a list of tags'],
  lintWords: [isList, 'a list of words'],
};

// `workspaces.<name>.publicBoard`, checked where it is used; `on` when the block is there and not `off` (cards get the
// public format). What must not go out holds in both cases.
function settings(cfg, ws) {
  const own = ((cfg.workspaces || {})[ws] || {}).publicBoard;
  if (own === undefined) return { ...DEFAULTS, on: false };
  const bad = (detail) => Object.assign(new Error('invalid-public-board'), { ws, detail });
  if (own === null || typeof own !== 'object' || Array.isArray(own)) throw bad('publicBoard must be an object');
  for (const [k, v] of Object.entries(own)) {
    if (k === 'off' && typeof v === 'boolean') continue;
    if (!CHECKS[k]) throw bad(`unknown key ${k} (use ${Object.keys(CHECKS).join(', ')})`);
    if (!CHECKS[k][0](v)) throw bad(`${k} must be ${CHECKS[k][1]}`);
  }
  const { off, ...rest } = own;
  const s = { ...DEFAULTS, ...rest, on: !off };
  const plus = (list, must) => (list.some((x) => lower(x) === lower(must)) ? list : [...list, must]);
  return { ...s, skipTags: plus(s.skipTags, ALWAYS_TAG), skipColumns: plus(s.skipColumns, ALWAYS_COLUMN) };
}

const TAGS = new RegExp(`(?<![\\p{L}\\p{N}_/#&-])${board.TAG}`, 'gu');
const tagsOf = (text) => [...text.matchAll(TAGS)].map((m) => m[0].slice(1).replace(/\/+$/, ''));
// "internal" covers "internal/ops" too
const covers = (list, tag) => list.some((t) => lower(tag) === lower(t) || lower(tag).startsWith(`${lower(t)}/`));

const baseName = (link) => link.split('#')[0].split('/').pop().trim();
const shownLink = (inner) => {
  const bar = inner.indexOf('|');
  return bar >= 0 ? inner.slice(bar + 1).trim() : baseName(inner);
};

// A card's text as others read it: { title, text, date, tags, link, alias, bare }; bare = a link shows its note's name.
function parseCard(raw) {
  const link = board.linkOf(raw);
  const date = board.DATE.exec(raw);
  let s = raw.replace(/%%.*?(%%|$)/g, '').replace(/<!--.*?(-->|$)/g, '').replace(/<br\s*\/?>/gi, ' ').replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, '').replace(/@\[\[[^\]]*\]\]|@@?\{[^}]*\}/g, '');
  const tags = [...new Set(tagsOf(s.replace(/\[\[[^\]]*\]\]/g, '')))];
  const links = [];
  const bare = /\[\[[^\]|]+\]\]/.test(s);
  // links are put aside first: an alias may hold a dash, a "#" or markdown of its own
  s = s.replace(/\[\[([^\]]+)\]\]/g, (_, inner) => `\u0000${links.push(shownLink(inner)) - 1}\u0000`);
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(TAGS, '').replace(/\(\s*\)/g, '');
  s = s.replace(/(\*\*|__|==|~~)(.+?)\1/g, '$2').replace(/`([^`]*)`/g, '$1').replace(/^#+\s+/, '').replace(/\s+/g, ' ').trim();
  const restore = (x) => x.replace(/\u0000(\d+)\u0000/g, (_, i) => links[Number(i)]).trim();
  const first = /^\u0000\d+\u0000/.exec(s);
  const cut = first ? first[0].length : s.indexOf(' — ');
  const title = restore(cut < 0 ? s : s.slice(0, cut));
  const text = cut < 0 ? '' : restore(s.slice(cut)).replace(/^[—–:-]+\s*/, '');
  const m = board.LINK.exec(raw);
  const bar = m ? m[0].indexOf('|') : -1;
  return { title, text, date: date ? date[1] || date[2] : null, tags, link: link || null, alias: bar >= 0 ? m[0].slice(bar + 1, -2).trim() : null, bare };
}

const COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/]+\))$/i;

// The colours the board gives its tags in Obsidian (`tag-colors` of its settings), by tag, lower case.
function tagColors(B) {
  const out = {};
  const m = /```\s*\n([\s\S]*?)\n```/.exec(B.tail || '');
  let list = [];
  try {
    list = JSON.parse(m[1])['tag-colors'];
  } catch {}
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || typeof c.tagKey !== 'string') continue;
    const own = {};
    if (COLOR.test(c.color || '')) own.color = c.color;
    if (COLOR.test(c.backgroundColor || '')) own.background = c.backgroundColor;
    if (Object.keys(own).length) out[lower(c.tagKey.replace(/^#/, ''))] = own;
  }
  return out;
}

const strings = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).map((t) => String(t).replace(/^#/, '')).filter(Boolean);

// The notes the cards point to, read once however many boards are looked at.
function noteReader(ctx) {
  const tasks = require('./tasks');
  const idx = tasks.scanNotes(ctx.vault);
  const seen = new Map();
  return (link) => {
    const file = link && tasks.resolveLink(idx, link);
    if (!file) return null;
    // a private note is not opened: its folder says whose it is
    if (isPrivate(file)) return { data: {}, tags: [], project: tasks.projectOfNote(file, {}) };
    if (!seen.has(file)) {
      const { data, body } = tasks.readNote(file);
      seen.set(file, { data, tags: [...strings(data.tags), ...strings(data.tag), ...tagsOf(body || '')], project: tasks.projectOfNote(file, data) });
    }
    return seen.get(file);
  };
}

// The lanes and cards that may be published: of one project (its own board, and its cards on the main one) or of the
// whole workspace (every board, lanes with the same name together). `hidden` counts the cards left out.
function collect(ctx, { project = null, settings: s = DEFAULTS, read = noteReader(ctx), onHidden = () => {} } = {}) {
  const want = project ? lower(projectName(project)) : null;
  const lanes = new Map();
  let hidden = 0;
  let colors = {};
  for (const pb of require('./tasks').openBoards(ctx)) {
    const own = !!want && !!pb.project && lower(pb.project) === want;
    if (want && pb.project && !own) continue;
    const split = !!want && !pb.project && require('./boards').isSplit(ctx, project);
    colors = { ...colors, ...tagColors(pb.B) };
    for (const lane of pb.B.lanes) {
      const name = board.laneName(lane.title);
      const status = board.laneStatus(name);
      const skipLane = s.skipColumns.some((c) => lower(c) === lower(name));
      const cards = [];
      for (const [i, c] of board.cards(lane).entries()) {
        const note = read(c.link);
        const data = note ? note.data : {};
        if (want && !own && !(note && lower(note.project || '') === want)) continue;
        // a tag on a sub-line, or on the note, speaks for the card too
        const all = [...tagsOf(lane.lines.slice(c.index, board.cardSpan(lane, c.index)).join('\n')), ...(note ? note.tags : [])];
        if (skipLane || (c.link && isPrivate(c.link)) || unwrapLink(data.distils) || all.some((t) => covers(s.skipTags, t))) {
          hidden++;
          onHidden(c);
          continue;
        }
        const card = { ...parseCard(c.text), checked: c.checked, at: i + 1 };
        card.tags = card.tags.filter((t) => !covers(HIDDEN_TAGS, t));
        if (data.blocked === true && !card.tags.some((t) => lower(t) === 'blocked')) card.tags.push('blocked');
        cards.push(card);
      }
      if (skipLane || (split && !cards.length)) continue;
      const done = status === 'completed' || lane.lines.some((l) => l.trim() === '**Complete**');
      const key = lower(name);
      if (!lanes.has(key)) lanes.set(key, { name, done, progress: status === 'in-progress', cards: [] });
      lanes.get(key).cards.push(...cards);
    }
  }
  const out = [...lanes.values()];
  for (const l of out) if (l.done) l.cards.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { lanes: out, hidden, colors };
}

const URL = /\bhttps?:\/\/\S+/gi;
const PATHS = [/\b[A-Za-z]:\\\S*/, /\\\\\w\S*/, /(?<![\w./~-])~\/\S+/, /(?<![\w./~-])\/[\w.-]+\/[\w./-]+/, /(?<![\w./~-])[\w.-]+(?:\/[\w.-]+)+\.[A-Za-z]\w{0,4}\b/];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Keys and passwords, and the ones inside an address.
const looksSecret = (card) => {
  const text = `${card.title}\n${card.text}\n${card.title} ${card.text}\n${card.tags.join(' ')}`;
  return require('./secrets').scan(text).length > 0 || /\/\/[^\s/:@]+:[^\s/@]+@/.test(text);
};

// What in a card should not be read outside, or breaks the public format: [{ rule, detail }].
function lintCard(card, { done = false, words = [], keepOut = [] } = {}) {
  const out = [];
  const add = (rule, detail) => out.push({ rule, detail });
  const text = [card.title, card.text, ...card.tags].join(' ');
  // named, never quoted; the other rules would quote it
  if (looksSecret(card)) return [{ rule: 'secret', detail: 'looks like it holds a password or a key' }];
  if (!card.title) add('no-title', 'nothing left to show');
  const hash = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i.exec(text);
  if (hash) add('hash', hash[0]);
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text);
  if (email) add('email', email[0]);
  const local = text.replace(URL, '');
  const p = PATHS.map((re) => re.exec(local)).find(Boolean);
  if (p) add('path', p[0]);
  for (const w of words) if (new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(w)}(?![\\p{L}\\p{N}_])`, 'iu').test(text)) add('word', w);
  for (const w of require('./keepout').inLine(text, keepOut)) add('keep-out', w);
  if (/^(task|card|item|todo)\s*\d*$/i.test(card.title) || /^(untitled|new card)$/i.test(card.title) || /\{\{.*?\}\}/.test(text)) add('placeholder', card.title);
  if (card.bare) add('no-alias', 'the note\'s name shows: [[note|title for others]]');
  if (!card.date) add('no-date', '@{YYYY-MM-DD}');
  if (card.checked !== done) add('state', card.checked ? 'checked outside the done column' : 'not checked in the done column');
  return out;
}

function lint(lanes, s) {
  const out = [];
  for (const l of lanes) {
    for (const c of l.cards) {
      const problems = lintCard(c, { done: l.done, words: s.lintWords, keepOut: s.keepOut });
      if (problems.length) out.push({ card: problems[0].rule === 'secret' ? placeOf(l, c) : c.title || c.link || '(empty)', column: l.name, problems });
    }
  }
  return out;
}

// a card named without its text, which may be the secret
const placeOf = (lane, c) => c.link || `${lane.name}, card ${c.at}`;
const toFix = (n) => `${n} card${n === 1 ? '' : 's'} to fix`;

// --- what was made and published, per project (or "*", the whole workspace), in .brain/ ---

const storeFile = (vault) => path.join(vault, '.brain', 'public-board.json');
const scopeKey = (project) => (project ? lower(projectName(project)) : '*');

function readStore(vault) {
  try {
    const s = JSON.parse(fs.readFileSync(storeFile(vault), 'utf8'));
    return s && typeof s.scopes === 'object' && s.scopes ? s : { scopes: {} };
  } catch {
    return { scopes: {} };
  }
}

function updateScope(vault, project, fn) {
  const s = readStore(vault);
  const key = scopeKey(project);
  const scope = s.scopes[key] || { project: project ? projectName(project) : null };
  fn(scope);
  s.scopes[key] = scope;
  fs.mkdirSync(path.dirname(storeFile(vault)), { recursive: true });
  writeWhole(storeFile(vault), JSON.stringify(s, null, 2) + '\n');
  return scope;
}

const scopeOf = (vault, project) => readStore(vault).scopes[scopeKey(project)] || {};
const sha = (v) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);
const cardSig = (lane, c) => sha([lane.name, c.title, c.text, c.date, c.tags]);
// what others see of the board, whatever the page's look
const fingerprint = (lanes) => ({ hash: sha(lanes.map((l) => [l.name, l.cards.map((c) => cardSig(l, c))])), cards: lanes.flatMap((l) => l.cards.map((c) => cardSig(l, c))) });

// The cards that point to a note, by a name of ours for it: what tells a card that moved or changed from a new one. Kept
// only in .brain/. A note with two cards on the page has none: which is which cannot be said.
function refsOf(lanes) {
  const out = new Map();
  for (const l of lanes) {
    for (const c of l.cards) {
      const ref = refOf(c);
      if (ref) out.set(ref, out.has(ref) ? null : { sig: cardSig(l, c), lane: l.name, text: sha([c.title, c.text, c.tags]) });
    }
  }
  return Object.fromEntries([...out].filter(([, r]) => r));
}
const refOfName = (name) => sha(lower(name));
const refOf = (c) => (c.link ? refOfName(c.link.split('/').pop()) : null);

// The board as it is now against the page published at `target`. Reads only; a card that is not shown any more is a
// number, never a name.
function diff(ctx, { project = null, settings: s, target }) {
  const { lanes } = collect(ctx, { project, settings: s });
  const all = scopeOf(ctx.vault, project).published || {};
  const where = target || Object.keys(all)[0] || 'artifact';
  if (!target && Object.keys(all).length > 1) throw Object.assign(new Error('which-target'), { targets: Object.keys(all) });
  const old = all[where] || null;
  const left = new Map();
  for (const sig of old ? old.cards : []) left.set(sig, (left.get(sig) || 0) + 1);
  const use = (sig) => left.get(sig) > 0 && left.set(sig, left.get(sig) - 1);
  const name = (l, c) => (looksSecret(c) ? placeOf(l, c) : c.title || c.link || '(empty)');
  const fresh = lanes.flatMap((l) => l.cards.map((c) => ({ l, c }))).filter(({ l, c }) => !use(cardSig(l, c)));
  const now = refsOf(lanes);
  const out = { target: where, published: old ? { at: old.at, slug: old.slug, version: old.version } : null, certain: !old || !!old.refs, added: [], moved: [], changed: [] };
  for (const { l, c } of fresh) {
    const ref = refOf(c);
    const was = ref && now[ref] && old && (old.refs || {})[ref];
    if (!was || !use(was.sig)) out.added.push({ card: name(l, c), column: l.name });
    else if (was.lane !== l.name) out.moved.push({ card: name(l, c), from: was.lane, to: l.name, ...(was.text !== now[ref].text ? { changed: true } : {}) });
    else out.changed.push({ card: name(l, c), column: l.name });
  }
  out.removed = [...left.values()].reduce((a, b) => a + b, 0);
  const was = old && old.columns;
  out.columns = { added: was ? lanes.map((l) => l.name).filter((n) => !was.includes(n)) : [], removed: was ? was.filter((n) => !lanes.some((l) => l.name === n)).length : 0 };
  out.same = !!old && old.hash === fingerprint(lanes).hash;
  return { ...out, lint: lint(lanes, s) };
}

// For the check of what may be seen: the cards shown, how many are hidden, how many look like a secret, how many of the
// hidden ones a published page still shows, and the pages that cannot tell.
// `wentPrivate`: the names private notes had before, which a page may have been published with.
function visibility(ctx, s, wentPrivate = []) {
  const read = noteReader(ctx);
  const past = wentPrivate.map(refOfName);
  const { lanes, hidden } = collect(ctx, { settings: s, read });
  const shown = lanes.flatMap((l) => l.cards);
  let stillPublished = 0;
  let unknown = 0;
  for (const x of Object.values(readStore(ctx.vault).scopes)) {
    const pages = Object.values(x.published || {});
    if (!pages.length) continue;
    const gone = new Set(past);
    collect(ctx, { project: x.project, settings: s, read, onHidden: (c) => c.link && gone.add(refOf(c)) });
    for (const p of pages) {
      if (!p.refs) unknown++;
      else stillPublished += Object.keys(p.refs).filter((r) => gone.has(r)).length;
    }
  }
  return { shown, hidden, secrets: shown.filter(looksSecret).length, stillPublished, unknown };
}

const anyPublished = (vault) => Object.values(readStore(vault).scopes).some((x) => places(x).length);

// Writes the page and remembers what it holds; `published` becomes true only through markPublished.
function writePage(ctx, { project = null, settings: s, title, file, now = new Date() }) {
  const { lanes, hidden, colors } = collect(ctx, { project, settings: s });
  const leaks = lanes.flatMap((l) => l.cards.filter(looksSecret).map((c) => placeOf(l, c)));
  if (leaks.length) throw Object.assign(new Error('public-secret'), { cards: leaks });
  const scope = scopeOf(ctx.vault, project);
  const shown = title || scope.title || s.title || (project ? projectName(project) : 'Board');
  // new = changed since the latest publication, wherever it was
  const last = Object.values(scope.published || {}).sort((a, b) => b.at.localeCompare(a.at))[0];
  const before = last ? new Set(last.cards) : null;
  const onPage = new Set(lanes.flatMap((l) => l.cards.flatMap((c) => c.tags.map(lower))));
  const html = require('./publicpage').render({
    title: shown,
    lang: s.lang || ctx.lang || 'en',
    accent: s.accent,
    updated: ymd(now),
    doneMax: s.doneMax,
    staleDays: s.staleDays,
    colors: Object.fromEntries(Object.entries(colors).filter(([t]) => onPage.has(t))),
    lanes: lanes.map((l) => ({
      name: l.name,
      ...(l.done ? { done: 1 } : {}),
      ...(l.progress ? { progress: 1 } : {}),
      cards: l.cards.map((c) => ({ t: c.title || '…', ...(c.text ? { s: c.text } : {}), ...(c.date ? { d: c.date } : {}), ...(c.tags.length ? { g: c.tags } : {}), ...(before && !before.has(cardSig(l, c)) ? { n: 1 } : {}) })),
    })),
  });
  const name = `public-board${project ? `-${projectName(project)}` : ''}.html`;
  const out = !file ? path.join(ctx.vault, '.brain', name) : fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, name) : file;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  writeWhole(out, html);
  updateScope(ctx.vault, project, (x) => {
    if (title) x.title = title;
    x.made = { ...fingerprint(lanes), refs: refsOf(lanes), columns: lanes.map((l) => l.name), at: now.toISOString() };
  });
  return { project: project ? projectName(project) : null, file: out, title: shown, published: places(scope), counts: Object.fromEntries(lanes.map((l) => [l.name, l.cards.length])), hidden, lint: lint(lanes, s) };
}

// Where the page of a scope lives: [{ target, slug, version, url }].
const places = (scope) => Object.entries(scope.published || {}).map(([target, p]) => ({ target, slug: p.slug, version: p.version, url: p.url }));

// The address already kept for the same page.
const known = (scope, target, slug) => {
  const p = (scope.published || {})[target];
  return p && p.slug === slug ? p.url : null;
};

// The last page made is now live at this address. One address belongs to one scope: the page of a project never takes
// the place of the page of another, or of every project.
function markPublished(vault, project, { target = 'artifact', slug, version = null, url = null, now = new Date() }) {
  if (!scopeOf(vault, project).made) throw new Error('no-public-page');
  for (const [key, x] of Object.entries(readStore(vault).scopes)) {
    const p = (x.published || {})[target];
    if (key !== scopeKey(project) && p && p.slug === slug) throw Object.assign(new Error('public-page-taken'), { slug, project: x.project });
  }
  updateScope(vault, project, (x) => {
    x.published = { ...(x.published || {}), [target]: { slug, version, url: url || known(x, target, slug), at: now.toISOString(), hash: x.made.hash, cards: x.made.cards, ...(x.made.refs ? { refs: x.made.refs, columns: x.made.columns } : {}) } };
  });
  const p = scopeOf(vault, project).published[target];
  return { target, slug, version, url: p.url, at: p.at };
}

// The page is gone from one place, or from all of them: the places forgotten.
function forget(vault, project, target) {
  const gone = places(scopeOf(vault, project)).map((p) => p.target).filter((t) => !target || t === target);
  if (gone.length) updateScope(vault, project, (x) => gone.forEach((t) => delete x.published[t]));
  return gone;
}

// A renamed project keeps its page.
function renameScope(vault, from, to) {
  const s = readStore(vault);
  const x = s.scopes[scopeKey(from)];
  if (!x) return;
  delete s.scopes[scopeKey(from)];
  s.scopes[scopeKey(to)] = { ...x, project: projectName(to) };
  writeWhole(storeFile(vault), JSON.stringify(s, null, 2) + '\n');
}

// The flag that names a scope in a command to copy.
const scopeFlag = (project) => (project ? `--project "${project}"` : '--all');

// One line per published board whose visible content changed since; null when none did, or when the public board is off.
// Never throws.
function reminder(cfg, ws, ctx) {
  try {
    const lines = [];
    const scopes = Object.values(readStore(ctx.vault).scopes).filter((x) => places(x).length);
    const own = ((cfg.workspaces || {})[ws] || {}).publicBoard;
    if (!scopes.length || (own && own.off)) return null;
    const s = settings(cfg, ws);
    const read = noteReader(ctx);
    for (const x of scopes) {
      const { lanes } = collect(ctx, { project: x.project, settings: s, read });
      const { hash } = fingerprint(lanes);
      const behind = Object.entries(x.published).filter(([, p]) => p.hash !== hash);
      if (!behind.length) continue;
      const scope = scopeFlag(x.project);
      const n = lint(lanes, s).length;
      lines.push(`public board${x.project ? ` of ${x.project}` : ''}: changed since it was published on ${behind.map(([t, p]) => `${ymd(new Date(p.at))} (${t})`).join(', ')} — brain board html ${scope}, publish the file at the same address, brain board published ${scope}${n ? ` (first ${toFix(n)}: brain board lint ${scope})` : ''}`);
    }
    return lines.length ? lines.join('\n') : null;
  } catch {
    return null;
  }
}

module.exports = { DEFAULTS, CHECKS, settings, parseCard, collect, lintCard, lint, toFix, diff, visibility, anyPublished, writePage, markPublished, forget, renameScope, scopeFlag, reminder };
