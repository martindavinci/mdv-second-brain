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
const MAX_FILES = 5000;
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

// A command split into its parts, without the ones that cannot have changed a repo: this plugin's own CLI and plain
// reads. A part that is not recognised counts as a change.
const OWN_CLI = /scripts[\\/]+brain\.js/i;
const READS = /^(?:git\s+(?:-C\s+\S+\s+|-\S+\s+)*(?:status|log|diff|show|branch|remote|fetch|rev-parse|ls-files|grep|blame)\b|(?:sed\s+-n|ls|dir|cat|head|tail|grep|egrep|rg|wc|pwd|cd|pushd|popd|echo|printf|which|where|type|sort|uniq|cut|tr|jq|diff|stat|file|du|df|sleep|true|test|\[|Get-Content|Get-ChildItem|Get-Item|Get-Location|Set-Location|Select-String|Select-Object|Where-Object|Measure-Object|Test-Path|Write-Output|Write-Host)(?:\s|$))/i;
const WRITES_OUT = />\s*(?!&|\s*(?:\/dev\/null|\$null|nul\b))/i;
function parts(cmd) {
  return cmd.split(/&&|\|\||[;|\r\n]/).map((p) => p.trim()).filter((p) => p && !OWN_CLI.test(p));
}
const mayWrite = (part) => !READS.test(part) || WRITES_OUT.test(part.replace(/\d?>&\d|&>\s*\/dev\/null/g, ''));
// The commands that may have changed files, each without the plugin's own calls (their path names folders too).
const writing = (cmds) => cmds.map(parts).filter((ps) => ps.some(mayWrite)).map((ps) => ps.join('\n'));

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const names = (cmd, name) => new RegExp(`(^|[^\\p{L}\\p{N}_.-])${escape(name)}($|[^\\p{L}\\p{N}_.-])`, 'iu').test(cmd);
const isRepo = (dir) => fs.existsSync(path.join(dir, '.git'));

// The cwd's repo, and the repos right under the mapped folders that a command names. Never a vault, nor a repo that
// `accept` refuses (another workspace's).
function repos(cwd, dirs, vault, cmds, accept = () => true) {
  const out = [];
  const add = (d) => {
    if (!isInside(d, vault) && accept(d) && !out.some((x) => normalize(x) === normalize(d))) out.push(d);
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
// the file's own; a deleted file has its folder's, when a commit of the turn or a command names it.
function changed(repo, since, vault, deadline, cmds = []) {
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
  const committed = new Set();
  const status = git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']);
  for (const e of status.split('\0')) if (e.length > 3) files.add(e.slice(3));
  for (const f of git(['log', `--since=${since.toISOString()}`, '--no-merges', '--name-only', '--no-renames', '-z', '--format=']).split('\0')) if (f.trim()) committed.add(f.trim());
  const out = [];
  for (const f of [...new Set([...committed, ...files])].slice(0, MAX_FILES)) {
    const full = path.join(root, f);
    if (isInside(full, vault)) continue;
    let at = null;
    const said = committed.has(f) || cmds.some((c) => names(c, path.basename(f)));
    for (const p of said ? [full, path.dirname(full)] : [full]) {
      try {
        at = fs.statSync(p).mtimeMs;
        break;
      } catch {}
    }
    if (at !== null && at >= since.getTime()) out.push({ file: full, at });
  }
  return out;
}

// Whether a command names the file or one of its folders inside the repo.
function named(file, repo, cmds) {
  const segs = path.relative(repo, file).split(/[\\/]/);
  return segs.some((s) => cmds.some((c) => names(c, s)));
}

// { files, at } = what the turn's commands (`cmds`, from `writing`) changed and when the last of it was written, or
// null. `shared`: other sessions worked in the meantime, so only what a command names is this session's.
function find({ cmds, since, cwd, dirs, vault, accept, shared = false, deadline = Date.now() + BUDGET_MS }) {
  if (!cmds.length || !since) return null;
  const found = repos(cwd, dirs, vault, cmds, accept).flatMap((r) => changed(r, since, vault, deadline, cmds).filter((f) => !shared || named(f.file, r, cmds)));
  if (!found.length) return null;
  found.sort((a, b) => b.at - a.at);
  return { files: found.map((f) => f.file), at: new Date(found[0].at) };
}

module.exports = { commands, writing, repos, changed, find, BUDGET_MS };
