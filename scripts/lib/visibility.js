'use strict';
// Do the lists agree on what may be seen? For each place notes are shown or taken from: how many it lists, how many it
// leaves out, and what is there against the rule. Counts, categories and reasons only, never a name or a path. Names,
// links and lists are looked at; a private note is never opened. Reads only.
const fs = require('node:fs');
const path = require('node:path');
const { isPrivate, isLeftover } = require('./names');
const tasks = require('./tasks');

const lower = (s) => String(s).normalize('NFC').toLowerCase();
const fresh = (sources = 0, excluded = 0) => ({ sources, excluded, outOfScope: 0, inconsistent: 0, reasons: {} });

function add(surface, field, reason, n) {
  if (!n) return;
  surface[field] += n;
  surface.reasons[reason] = (surface.reasons[reason] || 0) + n;
}

// Every note of the vault by path, the archive too; nothing is opened.
function everyNote(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) everyNote(full, out);
    else if (e.name.endsWith('.md')) out.push(full);
  }
  return out;
}

// What versions up to 0.16.0 made of private notes, still there: { files, tracked } (tracked null when git cannot say).
function leftovers(repo, vault, files = everyNote(vault)) {
  const out = { files: files.filter(isLeftover).length, tracked: null };
  const git = require('./git');
  try {
    if (repo && git.available() && git.toplevel(repo.repo)) out.tracked = git.trackedPrivate(repo.repo, repo.pathspec).filter(isLeftover).length;
  } catch {}
  return out;
}

function check(ctx, { repo, publicSettings }) {
  const { vault } = ctx;
  const files = everyNote(vault);
  const hidden = files.filter((f) => isPrivate(f));
  const unchecked = [];
  // a private note's name, also as it was before the note became private
  const names = new Set(files.map((f) => lower(path.basename(f, '.md'))));
  const privateLink = (target) => {
    const n = lower(target.split('/').pop().replace(/\.md$/i, ''));
    return isPrivate(n) || (!names.has(n) && names.has(`${n}.local`));
  };
  const linksIn = (text) => require('./health').linksOf(text).filter((l) => privateLink(l.target)).length;
  const taken = (list, skipped) => {
    const s = fresh(list.length, skipped);
    add(s, 'outOfScope', 'private-listed', list.filter((f) => isPrivate(f)).length);
    return s;
  };
  const inFolders = (f) => ['Tasks', 'Issues'].includes(path.basename(path.dirname(f)));
  const under = (f, top) => path.relative(vault, f).split(path.sep)[0] === top;
  const surface = (name, look) => {
    try {
      return look();
    } catch (e) {
      // the message may hold a path
      unchecked.push({ surface: name, why: `could not be read (${e.code || 'error'})` });
      return fresh();
    }
  };

  const surfaces = {};
  surfaces.context = surface('context', () => taken(tasks.itemFiles(vault), hidden.filter((f) => !under(f, '90_Archive') && inFolders(f)).length));
  surfaces.search = surface('search', () => taken(require('./retrieve').searchable(vault, true), hidden.filter((f) => !under(f, '80_Assets')).length));
  surfaces.recap = surface('recap', () => taken(require('./recap').itemNotes(vault), hidden.filter(inFolders).length));
  surfaces.indexes = surface('indexes', () => {
    const s = fresh();
    const { GENERATED } = require('./indexes');
    const markers = require('./markers');
    // Home and the hubs hold text of the user too: only the sections the plugin writes are its own
    const written = (text) => (GENERATED.test(text) ? text : ['projects', 'in-progress', 'decisions', 'project-index'].map((n) => markers.getSection(text, n) || '').join('\n'));
    const look = (file, planned) => {
      s.sources++;
      add(s, 'outOfScope', 'would-link-private', linksIn(written(planned)));
      if (fs.existsSync(file)) add(s, 'inconsistent', 'links-private', linksIn(written(fs.readFileSync(file, 'utf8'))));
    };
    require('./indexes').rebuildIndexes(ctx, { put: look });
    require('./home').rebuildHome(ctx, { put: look });
    return s;
  });
  surfaces.boards = surface('boards', () => {
    const s = fresh();
    const board = require('./board');
    for (const b of tasks.openBoards(ctx)) {
      s.sources++;
      for (const lane of b.B.lanes) add(s, 'inconsistent', 'links-private', board.cards(lane).filter((c) => c.link && privateLink(c.link)).length);
    }
    return s;
  });
  surfaces.logs = surface('logs', () => {
    const s = fresh(files.filter((f) => / — Log\.md$/.test(f) && !isPrivate(f)).length);
    add(s, 'outOfScope', 'private-leftover', files.filter(isLeftover).length);
    return s;
  });
  surfaces.publicBoard = surface('publicBoard', () => {
    const s = fresh();
    const pub = require('./publicboard');
    // turned off, but what was published is still out there
    if (!publicSettings.on && !pub.anyPublished(vault)) return { ...s, off: true };
    const before = hidden.map((f) => path.basename(f, '.md').replace(/\.local(?: — Log| \(\d+\))?$/, '')).filter((n) => !names.has(lower(n)));
    const all = pub.visibility(ctx, publicSettings, before);
    if (publicSettings.on) {
      Object.assign(s, { sources: all.shown.length, excluded: all.hidden });
      add(s, 'outOfScope', 'private-listed', all.shown.filter((c) => c.link && privateLink(c.link)).length);
      add(s, 'outOfScope', 'looks-secret', all.secrets);
    } else s.off = true;
    add(s, 'inconsistent', 'published-now-hidden', all.stillPublished);
    if (all.unknown) unchecked.push({ surface: 'publicBoard', why: `${all.unknown} page${all.unknown === 1 ? '' : 's'} published before its cards were kept: whether it shows one hidden since cannot be said` });
    return s;
  });
  surfaces.git = surface('git', () => {
    const git = require('./git');
    const s = fresh();
    const no = !repo ? 'not used for this vault' : !git.available() ? 'not available' : !git.toplevel(repo.repo) ? 'no repository yet' : null;
    if (no) {
      unchecked.push({ surface: 'git', why: no });
      return s;
    }
    add(s, 'outOfScope', 'tracked', git.trackedPrivate(repo.repo, repo.pathspec).length);
    add(s, 'inconsistent', 'in-history', git.privateInHistory(repo.repo, repo.pathspec));
    if (git.isShallow(repo.repo)) unchecked.push({ surface: 'git', why: 'only part of the history is here' });
    return s;
  });
  const ok = Object.values(surfaces).every((s) => !s.outOfScope && !s.inconsistent);
  return { ok, complete: !unchecked.length, surfaces, unchecked };
}

