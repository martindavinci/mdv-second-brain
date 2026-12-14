'use strict';
// The board for people without the vault: which cards may leave it, what of them shows, what to fix first, and what
// was published last. This module only writes files: publishing the page is the agent's job (its artifact tool).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const board = require('./board');
const { projectName, unwrapLink, ymd } = require('./names');

const DEFAULTS = { title: null, lang: null, accent: '#0b5d63', doneMax: 12, staleDays: 14, skipColumns: ['Discarded', 'Archive'], skipTags: ['internal'], lintWords: [] };
// tags for who works in the vault: the card shows, they do not
const HIDDEN_TAGS = ['area', 'status'];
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

// `workspaces.<name>.publicBoard`, checked where it is used; `on` when the block is there (cards get the public format).
function settings(cfg, ws) {
  const own = ((cfg.workspaces || {})[ws] || {}).publicBoard;
  if (own === undefined) return { ...DEFAULTS, on: false };
  const bad = (detail) => Object.assign(new Error('invalid-public-board'), { ws, detail });
  if (own === null || typeof own !== 'object' || Array.isArray(own)) throw bad('publicBoard must be an object');
  for (const [k, v] of Object.entries(own)) {
    if (!CHECKS[k]) throw bad(`unknown key ${k} (use ${Object.keys(CHECKS).join(', ')})`);
    if (!CHECKS[k][0](v)) throw bad(`${k} must be ${CHECKS[k][1]}`);
  }
  return { ...DEFAULTS, ...own, on: true };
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

// A card's text as others read it: { title, text, date, tags, link, alias }.
function parseCard(raw) {
  const link = board.linkOf(raw);
  const date = board.DATE.exec(raw);
  let s = raw.replace(/%%.*?%%/g, '').replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, '').replace(/@\[\[[^\]]*\]\]|@@?\{[^}]*\}/g, '');
  const tags = [...new Set(tagsOf(s.replace(/\[\[[^\]]*\]\]/g, '')))];
  const links = [];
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
  return { title, text, date: date ? date[1] || date[2] : null, tags, link: link || null, alias: bar >= 0 ? m[0].slice(bar + 1, -2).trim() : null };
}

// "In Progress (5)" (the Kanban plugin keeps a lane's limit in its title) → "In Progress".
const laneName = (title) => title.replace(/\s*\(\d+\)$/, '').trim();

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

