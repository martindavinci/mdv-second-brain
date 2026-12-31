'use strict';
// A short `brain` command in a folder of the user's PATH. It runs the newest installed version of the plugin, so it does
// not expire with an update; the session comes from the agent's own environment.
const fs = require('node:fs');
const path = require('node:path');
const { writeWhole } = require('./files');

const MARK = 'mdv-second-brain launcher';
const JS = 'brain.launcher.js';
const NAMES = ['brain', 'brain.cmd', JS];
// the folders it was written to, next to the global configuration
const recordFile = (globalFile) => path.join(path.dirname(globalFile), 'launcher.json');

function folders(globalFile) {
  try {
    const d = JSON.parse(fs.readFileSync(recordFile(globalFile), 'utf8'));
    return Array.isArray(d) ? d.filter((f) => typeof f === 'string') : [];
  } catch {
    return [];
  }
}

function record(globalFile, list) {
  fs.mkdirSync(path.dirname(globalFile), { recursive: true });
  writeWhole(recordFile(globalFile), JSON.stringify([...new Set(list)], null, 2) + '\n');
}

const script = (fallback) => `// ${MARK}: written by \`brain launcher\`, removed by \`brain launcher --remove\`
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const num = (v) => String(v).split(/[.-]/).slice(0, 3).map((x) => Number(x) || 0);
const newer = (a, b) => [0, 1, 2].reduce((r, i) => r || (num(b.version)[i] || 0) - (num(a.version)[i] || 0), 0);
const fallback = ${JSON.stringify(fallback)};
let found = [];
try {
  const all = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins', 'installed_plugins.json'), 'utf8')).plugins;
  found = Object.entries(all).filter(([k]) => k.split('@')[0] === 'mdv-second-brain').flatMap(([, v]) => v).filter((i) => i && i.installPath).sort(newer).map((i) => path.join(i.installPath, 'scripts', 'brain.js'));
} catch {}
// installed by another host: the versions kept side by side, <plugin>/<version>/scripts/brain.js
const kept = path.dirname(path.dirname(path.dirname(fallback)));
let beside = [];
try {
  beside = fs.readdirSync(kept).filter((v) => /^\\d+\\.\\d+/.test(v)).map((v) => ({ version: v })).sort(newer).map((i) => path.join(kept, i.version, 'scripts', 'brain.js'));
} catch {}
const cli = [...found, ...beside, fallback].find((f) => fs.existsSync(f));

// PowerShell runs brain.cmd through cmd, which stops at the first line break of a text and fills in %NAMES%. The line it
// was given is whole in MDV_BRAIN_LINE: read it as Windows programs do, when it is only this command.
function given() {
  const line = process.env.MDV_BRAIN_LINE || '';
  delete process.env.MDV_BRAIN_LINE;
  const m = /^(?:"[^"]*"|\\S+)(?:\\s+\\/[dqsv](?::\\w+)?)*\\s+\\/c\\s+"("?)(.*)"\\s*$/is.exec(line);
  const self = path.join(__dirname, 'brain.cmd').toLowerCase();
  if (process.platform !== 'win32' || !m || !m[2].toLowerCase().startsWith(self + m[1])) return null;
  const rest = m[2].slice(self.length + m[1].length);
  const out = [];
  let cur = null;
  let quoted = false;
  for (let i = 0; i < rest.length; i++) {
    let c = rest[i];
    if (c === '\\\\') {
      let n = 1;
      while (rest[i + n] === '\\\\') n++;
      const q = rest[i + n] === '"';
      cur = (cur || '') + '\\\\'.repeat(q ? n >> 1 : n);
      i += n - 1;
      if (q && n % 2) cur += rest[++i];
    } else if (c === '"') {
      cur = cur || '';
      if (quoted && rest[i + 1] === '"') cur += rest[++i];
      else quoted = !quoted;
    } else if (!quoted && /\\s/.test(c)) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else {
      // more than one command, or a sign cmd reads itself
      if (!quoted && /[&|<>^]/.test(c)) return null;
      cur = (cur || '') + c;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

if (!cli) {
  console.error('brain: the plugin is not installed any more (its commands were in ' + fallback + ')');
  process.exitCode = 1;
} else require(cli).main(given() || process.argv.slice(2), { env: process.env }).then((code) => (process.exitCode = code));
`;

const ours = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').includes(MARK);
  } catch {
    return false;
  }
};

function files(dir, cli) {
  // forward slashes: sh of Git Bash and node both take them
  const slashed = path.join(dir, JS).replace(/\\/g, '/').replace(/(["$`\\])/g, '\\$1');
  // no path in brain.cmd: cmd would read an accent in it with another code page
  const cmd = ['@rem ' + MARK, '@setlocal EnableDelayedExpansion', '@set "MDV_BRAIN_LINE=!CMDCMDLINE!"', '@setlocal DisableDelayedExpansion', `@node "%~dp0${JS}" %*`, ''].join('\r\n');
  return { [JS]: script(cli), brain: `#!/bin/sh\n# ${MARK}\nexec node "${slashed}" "$@"\n`, 'brain.cmd': cmd };
}

function install(dir, { globalFile, cli }) {
  const taken = NAMES.map((n) => path.join(dir, n)).filter((f) => fs.existsSync(f) && !ours(f));
  if (taken.length) throw Object.assign(new Error('launcher-taken'), { files: taken });
  fs.mkdirSync(dir, { recursive: true });
  const made = Object.entries(files(dir, cli)).map(([n, text]) => {
    writeWhole(path.join(dir, n), text, { mode: 0o755 });
    return path.join(dir, n);
  });
  record(globalFile, [...folders(globalFile), dir]);
  return { files: made };
}

function remove(dir, { globalFile }) {
  const gone = NAMES.map((n) => path.join(dir, n)).filter(ours);
  for (const f of gone) fs.rmSync(f);
  const left = folders(globalFile);
  if (left.includes(dir)) record(globalFile, left.filter((d) => d !== dir));
  return gone;
}

const onPath = (dir, env = {}) => String(env.PATH || env.Path || '').split(path.delimiter).some((d) => d && path.resolve(d).toLowerCase() === path.resolve(dir).toLowerCase());
// Whether the short command was installed for this configuration.
const installed = (globalFile) => folders(globalFile).some((d) => ours(path.join(d, 'brain')));

module.exports = { install, remove, onPath, installed };
