'use strict';

const RESERVED = new Set(['daily', 'features', 'tasks', 'issues']);

const MAX_NAME = 100;

function whole(title, slash) {
  return String(title ?? '')
    .normalize('NFC')
    .replace(/[\\/]/g, slash)
    .replace(/[:*?"<>|#^[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function clean(title, slash, cut = (s) => s.slice(0, MAX_NAME).trim()) {
  const s = cut(whole(title, slash));
  if (!s) throw new Error('empty-title');
  return s;
}

// Too long for a file name: cut after a whole word, and before a parenthesis the cut would leave open.
function shorten(s) {
  if (s.length <= MAX_NAME) return s;
  let out = s.slice(0, MAX_NAME + 1);
  const space = out.lastIndexOf(' ');
  // one very long word (no spaces to cut at) is cut where the limit falls
  out = space >= MAX_NAME / 2 ? out.slice(0, space) : s.slice(0, MAX_NAME);
  const open = out.lastIndexOf('(');
  if (open > MAX_NAME / 4 && !out.includes(')', open)) out = out.slice(0, open);
  return out.replace(/[\s,;—–-]+$/, '') || s.slice(0, MAX_NAME).trim();
}

// The file name of a note: a slash becomes "-", the other characters a file name or a link cannot hold are dropped.
const noteName = (title) => clean(title, '-', shorten);
// Whether the file name says less than the title: then only the note's `title:` tells two such notes apart.
const isShortened = (title) => whole(title, '-').length > MAX_NAME;

// The name versions 0.10 to 0.14.0 gave a long title (cut at the limit, also inside a word): only to find those notes.
const hardCutName = (title) => clean(title, '-');

// The name 0.9 gave the same title (slashes dropped): only to find notes made before.
const legacyNoteName = (title) => clean(title, '');

// `<note>.local.md` holds the user's private prose: never in git, and nothing the plugin does by itself reads it.
// `f`: a name or a path. In the archive so are the log taken out of one and its second copy, which versions up to 0.16.0
// made there; elsewhere those names are of ordinary notes.
const isLeftover = (f) => /(?:^|[\\/])90_Archive[\\/](?:.*[\\/])?[^\\/]*\.local(?: — Log| \(\d+\))(?:\.md)?$/.test(f);
const isPrivate = (f) => /\.local(?:\.md)?$/.test(f) || isLeftover(f);

// The title as the user wrote it, shown in the note and on the card.
function titleText(title) {
  const s = String(title ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('empty-title');
  return s;
}

function projectName(raw) {
  const n = noteName(raw);
  // "..": a folder outside 20_Projects
  if (/^\.+$/.test(n)) throw new Error('reserved-name');
  return RESERVED.has(n.toLowerCase()) ? `${n} (project)` : n;
}

// "[[x|alias]]" / "[[x]]" / "x" → "x"
function unwrapLink(v) {
  if (typeof v !== 'string' || !v.trim()) return null;
  const m = /^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/.exec(v.trim());
  return (m ? m[1] : v).trim() || null;
}

function ymd(d = new Date()) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

// The names closest to a mistyped one, at most three: a few letters off, or holding all of it.
function nearest(query, names, max = 3) {
  const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const q = fold(query);
  if (q.length < 3) return [];
  const scored = [];
  for (const name of new Set(names)) {
    const n = fold(name);
    const limit = Math.max(1, Math.floor(Math.max(q.length, n.length) * 0.3));
    if (n.includes(q)) scored.push({ name, d: 0.5 + (n.length - q.length) / 1000 });
    else if (Math.abs(n.length - q.length) <= limit) {
      const d = distance(q, n);
      if (d <= limit) scored.push({ name, d });
    }
  }
  return scored.sort((a, b) => a.d - b.d || a.name.localeCompare(b.name)).slice(0, max).map((x) => x.name);
}

function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

module.exports = { RESERVED, noteName, isPrivate, isLeftover, isShortened, hardCutName, legacyNoteName, titleText, projectName, unwrapLink, ymd, parseYmd, nearest };
