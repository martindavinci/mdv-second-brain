'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { FLAGS, GLOBAL_FLAGS, checkFlags } = require('../scripts/lib/usage');

const repo = join(__dirname, '..');
const read = (f) => fs.readFileSync(join(repo, f), 'utf8');
const declared = new Set([...GLOBAL_FLAGS, ...Object.values(FLAGS).flatMap((e) => Object.keys(e.flags))]);

test('every flag the CLI reads is declared', () => {
  const src = read('scripts/brain.js');
  const used = new Set([...src.matchAll(/flags(?:\.([a-zA-Z]+)|\['([a-z-]+)'\])/g)].map((m) => m[1] || m[2]));
  // project relate reads its relation flags through a helper
  for (const k of ['depends-on', 'used-by', 'source-of', 'built-from', 'related']) used.add(k);
  for (const f of used) assert.ok(declared.has(f), `flag --${f} is read by brain.js but declared nowhere`);
});

test('a flag documented with a value takes the next word as its value', () => {
  const { parseArgs } = require('../scripts/brain');
  for (const [key, { flags }] of Object.entries(FLAGS)) {
    for (const [flag, what] of Object.entries(flags)) {
      if (/^</.test(what)) assert.deepEqual([parseArgs([...key.split(' '), `--${flag}`, 'word']).flags[flag]].flat(), ['word'], `${key} --${flag}`);
    }
  }
});

test('every documented invocation passes the flag check', () => {
  const docs = ['skills/second-brain/SKILL.md', 'codex/skills/second-brain/SKILL.md', 'skills/second-brain/bootstrap.md', 'skills/second-brain/board.md', 'skills/second-brain/activation.md', 'skills/second-brain/places.md', 'commands/brain.md', 'README.md'];
  const groups = new Set(['task', 'issue', 'feature', 'idea', 'project', 'workspace', 'secret', 'attention', 'postmortem', 'board', 'live', 'number', 'keep-out']);
  let seen = 0;
  for (const f of docs) {
    for (const m of read(f).matchAll(/`brain ([^`]*)`/g)) {
      const tokens = m[1].split(/\s+/).filter(Boolean);
      const words = tokens.filter((t) => /^[a-z]+$/.test(t));
      const cmd = words[0];
      if (!cmd || !FLAGS[cmd] && !Object.keys(FLAGS).some((k) => k.startsWith(`${cmd} `))) continue;
      const sub = groups.has(cmd) ? tokens[tokens.indexOf(cmd) + 1] : undefined;
      const flags = {};
      for (const t of tokens) if (/^--[a-z]/.test(t)) for (const alt of t.slice(2).split('|')) flags[alt.replace(/^--/, '').replace(/[^a-z-].*$/, '')] = true;
      assert.doesNotThrow(() => checkFlags(cmd, /^[a-z]+$/.test(sub || '') ? sub : undefined, flags), `${f}: brain ${m[1]}`);
      seen++;
    }
  }
  assert.ok(seen > 20, String(seen));
});

test('the hook background refresh and the attention queue commands pass the flag check', () => {
  assert.doesNotThrow(() => checkFlags('attention', undefined, { config: 'x', workspace: 'w', refresh: true, quiet: true }));
  assert.doesNotThrow(() => checkFlags('attention', 'snooze', { config: 'x', workspace: 'w', until: '2026-12-31' }));
  assert.doesNotThrow(() => checkFlags('attention', 'done', { config: 'x', workspace: 'w' }));
  assert.doesNotThrow(() => checkFlags('check', undefined, { config: 'x', workspace: 'w' }));
  assert.doesNotThrow(() => checkFlags('checkpoint', undefined, { session: 's', status: 'a', next: 'b', open: 'c', log: 'd', ask: 'e' }));
});

test('an unknown flag names itself, the command and its help', () => {
  assert.throws(() => checkFlags('task', 'add', { bogus: '1' }), /unknown flag --bogus for brain task add; brain task add --help/);
  assert.throws(() => checkFlags('show', undefined, { status: 'x' }), /unknown flag --status for brain show; brain show --help/);
});
