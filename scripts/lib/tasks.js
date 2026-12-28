'use strict';
const fs = require('node:fs');
const path = require('node:path');
const board = require('./board');
const boards = require('./boards');
const frontmatter = require('./frontmatter');
const templates = require('./templates');
const git = require('./git');
const state = require('./state');
const claims = require('./claims');
const notes = require('./notes');
const { noteName, isPrivate, isShortened, hardCutName, legacyNoteName, titleText, projectName, unwrapLink, ymd, parseYmd } = require('./names');

const KINDS = { task: 'Tasks', issue: 'Issues', feature: 'Features' };
const ITEM_KINDS = ['task', 'issue'];
const SKIP_TOP = new Set(['90_Archive', '80_Assets', 'node_modules']);
const LIST_ORDER = ['in-progress', 'todo', 'completed', 'discarded'];

const today = (ctx) => ymd(ctx.now || new Date());
// Lookup key for note names: Unicode-normalized and case-insensitive, like Obsidian link resolution.
const lower = (s) => String(s).normalize('NFC').toLowerCase();
const nameOf = (file) => path.basename(file, '.md');

function itemDir(vault, kind, project) {
  return project ? path.join(vault, '20_Projects', projectName(project), KINDS[kind]) : path.join(vault, '10_Notes', KINDS[kind]);
}

function archiveDir(vault, file) {
  const rel = path.relative(vault, path.dirname(file)).split(path.sep);
  if (rel[0] === '20_Projects') return path.join(vault, '90_Archive', ...rel.slice(1));
  if (rel[0] === '10_Notes') return path.join(vault, '90_Archive', ...rel.slice(1));
  return path.join(vault, '90_Archive', ...rel);
}

// Every note of the vault except the archive, assets and hidden folders: name (lower) → file.
function scanNotes(vault) {
  const map = new Map();
  const walk = (dir, top) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!(top && SKIP_TOP.has(e.name))) walk(full, false);
      } else if (e.name.endsWith('.md') && !map.has(lower(nameOf(e.name)))) map.set(lower(nameOf(e.name)), full);
    }
  };
  walk(vault, true);
  return map;
}

// The file names a name or a title may have: as typed, as a file name, as 0.10 cut it, as 0.9 named it (slashes dropped).
function nameKeys(name) {
  const keys = [String(name)];
  for (const f of [noteName, hardCutName, legacyNoteName, ordinaryName]) {
    try {
      keys.push(f(name));
    } catch {}
  }
  return [...new Set(keys)];
}

const sameTitle = (a, b) => lower(titleText(a)) === lower(titleText(b));

// A name or a title → the note's file. A title too long for a file name is matched by the `title:` of the notes that
// share its cut name ("X", "X 2"…): two titles that differ after the cut are two notes.
function lookup(idx, name) {
  if (idx.has(lower(name))) return idx.get(lower(name));
  for (const k of nameKeys(name)) {
    if (!isShortened(name)) {
      if (idx.has(lower(k))) return idx.get(lower(k));
      continue;
    }
    // all of them: the first may be in the archive
    const base = lower(k);
    for (const [key, file] of idx) {
      if (!key.startsWith(base) || !/^( \d+)?$/.test(key.slice(base.length))) continue;
      const { title } = frontmatter.parse(fs.readFileSync(file, 'utf8')).data;
      if (title && sameTitle(title, name)) return file;
    }
  }
  return null;
}

// "Fix printer.local" is not a private note: as a file name it would be one.
function ordinaryName(title) {
  const name = noteName(title);
  return isPrivate(name) ? name.replace(/\.local$/, ' local') : name;
}

// The file name of a new note: its title's, with a number when another title was cut to the same one.
function freeName(idx, title) {
  const name = ordinaryName(title);
  if (!isShortened(title)) return name;
  let free = name;
  for (let n = 2; idx.has(lower(free)); n++) free = `${name} ${n}`;
  return free;
}

function findNote(vault, name) {
  return lookup(scanNotes(vault), name);
}

// Every note a name could mean (two projects may each hold a `MEMORY.md`): the files under the first key that matches.
function findNotes(vault, name) {
  const all = new Map();
  const walk = (dir, top) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!(top && SKIP_TOP.has(e.name))) walk(full, false);
      } else if (e.name.endsWith('.md')) {
        const k = lower(nameOf(e.name));
        all.set(k, [...(all.get(k) || []), full]);
      }
    }
  };
  walk(vault, true);
  if (isShortened(name) && !all.has(lower(name))) {
    const file = findNote(vault, name);
    return file ? [file] : [];
  }
  for (const k of nameKeys(name)) if (all.has(lower(k))) return all.get(lower(k));
  return [];
}

