'use strict';
// A folder no workspace is mapped to, with the vault of a known workspace inside it or next to it: most likely the
// repos that vault is about, opened from a folder nobody mapped, where every hook stays silent. Said at session start,
// once a week per folder to map. Paths are only compared: no folder is searched.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalize, isInside } = require('./paths');
const { vaultPathFor } = require('./config');
const { writeWhole } = require('./files');

const EVERY_MS = 7 * 86400000;

// A drive or volume root, the home (and what holds it) and its Documents are next to everything: they say nothing.
function tooWide(dir, home) {
  if (path.dirname(dir) === dir || isInside(home, dir) || normalize(dir) === normalize(path.join(home, 'Documents'))) return true;
  try {
    return fs.statSync(dir).dev !== fs.statSync(path.dirname(dir)).dev;
  } catch {
    return false;
  }
}

// { ws, dir } = the workspace and the folder to map to it; several workspaces: { several: true }; none: null.
function find(cfg, cwd, { home = os.homedir() } = {}) {
  if (cfg.local) return null;
  // the folder that holds the vault, opened itself or through a repo next to the vault
  const repo = require('./lessons').repoOf(cwd);
  const near = [path.resolve(cwd), ...(repo ? [path.dirname(repo)] : [])].map(normalize);
  const hits = [];
  for (const ws of Object.keys(cfg.workspaces || {})) {
    const vault = path.resolve(vaultPathFor(cfg, ws));
    const dir = path.dirname(vault);
    if (near.includes(normalize(dir)) && !tooWide(dir, home) && fs.existsSync(vault)) hits.push({ ws, dir });
  }
  if (hits.length > 1) return { several: true };
  return hits[0] || null;
}

function line(hit, cli) {
  const head = '[second-brain] off here: this folder is not mapped to any workspace, but ';
  const tail = 'Tell the user in one line, and run nothing of this unless they ask.';
  if (hit.several) return `${head}the vaults of several workspaces are inside it or next to it. \`node "${cli}" workspace list\` names them, \`workspace map "<folder>" <workspace>\` turns the brain on. ${tail}`;
  return `${head}the vault of workspace ${hit.ws} is inside it or next to it. To turn the brain on for every session under that folder: \`node "${cli}" workspace map "${hit.dir}" ${hit.ws}\`. ${tail}`;
}

// The line for this folder, or '' (nothing near, or the same said less than a week ago).
function say(cfg, cwd, { cli, stateDir, now = new Date(), home }) {
  const hit = find(cfg, cwd, { home });
  if (!hit) return '';
  const file = path.join(stateDir, 'nearby.json');
  let said = {};
  try {
    said = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {}
  const recent = (at) => now.getTime() - Date.parse(at) < EVERY_MS;
  const key = hit.several ? `* ${normalize(cwd)}` : `${hit.ws} ${normalize(hit.dir)}`;
  if (said[key] && recent(said[key])) return '';
  said = { ...Object.fromEntries(Object.entries(said).filter(([, at]) => recent(at))), [key]: now.toISOString() };
  fs.mkdirSync(stateDir, { recursive: true });
  writeWhole(file, JSON.stringify(said, null, 2) + '\n');
  return line(hit, cli);
}

module.exports = { find, say };
