'use strict';
// Files changed by the shell commands of a turn (a script, sed, a generator): the tool hook sees only Edit and Write.
// At Stop the transcript says which commands ran since the turn began; the repo of the cwd and the repos of the
// workspace those commands name are asked what changed, and a file counts when it was written during the turn. Nothing
// is measured at the prompt, and a turn without shell commands asks git nothing. The transcript is Claude Code's own
// format: anything not understood means no commands.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isInside, normalize } = require('./paths');

const SHELL = new Set(['Bash', 'PowerShell']);
const MAX_TAIL = 8 * 1024 * 1024;
const MAX_REPOS = 5;
const MAX_FILES = 500;
const BUDGET_MS = 2500;

// The shell commands of the transcript since `since`.
function commands(transcript, since) {
  let text;
  try {
    const fd = fs.openSync(transcript, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, MAX_TAIL));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const out = [];
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"tool_use"')) continue;
    let j;
    try {
      j = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!j || j.type !== 'assistant' || !j.timestamp) continue;
    if (Date.parse(j.timestamp) < since.getTime()) break;
    const content = j.message && Array.isArray(j.message.content) ? j.message.content : [];
    for (const b of content) if (b && b.type === 'tool_use' && SHELL.has(b.name) && b.input && typeof b.input.command === 'string') out.push(b.input.command);
  }
  return out.reverse();
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const names = (cmd, name) => new RegExp(`(^|[^\\p{L}\\p{N}_.-])${escape(name)}($|[^\\p{L}\\p{N}_.-])`, 'iu').test(cmd);
const isRepo = (dir) => fs.existsSync(path.join(dir, '.git'));

// The cwd's repo, and the repos right under the mapped folders that a command names. Never a vault.
function repos(cwd, dirs, vault, cmds) {
  const out = [];
  const add = (d) => {
    if (!isInside(d, vault) && !out.some((x) => normalize(x) === normalize(d))) out.push(d);
  };
  const own = require('./lessons').repoOf(cwd);
  if (own) add(own);
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {}
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && !e.name.startsWith('.') && cmds.some((c) => names(c, e.name)) && isRepo(full)) add(full);
    }
  }
  return out.slice(0, MAX_REPOS);
}

// Files of the repo written since `since`: what git status lists, and what the commits made since then hold. The time is
// the file's own; a deleted file has its folder's.
function changed(repo, since, vault, deadline) {
  const git = (args) => {
    const left = deadline - Date.now();
    if (left <= 0) return '';
    try {
      return execFileSync('git', ['--no-optional-locks', '-c', 'core.quotePath=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: left, maxBuffer: 16 * 1024 * 1024 });
    } catch {
      return '';
    }
  };
  const top = git(['rev-parse', '--show-cdup']).trim();
  const root = path.resolve(repo, top);
  const files = new Set();
  const status = git(['status', '--porcelain', '-z', '--no-renames']);
  for (const e of status.split('\0')) if (e.length > 3) files.add(e.slice(3));
  for (const f of git(['log', `--since=${since.toISOString()}`, '--no-merges', '--name-only', '--no-renames', '-z', '--format=']).split('\0')) if (f.trim()) files.add(f.trim());
  const out = [];
  for (const f of [...files].slice(0, MAX_FILES)) {
    const full = path.join(root, f);
    if (isInside(full, vault)) continue;
    let at = null;
    for (const p of [full, path.dirname(full)]) {
      try {
        at = fs.statSync(p).mtimeMs;
        break;
      } catch {}
    }
    if (at !== null && at >= since.getTime()) out.push({ file: full, at });
  }
  return out;
}

// { files, at } = what the turn's commands changed and when the last of it was written, or null.
function find({ transcript, since, cwd, dirs, vault }) {
  if (!transcript || !since) return null;
  const cmds = commands(transcript, since);
  if (!cmds.length) return null;
  const deadline = Date.now() + BUDGET_MS;
  const found = repos(cwd, dirs, vault, cmds).flatMap((r) => changed(r, since, vault, deadline));
  if (!found.length) return null;
  found.sort((a, b) => b.at - a.at);
  return { files: found.map((f) => f.file), at: new Date(found[0].at) };
}

module.exports = { commands, repos, changed, find };
