'use strict';
// Size budgets: report what the agent must distil, rotate what the CLI can move without losing anything.
const fs = require('node:fs');
const path = require('node:path');
const frontmatter = require('./frontmatter');
const { defaults } = require('./config');
const { isPrivate, parseYmd } = require('./names');
const projects = require('./projects');
const { writeWhole } = require('./files');

const budgetsOf = (ctx) => ({ ...defaults().budgets, ...(ctx.budgets || {}) });
const rel = (ctx, f) => path.relative(ctx.vault, f).replace(/\\/g, '/');


// The state of a card over its budget ({ chars, budget }), or null.
function stateOver(ctx, file) {
  const tasks = require('./tasks');
  if (!/[\\/](Tasks|Issues)[\\/][^\\/]+\.md$/.test(file) || !fs.existsSync(file)) return null;
  const { body } = frontmatter.parse(fs.readFileSync(file, 'utf8'));
  const sec = tasks.sectionOf(body, 'Status') || tasks.sectionOf(body, 'Stato');
  const chars = sec ? sec.split('\n').slice(1).join('\n').trim().length : 0;
  const budget = budgetsOf(ctx).state;
  return chars > budget ? { chars, budget } : null;
}

// `planned`: a file → its text once the upkeep has run (null: it will be gone), to know before it does.
function check(ctx, { planned = new Map() } = {}) {
  const tasks = require('./tasks');
  const b = budgetsOf(ctx);
  const out = [];
  const over = (file, chars, budget) => {
    if (chars > budget) out.push({ file: rel(ctx, file), chars, budget });
  };
  for (const p of projects.projectNames(ctx.vault)) {
    const hub = projects.findHub(ctx.vault, p);
    if (hub) over(hub, fs.readFileSync(hub, 'utf8').length, b.hub);
    const dir = projects.projectDir(ctx.vault, p);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      if (!f.endsWith('.md') || isPrivate(f) || file === hub) continue;
      const text = fs.readFileSync(file, 'utf8');
      if (frontmatter.parse(text).data.type !== 'postmortem') over(file, text.length, b.note);
    }
  }
  const textOf = (file) => (planned.has(file) ? planned.get(file) || '' : fs.readFileSync(file, 'utf8'));
  for (const file of tasks.itemFiles(ctx.vault, ['feature'])) over(file, textOf(file).length, b.note);
  for (const [f, key] of [['MEMORY.md', 'memory'], ['DECISIONS.md', 'decisions']]) {
    const file = path.join(ctx.vault, f);
    if (fs.existsSync(file)) over(file, textOf(file).length, b[key]);
  }
  for (const file of tasks.itemFiles(ctx.vault)) {
    const long = planned.get(file) === null ? null : stateOver(ctx, file);
    if (long) out.push({ file: rel(ctx, file), ...long, kind: 'state' });
  }
  return out;
}

// Log entries: a line starting with "- " plus its indented continuation lines.
function entriesOf(lines) {
  const entries = [];
  for (const l of lines) {
    if (/^- /.test(l) || !entries.length) entries.push([l]);
    else entries[entries.length - 1].push(l);
  }
  return entries.map((e) => e.join('\n'));
}

// The Logs over their budget: { file, archFile, name, moved: [entry], text } — text: the note without them.
function planRotation(ctx) {
  const tasks = require('./tasks');
  const limit = budgetsOf(ctx).log;
  const out = [];
  for (const file of tasks.itemFiles(ctx.vault)) {
    const text = fs.readFileSync(file, 'utf8');
    const { data, body } = frontmatter.parse(text);
    const sec = tasks.sectionOf(body, 'Log');
    if (!sec || sec.length <= limit) continue;
    const name = path.basename(file, '.md');
    const link = `→ [[${name} — Log]]`;
    const [heading, ...rest] = sec.split('\n');
    // blank lines inside an entry belong to it; only the trailing ones of the section are dropped
    const body0 = rest.filter((l) => l.trim() !== link);
    while (body0.length && !body0[body0.length - 1].trim()) body0.pop();
    while (body0.length && !body0[0].trim()) body0.shift();
    const entries = entriesOf(body0);
    const keep = [];
    let size = heading.length + link.length + 2;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (keep.length && size + entries[i].length + 1 > limit / 2) break;
      keep.unshift(entries[i]);
      size += entries[i].length + 1;
    }
    const moved = entries.slice(0, entries.length - keep.length);
    if (!moved.length) continue;
    const archFile = path.join(tasks.archiveDir(ctx.vault, file), `${name} — Log.md`);
    const newSec = [heading, link, ...keep].join('\n');
    // splice by index (a "$&" in the log must stay literal) and keep the frontmatter as written
    const at = body.indexOf(sec);
    out.push({ file, archFile, name, moved, text: frontmatter.setBody(text, body.slice(0, at) + newSec + body.slice(at + sec.length)) });
  }
  return out;
}

function rotateLogs(ctx) {
  const plan = planRotation(ctx);
  for (const { file, archFile, name, moved, text } of plan) {
    fs.mkdirSync(path.dirname(archFile), { recursive: true });
    const prev = fs.existsSync(archFile) ? fs.readFileSync(archFile, 'utf8').replace(/\n*$/, '\n') : `# ${name} — Log\n\n`;
    writeWhole(archFile, prev + moved.join('\n') + '\n');
    writeWhole(file, text);
  }
  return plan.length;
}

// The decisions struck out for more than `days`: { file, arch, moved: [line], kept: [line] }.
function planDecisions(ctx, now, days) {
  const file = path.join(ctx.vault, 'DECISIONS.md');
  const arch = path.join(ctx.vault, '90_Archive', 'Decisions Archive.md');
  if (!fs.existsSync(file)) return { file, arch, moved: [], kept: [] };
  const cutoff = now.getTime() - days * 86400000;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const moved = [];
  const kept = lines.filter((l) => {
    const m = /^- (\d{4}-\d{2}-\d{2}).*~~.+~~/.exec(l);
    const d = m && parseYmd(m[1]);
    if (d && d.getTime() < cutoff) {
      moved.push(l);
      return false;
    }
    return true;
  });
  return { file, arch, moved, kept };
}

function archiveDecisions(ctx, now = new Date(), days = 14) {
  const { file, arch, moved, kept } = planDecisions(ctx, now, days);
  if (!moved.length) return 0;
  fs.mkdirSync(path.dirname(arch), { recursive: true });
  const prev = fs.existsSync(arch) ? fs.readFileSync(arch, 'utf8').replace(/\n*$/, '\n') : '# Decisions Archive\n\n';
  writeWhole(arch, prev + moved.join('\n') + '\n');
  writeWhole(file, kept.join('\n'));
  return moved.length;
}

module.exports = { check, stateOver, entriesOf, planRotation, rotateLogs, planDecisions, archiveDecisions, budgetsOf };
