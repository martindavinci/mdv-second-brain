'use strict';
// Oversize notes become work: one "Distil <note>" card per note over its budget, created once, closed when the note
// is back within budget and reopened when it grows again. A discarded card means the user declined: it stays so.
const fs = require('node:fs');
const path = require('node:path');

const WORDS = {
  en: { prefix: 'Distil', status: (c, b, n) => `${c}/${b} chars: [[${n}]] is over budget — rewrite the current truth shorter, move history to a linked note.` },
  it: { prefix: 'Distilla', status: (c, b, n) => `${c}/${b} caratteri: [[${n}]] supera il limite — riscrivi la verità attuale più breve, sposta la storia in una nota collegata.` },
};
const wordsOf = (lang) => WORDS[lang] || WORDS.en;

// 20_Projects/<p>.md, 20_Projects/<p>/…: project p; anything else: the workspace root.
function projectOf(rel) {
  const parts = rel.split('/');
  if (parts[0] !== '20_Projects' || parts.length < 2) return undefined;
  return parts.length === 2 ? parts[1].replace(/\.md$/, '') : parts[1];
}

// The cards made by this module, by the note they distil: link name (lower) → { name, status }.
function existingCards(ctx) {
  const tasks = require('./tasks');
  const map = new Map();
  for (const file of tasks.itemFiles(ctx.vault)) {
    const { data } = tasks.readNote(file);
    const m = /^\[\[([^\]|#]+)/.exec(String(data.distils || ''));
    if (m) map.set(m[1].trim().toLowerCase(), { name: path.basename(file, '.md'), status: data.status, file });
  }
  return map;
}

function sync(ctx, oversize) {
  const tasks = require('./tasks');
  const w = wordsOf(ctx.lang);
  const res = { created: [], reopened: [], closed: [], warnings: [] };
  const cards = existingCards(ctx);
  const over = new Map();
  for (const o of oversize.filter((x) => x.kind !== 'state')) over.set(path.basename(o.file, '.md').toLowerCase(), o);

  for (const [key, o] of over) {
    const note = path.basename(o.file, '.md');
    const card = cards.get(key);
    try {
      if (!card) {
        const r = tasks.addItem(ctx, 'task', { title: `${w.prefix} ${note}`, project: projectOf(o.file) });
        const n = tasks.readNote(r.file);
        n.data.distils = `[[${note}]]`;
        tasks.writeNote(ctx, r.file, n);
        const text = fs.readFileSync(r.file, 'utf8').replace(/(## (?:Status|Stato)\n)[^\n]*/, `$1${w.status(o.chars, o.budget, note)}`);
        fs.writeFileSync(r.file, text);
        res.created.push(r.name);
      } else if (card.status === 'completed') {
        tasks.moveItem(ctx, card.name, 'todo', { reason: `over budget again (${o.chars}/${o.budget})` });
        res.reopened.push(card.name);
      }
    } catch (e) {
      res.warnings.push(`${note}: ${e.message}`);
    }
  }
  for (const [key, card] of cards) {
    if (over.has(key) || !['todo', 'in-progress'].includes(card.status)) continue;
    try {
      tasks.moveItem(ctx, card.name, 'completed', { reason: 'back within budget' });
      res.closed.push(card.name);
    } catch (e) {
      res.warnings.push(`${card.name}: ${e.message}`);
    }
  }
  return res;
}

// The session-context lines for .brain/oversize.json.
function contextLines(oversize, lang) {
  const notes = oversize.filter((x) => x.kind !== 'state');
  const out = [];
  if (notes.length) out.push(`oversize: ${notes.length} ${notes.length === 1 ? 'note' : 'notes'} — each has a "${wordsOf(lang).prefix} <note>" card on the board; distil = rewrite the current truth shorter, move history to a linked note`);
  for (const x of oversize.filter((y) => y.kind === 'state')) out.push(`oversize: ${x.file} (${x.chars}/${x.budget}) — its Status section: rewrite it shorter`);
  return out;
}

module.exports = { sync, contextLines, projectOf };
