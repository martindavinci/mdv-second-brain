'use strict';
// Numbers several sessions share (`brain number`): ids, maps, versions of a protocol. A line per range taken, in a note of
// 10_Notes; taken under the vault's lock, so two sessions never hold the same one. A series is of the workspace: the
// projects that use the same numbers see the same line.
const fs = require('node:fs');
const path = require('node:path');
const reg = require('./registers');
const tasks = require('./tasks');
const { shortId } = require('./daily');

const fail = (code, extra) => Object.assign(new Error(code), extra);
const LINE = /^(.+?) (\d+)(?:\s?[-\u2013\u2014]\s?(\d+))?$/;
const lower = (s) => s.normalize('NFC').toLowerCase();
const rangeOf = (a, b) => (a === b ? `${a}` : `${a}-${b}`);

// A range as the plugin writes it. "map 11 to 30" and "map 30-11" are somebody's own way: read by a person, not guessed.
function clear(text) {
  const m = LINE.exec(text);
  return m && !(m[3] !== undefined && Number(m[3]) < Number(m[2])) && !/ \d+ ?\D{1,4}$/.test(m[1]) ? m : null;
}

function entries(ctx) {
  return reg.list(ctx, 'numbers').flatMap((e) => {
    const m = clear(e.text);
    if (!m) return [];
    const from = Number(m[2]);
    return [{ ...e, series: m[1], from, to: m[3] === undefined ? from : Number(m[3]) }];
  });
}

function parseRange(text) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(text).trim());
  const from = m && Number(m[1]);
  const to = m && (m[2] === undefined ? from : Number(m[2]));
  if (!m || to < from || !Number.isSafeInteger(to + 1)) throw fail('bad-range', { text });
  return { from, to };
}

// The lines of the list nobody can read a range from: written by hand, another way.
function odd(ctx) {
  const file = reg.pathOf(ctx, 'numbers');
  if (!file) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^\s*[-*+] /.test(l) && !/^\s*[-*+] \[[xX]\]/.test(l)).filter((l) => {
    const e = reg.parseLine('numbers', l);
    return !e || !clear(e.text);
  });
}

// The entries of a series, its next number and the free ranges below it.
function look(ctx, series) {
  const name = String(series).replace(/\s+/g, ' ').trim();
  const all = entries(ctx);
  // a number may be in use there: better none than one twice
  const doubt = odd(ctx).find((l) => lower(l).includes(lower(name)));
  if (name && doubt) throw fail('number-unread', { line: doubt.trim(), series: name });
  const own = all.filter((e) => lower(e.series) === lower(name)).sort((a, b) => a.from - b.from);
  const gaps = [];
  let next = own.length ? own[0].from : null;
  for (const e of own) {
    if (e.from > next) gaps.push([next, e.from - 1]);
    next = Math.max(next, e.to + 1);
  }
  return { series: own.length ? own[0].series : name, next, gaps, entries: own, known: [...new Map(all.map((e) => [lower(e.series), e.series])).values()] };
}

function known(ctx, series) {
  const s = look(ctx, series);
  if (!s.entries.length) throw fail('no-series', { series: s.series, known: s.known });
  return s;
}

function take(ctx, series, { range, count = 1, use, project }) {
  const s = range === undefined ? known(ctx, series) : look(ctx, series);
  if (!s.series || /^\d+(-\d+)?$/.test(s.series)) throw fail('bad-series', { series: s.series });
  const { from, to } = range === undefined ? { from: s.next, to: s.next + count - 1 } : parseRange(range);
  const hit = s.entries.find((e) => e.from <= to && from <= e.to);
  if (hit) throw fail('number-taken', { series: s.series, range: rangeOf(hit.from, hit.to), use: hit.for, session: hit.session, date: hit.date, next: s.next });
  const note = tasks.findNote(ctx.vault, use);
  const r = reg.add(ctx, 'numbers', `${s.series} ${rangeOf(from, to)}`, { for: note ? `[[${path.basename(note, '.md')}]]` : use, session: ctx.sid ? shortId(ctx.sid) : undefined, project });
  return { ...r, series: s.series, from, to, created: !s.entries.length };
}

// Gives a whole entry back.
function free(ctx, series, range, note) {
  const { from, to } = parseRange(range);
  const s = known(ctx, series);
  const e = s.entries.find((x) => x.from === from && x.to === to);
  if (!e) throw fail('no-range', { series: s.series, range: rangeOf(from, to), taken: s.entries.map((x) => rangeOf(x.from, x.to)) });
  return { ...reg.close(ctx, 'numbers', `#${e.n}`, note), session: e.session, series: s.series, from, to };
}

const text = (e) => `- ${e.series} ${rangeOf(e.from, e.to)} — ${e.date}, for ${e.for || '?'}${e.session ? `, session ${e.session}` : ''}${e.project ? ` (${e.project})` : ''}`;
const gapsLine = (s) => (s.gaps.length ? `free below it: ${s.gaps.slice(0, 5).map(([a, b]) => rangeOf(a, b)).join(', ')}${s.gaps.length > 5 ? `, +${s.gaps.length - 5} more` : ''}` : null);

module.exports = { entries, look, known, take, free, text, rangeOf, gapsLine };