// The lanes and cards that may be published: of one project (its own board, and its cards on the main one) or of the
// whole workspace (every board, lanes with the same name together). `hidden` counts the cards left out.
function collect(ctx, { project = null, settings: s = DEFAULTS } = {}) {
  const tasks = require('./tasks');
  const idx = tasks.scanNotes(ctx.vault);
  const want = project ? lower(projectName(project)) : null;
  const lanes = new Map();
  let hidden = 0;
  let colors = {};
  for (const pb of tasks.openBoards(ctx)) {
    const own = !!want && !!pb.project && lower(pb.project) === want;
    if (want && pb.project && !own) continue;
    const split = !!want && !pb.project && require('./boards').isSplit(ctx, project);
    colors = { ...colors, ...tagColors(pb.B) };
    for (const lane of pb.B.lanes) {
      const name = laneName(lane.title);
      const status = board.laneStatus(name);
      const skipLane = s.skipColumns.some((c) => lower(c) === lower(name));
      const cards = [];
      for (const c of board.cards(lane)) {
        const file = c.link && tasks.resolveLink(idx, c.link);
        const data = file ? tasks.readNote(file).data : {};
        if (want && !own && !(file && lower(tasks.projectOfNote(file, data) || '') === want)) continue;
        const noteTags = (Array.isArray(data.tags) ? data.tags : data.tags ? [data.tags] : []).map((t) => String(t).replace(/^#/, ''));
        // a tag on a sub-line, or on the note, speaks for the card too
        const all = [...tagsOf(lane.lines.slice(c.index, board.cardSpan(lane, c.index)).join('\n')), ...noteTags];
        if (skipLane || unwrapLink(data.distils) || all.some((t) => covers(s.skipTags, t))) {
          hidden++;
          continue;
        }
        const card = { ...parseCard(c.text), checked: c.checked };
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

// What in a card should not be read outside, or breaks the public format: [{ rule, detail }].
function lintCard(card, { done = false, words = [] } = {}) {
  const out = [];
  const add = (rule, detail) => out.push({ rule, detail });
  const text = [card.title, card.text, ...card.tags].join(' ');
  const hash = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i.exec(text);
  if (hash) add('hash', hash[0]);
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text);
  if (email) add('email', email[0]);
  const local = text.replace(URL, '');
  const p = PATHS.map((re) => re.exec(local)).find(Boolean);
  if (p) add('path', p[0]);
  for (const w of words) if (new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(w)}(?![\\p{L}\\p{N}_])`, 'iu').test(text)) add('word', w);
  if (/^(task|card|item|todo)\s*\d*$/i.test(card.title) || /^(untitled|new card)$/i.test(card.title) || /\{\{.*?\}\}/.test(text)) add('placeholder', card.title);
  if (card.link && !card.alias) add('no-alias', 'the note\'s name shows: [[note|title for others]]');
  if (!card.date) add('no-date', '@{YYYY-MM-DD}');
  if (card.checked !== done) add('state', card.checked ? 'checked outside the done column' : 'not checked in the done column');
  return out;
}

function lint(lanes, s) {
  const out = [];
  for (const l of lanes) {
    for (const c of l.cards) {
      const problems = lintCard(c, { done: l.done, words: s.lintWords });
      if (problems.length) out.push({ card: c.title, column: l.name, problems });
    }
  }
  return out;
}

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
  fs.writeFileSync(storeFile(vault), JSON.stringify(s, null, 2) + '\n');
  return scope;
}

const scopeOf = (vault, project) => readStore(vault).scopes[scopeKey(project)] || {};
const sha = (v) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);
const cardSig = (lane, c) => sha([lane.name, c.title, c.text, c.date, c.tags]);
// what others see of the board, whatever the page's look
const fingerprint = (lanes) => ({ hash: sha(lanes.map((l) => [l.name, l.cards.map((c) => cardSig(l, c))])), cards: lanes.flatMap((l) => l.cards.map((c) => cardSig(l, c))) });

// Writes the page and remembers what it holds; `published` becomes true only through markPublished.
function writePage(ctx, { project = null, settings: s, title, file, now = new Date() }) {
  const { lanes, hidden, colors } = collect(ctx, { project, settings: s });
  const secrets = require('./secrets');
  const leaks = lanes.flatMap((l) => l.cards.filter((c) => secrets.scan(`${c.title}\n${c.text}\n${c.title} ${c.text}\n${c.tags.join(' ')}`).length).map((c) => `${c.title.split(/\s+/).slice(0, 6).join(' ')} (${l.name})`));
  if (leaks.length) throw Object.assign(new Error('public-secret'), { cards: leaks });
  const scope = scopeOf(ctx.vault, project);
  const shown = title || scope.title || s.title || (project ? projectName(project) : 'Board');
  const before = scope.published ? new Set(scope.published.cards) : null;
  const html = require('./publicpage').render({
    title: shown,
    lang: s.lang || ctx.lang || 'en',
    accent: s.accent,
    updated: ymd(now),
    doneMax: s.doneMax,
    staleDays: s.staleDays,
    colors,
    lanes: lanes.map((l) => ({
      name: l.name,
      ...(l.done ? { done: 1 } : {}),
      ...(l.progress ? { progress: 1 } : {}),
      cards: l.cards.map((c) => ({ t: c.title, ...(c.text ? { s: c.text } : {}), ...(c.date ? { d: c.date } : {}), ...(c.tags.length ? { g: c.tags } : {}), ...(before && !before.has(cardSig(l, c)) ? { n: 1 } : {}) })),
    })),
  });
  const out = file || path.join(ctx.vault, '.brain', `public-board${project ? `-${projectName(project)}` : ''}.html`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  updateScope(ctx.vault, project, (x) => {
    if (title) x.title = title;
    x.made = { ...fingerprint(lanes), at: now.toISOString() };
  });
  const p = scope.published || {};
  return { file: out, title: shown, slug: p.slug || null, version: p.version || null, counts: Object.fromEntries(lanes.map((l) => [l.name, l.cards.length])), hidden, lint: lint(lanes, s) };
}

// The last page made is now live under this slug and version.
function markPublished(vault, project, { slug, version, now = new Date() }) {
  if (!scopeOf(vault, project).made) throw new Error('no-public-page');
  return updateScope(vault, project, (x) => {
    x.published = { slug, version, at: now.toISOString(), hash: x.made.hash, cards: x.made.cards };
  }).published;
}

function forget(vault, project) {
  const had = !!scopeOf(vault, project).published;
  if (had) updateScope(vault, project, (x) => delete x.published);
  return had;
}

// One line per published board whose visible content changed since; null when none did. Never throws.
function reminder(cfg, ws, ctx) {
  try {
    const lines = [];
    for (const x of Object.values(readStore(ctx.vault).scopes)) {
      if (!x.published) continue;
      const s = settings(cfg, ws);
      const { lanes } = collect(ctx, { project: x.project, settings: s });
      if (fingerprint(lanes).hash === x.published.hash) continue;
      const scope = x.project ? ` --project "${x.project}"` : ' --all';
      const n = lint(lanes, s).length;
      lines.push(`public board${x.project ? ` of ${x.project}` : ''}: changed since it was published on ${ymd(new Date(x.published.at))} — brain board html${scope}, publish the file on the same artifact, brain board published${scope}${n ? ` (first ${toFix(n)}: brain board lint${scope})` : ''}`);
    }
    return lines.length ? lines.join('\n') : null;
  } catch {
    return null;
  }
}

module.exports = { DEFAULTS, CHECKS, settings, parseCard, collect, lintCard, lint, toFix, writePage, markPublished, forget, reminder };
