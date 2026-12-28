'use strict';
// Obsidian Kanban board. Everything is kept as raw lines so a hand-edited board round-trips byte for byte.

const LANES = { todo: 'ToDo', 'in-progress': 'In Progress', completed: 'Completed', discarded: 'Discarded' };
const STATUSES = Object.keys(LANES);
const SYNONYMS = {
  todo: 'todo', 'to do': 'todo', 'to-do': 'todo',
  'in progress': 'in-progress', 'in-progress': 'in-progress', doing: 'in-progress', wip: 'in-progress',
  completed: 'completed', done: 'completed',
  discarded: 'discarded',
};
const CARD = /^- \[( |x|X)\] (.*)$/;
const SETTINGS = '%% kanban:settings';

function emptyBoard() {
  return '---\n\nkanban-plugin: board\n\n---\n\n' + STATUSES.map((s) => `## ${LANES[s]}\n\n`).join('') + SETTINGS + '\n```\n{"kanban-plugin":"board"}\n```\n%%\n';
}

// Boards saved with CRLF (git autocrlf on Windows) parse the same and are written back with CRLF.
function parseBoard(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol).map((l) => (eol === '\n' ? l : l.replace(/\r$/, '')));
  let tailAt = lines.findIndex((l) => l.startsWith(SETTINGS));
  if (tailAt < 0) tailAt = lines.length;
  const starts = [];
  for (let i = 0; i < tailAt; i++) if (lines[i].startsWith('## ')) starts.push(i);
  const headEnd = starts.length ? starts[0] : tailAt;
  const lanes = starts.map((s, k) => ({
    title: lines[s].slice(3).trim(),
    rawTitle: lines[s],
    lines: lines.slice(s + 1, k + 1 < starts.length ? starts[k + 1] : tailAt),
  }));
  return {
    head: lines.slice(0, headEnd).join('\n'),
    headCount: headEnd,
    lanes,
    tail: tailAt < lines.length ? lines.slice(tailAt).join('\n') : null,
    eol,
  };
}

function serializeBoard(b) {
  const out = [];
  if (b.headCount !== 0) out.push(...b.head.split('\n'));
  for (const lane of b.lanes) out.push(lane.rawTitle || `## ${lane.title}`, ...lane.lines);
  if (b.tail !== null && b.tail !== undefined) out.push(...b.tail.split('\n'));
  return out.join(b.eol || '\n');
}

// The note a card points to; a date the Kanban plugin keeps as a link (`@[[2026-06-01]]`) and an embed are not one.
const LINK = /(?<![@!])\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/;

function linkOf(text) {
  const m = LINK.exec(text);
  return m ? m[1].trim() : null;
}

const DATE = /@\{(\d{4}-\d{2}-\d{2})\}|@\[\[(\d{4}-\d{2}-\d{2})\]\]/;
// an Obsidian tag holds at least one character that is not a digit ("#12" is a number)
const TAG = '#(?=[\\p{L}\\p{N}_/-]*[\\p{L}_/-])[\\p{L}\\p{N}_/-]+';
const TRAILING = new RegExp(`^(.*?\\S)((?:\\s+(?:@@?\\{[^}]*\\}|@\\[\\[[^\\]]*\\]\\]|${TAG}))+)\\s*$`, 'u');

// "New shop @{2026-06-01} #fix" → the title and the dates and tags that end the card.
function splitMeta(text) {
  const m = TRAILING.exec(text);
  return m ? { title: m[1], meta: m[2] } : { title: text, meta: '' };
}

// The card with this date (`@{YYYY-MM-DD}`): the one it has is replaced where it is, else it goes at the end. A
// date written in another format (the Kanban plugin lets one choose) is left as it is.
function setDate(text, day) {
  if (!DATE.test(text) && /(?<!@)@\{[^}]*\}/.test(text)) return text;
  if (!DATE.test(text)) return `${text.trimEnd()} @{${day}}`;
  return text.replace(DATE, (all) => (all.startsWith('@{') ? `@{${day}}` : `@[[${day}]]`));
}

function cards(lane) {
  const out = [];
  lane.lines.forEach((line, index) => {
    const m = CARD.exec(line);
    if (m) out.push({ index, checked: m[1] !== ' ', text: m[2], link: linkOf(m[2]) });
  });
  return out;
}

const isSubLine = (l) => l !== undefined && /^\s+\S/.test(l);

// Where the card ends: its line and what is indented under it, also past blank lines.
function cardSpan(lane, index) {
  let end = index + 1;
  for (;;) {
    let next = end;
    while (next < lane.lines.length && !lane.lines[next].trim()) next++;
    if (!isSubLine(lane.lines[next])) return end;
    end = next + 1;
  }
}

// "In Progress (5)" (the Kanban plugin keeps a lane's limit in its title) → "In Progress".
const laneName = (title) => String(title).replace(/\s*\(\d+\)\s*$/, '').trim();

function laneStatus(title) {
  return SYNONYMS[laneName(title).toLowerCase()] || null;
}

function findLaneByStatus(b, status) {
  return b.lanes.find((l) => laneStatus(l.title) === status) || null;
}

function cardLine({ checked, text }) {
  return `- [${checked ? 'x' : ' '}] ${text}`;
}

// Inserts a card (its line plus any sub-lines) after the last card of the lane.
function appendCardLines(lane, lines) {
  const all = cards(lane);
  if (all.length) {
    lane.lines.splice(cardSpan(lane, all[all.length - 1].index), 0, ...lines);
    return;
  }
  // the Kanban plugin's "**Complete**" lane marker stays above the cards
  const complete = lane.lines.findIndex((l) => l.trim() === '**Complete**');
  let at = 1;
  if (complete >= 0) at = complete + 1;
  else if (lane.lines[0] !== '') lane.lines.unshift('');
  lane.lines.splice(at, 0, ...lines);
  const rest = lane.lines.slice(at + lines.length);
  if (rest[0] !== '') lane.lines.splice(at + lines.length, 0, '');
}

function appendCard(lane, card) {
  appendCardLines(lane, [cardLine(card)]);
}

function ensureLane(b, title) {
  const found = b.lanes.find((l) => l.title === title);
  if (found) return found;
  const lane = { title, rawTitle: `## ${title}`, lines: [''] };
  const last = b.lanes[b.lanes.length - 1];
  if (last && last.lines[last.lines.length - 1] !== '') last.lines.push('');
  b.lanes.push(lane);
  return lane;
}

function ensureStatusLane(b, status) {
  return findLaneByStatus(b, status) || ensureLane(b, LANES[status]);
}

function removeCardByLink(b, link) {
  const want = String(link).toLowerCase();
  for (const lane of b.lanes) {
    for (const c of cards(lane)) {
      if (c.link && c.link.toLowerCase() === want) {
        const removed = lane.lines.splice(c.index, cardSpan(lane, c.index) - c.index);
        return { checked: c.checked, text: c.text, lines: removed };
      }
    }
  }
  return null;
}

function emptyArchiveBoard() {
  return '---\n\nkanban-plugin: board\n\n---\n\n' + SETTINGS + '\n```\n{"kanban-plugin":"board"}\n```\n%%\n';
}

module.exports = {
  LANES, STATUSES, emptyBoard, emptyArchiveBoard, parseBoard, serializeBoard, cards, laneName, laneStatus, findLaneByStatus,
  appendCard, appendCardLines, ensureLane, ensureStatusLane, removeCardByLink, cardLine, linkOf, cardSpan,
  LINK, DATE, TAG, splitMeta, setDate,
};
