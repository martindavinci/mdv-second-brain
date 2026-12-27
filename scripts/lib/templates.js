'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', 'skills', 'second-brain', 'templates');

function load(lang, name) {
  const own = path.join(DIR, String(lang || 'en'), name);
  return fs.readFileSync(fs.existsSync(own) ? own : path.join(DIR, 'en', name), 'utf8');
}

function fill(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (all, k) => (vars[k] === undefined ? all : String(vars[k])));
}

// The folder of the vault's own templates: the one set in Obsidian's template plugin, else 80_Assets/Templates.
function ownDir(vault) {
  let folder = '80_Assets/Templates';
  try {
    const set = JSON.parse(fs.readFileSync(path.join(vault, '.obsidian', 'templates.json'), 'utf8')).folder;
    if (typeof set === 'string' && set.trim()) folder = set;
  } catch {}
  const dir = path.resolve(vault, folder);
  return require('./paths').isInside(dir, vault) ? dir : null;
}

// A template of the vault, filled: { data, body }. {{title}}, {{date}} and {{time}} as in Obsidian.
function own(ctx, name, { title }) {
  const { ymd } = require('./names');
  const dir = ownDir(ctx.vault);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && !f.endsWith('.local.md')).map((f) => f.slice(0, -3));
  } catch {}
  const found = names.find((n) => n.normalize('NFC').toLowerCase() === String(name).normalize('NFC').toLowerCase());
  if (!found) throw Object.assign(new Error('no-template'), { name, names, dir: dir ? path.relative(ctx.vault, dir).replace(/\\/g, '/') : null });
  const now = ctx.now || new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return require('./frontmatter').parse(fill(fs.readFileSync(path.join(dir, `${found}.md`), 'utf8').replace(/\r\n/g, '\n'), { title, date: ymd(now), time }));
}

module.exports = { own, DIR, load, fill };
