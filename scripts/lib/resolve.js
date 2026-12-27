'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { normalize, isInside } = require('./paths');
const { vaultPathFor } = require('./config');

function resolveWorkspace(cfg, absPath) {
  let best = null;
  for (const name of Object.keys(cfg.workspaces || {})) {
    const vault = vaultPathFor(cfg, name);
    if (isInside(absPath, vault) && (!best || normalize(vault).length > normalize(best.vault).length)) {
      best = { status: 'mapped', name, vault, via: 'vault' };
    }
  }
  if (best) return best;

  if ((cfg.ignore || []).some((dir) => isInside(absPath, dir))) return { status: 'ignored' };

  for (const [name, ws] of Object.entries(cfg.workspaces || {})) {
    for (const dir of ws.paths || []) {
      if (isInside(absPath, dir) && (!best || normalize(dir).length > normalize(best.mappedDir).length)) {
        best = { status: 'mapped', name, vault: vaultPathFor(cfg, name), via: 'path', mappedDir: dir };
      }
    }
  }
  return best || { status: 'unmapped' };
}

const REPO_MARKERS = ['.git', '.svn', '.hg'];
// An Obsidian vault (a `.obsidian` folder at its root) is notes, never a project of its own, even when it is a repo.
const isVault = (dir) => fs.existsSync(path.join(dir, '.obsidian'));
const isRepo = (dir) => REPO_MARKERS.some((m) => fs.existsSync(path.join(dir, m))) && !isVault(dir);

function subdirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

// A folder holding at least one note, at any depth (an emptied folder left behind is not a project).
function hasNote(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((e) => (e.isDirectory() ? hasNote(path.join(dir, e.name)) : e.name.endsWith('.md')));
}

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

// The main folder of the repo whose git worktree `dir` is, from its `.git` file (no git call); null for anything
// else: a repo, a submodule, a worktree of a bare repo.
function mainOfWorktree(dir) {
  try {
    const file = path.join(dir, '.git');
    if (!fs.statSync(file).isFile()) return null;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(file, 'utf8'));
    if (!m) return null;
    const gitdir = path.resolve(dir, m[1]);
    if (path.basename(path.dirname(gitdir)) !== 'worktrees') return null;
    const common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim());
    return path.basename(common) === '.git' ? path.dirname(common) : null;
  } catch {
    return null;
  }
}

// The same, only when that main folder is in the workspace too, in the form the workspace's own path has (git writes
// the canonical one: 8.3 names expanded, links resolved).
function worktreeMain(cfg, name, dir) {
  const main = mainOfWorktree(dir);
  if (!main) return null;
  for (const base of ((cfg.workspaces || {})[name] || {}).paths || []) {
    const rel = path.relative(real(base), real(main));
    // the mapped folder itself may be the repo
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return path.join(base, rel);
  }
  return null;
}

// The worktree holding `absPath`, looked for up to the mapped folder (past a submodule) → { dir, main }.
function mainFor(cfg, name, absPath, mappedDir) {
  for (let d = path.resolve(absPath); isInside(d, mappedDir) && normalize(d) !== normalize(mappedDir); d = path.dirname(d)) {
    const main = worktreeMain(cfg, name, d);
    if (main) return { dir: d, main };
  }
  return null;
}

// The folders of the project `raw` that `absPath` is in: `main`, the project's own, and `dir`, the checkout we are in (the
// worktree's, when the project is the repo it belongs to).
function projectDirs(cfg, name, absPath, raw) {
  const r = resolveWorkspace(cfg, absPath);
  const own = path.join(r.mappedDir, raw);
  const tree = mainFor(cfg, name, absPath, r.mappedDir);
  // a folder with a hub of its own is that project, worktree or not
  if (!tree || (projectCandidate(cfg, name, absPath) === raw && normalize(tree.main) !== normalize(own))) return { main: own, dir: own };
  const up = resolveWorkspace(cfg, tree.main);
  const main = up.mappedDir ? path.join(up.mappedDir, raw) : own;
  return { main, dir: normalize(main) === normalize(tree.main) ? tree.dir : main };
}

// The cwd's project: its first folder under the mapped one, when that folder is a project — a hub or a project folder
// with notes in the vault, a repo, or a folder of repos. Any other folder (a `src/` or `trunk/` of a workspace that is
// one repo) is the workspace root. In a git worktree it is the main repo's, unless the worktree's folder has a hub.
function projectFor(cfg, name, absPath) {
  const seg = projectCandidate(cfg, name, absPath);
  if (!seg) return null;
  const r = resolveWorkspace(cfg, absPath);
  const dir = path.join(r.mappedDir, seg);
  const vault = vaultPathFor(cfg, name);
  const { findHub } = require('./projects');
  if (findHub(vault, seg)) return seg;
  const tree = mainFor(cfg, name, absPath, r.mappedDir);
  if (tree) return projectFor(cfg, name, tree.main);
  // notes in a hidden folder are read by nobody
  if (seg.startsWith('.')) return null;
  if (hasNote(path.join(vault, '20_Projects', seg))) return seg;
  if (isRepo(dir) || subdirs(dir).some(isRepo)) return seg;
  return null;
}

// The first folder under the mapped one, project or not (only to name it in a warning).
function projectCandidate(cfg, name, absPath) {
  // project mode: the folder is the project, its subfolders are not
  if (cfg.local) return null;
  const r = resolveWorkspace(cfg, absPath);
  if (r.status !== 'mapped' || r.name !== name || r.via !== 'path') return null;
  const rel = path.relative(r.mappedDir, path.resolve(absPath));
  if (!rel || rel.startsWith('..')) return null;
  const seg = rel.split(/[\\/]/)[0];
  if (!seg) return null;
  // the folder name as it is on disk (paths are case-insensitive on Windows, project names are not)
  try {
    const onDisk = fs.readdirSync(r.mappedDir).find((n) => n.toLowerCase() === seg.toLowerCase());
    if (onDisk) return onDisk;
  } catch {}
  return seg;
}

function relatedCandidates(mappedDir, project) {
  let names;
  try {
    names = fs.readdirSync(mappedDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  const suffixed = (long, short) => long.startsWith(short + '-') && /^[A-Za-z0-9]+$/.test(long.slice(short.length + 1));
  return names.filter((n) => n !== project && (suffixed(n, project) || suffixed(project, n))).sort();
}

module.exports = { resolveWorkspace, projectFor, projectDirs, projectCandidate, relatedCandidates, isVault, worktreeMain };
