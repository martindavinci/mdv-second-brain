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

// The cwd's project: its first folder under the mapped one, when that folder is a project — a hub or a project folder
// with notes in the vault, a repo, or a folder of repos. Any other folder (a `src/` or `trunk/` of a workspace that is
// one repo) is the workspace root.
function projectFor(cfg, name, absPath) {
  const seg = projectCandidate(cfg, name, absPath);
  if (!seg) return null;
  const r = resolveWorkspace(cfg, absPath);
  const dir = path.join(r.mappedDir, seg);
  const vault = vaultPathFor(cfg, name);
  const { findHub } = require('./projects');
  if (findHub(vault, seg) || hasNote(path.join(vault, '20_Projects', seg))) return seg;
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

module.exports = { resolveWorkspace, projectFor, projectCandidate, relatedCandidates, isVault };
