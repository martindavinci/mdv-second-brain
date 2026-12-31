'use strict';
// What is live now (`brain live`): a line per release in a note of 10_Notes, so "what is online?" has one answer. The
// last line of a component, in a place, is what is there; going back to an old version is one more line.
const reg = require('./registers');
const tasks = require('./tasks');

const fail = (code, extra) => Object.assign(new Error(code), extra);
const lower = (s) => String(s || '').toLowerCase();

function read(e) {
  const at = e.text.lastIndexOf('@');
  return at > 0 ? { ...e, component: e.text.slice(0, at), version: e.text.slice(at + 1) } : null;
}

const list = (ctx, { project, all = false } = {}) => reg.list(ctx, 'live', { project, all }).map(read).filter(Boolean);

function now(ctx, opts) {
  const last = new Map();
  for (const e of list(ctx, opts)) {
    const key = [e.project, e.component, e.on].map(lower).join('\n');
    // the one said last goes last
    last.delete(key);
    last.set(key, e);
  }
  return [...last.values()];
}

function add(ctx, what, { commits = [], cards = [], on, note, project }) {
  const m = /^(@?[^\s@]+)@([^\s@]+)$/.exec(String(what).trim());
  if (!m) throw fail('bad-live', { text: what });
  const bad = commits.find((c) => !/^[0-9a-f]{7,64}$/i.test(c));
  if (bad) throw fail('bad-sha', { sha: bad });
  const links = cards.map((c) => {
    const file = tasks.findNote(ctx.vault, c);
    if (!file) throw tasks.notFound(ctx.vault, c);
    return `[[${require('node:path').basename(file, '.md')}]]`;
  });
  return reg.add(ctx, 'live', `${m[1]}@${m[2]}`, { on, commit: commits.join(', '), cards: links.join(', '), note, project });
}

// The component is not there any more: its lines are closed, and stay in the note.
function off(ctx, component, { on, note, project }) {
  const all = list(ctx, { project });
  const own = all.filter((e) => lower(e.component) === lower(component) && (on === undefined || lower(e.on) === lower(on)));
  if (!own.length) throw fail('not-live', { component, names: [...new Set(all.map((e) => e.component))] });
  const projects = [...new Set(own.map((e) => e.project || 'no project'))];
  if (projects.length > 1) throw fail('live-projects', { component, projects });
  for (const e of own) reg.close(ctx, 'live', `#${e.n}`, note);
  return own;
}

const name = (e) => `${e.component}@${e.version}${e.on ? ` on ${e.on}` : ''}`;
const text = (e) => `- ${name(e)} — ${e.date}${e.project ? ` (${e.project})` : ''}${e.commit ? `, commit ${e.commit}` : ''}${e.cards ? `, ${e.cards}` : ''}${e.note ? ` — ${e.note}` : ''}${e.open ? '' : ' [not there any more]'}`;

// For the start of a session: what is live of its project.
function line(ctx, project, max = 5) {
  // every start of a session asks: only the list's own name is looked at
  if (!project || !reg.pathOf(ctx, 'live')) return null;
  const all = now(ctx, { project });
  return all.length ? `live: ${all.slice(-max).map((e) => `${name(e)} (${e.date})`).join(', ')}${all.length > max ? `, +${all.length - max} more` : ''} — \`live\` has commits and cards` : null;
}

module.exports = { add, off, list, now, text, line };
