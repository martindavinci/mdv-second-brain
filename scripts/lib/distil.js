'use strict';
// Oversize notes become work: one "Distil <note>" card per note over its budget, created once, closed when the note
// is back within budget and reopened when it grows again. A discarded card (archived too) means the user declined:
// no new card. Cards know their note by its vault path (`distils: "[[20_Projects/p/Note]]"`), so two notes with the
// same name in two projects get one card each.
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const { writeWhole } = require('./files');

const WORDS = {
  en: { prefix: 'Distil', status: (c, b, n) => `${c}/${b} chars: ${n} is over budget — rewrite the current truth shorter, move history to a linked note.` },
  it: { prefix: 'Distilla', status: (c, b, n) => `${c}/${b} caratteri: ${n} supera il limite — riscrivi la verità attuale più breve, sposta la storia in una nota collegata.` },
};
const wordsOf = (lang) => WORDS[lang] || WORDS.en;
const noExt = (rel) => rel.replace(/\.md$/, '');
// an oversize entry about a card's Status section (old .brain/oversize.json files have no `kind`)
const isState = (o) => o.kind === 'state' || (o.kind === undefined && /(^|\/)(Tasks|Issues)\//.test(o.file));

// 20_Projects/<p>.md, 20_Projects/<p>/…: project p; anything else: the workspace root.
function projectOf(rel) {
  const parts = rel.split('/');
  if (parts[0] !== '20_Projects' || parts.length < 2) return undefined;
  return parts.length === 2 ? parts[1].replace(/\.md$/, '') : parts[1];
}

function walk(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.name.endsWith('.md')) out.push(full);
  }
  return out;
}

// The cards made by this module, by the note they distil (its vault path, lower case; a 0.11-early card by name).
function existingCards(ctx) {
  const tasks = require('./tasks');
  const map = new Map();
  const files = [...tasks.itemFiles(ctx.vault), ...walk(path.join(ctx.vault, '90_Archive')).filter((f) => /[\\/](Tasks|Issues)[\\/]/.test(f))];
  for (const file of files) {
    let data;
    try {
      ({ data } = frontmatter.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      continue;
    }
    const m = /^\[\[([^\]|#]+)/.exec(String(data.distils || ''));
    if (!m) continue;
    const archived = path.relative(ctx.vault, file).split(path.sep)[0] === '90_Archive';
    // an archived card counts only when it was discarded (a completed one may come back as a new card)
    if (archived && data.status !== 'discarded') continue;
    const key = m[1].trim().toLowerCase();
    if (!map.has(key) || !archived) map.set(key, { name: path.basename(file, '.md'), status: data.status, archived });
  }
  return map;
}

const base = (o) => path.basename(o.file, '.md');

// The cards a sync makes, opens again and closes: { notes: [{ o, card }], close: [card] }.
function decide(ctx, oversize) {
  const cards = existingCards(ctx);
  const notes = oversize.filter((x) => !isState(x));
  const over = new Map(notes.map((o) => [noExt(o.file).toLowerCase(), o]));
  const close = [...cards].filter(([key, card]) => !card.archived && ['todo', 'in-progress'].includes(card.status) && !over.has(key) && !notes.some((o) => base(o).toLowerCase() === key)).map(([, card]) => card);
  return { notes: notes.map((o) => ({ o, card: cards.get(noExt(o.file).toLowerCase()) || cards.get(base(o).toLowerCase()) })), close };
}

// How many cards a sync would touch.
function pending(ctx, oversize) {
  const { notes, close } = decide(ctx, oversize);
  return notes.filter(({ card }) => !card || (card.status === 'completed' && !card.archived)).length + close.length;
}

function sync(ctx, oversize) {
  const tasks = require('./tasks');
  const w = wordsOf(ctx.lang);
  const res = { created: [], reopened: [], closed: [], warnings: [] };
  const { notes: over, close } = decide(ctx, oversize);
  const notes = over.map(({ o }) => o);
  const twice = new Set(notes.map(base).filter((n, i, all) => all.indexOf(n) !== i).map((n) => n.toLowerCase()));

  const say = (file, o) => {
    const said = w.status(o.chars, o.budget, `[[${noExt(o.file)}|${base(o)}]]`);
    writeWhole(file, fs.readFileSync(file, 'utf8').replace(/(## (?:Status|Stato)\r?\n)[^\r\n]*/, (_, h) => h + said));
  };

  for (const { o, card } of over) {
    const note = base(o);
    try {
      if (!card) {
        const project = projectOf(o.file);
        const title = `${w.prefix} ${note}${twice.has(note.toLowerCase()) ? ` (${project || 'root'})` : ''}`;
        let r;
        try {
          r = tasks.addItem(ctx, 'task', { title, project });
        } catch (e) {
          // a note of the user already has that name: the card takes another one
          if (e.message !== 'name-taken') throw e;
          r = tasks.addItem(ctx, 'task', { title: `${title} (card)`, project });
        }
        const n = tasks.readNote(r.file);
        n.data.distils = `[[${noExt(o.file)}]]`;
        tasks.writeNote(ctx, r.file, n);
        say(r.file, o);
        res.created.push(r.name);
      } else if (card.status === 'completed' && !card.archived) {
        const file = tasks.findNote(ctx.vault, card.name);
        const stock = tasks.hasStockState(file);
        tasks.moveItem(ctx, card.name, 'todo', { reason: `over budget again (${o.chars}/${o.budget})` });
        // a state someone wrote stays, the Log says why the card is open again
        if (stock) say(file, o);
        res.reopened.push(card.name);
      }
    } catch (e) {
      res.warnings.push(`${note}: ${e.message}`);
    }
  }
  for (const card of close) {
    try {
      tasks.moveItem(ctx, card.name, 'completed', { reason: 'back within budget' });
      res.closed.push(card.name);
    } catch (e) {
      res.warnings.push(`${card.name}: ${e.message}`);
    }
  }
  return res;
}

// The notes over their budget that no other session has claimed.
function unclaimed(vault, sid, now = new Date()) {
  const me = sid && require('./daily').shortId(sid);
  const taken = new Set(require('./claims').list(vault, now).filter((c) => c.session && c.session !== me).map((c) => c.file));
  return JSON.parse(fs.readFileSync(path.join(vault, '.brain', 'oversize.json'), 'utf8')).filter((x) => !taken.has(x.file));
}

// The session-context lines for .brain/oversize.json.
function contextLines(oversize, lang) {
  const notes = oversize.filter((x) => !isState(x));
  const out = [];
  if (notes.length) {
    // the notes by name (up to 5), so the agent knows which ones without opening the board
    const names = notes.slice(0, 5).map((x) => path.basename(x.file, '.md')).join(', ') + (notes.length > 5 ? `, +${notes.length - 5}` : '');
    out.push(`oversize: ${notes.length} ${notes.length === 1 ? 'note' : 'notes'} (${names}) — each has or gets at the next index/commit a "${wordsOf(lang).prefix} <note>" card (none when the user discarded it); distil = rewrite the current truth shorter, move history to a linked note`);
  }
  for (const x of oversize.filter(isState)) out.push(`oversize: ${x.file} (${x.chars}/${x.budget}) — its Status section: rewrite it shorter with \`note status "${path.basename(x.file, '.md')}" "<text>"\``);
  return out;
}

module.exports = { pending, sync, unclaimed, contextLines, projectOf };
