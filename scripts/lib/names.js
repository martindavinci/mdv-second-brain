'use strict';

const RESERVED = new Set(['daily', 'features', 'tasks', 'issues']);

function clean(title, slash) {
  const s = String(title ?? '')
    .normalize('NFC')
    .replace(/[\\/]/g, slash)
    .replace(/[:*?"<>|#^[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim();
  if (!s) throw new Error('empty-title');
  return s;
}

// The file name of a note: a slash becomes "-", the other characters a file name or a link cannot hold are dropped.
const noteName = (title) => clean(title, '-');

// The name 0.9 gave the same title (slashes dropped): only to find notes made before.
const legacyNoteName = (title) => clean(title, '');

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

function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

module.exports = { RESERVED, noteName, legacyNoteName, titleText, projectName, unwrapLink, ymd, parseYmd };