const SAID = {
  'private-listed': 'private notes in the list',
  'would-link-private': 'links to a private note the next index would write',
  'links-private': 'links to a private note',
  'private-leftover': 'files older versions made from a private note',
  'looks-secret': 'cards that look like they hold a password or a key',
  'published-now-hidden': 'cards on a published page that are hidden now: make and publish it again',
  tracked: 'private files git tracks',
  'in-history': 'private files in the history of git',
};
const LABEL = { context: 'agent context', search: 'search', recap: 'recap', indexes: 'indexes and Home', boards: 'boards', logs: 'logs', publicBoard: 'public board', git: 'git' };

function lines(v) {
  const out = [];
  for (const [name, s] of Object.entries(v.surfaces)) {
    const why = Object.entries(s.reasons).map(([r, n]) => `${n} ${SAID[r]}`);
    if (s.off && !why.length) out.push(`${LABEL[name]}: off`);
    else if (why.length) out.push(`${LABEL[name]}${s.off ? ' (off)' : ''}: ${why.join('; ')}`);
    else if (!v.unchecked.some((u) => u.surface === name)) out.push(`${LABEL[name]}: ok${s.sources || s.excluded ? ` (${s.sources} listed${s.excluded ? `, ${s.excluded} left out` : ''})` : ''}`);
  }
  out.push(...v.unchecked.map((u) => `not checked: ${LABEL[u.surface]}, ${u.why}`));
  out.push('names, links and lists only: text copied out of a private note is not looked for');
  return out;
}

module.exports = { check, leftovers, lines };