// Files in every Tasks/ and Issues/ folder (10_Notes and each project), the user's private notes left out: every list,
// index, board and upkeep starts from here.
function itemFiles(vault, kinds = ITEM_KINDS) {
  const dirs = [];
  for (const k of kinds) dirs.push(path.join(vault, '10_Notes', KINDS[k]));
  let projects = [];
  try {
    projects = fs.readdirSync(path.join(vault, '20_Projects'), { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {}
  for (const p of projects) for (const k of kinds) dirs.push(path.join(vault, '20_Projects', p.name, KINDS[k]));
  const out = [];
  for (const d of dirs) {
    try {
      for (const f of fs.readdirSync(d)) if (f.endsWith('.md') && !isPrivate(f)) out.push(path.join(d, f));
    } catch {}
  }
  return out;
}

function readNote(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const note = frontmatter.parse(raw);
  return { ...note, raw, orig: JSON.stringify(note.data) };
}

// Writes back only the frontmatter keys that changed; the rest of the file stays as the user wrote it.
function writeNote(ctx, file, note) {
  note.data.updated = today(ctx);
  const before = note.orig ? JSON.parse(note.orig) : {};
  const changes = {};
  for (const [k, v] of Object.entries(note.data)) if (JSON.stringify(before[k]) !== JSON.stringify(v)) changes[k] = v;
  fs.writeFileSync(file, note.raw !== undefined ? frontmatter.setKeys(note.raw, changes) : frontmatter.stringify(note.data, note.body));
}

// A card's link → note file: exact name, then the last path segment, then the sanitized forms.
function resolveLink(idx, link) {
  const base = link.split('/').pop();
  for (const c of [link, base]) {
    const file = lookup(idx, c);
    if (file) return file;
  }
  return null;
}

function kindOf(file, data) {
  if (data.type) return data.type;
  const dir = path.basename(path.dirname(file));
  return Object.keys(KINDS).find((k) => KINDS[k] === dir) || 'note';
}

function projectOfNote(file, data) {
  const p = unwrapLink(data.project);
  if (p) return p;
  // 20_Projects/<project>/<Kind>/<note>.md
  const parts = path.resolve(file).split(path.sep);
  const i = parts.lastIndexOf('20_Projects');
  return i >= 0 && parts.length - i === 4 ? parts[i + 1] : null;
}

function nameTaken(name, file) {
  const e = new Error('name-taken');
  e.file = file;
  e.noteName = name;
  return e;
}

// The card text of a note: its name, with the title as alias when they differ.
// A title with `[`, `]` or `|` cannot sit in a link's alias (the board would read the card as plain text and make a
// new note from it on every sync): such a card shows the name only, the note keeps the title.
const cardLink = (name, title) => (title && title !== name && !/[[\]|]/.test(title) ? `[[${name}|${title}]]` : `[[${name}]]`);

// A new card. With the workspace's public board on (`brain board setup`) it is born in the public format: the title as
// alias, also when it is the note's name, and the day it entered its lane.
function cardText(ctx, name, title) {
  if (!ctx.publicCards) return cardLink(name, title);
  const shown = title || name;
  return board.setDate(/[[\]|]/.test(shown) ? `[[${name}]]` : `[[${name}|${shown}]]`, today(ctx));
}

// A card put back for a note that has none on any board.
const backText = (ctx, name, title) => (ctx.publicCards ? cardText(ctx, name, title) : `[[${name}]]`);

// A card that changed lane: its date follows when the public board is on.
const movedText = (ctx, text) => (ctx.publicCards ? board.setDate(text, today(ctx)) : text);

// The state a card is born with, and what it says once it moves, until someone writes a real one.
const STATE_WORDS = {
  en: { 'in-progress': 'Started on', completed: 'Completed on', discarded: 'Discarded on' },
  it: { 'in-progress': 'Iniziato il', completed: 'Completato il', discarded: 'Scartato il' },
};
const MOVED = new RegExp(`^(?:${Object.values(STATE_WORDS).flatMap(Object.values).join('|')}) \\d{4}-\\d{2}-\\d{2}\\.$`);
const STATE_LINE = /^(## (?:Status|Stato)[ \t]*\r?\n(?:[ \t]*\r?\n)*)([^\r\n]+)(?=\r?\n|$)/m;

let stockStates = null;
function stockState(lang, kind) {
  return STATE_LINE.exec(templates.load(lang, `${kind}.md`))[2];
}
// the state of a card about a note over its budget (written by the distil module) is the plugin's too
const OVER_BUDGET = /^\d+\/\d+ (?:chars: .* is over budget|caratteri: .* supera il limite) — /;
function isStock(text) {
  if (!stockStates) stockStates = new Set(Object.keys(STATE_WORDS).flatMap((l) => ITEM_KINDS.map((k) => stockState(l, k))));
  return stockStates.has(text) || MOVED.test(text) || OVER_BUDGET.test(text);
}

function hasStockState(file) {
  const m = STATE_LINE.exec(fs.readFileSync(file, 'utf8'));
  return !!m && isStock(m[2].trim());
}

// The text with the state for `status` in place of a stock one that is the whole section; a written state is kept.
function restate(ctx, text, kind, status) {
  const m = STATE_LINE.exec(text);
  if (!m || !isStock(m[2].trim())) return text;
  const after = text.slice(m.index + m[0].length);
  if (!/^\s*(#|$)/.test(after)) return text;
  const words = STATE_WORDS[ctx.lang] || STATE_WORDS.en;
  if (OVER_BUDGET.test(m[2]) && !['completed', 'discarded'].includes(status)) return text;
  const said = words[status] ? `${words[status]} ${today(ctx)}.` : stockState(ctx.lang, kind);
  return text.slice(0, m.index) + m[1] + said + after;
}

function createNote(ctx, kind, { name, title = name, project, feature, status, lifecycle, todo, template, touches }) {
  const file = path.join(itemDir(ctx.vault, kind, project), `${name}.md`);
  const day = today(ctx);
  const model = template ? templates.own(ctx, template, { title }) : null;
  const data = { ...(model ? model.data : {}), type: kind };
  if (title !== name) data.title = title;
  if (kind === 'feature') data.lifecycle = lifecycle || 'proposed';
  else Object.assign(data, { status, completed_at: status === 'completed' || status === 'discarded' ? day : '', blocked: false });
  if (feature) {
    const existing = findNote(ctx.vault, feature);
    data.feature = `[[${existing ? nameOf(existing) : noteName(feature)}]]`;
  }
  if (project) data.project = `[[${projectName(project)}]]`;
  if (todo) data.todo = todo;
  if (touches) Object.assign(data, { touches: touches.ids, touches_since: touches.since });
  Object.assign(data, { created: day, updated: day });
  let body = model ? model.body : templates.fill(templates.load(ctx.lang, `${kind}.md`), { title, date: day });
  if (status && status !== 'todo') body = restate(ctx, body, kind, status);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 'wx': never replace a note that already exists
  fs.writeFileSync(file, frontmatter.stringify(data, body), { flag: 'wx' });
  return file;
}

// Parsed boards of the vault, written back only when their text changed.
function openBoards(ctx) {
  return boards.listBoards(ctx).map((b) => {
    const text = fs.existsSync(b.file) ? fs.readFileSync(b.file, 'utf8') : board.emptyBoard();
    return { ...b, text, B: board.parseBoard(text) };
  });
}

function saveBoards(list) {
  for (const pb of list) {
    const out = board.serializeBoard(pb.B);
    if (out !== pb.text) {
      fs.mkdirSync(path.dirname(pb.file), { recursive: true });
      fs.writeFileSync(pb.file, out);
      pb.text = out;
    }
  }
}

function boardEntry(ctx, list, project) {
  const file = boards.boardFor(ctx, project);
  return list.find((pb) => path.resolve(pb.file) === path.resolve(file)) || list[0];
}

function applyStatus(ctx, note, status) {
  let changed = false;
  if (note.data.status !== status) {
    note.data.status = status;
    if (note.raw !== undefined) note.raw = restate(ctx, note.raw, note.data.type === 'issue' ? 'issue' : 'task', status);
    changed = true;
  }
  const done = status === 'completed' || status === 'discarded';
  if (done && !note.data.completed_at) {
    note.data.completed_at = today(ctx);
    changed = true;
  } else if (!done && note.data.completed_at) {
    note.data.completed_at = '';
    changed = true;
  }
  return changed;
}

// A card a sync left as typed, its title being another project's card: { board, card, note, project }. Kept on ctx too, for
// the commands that sync on the way.
function conflictLine(c) {
  return `${c.board}: "${c.card}" is a card of ${c.project ? `project ${c.project}` : 'no project'}, left as typed — give it another title, or write [[${c.note}]] if you mean that card`;
}

function syncFromBoard(ctx) {
  const res = { statusChanged: 0, notesCreated: 0, cardsAdded: 0, cardsRouted: 0, featureCards: [], conflicts: [] };
  ctx.boardConflicts = res.conflicts;
  const idx = scanNotes(ctx.vault);
  const list = openBoards(ctx);
  const seen = new Set();
  const routes = [];

  for (const pb of list) {
    for (const lane of pb.B.lanes) {
      const status = board.laneStatus(lane.title);
      for (const card of board.cards(lane)) {
        let name = card.link;
        let file = name ? resolveLink(idx, name) : null;
        // a private note is the user's alone: neither read nor written nor made from a card
        if (isPrivate(file || name || '')) continue;
        // cards in user lanes (Review, the Kanban plugin's Archive…) keep their note: never re-add them elsewhere
        if (!status) {
          if (file) seen.add(lower(nameOf(file)));
          continue;
        }
        if (name && !file) name = name.split('/').pop();
        let title = null;
        // the dates and tags that end a typed card stay on the card, out of the note's name
        let meta = '';
        if (!name) {
          // a note made from this text before 0.10 (slashes dropped) is the same note
          file = lookup(idx, card.text);
          if (file && isPrivate(file)) continue;
          let typed = card.text;
          if (!file) ({ title: typed, meta } = board.splitMeta(card.text));
          // an embed, or a date link in the middle, cannot be part of a title: the card stays as typed, without a note
          if (!file && /[@!]\[\[|!\[/.test(typed)) continue;
          try {
            title = titleText(typed);
          } catch {}
          try {
            name = ordinaryName(typed);
          } catch {
            continue;
          }
          file = file || lookup(idx, typed);
          if (file && !ITEM_KINDS.includes(kindOf(file, readNote(file).data))) {
            name = `${name} (task)`;
            file = idx.get(lower(name)) || null;
          }
        }
        if (file) {
          const kind = kindOf(file, readNote(file).data);
          if (kind === 'feature') {
            res.featureCards.push(nameOf(file));
            continue;
          }
          if (!ITEM_KINDS.includes(kind)) continue;
          // names are one in the vault, but a title typed on a project's own board means that project's work
          const owner = projectOfNote(file, readNote(file).data);
          if (!card.link && pb.project && lower(owner || '') !== lower(pb.project)) {
            res.conflicts.push({ board: nameOf(pb.file), card: card.text, note: nameOf(file), project: owner });
            continue;
          }
        } else {
          let clean;
          try {
            clean = title && isShortened(title) ? freeName(idx, title) : ordinaryName(name);
          } catch {
            continue;
          }
          file = createNote(ctx, 'task', { name: clean, title: title || clean, project: pb.project, status });
          idx.set(lower(nameOf(file)), file);
          res.notesCreated++;
        }
        const canon = nameOf(file);
        const note = readNote(file);
        const moved = note.data.status !== status;
        if (moved) res.statusChanged++;
        if (applyStatus(ctx, note, status)) writeNote(ctx, file, note);
        // point the card at the note's real name, keeping any alias or text after the link
        let text = card.link ? card.text.replace(/(?<![@!])\[\[[^\]|#]+/, () => `[[${canon}`) : cardLink(canon, title) + meta;
        if (moved || (!card.link && ctx.publicCards && !board.DATE.test(text))) text = movedText(ctx, text);
        lane.lines[card.index] = board.cardLine({ checked: status === 'completed', text });
        seen.add(lower(canon));
        const project = projectOfNote(file, note.data);
        if (pb.project === null && project && boards.isSplit(ctx, project)) routes.push({ from: pb, name: canon, status, project });
      }
    }
  }

  for (const r of routes) {
    const removed = board.removeCardByLink(r.from.B, r.name);
    if (!removed) continue;
    board.appendCardLines(board.ensureStatusLane(boardEntry(ctx, list, r.project).B, r.status), removed.lines);
    res.cardsRouted++;
  }

  for (const file of itemFiles(ctx.vault)) {
    const canon = nameOf(file);
    if (seen.has(lower(canon))) continue;
    const note = readNote(file);
    const status = note.data.status;
    if (!board.STATUSES.includes(status) || !ITEM_KINDS.includes(kindOf(file, note.data))) continue;
    const target = boardEntry(ctx, list, projectOfNote(file, note.data));
    board.appendCard(board.ensureStatusLane(target.B, status), { checked: status === 'completed', text: backText(ctx, canon, note.data.title) });
    seen.add(lower(canon));
    res.cardsAdded++;
  }

  saveBoards(list);
  return res;
}

function afterWrite(ctx) {
  require('./indexes').rebuildIndexes(ctx);
  state.markCliWrite(ctx.vault, ctx.sid, ctx.now || new Date());
}

// Where a new task, issue or feature would go, without writing: its file name, title and file.
const planItem = (ctx, kind, { title, project }) => planNote(ctx, KINDS[kind], { title, project });

// Name and file of a new note in the folder `sub` of the project (of 10_Notes without one; '' for the folder itself).
function planNote(ctx, sub, { title, project }) {
  const idx = scanNotes(ctx.vault);
  const text = titleText(title);
  const existing = lookup(idx, title);
  if (existing) throw nameTaken(noteName(title), existing);
  const name = freeName(idx, title);
  return { name, title: text, shortened: isShortened(title), file: path.join(project ? path.join(ctx.vault, '20_Projects', projectName(project)) : path.join(ctx.vault, '10_Notes'), sub, `${name}.md`) };
}

// A loose note from a template of the vault.
function addNote(ctx, { title, project, template }) {
  const plan = planNote(ctx, '', { title, project });
  const model = templates.own(ctx, template, { title: plan.title });
  const day = today(ctx);
  // a card, a hub or a list is made by its own command
  const type = typeof model.type === 'string' && !(model.type in KINDS) && !['project', 'postmortem', 'report', 'handoff', 'rules', 'switches', 'questions'].includes(model.type) ? model.type : 'note';
  const data = { type, ...model.data, ...(plan.title !== plan.name ? { title: plan.title } : {}), ...(project ? { project: `[[${projectName(project)}]]` } : {}), created: day, updated: day };
  fs.mkdirSync(path.dirname(plan.file), { recursive: true });
  fs.writeFileSync(plan.file, frontmatter.stringify(data, model.body), { flag: 'wx' });
  return plan;
}

// "<Note>[#<Heading>]" → the link a card keeps to the note section it comes from (heading default TODO).
function todoLink(ctx, raw) {
  const [notePart, ...rest] = String(raw).split('#');
  const heading = rest.join('#').trim() || 'TODO';
  const file = notePart.trim() && findNote(ctx.vault, notePart.trim());
  if (!file) throw Object.assign(new Error('todo-not-found'), { note: notePart.trim() });
  return `[[${nameOf(file)}#${heading}]]`;
}

function addItem(ctx, kind, { title, project, feature, status = 'todo', todo, template, touches }) {
  if (!ITEM_KINDS.includes(kind)) throw new Error('bad-kind');
  if (!board.STATUSES.includes(status)) throw new Error('bad-status');
  syncFromBoard(ctx);
  const { name, title: text, shortened } = planItem(ctx, kind, { title, project });
  const similar = similarItems(ctx, text);
  const link = todo ? todoLink(ctx, todo) : undefined;
  const file = createNote(ctx, kind, { name, title: text, project, feature, status, todo: link, template, touches });
  const list = openBoards(ctx);
  board.appendCard(board.ensureStatusLane(boardEntry(ctx, list, project).B, status), { checked: status === 'completed', text: cardText(ctx, name, text) });
  saveBoards(list);
  afterWrite(ctx);
  return { name, file, title: text, shortened, similar };
}

// The cards whose title says much the same (at most three, the closest first): the new one may be a double.
function similarItems(ctx, title) {
  const { likeness } = require('./lessons');
  return listItems(ctx)
    .map((i) => ({ name: i.name, status: i.status, project: i.project, score: likeness(title, i.name) }))
    .filter((i) => i.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map(({ score, ...i }) => i);
}

function addFeature(ctx, { title, project, lifecycle = 'proposed' }) {
  const { name, title: text, shortened } = planItem(ctx, 'feature', { title, project });
  const file = createNote(ctx, 'feature', { name, title: text, project, lifecycle });
  afterWrite(ctx);
  return { name, file, title: text, shortened };
}

function addProjectHub(ctx, raw, { summary } = {}) {
  const p = projectName(raw);
  const existing = findNote(ctx.vault, p);
  if (existing) throw nameTaken(p, existing);
  const file = require('./projects').hubFile(ctx.vault, p);
  const day = today(ctx);
  const data = { type: 'project', status: 'active', depends_on: [], used_by: [], source_of: [], built_from: [], related: [], created: day, updated: day };
  const body = templates.fill(templates.load(ctx.lang, 'project.md'), { title: p, summary: summary || '—' });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, frontmatter.stringify(data, body));
  afterWrite(ctx);
  return { name: p, file };
}

function addPostmortem(ctx, { title, project }) {
  const day = today(ctx);
  const base = project ? `${projectName(project)} — Post Mortem ${day}` : `Post Mortem ${day}`;
  let name = base;
  for (let n = 2; findNote(ctx.vault, name); n++) name = `${base} (${n})`;
  const dir = project ? path.join(ctx.vault, '20_Projects', projectName(project)) : path.join(ctx.vault, '10_Notes');
  const file = path.join(dir, `${name}.md`);
  const data = { type: 'postmortem', ...(project ? { project: `[[${projectName(project)}]]` } : {}), created: day, updated: day };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, frontmatter.stringify(data, templates.fill(templates.load(ctx.lang, 'postmortem.md'), { title: titleText(title) })));
  afterWrite(ctx);
  return { name, file };
}

// "not found" with the notes whose name is closest to what was asked.
function notFound(vault, name) {
  const { nearest } = require('./names');
  return Object.assign(new Error('not-found'), { query: String(name), near: nearest(name, [...scanNotes(vault).values()].filter((f) => !isPrivate(f)).map(nameOf)) });
}

function notPrivate(file) {
  if (isPrivate(file)) throw Object.assign(new Error('private-note'), { file });
  return file;
}

function requireItem(ctx, name) {
  const file = findNote(ctx.vault, name);
  if (!file) throw notFound(ctx.vault, name);
  notPrivate(file);
  const note = readNote(file);
  if (!ITEM_KINDS.includes(kindOf(file, note.data))) throw new Error('not-an-item');
  return { file, note };
}

// What a card says besides its link: the alias, the text around it, dates and tags.
const ownWords = (text) => text.replace(board.LINK, (l) => (l.includes('|') ? l.slice(l.indexOf('|') + 1, -2) : '')).replace(/\s+/g, ' ').trim();

// Every card of the note off the boards, as one: the first, with what only the others say or have under them.
function removeCards(list, name) {
  const found = [];
  for (const pb of list) {
    let r;
    while ((r = board.removeCardByLink(pb.B, name))) found.push(r);
  }
  if (!found.length) return null;
  const [first, ...rest] = found;
  const lines = first.lines.slice();
  const has = (block) => `\n${lines.slice(1).join('\n')}\n`.includes(`\n${block.join('\n')}\n`);
  for (const r of rest) {
    const words = ownWords(r.text);
    if (words && !ownWords(first.text).includes(words) && !has([`\t- ${words}`])) lines.push(`\t- ${words}`);
    const under = r.lines.slice(1);
    if (under.length && !has(under)) lines.push(...under);
  }
  return { ...first, lines };
}

const LOG_WORDS = {
  en: { todo: 'back to todo', 'in-progress': 'in progress', completed: 'done', discarded: 'discarded', commits: 'commits' },
  it: { todo: 'di nuovo da fare', 'in-progress': 'in corso', completed: 'completato', discarded: 'scartato', commits: 'commit' },
};

function checkShas(commits) {
  const shas = [...new Set(commits.map((c) => String(c).trim().toLowerCase()))];
  const bad = shas.find((c) => !/^[0-9a-f]{7,40}$/.test(c));
  if (bad !== undefined) throw Object.assign(new Error('bad-sha'), { sha: bad });
  return shas;
}

// A card of a note that is not a task or issue (a spec, a loose note): only the card moves lanes, on every board that
// holds it (a link by name or by path); the note keeps its frontmatter, except a `status:` it already has (never on
// features and hubs, whose status means something else).
function moveCardOnly(ctx, file, note, kind, status) {
  const canon = nameOf(file);
  const want = lower(canon);
  const list = openBoards(ctx);
  let moved = 0;
  for (const pb of list) {
    for (;;) {
      let hit = null;
      for (const lane of pb.B.lanes) {
        const c = board.cards(lane).find((x) => x.link && (lower(x.link) === want || lower(x.link.split('/').pop()) === want));
        if (c) {
          hit = { lane, c };
          break;
        }
      }
      if (!hit || board.laneStatus(hit.lane.title) === status) break;
      const lines = hit.lane.lines.splice(hit.c.index, board.cardSpan(hit.lane, hit.c.index) - hit.c.index);
      lines[0] = board.cardLine({ checked: status === 'completed', text: movedText(ctx, hit.c.text) });
      board.appendCardLines(board.ensureStatusLane(pb.B, status), lines);
      moved++;
    }
    for (const lane of pb.B.lanes) if (board.cards(lane).some((x) => x.link && lower(x.link.split('/').pop()) === want)) moved = moved || -1;
  }
  if (!moved) throw new Error('not-an-item');
  saveBoards(list);
  if (!['feature', 'project'].includes(kind) && note.data.status !== undefined && note.data.status !== status) {
    fs.writeFileSync(file, frontmatter.setKeys(note.raw, { status, ...(note.data.updated !== undefined ? { updated: today(ctx) } : {}) }));
  }
  afterWrite(ctx);
  return { name: canon, file, cardOnly: kind };
}

// done on a card linked to a note section: the matching open checkbox there is ticked (title first, then file name).
function tickTodo(ctx, note, canon) {
  const m = /\[\[([^\]#|]+)(?:#([^\]|]+))?/.exec(String(note.data.todo || ''));
  if (!m) return {};
  const target = { note: m[1].trim(), heading: (m[2] || 'TODO').trim() };
  let open = [];
  for (const q of [...new Set([note.data.title, canon].filter(Boolean))]) {
    try {
      return { ticked: { ...target, ...notes.tick(ctx, target.note, q, { section: target.heading }) } };
    } catch (e) {
      if (e.open) open = e.open;
      if (e.message === 'ambiguous') break;
      if (!['no-match', 'ambiguous'].includes(e.message)) return { todoOpen: { ...target, open, error: e.message } };
    }
  }
  return { todoOpen: { ...target, open } };
}

function moveItem(ctx, name, status, { commits = [], reason } = {}) {
  if (!board.STATUSES.includes(status)) throw new Error('bad-status');
  const shas = checkShas(commits);
  syncFromBoard(ctx);
  const found = findNote(ctx.vault, name);
  if (!found) throw notFound(ctx.vault, name);
  notPrivate(found);
  claims.check(ctx.vault, found, ctx.agent, ctx.now || new Date());
  const note = readNote(found);
  const kind = kindOf(found, note.data);
  if (!ITEM_KINDS.includes(kind)) {
    if (shas.length || String(reason || '').trim()) throw new Error('card-only-flags');
    return moveCardOnly(ctx, found, note, kind, status);
  }
  const file = found;
  const canon = nameOf(file);
  const list = openBoards(ctx);
  const removed = removeCards(list, canon);
  const lines = removed ? removed.lines.slice() : [board.cardLine({ checked: false, text: `[[${canon}]]` })];
  const text = !removed ? backText(ctx, canon, note.data.title) : note.data.status === status ? removed.text : movedText(ctx, removed.text);
  lines[0] = board.cardLine({ checked: status === 'completed', text });
  board.appendCardLines(board.ensureStatusLane(boardEntry(ctx, list, projectOfNote(file, note.data)).B, status), lines);
  saveBoards(list);
  const already = note.data.status === status ? { already: true, ...(note.data.completed_at ? { since: note.data.completed_at } : {}) } : {};
  let changed = applyStatus(ctx, note, status);
  if (shas.length) {
    const own = Array.isArray(note.data.commits) ? note.data.commits.map(String) : note.data.commits ? [String(note.data.commits)] : [];
    const all = [...new Set([...own, ...shas])];
    if (all.length !== own.length) {
      note.data.commits = all;
      changed = true;
    }
  }
  if (changed) writeNote(ctx, file, note);
  const why = String(reason || '').replace(/\s+/g, ' ').trim();
  if (shas.length || why) {
    const w = LOG_WORDS[ctx.lang] || LOG_WORDS.en;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    notes.insertInSection(lines, 'Log', `- ${today(ctx)} — ${w[status]}${shas.length ? ` (${w.commits} ${shas.join(', ')})` : ''}${why ? `: ${why}` : ''}`);
    fs.writeFileSync(file, lines.join('\n'));
  }
  const todo = status === 'completed' ? tickTodo(ctx, note, canon) : {};
  afterWrite(ctx);
  const stage = status === 'completed' ? unproven(note) : null;
  return { name: canon, file, ...already, ...(stage ? { unproven: stage } : {}), ...todo };
}

// How far the work of a card is proven: written, built, tested, live. From tested on it needs a proof, kept in the Log.
const STAGES = ['written', 'built', 'tested', 'live'];
const PROVEN = STAGES.indexOf('tested');
const STAGE_WORDS = {
  en: { stage: 'stage' },
  it: { stage: 'stadio' },
};

function setStage(ctx, name, stage, { proof } = {}) {
  if (!STAGES.includes(stage)) throw new Error('bad-stage');
  const why = String(proof || '').replace(/\s+/g, ' ').trim();
  if (STAGES.indexOf(stage) >= PROVEN && !why) throw Object.assign(new Error('stage-needs-proof'), { stage });
  syncFromBoard(ctx);
  const { file, note } = requireItem(ctx, name);
  claims.check(ctx.vault, file, ctx.agent, ctx.now || new Date());
  note.data.stage = stage;
  writeNote(ctx, file, note);
  const w = STAGE_WORDS[ctx.lang] || STAGE_WORDS.en;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  notes.insertInSection(lines, 'Log', `- ${today(ctx)} — ${w.stage}: ${stage}${why ? ` — ${why}` : ''}`);
  fs.writeFileSync(file, lines.join('\n'));
  afterWrite(ctx);
  return { name: nameOf(file), file, stage };
}

// Closed, but its stage says nobody tried it.
const unproven = (note) => (STAGES.includes(note.data.stage) && STAGES.indexOf(note.data.stage) < PROVEN ? note.data.stage : null);

function setBlocked(ctx, name, blocked) {
  syncFromBoard(ctx);
  const { file, note } = requireItem(ctx, name);
  claims.check(ctx.vault, file, ctx.agent, ctx.now || new Date());
  const own = note.data.tags;
  const tags = (Array.isArray(own) ? own : typeof own === 'string' && own.trim() ? [own.trim()] : []).filter((t) => t !== 'status/blocked');
  if (blocked) tags.push('status/blocked');
  note.data.blocked = !!blocked;
  note.data.tags = tags;
  writeNote(ctx, file, note);
  afterWrite(ctx);
  return { name: nameOf(file), file };
}

function moveToArchive(ctx, file) {
  const dir = archiveDir(ctx.vault, file);
  fs.mkdirSync(dir, { recursive: true });
  let dest = path.join(dir, path.basename(file));
  for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, `${nameOf(file)} (${n}).md`);
  return git.moveFile(file, dest);
}

function deleteItem(ctx, name) {
  syncFromBoard(ctx);
  const { file } = requireItem(ctx, name);
  claims.check(ctx.vault, file, ctx.agent, ctx.now || new Date());
  const list = openBoards(ctx);
  removeCards(list, nameOf(file));
  saveBoards(list);
  const dest = moveToArchive(ctx, file);
  require('./taken').drop(ctx.vault, file);
  afterWrite(ctx);
  return dest;
}

function itemInfo(file) {
  const { data } = readNote(file);
  return {
    name: nameOf(file),
    kind: kindOf(file, data),
    status: data.status || '',
    blocked: data.blocked === true,
    stage: STAGES.includes(data.stage) ? data.stage : null,
    project: projectOfNote(file, data),
    feature: unwrapLink(data.feature),
    file,
  };
}

function listItems(ctx, { kind, status, project, blocked } = {}) {
  const wantProject = project ? lower(projectName(project)) : null;
  return itemFiles(ctx.vault)
    .map(itemInfo)
    .filter((i) => ITEM_KINDS.includes(i.kind))
    .filter((i) => !kind || i.kind === kind)
    .filter((i) => !status || i.status === status)
    .filter((i) => !wantProject || (i.project && lower(i.project) === wantProject))
    .filter((i) => blocked === undefined || i.blocked === blocked)
    .sort((a, b) => (LIST_ORDER.indexOf(a.status) - LIST_ORDER.indexOf(b.status)) || a.name.localeCompare(b.name));
}

function sectionOf(body, heading) {
  const lines = body.split('\n');
  const want = lower(heading.trim());
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && lower(l.replace(/^#+\s+/, '').trim()) === want);
  if (start < 0) return null;
  const level = /^#+/.exec(lines[start])[0].length;
  let end = start + 1;
  while (end < lines.length && !(/^#{1,6}\s/.test(lines[end]) && /^#+/.exec(lines[end])[0].length <= level)) end++;
  return lines.slice(start, end).join('\n').trimEnd();
}

function truncate(text, maxChars) {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… (truncated, ${text.length - maxChars} more chars)`;
}

function showNote(ctx, file, { section, maxChars = 4000 } = {}) {
  const { data, body } = readNote(file);
  const info = { ...itemInfo(file), kind: kindOf(file, data) };
  const bits = [info.name, info.kind];
  if (data.status) bits.push(data.status);
  if (data.lifecycle) bits.push(data.lifecycle);
  if (info.stage) bits.push(info.stage);
  if (info.blocked) bits.push('blocked');
  if (info.project) bits.push(`project ${info.project}`);
  if (info.feature) bits.push(`feature ${info.feature}`);
  bits.push(path.relative(ctx.vault, file).replace(/\\/g, '/'));
  let content = body.trim();
  if (section) {
    const s = sectionOf(body, section);
    if (s === null) {
      const heads = body.split('\n').filter((l) => /^#{2,6}\s/.test(l)).map((l) => l.replace(/^#+\s+/, ''));
      content = `(no section "${section}"; sections: ${heads.join(', ') || 'none'})`;
    } else content = s;
  }
  return `${bits.join(' · ')}\n\n${truncate(content, maxChars)}`;
}

function showItem(ctx, name, opts = {}) {
  const file = findNote(ctx.vault, name);
  if (!file) throw notFound(ctx.vault, name);
  return showNote(ctx, file, opts);
}

function archiveDone(ctx, now = new Date(), days = 14) {
  syncFromBoard(ctx);
  const cutoff = now.getTime() - days * 86400000;
  const idx = scanNotes(ctx.vault);
  const list = openBoards(ctx);
  const picked = [];
  for (const pb of list) {
    for (const lane of pb.B.lanes) {
      const status = board.laneStatus(lane.title);
      if (status !== 'completed' && status !== 'discarded') continue;
      for (const card of board.cards(lane)) {
        const file = card.link && idx.get(lower(card.link));
        if (!file || isPrivate(file)) continue;
        const done = parseYmd(readNote(file).data.completed_at);
        if (done && done.getTime() < cutoff) picked.push({ pb, file, name: nameOf(file) });
      }
    }
  }
  if (!picked.length) return [];
  const archFile = path.join(ctx.vault, '90_Archive', 'Plan Archive.md');
  const archText = fs.existsSync(archFile) ? fs.readFileSync(archFile, 'utf8') : board.emptyArchiveBoard();
  const arch = board.parseBoard(archText);
  for (const p of picked) {
    const removed = board.removeCardByLink(p.pb.B, p.name);
    if (removed) board.appendCardLines(board.ensureLane(arch, nameOf(p.pb.file)), removed.lines);
  }
  saveBoards(list);
  fs.mkdirSync(path.dirname(archFile), { recursive: true });
  fs.writeFileSync(archFile, board.serializeBoard(arch));
  for (const f of new Set(picked.map((p) => p.file))) moveToArchive(ctx, f);
  afterWrite(ctx);
  return [...new Set(picked.map((p) => p.name))];
}

module.exports = {
  hasStockState,
  KINDS, ITEM_KINDS, planItem, planNote, addNote, resolveLink, noteName, projectName, itemDir, archiveDir, scanNotes, findNote, findNotes, notFound, todoLink, itemFiles, readNote, writeNote,
  kindOf, projectOfNote, syncFromBoard, conflictLine, addItem, addFeature, addProjectHub, addPostmortem, moveItem, setStage, STAGES, setBlocked, deleteItem, listItems, showItem,
  showNote, sectionOf, truncate, archiveDone, moveToArchive, openBoards, saveBoards, removeCards, today,
};
