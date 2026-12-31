'use strict';
// Words that must not leave this machine or this vault (`brain keep-out`): a client, a project, a game nobody knows yet.
// The list is kept with the configuration of the machine, never in the vault or in a repo: there it would itself be the
// thing it keeps out. Looked for in what `commit` adds to the vault, in what is exported for others, and in a repo.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const git = require('./git');
const { normalize } = require('./paths');
const { writeWhole } = require('./files');

const CHUNK = 8 * 1024 * 1024;
// a file git calls binary: past this it is not read, and that is said
const MAX_BLOB = 5 * 1024 * 1024;
const MAX_BLOBS = 256 * 1024 * 1024;
const fail = (code, extra) => Object.assign(new Error(code), extra);
const fileOf = (globalFile) => path.join(path.dirname(globalFile), 'keep-out.json');
const same = (a, b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
const clean = (w) => String(w).normalize('NFC').replace(/\s+/g, ' ').trim();

// The lists by vault. One that cannot be read is an error: no list would let everything through.
function readAll(globalFile) {
  let text;
  try {
    text = fs.readFileSync(fileOf(globalFile), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  try {
    const d = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (d && typeof d === 'object' && !Array.isArray(d)) return d;
  } catch {}
  throw fail('keep-out-unreadable', { file: fileOf(globalFile) });
}

// A vault is known by a number kept in its .brain, so that its list is found again when the folder is moved or renamed.
const idFile = (vault) => path.join(vault, '.brain', 'keep-out-id');

function keyOf(vault, all) {
  try {
    const id = fs.readFileSync(idFile(vault), 'utf8').trim();
    if (id && all[id]) return id;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return Object.keys(all).find((k) => all[k] && typeof all[k].vault === 'string' && normalize(all[k].vault) === normalize(vault));
}

function own(globalFile, vault) {
  const all = readAll(globalFile);
  const key = keyOf(vault, all);
  if (key === undefined) return { words: [], workspaces: false };
  const e = all[key];
  const good = e && typeof e === 'object' && Array.isArray(e.words) && e.words.every((w) => typeof w === 'string' && clean(w)) && (e.workspaces === undefined || typeof e.workspaces === 'boolean');
  if (!good) throw fail('keep-out-unreadable', { file: fileOf(globalFile) });
  return { words: e.words, workspaces: e.workspaces === true };
}

// Lists of vaults that are not where they were (a moved vault that lost its .brain): said, never used by themselves.
function lost(globalFile, vault) {
  const all = readAll(globalFile);
  const mine = keyOf(vault, all);
  return Object.keys(all).filter((k) => k !== mine && all[k] && typeof all[k].vault === 'string' && !fs.existsSync(all[k].vault)).map((k) => all[k].vault);
}

// The file is of the machine, so the lock is too: sessions of two vaults may write it at once.
function change(globalFile, vault, fn) {
  const shared = path.join(path.dirname(fileOf(globalFile)), 'state');
  return require('./lock').withLock(shared, () => {
    const all = readAll(globalFile);
    const mine = own(globalFile, vault);
    fn(mine);
    let key = keyOf(vault, all);
    if (mine.words.length || mine.workspaces) {
      if (key === undefined) key = crypto.randomUUID();
      fs.mkdirSync(path.dirname(idFile(vault)), { recursive: true });
      writeWhole(idFile(vault), `${key}\n`);
      all[key] = { vault, words: mine.words, ...(mine.workspaces ? { workspaces: true } : {}) };
    } else if (key !== undefined) delete all[key];
    writeWhole(fileOf(globalFile), JSON.stringify(all, null, 2) + '\n');
    return mine;
  });
}

function add(globalFile, vault, words, { workspaces = false } = {}) {
  const wanted = words.map(clean);
  for (const w of wanted) if ((w.match(/[\p{L}\p{N}]/gu) || []).length < 2) throw fail('keep-out-short', { word: w });
  return change(globalFile, vault, (m) => {
    for (const w of wanted) if (!m.words.some((x) => same(x, w))) m.words.push(w);
    if (workspaces) m.workspaces = true;
  });
}

function remove(globalFile, vault, words, { workspaces = false } = {}) {
  return change(globalFile, vault, (m) => {
    for (const w of words.map(clean)) {
      const at = m.words.findIndex((x) => same(x, w));
      if (at < 0) throw fail('keep-out-none', { word: w });
      m.words.splice(at, 1);
    }
    if (workspaces) m.workspaces = false;
  });
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A word is found whole, in any case, whatever is between its parts ("big corp": BigCorp, big-corp, also on two lines);
// "abc*" also at the start of a longer one.
function matcher(word) {
  const open = word.endsWith('*');
  const body = clean(open ? word.slice(0, -1) : word).split(' ').map(esc).join('[-_\\s]{0,8}');
  return { word, re: new RegExp(`(?<![\\p{L}\\p{N}])${body}${open ? '' : '(?![\\p{L}\\p{N}])'}`, 'giu') };
}

// This machine's home folder however it is written: slashes either way, single or doubled, the drive as Git Bash or WSL say
// it, or with every sign turned into a dash, as tools name a folder after a path.
function homeMatcher(home) {
  if (!home) return null;
  const drive = /^([A-Za-z]):/.exec(home);
  const names = home.replace(/^[A-Za-z]:/, '').split(/[\\/]+/).filter(Boolean);
  if (!names.length) return null;
  const start = drive ? `(?:${drive[1]}:|/${drive[1]}|/mnt/${drive[1]})` : '';
  const forms = [`${start}[\\\\/]{1,4}${names.map(esc).join('[\\\\/]{1,4}')}`];
  if (names.length > 1) forms.push(`${drive ? `${drive[1]}-` : ''}-${names.map((n) => esc(n.replace(/[^\p{L}\p{N}]/gu, '-'))).join('-')}`);
  return { word: 'home folder', re: new RegExp(`(?<![\\p{L}\\p{N}.])(?:${forms.join('|')})(?![\\p{L}\\p{N}])`, 'giu') };
}

// What to look for in a vault's name: its words, and the names of the other workspaces when that was asked.
function matchers(globalFile, { vault, ws, cfg }) {
  const m = own(globalFile, vault);
  let others = [];
  if (m.workspaces) {
    // a vault kept inside its project has a configuration of its own: the other workspaces are in the machine's
    const { loadConfig, vaultPathFor } = require('./config');
    const machine = loadConfig(globalFile);
    const here = normalize(vault);
    const inMachine = Object.keys(machine.workspaces).filter((n) => normalize(vaultPathFor(machine, n)) !== here);
    others = [...new Set([...Object.keys((cfg && cfg.workspaces) || {}).filter((n) => n !== ws), ...inMachine])].filter((n) => n.length > 1);
  }
  return [...m.words, ...others.filter((n) => !m.words.some((w) => same(w, n)))].map(matcher);
}

// Where the words are in a text: { line, word, text, lines (as they are), at, end, all (the text looked at) }.
function find(text, all) {
  if (!all.length) return [];
  const t = String(text).normalize('NFC');
  const hits = [];
  for (const m of all) {
    m.re.lastIndex = 0;
    let line = 1;
    let from = 0;
    for (let x = m.re.exec(t); x; x = m.re.exec(t)) {
      for (let nl = t.indexOf('\n', from); nl >= 0 && nl < x.index; nl = t.indexOf('\n', from)) {
        line += 1;
        from = nl + 1;
      }
      const end = x.index + x[0].length;
      const stop = t.indexOf('\n', end);
      const lines = t.slice(from, stop < 0 ? t.length : stop).split('\n').map((l) => l.trim());
      hits.push({ line, word: m.word, text: lines[0].slice(0, 160), lines, at: x.index, end, all: t });
    }
  }
  return hits.sort((a, b) => a.at - b.at);
}

// One per word and line.
function brief(hits) {
  const seen = new Set();
  return hits.filter((h) => {
    const k = JSON.stringify([h.where, h.commit, h.tag, h.file, h.line, h.word, h.name]);
    return !seen.has(k) && seen.add(k);
  }).map(({ lines, at, end, all, ...h }) => h);
}

const inText = (text, all) => brief(find(text, all));
const inLine = (line, all) => [...new Set(find(line, all).map((h) => h.word))];

// A text out of bytes, whatever wrote it. `binary`: no text of a known kind.
function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.toString('utf16le') };
  const swap = (b) => Buffer.from(b.subarray(0, b.length & ~1)).swap16().toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: swap(buf) };
  if (!buf.includes(0)) return { text: buf.toString('utf8') };
  const head = buf.subarray(0, 2000);
  let even = 0;
  let odd = 0;
  for (let i = 0; i < head.length; i++) if (!head[i]) i % 2 ? odd++ : even++;
  const most = head.length * 0.35;
  if (odd > most && even < head.length * 0.05) return { text: buf.toString('utf16le') };
  if (even > most && odd < head.length * 0.05) return { text: swap(buf) };
  return { text: buf.toString('latin1').replace(/\0/g, '\u0001'), binary: true };
}

// In bytes that are no text a short word may be there by chance.
const sure = (word) => word === 'home folder' || (word.match(/[\p{L}\p{N}]/gu) || []).length > 3;
function inBytes(buf, all) {
  const { text, binary } = decode(buf);
  return find(text, binary ? all.filter((m) => sure(m.word)) : all).map((h) => (binary ? { ...h, text: '(in a file that is no text)', lines: [] } : h));
}

// A file of the working tree; a big one a part at a time. null: big and no text, not read.
function inFile(full, all) {
  const st = fs.statSync(full);
  if (!st.isFile()) return [];
  if (st.size <= CHUNK) return inBytes(fs.readFileSync(full), all);
  const fd = fs.openSync(full, 'r');
  try {
    const buf = Buffer.alloc(CHUNK);
    let got = fs.readSync(fd, buf, 0, CHUNK, 0);
    const kind = decode(buf.subarray(0, 8000));
    if (kind.binary) return null;
    const wide = buf.subarray(0, 8000).includes(0);
    const big = wide && (buf[0] === 0xfe || (buf[0] === 0 && buf[1] !== 0));
    const text = (b) => (wide ? (big ? Buffer.from(b.subarray(0, b.length & ~1)).swap16() : b).toString('utf16le') : b.toString('utf8'));
    const hits = [];
    // the parts overlap: a word may be across two
    const over = 4096;
    let before = 0;
    for (let at = 0; got > 0; ) {
      const said = text(buf.subarray(0, got));
      hits.push(...find(said, all).map((h) => ({ ...h, line: h.line + before, all: undefined })));
      if (got < CHUNK) break;
      at += CHUNK - over;
      before += text(buf.subarray(0, CHUNK - over)).split('\n').length - 1;
      got = fs.readSync(fd, buf, 0, CHUNK, at);
    }
    return hits;
  } finally {
    fs.closeSync(fd);
  }
}

const QUIET = ['--no-optional-locks', '-c', 'core.quotePath=false'];
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', '--inter-hunk-context=0', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'];
const unquote = (s) => (s.startsWith('"') ? s.slice(1, -1).replace(/\\(["\\])/g, '$1').replace(/\\t/g, '\t') : s.replace(/\t$/, ''));

// The added lines of a diff, those next to each other together: `onText(file, first line, text)`. The counts of each hunk
// say which lines are text: a line of text may look like a header.
function readDiff(diff, onText) {
  let file = null;
  let at = 0;
  let minus = 0;
  let plus = 0;
  let own = [];
  for (const l of diff.split('\n')) {
    if (plus > 0 && l.startsWith('+')) {
      plus -= 1;
      own.push(l.slice(1));
      if (!plus && file) onText(file, at, own.join('\n'));
    } else if (minus > 0 && l.startsWith('-')) minus -= 1;
    else {
      const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
      if (h) {
        [minus, at, plus] = [h[1] === undefined ? 1 : Number(h[1]), Number(h[2]), h[3] === undefined ? 1 : Number(h[3])];
        own = [];
      } else if (l.startsWith('+++ ')) {
        const p = unquote(l.slice(4));
        file = p.startsWith('b/') ? p.slice(2) : null;
      }
    }
  }
}

const nul = (s) => s.split('\0').filter(Boolean);
const partsOf = (file) => file.normalize('NFC').split('/');

// What is out already, in the commits of `bases`: their file and folder names, and which of the lines found are there.
// Said again somewhere else (a card that moves, lines in another order) it lets nothing more out.
function already(repo, bases) {
  let names = null;
  return {
    name: (part) => {
      if (!names) names = new Set(bases.flatMap((b) => nul(git.runRaw(repo, [...QUIET, 'ls-tree', '-r', '--name-only', '-z', '--full-tree', b])).flatMap(partsOf)));
      return names.has(part);
    },
    names: () => [...(names || [])],
    fresh: (hits) => {
      const wanted = [...new Set(hits.flatMap((h) => h.lines).filter(Boolean))];
      if (!bases.length || !wanted.length) return hits;
      let found = '';
      try {
        found = git.runRaw(repo, [...QUIET, 'grep', '-h', '-a', '-F', '--no-color', '--no-line-number', '-f', '-', ...bases, '--'], wanted.join('\n') + '\n');
      } catch (e) {
        // 1: none of them
        if (e.status !== 1) throw e;
      }
      const there = new Set(found.split('\n').map((l) => l.normalize('NFC').trim()));
      return hits.filter((h) => !h.lines.length || !h.lines.every((l) => !l || there.has(l)));
    },
  };
}

const nameHits = (file, all, old) => partsOf(file).filter((p) => !old.name(p)).flatMap((p) => inLine(p, all).map((word) => ({ file, word, text: file, name: true, lines: [] })));

// In a vault a note is named wherever it is linked or listed: a name the history has already is no news. The bare name
// counts as such only when it says more than the word itself.
function namesNote(h, notes) {
  if (!h.all) return false;
  return notes.some((n) => {
    for (let at = h.all.indexOf(n, Math.max(0, h.end - n.length)); at >= 0 && at <= h.at; at = h.all.indexOf(n, at + 1)) {
      if (at + n.length >= h.end && (n.length > h.end - h.at || h.all.slice(at - 2, at) === '[[')) return true;
    }
    return false;
  });
}

function born(repo) {
  try {
    git.runRaw(repo, ['rev-parse', '--verify', '-q', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

// Text and names a working tree adds to the last commit, or to `bases` when what is out is less than that. `only`: just
// these paths (from the root of the repo), as they are now; without it what is staged is looked at too.
function inTree(repo, all, { only, vault = false, bases } = {}) {
  const hits = [];
  const skipped = [];
  if (!all.length) return { hits, skipped };
  const take = (f) => !only || only.has(f);
  const has = born(repo);
  const base = has ? 'HEAD' : git.run(repo, ['hash-object', '-t', 'tree', '--stdin'], '');
  const old = already(repo, bases || (has ? ['HEAD'] : []));
  const whole = new Set();
  for (const staged of only ? [[]] : [[], ['--cached']]) {
    const rows = nul(git.runRaw(repo, [...QUIET, 'diff', ...staged, base, '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv']));
    // no counts: git takes it for binary
    if (!staged.length) for (const r of rows) if (r.startsWith('-\t-\t') && take(r.slice(4))) whole.add(r.slice(4));
    for (const f of nul(git.runRaw(repo, [...QUIET, 'diff', ...staged, base, '--name-only', '-z', '--diff-filter=A', '--no-renames']))) if (take(f)) hits.push(...nameHits(f, all, old));
    readDiff(git.runRaw(repo, [...QUIET, 'diff', ...staged, base, ...DIFF]), (file, line, text) => {
      if (take(file)) hits.push(...find(text, all).map((h) => ({ file, ...h, line: line + h.line - 1 })));
    });
  }
  const others = nul(git.runRaw(repo, [...QUIET, 'ls-files', '-z', '--others', '--exclude-standard'])).filter(take);
  others.forEach((f) => hits.push(...nameHits(f, all, old)));
  for (const file of [...whole, ...others]) {
    let found;
    try {
      found = inFile(path.join(repo, file), all);
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw new Error(`scan-failed: ${file}`);
    }
    if (!found) skipped.push(file);
    else hits.push(...found.map((h) => ({ file, ...h })));
  }
  let fresh = old.fresh(hits);
  if (vault && fresh.some((h) => !h.name)) {
    old.name('');
    const notes = [...new Set(old.names().map((n) => n.replace(/\.md$/i, '')))].filter((n) => find(n, all).length);
    fresh = fresh.filter((h) => h.name || !namesNote(h, notes));
  }
  return { hits: brief(fresh), skipped };
}

const MARK = '\u0001';

// The log of some commits with their patches; a part too big to hold is asked in two. One commit that is too big by itself
// goes to `skipped`.
function logOf(top, shas, onLog, skipped) {
  if (!shas.length) return;
  let log;
  try {
    log = git.runRaw(top, ['-c', 'log.showRoot=true', '-c', 'core.quotePath=false', 'log', '--no-walk=unsorted', '--stdin', '--no-notes', '--no-show-signature', '--no-decorate', '--encoding=UTF-8', `--format=${MARK}%H%n%an <%ae>%n%cn <%ce>%n%B${MARK}`, '--raw', '--no-abbrev', '-p', ...DIFF], shas.join('\n') + '\n');
  } catch (e) {
    if (e.code !== 'ENOBUFS') throw e;
    if (shas.length === 1) return void skipped.push(`commit ${shas[0].slice(0, 10)}`);
    const half = shas.length >> 1;
    logOf(top, shas.slice(0, half), onLog, skipped);
    return logOf(top, shas.slice(half), onLog, skipped);
  }
  return onLog(log);
}

// The contents of blobs, by what asks for them: [[spec, …]] → onBlob(spec, buffer). `spec` as git takes it.
function blobs(top, specs, onBlob, skipped) {
  const wanted = specs.filter((s) => !s.includes('\n'));
  if (!wanted.length) return;
  const sizes = git.runRaw(top, ['cat-file', '--batch-check=%(objecttype) %(objectsize)'], wanted.join('\n') + '\n').split('\n');
  let total = 0;
  let group = [];
  let held = 0;
  const flush = () => {
    if (!group.length) return;
    const buf = git.runBytes(top, ['cat-file', '--batch=%(objectsize)'], group.join('\n') + '\n');
    let at = 0;
    for (const spec of group) {
      const nl = buf.indexOf(10, at);
      const size = Number(buf.subarray(at, nl).toString());
      onBlob(spec, buf.subarray(nl + 1, nl + 1 + size));
      at = nl + 1 + size + 1;
    }
    [group, held] = [[], 0];
  };
  wanted.forEach((spec, i) => {
    const m = /^blob (\d+)$/.exec(sizes[i]);
    if (!m) return;
    const size = Number(m[1]);
    if (size > MAX_BLOB || total + size > MAX_BLOBS) return void skipped.push(spec);
    total += size;
    if (held + size > 64 * 1024 * 1024) flush();
    group.push(spec);
    held += size;
  });
  flush();
}

// A repo as others would get it: the commits not on any remote yet (`since`: from there; `everything`: all of them), with
// their messages, authors, file names and added text, the tags, the branch, and what is not committed.
function inRepo(dir, all, { since, everything = false } = {}) {
  if (!fs.existsSync(dir)) throw fail('keep-out-no-repo', { dir });
  const top = git.toplevel(dir);
  if (!top) throw fail('keep-out-no-repo', { dir });
  const hits = [];
  const skipped = [];
  const say = (where, text, more = {}) => hits.push(...find(text, all).map(({ line, ...h }) => ({ where, ...h, lines: [], ...more })));
  const has = born(top);
  if (since !== undefined) {
    try {
      git.runRaw(top, ['rev-parse', '--verify', '-q', '--end-of-options', `${since}^{commit}`]);
    } catch {
      throw fail('keep-out-no-ref', { ref: since });
    }
  }
  const range = everything ? ['--all', ...(has ? ['HEAD'] : [])] : since !== undefined ? ['HEAD', `^${since}`] : ['HEAD', '--not', '--remotes'];
  const rows = has || everything ? git.runRaw(top, ['rev-list', '--boundary', '--parents', ...range, '--']).split('\n').filter(Boolean) : [];
  const commits = rows.filter((r) => !r.startsWith('-')).map((r) => r.split(' '));
  // the newest commits that are out already
  const bases = everything ? [] : [...new Set(rows.filter((r) => r.startsWith('-')).map((r) => r.slice(1).split(' ')[0]))].slice(0, 20);
  const nothingNew = !commits.length && has && !everything;
  const old = already(top, nothingNew ? ['HEAD'] : bases);
  const text = [];
  const named = new Set();
  const names = (file, commit) => {
    if (named.has(file)) return;
    named.add(file);
    hits.push(...nameHits(file, all, old).map(({ name, ...h }) => ({ where: 'name', ...h, commit })));
  };
  const opaque = new Map();
  const BATCH = 500;
  for (let i = 0; i < commits.length; i += BATCH) {
    logOf(top, commits.slice(i, i + BATCH).map((c) => c[0]), (log) => {
      for (const p of log.split(new RegExp(`^${MARK}(?=[0-9a-f]{40,64}$)`, 'm')).slice(1)) {
        const end = p.indexOf(MARK);
        const [sha, author, committer, ...message] = p.slice(0, end).split('\n');
        const commit = sha.slice(0, 10);
        say('message', message.join('\n'), { commit });
        for (const who of new Set([author, committer])) say('author', who, { commit });
        const rest = p.slice(end + 1);
        const start = rest.indexOf('\ndiff --git ');
        const patch = start < 0 ? '' : rest.slice(start);
        const said = new Set(patch.includes('\nBinary files ') ? patch.split('\n').filter((l) => l.startsWith('Binary files ')) : []);
        for (const l of (start < 0 ? rest : rest.slice(0, start)).split('\n')) {
          const m = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*\t(.*)$/.exec(l);
          if (!m || m[3] === 'D') continue;
          const file = unquote(m[4]);
          if (m[3] === 'A') names(file, commit);
          const b = m[4].startsWith('"') ? `"b/${m[4].slice(1)}` : `b/${m[4]}`;
          const a = m[4].startsWith('"') ? `"a/${m[4].slice(1)}` : `a/${m[4]}`;
          if ([a, '/dev/null'].some((x) => said.has(`Binary files ${x} and ${b} differ`)) && !opaque.has(m[2])) opaque.set(m[2], { file, commit });
        }
        readDiff(patch, (file, line, t) => text.push(...find(t, all).map((h) => ({ where: 'text', commit, file, ...h, line: line + h.line - 1 }))));
      }
    }, skipped);
  }
  const unread = [];
  blobs(top, [...opaque.keys()], (sha, buf) => text.push(...inBytes(buf, all).map((h) => ({ where: 'text', ...opaque.get(sha), ...h }))), unread);
  skipped.push(...unread.map((sha) => opaque.get(sha).file));
  // what a merge says that none of its parents did
  const merges = new Map(commits.filter((c) => c.length > 2).map(([sha, ...parents]) => [sha, parents]));
  if (merges.size) {
    const out = git.runRaw(top, ['-c', 'core.quotePath=false', 'log', '--no-walk=unsorted', '--stdin', '-c', '--name-only', '--no-notes', '--no-show-signature', '--no-renames', `--format=${MARK}%H`], [...merges.keys()].join('\n') + '\n');
    const specs = new Map();
    for (const p of out.split(MARK).slice(1)) {
      const [sha, ...files] = p.split('\n').filter(Boolean);
      for (const f of files.map(unquote)) specs.set(`${sha}:${f}`, { sha, file: f });
    }
    const found = new Map();
    const big = [];
    blobs(top, [...specs.keys()], (spec, buf) => {
      const h = inBytes(buf, all);
      if (h.length) found.set(spec, h);
    }, big);
    skipped.push(...big.map((s) => specs.get(s).file));
    const before = new Map();
    blobs(top, [...found.keys()].flatMap((s) => merges.get(specs.get(s).sha).map((p) => `${p}:${specs.get(s).file}`)), (spec, buf) => before.set(spec, new Set(decode(buf).text.normalize('NFC').split('\n').map((l) => l.trim()))), []);
    for (const [spec, list] of found) {
      const { sha, file } = specs.get(spec);
      const parents = merges.get(sha).map((p) => before.get(`${p}:${file}`)).filter(Boolean);
      text.push(...list.filter((h) => !parents.some((lines) => h.lines.every((l) => lines.has(l)))).map((h) => ({ where: 'text', commit: sha.slice(0, 10), file, ...h })));
      if (!parents.length) names(file, sha.slice(0, 10));
    }
  }
  hits.push(...old.fresh(text));
  // whether a remote has a tag cannot be known from here
  for (const t of git.runRaw(top, ['for-each-ref', 'refs/tags', '--format=%(refname:short)%00%(objecttype)%00%(contents)%01']).split('\u0001\n').filter((x) => x.trim())) {
    const [tag, type, said = ''] = t.split('\0');
    say('tag', type === 'tag' ? `${tag}\n${said}` : tag, { tag });
  }
  try {
    say('branch', git.runRaw(top, ['symbolic-ref', '--short', '-q', 'HEAD']).trim());
  } catch {}
  const tree = inTree(top, all, { bases: nothingNew ? undefined : bases });
  hits.push(...tree.hits.map(({ name, ...h }) => ({ where: name ? 'name' : 'working tree', lines: [], ...h })));
  let others = 0;
  if (!everything && since === undefined) others = Number(git.run(top, ['rev-list', '--count', '--branches', '--not', '--remotes', ...(has ? ['HEAD'] : []), '--']));
  const missed = [...new Set([...skipped, ...tree.skipped])];
  return { repo: top, commits: commits.length, hits: brief(hits), ...(others ? { otherBranches: others } : {}), ...(missed.length ? { skipped: missed } : {}) };
}

const placeOf = (h) => [h.commit, h.tag && `tag ${h.tag}`, h.file && `${h.file}${h.line ? `:${h.line}` : ''}`].filter(Boolean).join(' ') || h.where;

module.exports = { own, add, remove, lost, matchers, homeMatcher, inLine, inText, inTree, inRepo, placeOf };
