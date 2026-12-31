'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isPrivate } = require('./names');
const { writeWhole } = require('./files');

// Repos this process may use although another account owns them: on Windows the Codex sandbox runs as its own user,
// and git refuses the repos it created ("dubious ownership"). Only a vault's own repo is added, and only on the
// command line: the global git config is never changed.
const trusted = new Set();

function trust(repo) {
  if (!repo) return;
  let real;
  try {
    real = fs.realpathSync.native(repo);
  } catch {
    real = path.resolve(repo);
  }
  trusted.add(real.replace(/\\/g, '/'));
}

const safeArgs = () => [...trusted].flatMap((d) => ['-c', `safe.directory=${d}`]);

// Exact output: porcelain status lines start with a meaningful space, so never trim those.
function runRaw(cwd, args, input) {
  return execFileSync('git', [...safeArgs(), ...args], { cwd, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], input, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
}

// The same, as bytes.
function runBytes(cwd, args, input) {
  return execFileSync('git', [...safeArgs(), ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'], input, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
}

function run(cwd, args, input) {
  return runRaw(cwd, args, input).trim();
}

// Pathspec matched as a plain path ("team[1]" never globs to "team1").
const literal = (pathspec) => (pathspec === '.' ? '.' : `:(literal)${pathspec}`);

// `-c` options that set the commit identity for one command only.
function identityArgs(identity) {
  return identity && identity.name && identity.email ? ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`] : [];
}

// Not cached: PATH can change between calls (tests, odd shells).
function available() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function existingDir(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return d;
}

// The root in the form the caller used: --show-toplevel is canonical (8.3 names expanded, symlinks and junctions
// resolved, macOS /var → /private/var), so path.relative against the caller's paths would walk out of the repo.
function toplevel(dir) {
  const d = existingDir(dir);
  if (!d) return null;
  try {
    if (run(d, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
    return path.resolve(d, run(d, ['rev-parse', '--show-cdup'])).replace(/\\/g, '/');
  } catch {
    return null;
  }
}

function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  run(dir, ['init', '-q']);
}

function excludeInParent(parentTop, dir) {
  const rel = path.relative(parentTop, dir).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return false;
  const file = path.resolve(parentTop, run(parentTop, ['rev-parse', '--git-path', 'info/exclude']));
  const line = `/${rel}/`;
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).includes(line)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeWhole(file, text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n');
  return true;
}

// Never staged, whatever the vault's .gitignore says. The last ones are what versions up to 0.16.0 made of a private
// note: the log they took out of it, and its second copy in the archive.
const NEVER = ['*.local.md', '.brain/**', '90_Archive/**/*.local — Log.md', '90_Archive/**/*.local ([0-9]*).md'].map((p) => `:(exclude,glob)**/${p}`);
const isPrivatePath = (f) => (f.endsWith('.md') && isPrivate(f)) || /(^|\/)\.brain\//.test(f);

// Every changed path under pathspec, deleted ones too, relative to the repo (a rename is its two paths).
function changedPaths(repo, pathspec) {
  const out = runRaw(repo, ['--no-optional-locks', '-c', 'status.renames=false', 'status', '--porcelain', '-z', '--untracked-files=all', '--', literal(pathspec), ...NEVER]);
  return out.split('\0').filter(Boolean).map((l) => l.slice(3));
}

// Windows refuses a longer command line: past this the paths go through the standard input (git 2.26 or later).
const MAX_ARGS = 24000;

function runOn(repo, args, files) {
  const spec = files.map(literal);
  if (spec.join(' ').length <= MAX_ARGS) return run(repo, [...args, '--', ...spec]);
  return run(repo, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], spec.join('\0'));
}

// `only`: just these paths, relative to the repo; else everything under pathspec.
function commitPath(repo, pathspec, message, { identity, only } = {}) {
  if (!available()) return { committed: false, reason: 'git-unavailable' };
  if (only && !only.length) return { committed: false, reason: 'no-changes' };
  // `only` comes from changedPaths, already without the private files: next to a literal path in an untracked folder
  // the glob exclusions would make git skip it
  const spec = ['--', literal(pathspec), ...NEVER];
  try {
    if (only) {
      // a path already gone from the index (a note moved with git) would stop `add`
      const there = only.filter((f) => fs.existsSync(path.join(repo, f)));
      const gone = only.filter((f) => !there.includes(f));
      if (there.length) runOn(repo, ['add', '-A'], there);
      if (gone.length) runOn(repo, ['rm', '-q', '--cached', '--ignore-unmatch'], gone);
    } else run(repo, ['add', '-A', ...spec]);
  } catch (e) {
    // nothing on disk or in the index under that literal path
    if (/did not match any files/.test(String(e.stderr || ''))) return { committed: false, reason: 'no-changes' };
    throw e;
  }
  const staged = new Set(runRaw(repo, ['diff', '--cached', '--no-renames', '--name-only', '-z', ...(only ? ['--', literal(pathspec)] : spec)]).split('\0').filter(Boolean));
  const take = only && only.filter((f) => staged.has(f));
  if (!(take || [...staged]).length) return { committed: false, reason: 'no-changes' };
  const commit = [...identityArgs(identity), 'commit', '-q', '-m', message];
  if (take) runOn(repo, commit, take);
  else run(repo, [...commit, ...spec]);
  return { committed: true, sha: run(repo, ['rev-parse', 'HEAD']), files: (take || [...staged]).length };
}

// Private files git already tracks under pathspec (they must be untracked before any commit).
function trackedPrivate(repo, pathspec) {
  return runRaw(repo, ['ls-files', '-z', '--', literal(pathspec)]).split('\0').filter(isPrivatePath);
}

// How many private files the commits under pathspec ever held.
function privateInHistory(repo, pathspec) {
  if (!tryRun(repo, ['rev-list', '-n', '1', '--all'])) return 0;
  const out = runRaw(repo, ['log', '--all', '-m', '--no-renames', '--diff-filter=A', '--name-only', '--format=', '-z', '--', literal(pathspec)]);
  return new Set(out.split('\0').map((f) => f.replace(/^\n+/, '')).filter(isPrivatePath)).size;
}

const isShallow = (repo) => tryRun(repo, ['rev-parse', '--is-shallow-repository']) === 'true';

// git mv when the file is tracked, plain rename otherwise. Never overwrites: dest must not exist.
function moveFile(src, dest) {
  if (fs.existsSync(dest)) throw new Error('dest-exists');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const top = available() ? toplevel(path.dirname(src)) : null;
  if (top) {
    try {
      run(top, ['ls-files', '--error-unmatch', '--', src]);
      run(top, ['mv', '--', src, dest]);
      require('./writes').noteMove(src, dest);
      return dest;
    } catch {}
  }
  fs.renameSync(src, dest);
  return dest;
}

function tryRun(cwd, args) {
  try {
    return run(cwd, args) || null;
  } catch {
    return null;
  }
}

// Identity set at repo level (local config or a local include), ignoring the global one.
function localIdentity(dir) {
  const scoped = (key) => {
    const out = tryRun(dir, ['config', '--show-scope', '--get', key]);
    if (!out) return null;
    const [scope, ...value] = out.split('\t');
    return scope === 'local' || scope === 'worktree' ? value.join('\t') : null;
  };
  const name = scoped('user.name');
  const email = scoped('user.email');
  return name && email ? { name, email } : null;
}

function detectIdentity(dir, { vaultDir, home = require('node:os').homedir() } = {}) {
  if (!available()) return null;
  const start = existingDir(dir);
  if (!start) return null;
  if (toplevel(start)) {
    const id = localIdentity(start);
    if (id) return { ...id, source: 'repo' };
  }
  // Compared as real paths: a folder reached through an 8.3 name (RUNNER~1), a junction or a symlink still
  // stops at the home folder, whose .gitconfig is the global identity, not a folder's.
  const { normalize } = require('./paths');
  const real = (p) => {
    try {
      return normalize(fs.realpathSync.native(p));
    } catch {
      return normalize(p);
    }
  };
  const stop = real(home);
  for (let d = start; real(d) !== stop; d = path.dirname(d)) {
    const file = path.join(d, '.gitconfig');
    if (fs.existsSync(file)) {
      const name = tryRun(d, ['config', '-f', file, '--get', 'user.name']);
      const email = tryRun(d, ['config', '-f', file, '--get', 'user.email']);
      if (name && email) {
        const includePath = vaultDir ? path.relative(path.join(vaultDir, '.git'), file).replace(/\\/g, '/') : file;
        return { name, email, source: 'gitconfig-file', includePath, file };
      }
    }
    if (path.dirname(d) === d) break;
  }
  let children = [];
  try {
    children = fs.readdirSync(start, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(start, e.name, '.git')));
  } catch {}
  const ids = children.map((e) => localIdentity(path.join(start, e.name))).filter(Boolean);
  if (ids.length && ids.length === children.length && ids.every((i) => i.email === ids[0].email && i.name === ids[0].name)) return { ...ids[0], source: 'children' };
  // the author of the most recent commit, in the repo itself or in the newest child repo
  const repos = [toplevel(start), ...children.map((e) => path.join(start, e.name))].filter(Boolean);
  let last = null;
  for (const r of repos) {
    const out = tryRun(r, ['log', '-1', '--format=%ct%x09%an%x09%ae']);
    if (!out) continue;
    const [ts, name, email] = out.split('\t');
    if (name && email && (!last || Number(ts) > last.ts)) last = { ts: Number(ts), name, email };
  }
  if (last) return { name: last.name, email: last.email, source: 'log' };
  const name = tryRun(start, ['config', '--global', '--get', 'user.name']);
  const email = tryRun(start, ['config', '--global', '--get', 'user.email']);
  return name && email ? { name, email, source: 'global' } : null;
}

module.exports = { run, runRaw, runBytes, trust, available, toplevel, init, excludeInParent, changedPaths, commitPath, trackedPrivate, privateInHistory, isShallow, moveFile, detectIdentity, localIdentity, identityArgs, literal };
