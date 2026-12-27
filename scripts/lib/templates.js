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

// The keys the plugin writes itself: a template never sets them.
const KEPT = new Set(['type', 'title', 'project', 'status', 'completed_at', 'blocked', 'feature', 'todo', 'stage', 'distils', 'distilled', 'session', 'to', 'created', 'updated']);

// {{title}}, {{date}} and {{time}} as in Obsidian, with a format too: {{date:DD/MM/YYYY}}.
function fillOwn(text, title, now) {
  const p = (n) => String(n).padStart(2, '0');
  const parts = { YYYY: now.getFullYear(), YY: p(now.getFullYear() % 100), MM: p(now.getMonth() + 1), M: now.getMonth() + 1, DD: p(now.getDate()), D: now.getDate(), HH: p(now.getHours()), H: now.getHours(), mm: p(now.getMinutes()), m: now.getMinutes(), ss: p(now.getSeconds()), s: now.getSeconds() };
  const format = (f) => f.replace(/\[([^\]]*)\]|YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s/g, (k, said) => (said !== undefined ? said : parts[k]));
  return text.replace(/\{\{\s*(title|date|time)\s*(?::([^{}]*))?\}\}/gi, (_, k, f) => (k.toLowerCase() === 'title' ? title : format(f || (k.toLowerCase() === 'date' ? 'YYYY-MM-DD' : 'HH:mm'))));
}

// A template of the vault, filled: { data, body }.
function own(ctx, name, { title }) {
  const dir = ownDir(ctx.vault);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && !f.endsWith('.local.md')).map((f) => f.slice(0, -3));
  } catch {}
  const found = names.find((n) => n.normalize('NFC').toLowerCase() === String(name).normalize('NFC').toLowerCase());
  if (!found) throw Object.assign(new Error('no-template'), { name, names, dir: dir ? path.relative(ctx.vault, dir).replace(/\\/g, '/') : null });
  const now = ctx.now || new Date();
  // filled after it is read, so a comma or a quote in the title stays in its value
  const { data, body } = require('./frontmatter').parse(fs.readFileSync(path.join(dir, `${found}.md`), 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n'));
  const filled = (v) => (Array.isArray(v) ? v.map(filled) : typeof v === 'string' ? fillOwn(v, title, now) : v);
  const type = data.type;
  return { type, data: Object.fromEntries(Object.entries(data).filter(([k]) => !KEPT.has(k)).map(([k, v]) => [k, filled(v)])), body: fillOwn(body, title, now) };
}

module.exports = { own, DIR, load, fill };
