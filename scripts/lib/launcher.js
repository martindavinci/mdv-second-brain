'use strict';
// A short `brain` command in a folder of the user's PATH. It runs the newest installed version of the plugin, so it does
// not expire with an update; the session comes from the agent's own environment.
const fs = require('node:fs');
const path = require('node:path');

const MARK = 'mdv-second-brain launcher';
const NAMES = ['brain', 'brain.cmd'];
const jsFile = (globalFile) => path.join(path.dirname(globalFile), 'launcher.js');

const script = (fallback) => `// ${MARK}: written by \`brain launcher\`, removed by \`brain launcher --remove\`
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const num = (v) => String(v).split(/[.-]/).slice(0, 3).map((x) => Number(x) || 0);
const newer = (a, b) => num(b.version).reduce((r, n, i) => r || n - num(a.version)[i], 0);
let found = [];
try {
  const all = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins;
  found = Object.entries(all).filter(([k]) => k.split('@')[0] === 'mdv-second-brain').flatMap(([, v]) => v).filter((i) => i && i.installPath).sort(newer).map((i) => path.join(i.installPath, 'scripts', 'brain.js'));
} catch {}
const cli = [...found, ${JSON.stringify(fallback)}].find((f) => fs.existsSync(f));
if (!cli) {
  console.error('brain: the plugin is not installed any more (its commands were in ' + ${JSON.stringify(fallback)} + ')');
  process.exitCode = 1;
} else require(cli).main(process.argv.slice(2), { env: process.env }).then((code) => (process.exitCode = code));
`;

const ours = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').includes(MARK);
  } catch {
    return false;
  }
};

function files(js) {
  // forward slashes: sh of Git Bash and node both take them
  const slashed = js.replace(/\\/g, '/').replace(/(["$`\\])/g, '\\$1');
  return { brain: `#!/bin/sh\n# ${MARK}\nexec node "${slashed}" "$@"\n`, 'brain.cmd': `@rem ${MARK}\r\n@node "${js.replace(/%/g, '%%')}" %*\r\n` };
}

function install(dir, { globalFile, cli }) {
  const taken = NAMES.map((n) => path.join(dir, n)).filter((f) => fs.existsSync(f) && !ours(f));
  if (taken.length) throw Object.assign(new Error('launcher-taken'), { files: taken });
  const js = jsFile(globalFile);
  fs.mkdirSync(path.dirname(js), { recursive: true });
  fs.writeFileSync(js, script(cli));
  fs.mkdirSync(dir, { recursive: true });
  const made = Object.entries(files(js)).map(([n, text]) => {
    fs.writeFileSync(path.join(dir, n), text, { mode: 0o755 });
    return path.join(dir, n);
  });
  return { js, files: made };
}

function remove(dir, { globalFile }) {
  const gone = [...NAMES.map((n) => path.join(dir, n)), jsFile(globalFile)].filter(ours);
  for (const f of gone) fs.rmSync(f);
  return gone;
}

const onPath = (dir, env = {}) => String(env.PATH || env.Path || '').split(path.delimiter).some((d) => d && path.resolve(d).toLowerCase() === path.resolve(dir).toLowerCase());
// Whether the short command was installed for this configuration.
const installed = (globalFile) => ours(jsFile(globalFile));

module.exports = { install, remove, onPath, installed };
