'use strict';
// Whether a newer version of this plugin is out, and what is new after an update. The network is asked only by the
// detached run after a turn (`check`), at most once a day; the session start (`lines`) reads what it left in the
// plugin's own state folder.
const fs = require('node:fs');
const path = require('node:path');
const { compareVersions, writeAtomic } = require('./attention');
const { ymd } = require('./names');

const NAME = 'mdv-second-brain';
const REPO = 'https://github.com/martindavinci/mdv-second-brain';
const DAY = 86400000;
const NEWS = 3;
const ROOT = path.join(__dirname, '..', '..');
const fileOf = (stateDir) => path.join(stateDir, 'update.json');
const clip = (s, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function readJson(file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return d && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
}
const save = (stateDir, d) => writeAtomic(fileOf(stateDir), JSON.stringify(d, null, 2) + '\n');

// Asks the plugin's repo for its tags; a failed try counts too, so that a machine offline does not ask at every turn.
function check({ stateDir, now = new Date(), run }) {
  const d = readJson(fileOf(stateDir));
  const age = now - Date.parse(d.tried || '');
  if (age >= 0 && age < DAY) return;
  // first, so that the runs of other workspaces do not ask too
  save(stateDir, { ...d, tried: now.toISOString() });
  let latest = null;
  try {
    const out = String(run('git', ['ls-remote', '--tags', REPO], path.dirname(stateDir)));
    const all = [...out.matchAll(/refs\/tags\/v(\d+\.\d+\.\d+)$/gm)].map((m) => m[1]);
    latest = all.sort(compareVersions).pop() || null;
  } catch {}
  // read again: the network took its time
  if (latest) save(stateDir, { ...readJson(fileOf(stateDir)), latest });
}

// The marketplace is in the path of an installed copy: …/cache/<marketplace>/<plugin>/<version>.
function commands(root, host) {
  const p = path.resolve(root).split(path.sep);
  const market = p[p.length - 4] === 'cache' && /^[\w.-]+$/.test(p[p.length - 3]) ? p[p.length - 3] : NAME;
  return host === 'codex' ? `\`codex plugin marketplace upgrade ${market}\`, then \`codex plugin add ${NAME}@${market}\`` : `\`claude plugin marketplace update ${market}\`, then \`claude plugin update ${NAME}@${market}\``;
}

// The first points of the changelog after `from`, up to `to`, the newest version first.
function news(root, from, to) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  } catch {}
  const out = [];
  let on = false;
  for (const l of text.split(/\r?\n/)) {
    const h = /^## (\d+\.\d+\.\d+)/.exec(l);
    if (h) on = compareVersions(h[1], from) > 0 && compareVersions(h[1], to) <= 0;
    else if (on && l.startsWith('- ') && out.length < NEWS) out.push(clip(l.replace(/\*\*/g, '')));
  }
  return out;
}

// The lines for the session context: what is new in the version now at work, once; a newer one that is out, once a day
// (never with `ask` false).
function lines({ stateDir, now = new Date(), host = 'claude', root = ROOT, ask = true }) {
  const { version } = readJson(path.join(root, 'package.json'));
  if (!version) return [];
  const d = readJson(fileOf(stateDir));
  const seen = d.seen && typeof d.seen === 'object' ? d.seen : {};
  const out = [];
  const next = { ...d };
  // an older copy still running in another chat is no update
  if (!seen[host] || compareVersions(version, seen[host]) > 0) {
    next.seen = { ...seen, [host]: version };
    const points = seen[host] ? news(root, seen[host], version) : [];
    if (points.length) out.push(`${NAME} updated from ${seen[host]} to ${version}, what is new (CHANGELOG.md of the plugin has the rest):`, ...points);
  }
  const said = d.said && typeof d.said === 'object' ? d.said : {};
  if (ask && typeof d.latest === 'string' && compareVersions(d.latest, version) > 0 && said[host] !== ymd(now)) {
    next.said = { ...said, [host]: ymd(now) };
    out.push(`${NAME} ${version} is installed, ${d.latest} is out: tell the user in one line, with the commands: ${commands(root, host)}, then a new session`);
  }
  if (next.seen !== d.seen || next.said !== d.said) save(stateDir, next);
  return out;
}

module.exports = { check, lines };
