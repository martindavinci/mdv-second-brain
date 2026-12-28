'use strict';
// Which workspace a command writes to, and why.
const fs = require('node:fs');
const path = require('node:path');
const { normalize } = require('./paths');
const { resolveWorkspace, projectFor, projectDirs } = require('./resolve');

// The choice every command makes: --workspace, then the folder, then the workspace the session is attached to.
// → { name, by: flag|vault|path|session } or { name: null, reason: ignored|unmapped|detached }
function choose(cfg, { cwd, name, sid, stateDir }) {
  const idx = sid ? require('./state').readIndex(stateDir, sid) : null;
  const detached = !!(idx && idx.detached);
  if (name) return { name, by: 'flag', detached };
  const r = resolveWorkspace(cfg, cwd);
  if (r.status === 'mapped') return { name: r.name, by: r.via, detached, ...(r.mappedDir ? { dir: r.mappedDir } : {}) };
  if (idx && !detached && idx.origin) return { name: idx.origin, by: 'session', detached };
  return { name: null, reason: detached ? 'detached' : r.status, detached };
}

const SOURCES = { flag: 'given with --config', global: 'global', folder: 'kept in the folder', project: 'project mode (the folder has its own brain)', none: 'none yet' };
const INACTIVE = {
  ignored: 'this folder is on the list of the ignored ones',
  unmapped: 'this folder is in no workspace, and this session is attached to none',
  detached: 'this session was detached, and this folder is in no workspace',
};

function sourceOf({ cfg, cfgFile, globalFile, flags }) {
  if (flags.config) return 'flag';
  if (!fs.existsSync(cfgFile)) return 'none';
  if (require('./locate').samePath(cfgFile, globalFile)) return 'global';
  return cfg.local ? 'project' : 'folder';
}

// Only reads: no vault is made, nothing is asked to git or the network. Other workspaces are never named.
function explain(env, choice) {
  const { cfg, cwd, cfgFile, globalFile } = env;
  const source = sourceOf(env);
  // a folder's own configuration that a narrower folder of the global one takes the place of
  const aside = source === 'global' && !!require('./locate').findLocal(cwd, { except: globalFile });
  const conf = { source, file: cfgFile, ...(aside ? { folderConfigLeftAside: true } : {}) };
  if (!choice.name) return { active: false, reason: choice.reason, config: conf, workspace: null };
  const { vaultPathFor, boardPathFor } = require('./config');
  const boards = require('./boards');
  const { projectName } = require('./names');
  const v = vaultPathFor(cfg, choice.name);
  const raw = projectFor(cfg, choice.name, cwd);
  const project = raw ? projectName(raw) : null;
  const dirs = raw ? projectDirs(cfg, choice.name, cwd, raw) : null;
  const ctx = { vault: v, boardFile: path.join(v, boardPathFor(cfg, choice.name)) };
  const inVault = (f) => path.relative(v, f).replace(/\\/g, '/');
  return {
    active: true,
    config: conf,
    workspace: choice.name,
    selected: { by: choice.by, ...(choice.dir ? { dir: choice.dir } : {}) },
    ...(choice.detached ? { detached: true } : {}),
    project: project ? { name: project, worktree: normalize(dirs.main) !== normalize(dirs.dir) } : null,
    vault: v,
    vaultExists: fs.existsSync(v),
    writes: {
      notes: project ? `20_Projects/${project}/` : '10_Notes/',
      board: inVault(boards.boardFor(ctx, project)),
      daily: inVault(require('./daily').dailyPath(v, env.now || new Date())),
      cache: '.brain/',
    },
  };
}

function lines(w) {
  const conf = `configuration: ${SOURCES[w.config.source]} (${w.config.file})${w.config.folderConfigLeftAside ? '; the folder\'s own is left aside: a folder mapped inside it is nearer' : ''}`;
  if (!w.active) return [`inactive: ${INACTIVE[w.reason]}`, conf];
  const by = { flag: 'given with --workspace', path: `folder ${w.selected.dir}`, vault: 'this folder is the vault', session: 'this session is attached to it' };
  return [
    conf,
    `selected by: ${by[w.selected.by]} → workspace ${w.workspace}`,
    `project: ${w.project ? `${w.project.name}${w.project.worktree ? ' (worktree)' : ''}` : 'none (the workspace root)'}`,
    `writes: ${path.join(w.vault, w.writes.notes)}${w.vaultExists ? '' : ' (the vault is not made yet)'}`,
    ...(w.detached ? ['this session is detached: the plugin says nothing by itself, a command given here still writes'] : []),
  ];
}

module.exports = { choose, explain, lines };
