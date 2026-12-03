'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { resolveWorkspace, projectFor, projectCandidate, relatedCandidates } = require('../scripts/lib/resolve');
const { defaults } = require('../scripts/lib/config');

const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-resolve-'));

function cfgWith(workspaces, ignore = []) {
  const cfg = defaults();
  cfg.root = join(t, 'root');
  cfg.workspaces = workspaces;
  cfg.ignore = ignore;
  return cfg;
}

const cfg = cfgWith({
  work: { paths: [join(t, 'work')] },
  blog: { paths: [join(t, 'work', 'Blog')] },
  side: { paths: [join(t, 'side')], vault: join(t, 'work', 'notes-vault') },
}, [join(t, 'work', 'tmp')]);

test('longest path prefix wins', () => {
  const a = resolveWorkspace(cfg, join(t, 'work', 'repo', 'x.js'));
  assert.equal(a.status, 'mapped');
  assert.equal(a.name, 'work');
  assert.equal(a.via, 'path');
  assert.equal(a.mappedDir, join(t, 'work'));
  assert.equal(a.vault, join(t, 'root', 'work'));
  assert.equal(resolveWorkspace(cfg, join(t, 'work', 'Blog', 'a')).name, 'blog');
});

test('prefix match respects path boundaries', () => {
  assert.equal(resolveWorkspace(cfg, join(t, 'work-old')).status, 'unmapped');
  assert.equal(resolveWorkspace(cfg, join(t, 'work-old', 'f.md')).status, 'unmapped');
});

test('vault maps to its own workspace even inside another mapped path', () => {
  const r = resolveWorkspace(cfg, join(t, 'work', 'notes-vault', '10_Notes', 'a.md'));
  assert.equal(r.status, 'mapped');
  assert.equal(r.name, 'side');
  assert.equal(r.via, 'vault');
});

test('ignored folder', () => {
  assert.equal(resolveWorkspace(cfg, join(t, 'work', 'tmp', 'x')).status, 'ignored');
});

test('unmapped folder', () => {
  assert.equal(resolveWorkspace(cfg, join(t, 'elsewhere')).status, 'unmapped');
});

test('resolves across separator and case differences on win32', { skip: process.platform !== 'win32' }, () => {
  const p = join(t, 'work', 'Repo').replace(/\\/g, '/').toUpperCase() + '/';
  const r = resolveWorkspace(cfg, p);
  assert.equal(r.status, 'mapped');
  assert.equal(r.name, 'work');
});

test('projectFor returns first segment with original casing', () => {
  fs.mkdirSync(join(t, 'work', 'My-Repo', '.git'), { recursive: true });
  assert.equal(projectFor(cfg, 'work', join(t, 'work', 'My-Repo', 'src', 'a.js')), 'My-Repo');
  assert.equal(projectFor(cfg, 'work', join(t, 'work')), null);
  assert.equal(projectFor(cfg, 'side', join(t, 'work', 'notes-vault', 'x.md')), null);
  assert.equal(projectFor(cfg, 'work', join(t, 'elsewhere', 'a')), null);
});

test('relatedCandidates finds -suffix siblings both ways', () => {
  const d = join(t, 'siblings');
  for (const n of ['game', 'game-src', 'gamex', 'other']) fs.mkdirSync(join(d, n), { recursive: true });
  fs.writeFileSync(join(d, 'game-notes'), 'a file, not a dir');
  assert.deepEqual(relatedCandidates(d, 'game'), ['game-src']);
  assert.deepEqual(relatedCandidates(d, 'game-src'), ['game']);
  assert.deepEqual(relatedCandidates(d, 'other'), []);
  assert.deepEqual(relatedCandidates(join(d, 'missing'), 'game'), []);
});

// A workspace of its own for the routing rule: <ws>/<folder> is a project only with a hub, a project folder or a repo.
function routing() {
  const r = fs.mkdtempSync(join(os.tmpdir(), 'sb-route-'));
  const c = defaults();
  c.root = join(r, 'root');
  c.workspaces = { w: { paths: [join(r, 'code')] } };
  const code = join(r, 'code');
  const vault = join(r, 'root', 'w');
  fs.mkdirSync(code, { recursive: true });
  return { cfg: c, code, vault, at: (...p) => join(code, ...p) };
}

test('a plain subfolder is not a project', () => {
  const { cfg: c, at } = routing();
  fs.mkdirSync(at('trunk', 'src'), { recursive: true });
  assert.equal(projectFor(c, 'w', at('trunk', 'src', 'a.c')), null);
  assert.equal(projectCandidate(c, 'w', at('trunk', 'src', 'a.c')), 'trunk');
});

test('a repo subfolder is a project (.git dir or file, .svn, .hg)', () => {
  const { cfg: c, at } = routing();
  fs.mkdirSync(at('repo-a', '.git'), { recursive: true });
  fs.mkdirSync(at('wt'), { recursive: true });
  fs.writeFileSync(at('wt', '.git'), 'gitdir: elsewhere\n');
  fs.mkdirSync(at('old-svn', '.svn'), { recursive: true });
  fs.mkdirSync(at('merc', '.hg'), { recursive: true });
  assert.equal(projectFor(c, 'w', at('repo-a', 'src', 'x.js')), 'repo-a');
  assert.equal(projectFor(c, 'w', at('wt', 'x.js')), 'wt');
  assert.equal(projectFor(c, 'w', at('old-svn')), 'old-svn');
  assert.equal(projectFor(c, 'w', at('merc', 'y')), 'merc');
});

test('a grouping folder of repos stays a project', () => {
  const { cfg: c, at } = routing();
  fs.mkdirSync(at('group', 'repo-x', '.git'), { recursive: true });
  assert.equal(projectFor(c, 'w', at('group', 'repo-x', 'a.js')), 'group');
});

test('a hub or a project folder in the vault makes it a project', () => {
  const { cfg: c, at, vault } = routing();
  fs.mkdirSync(at('notes-only'), { recursive: true });
  fs.mkdirSync(at('cards-only'), { recursive: true });
  fs.mkdirSync(join(vault, '20_Projects', 'cards-only', 'Tasks'), { recursive: true });
  fs.writeFileSync(join(vault, '20_Projects', 'cards-only', 'Tasks', 'One.md'), '---\ntype: task\n---\n# One\n');
  fs.writeFileSync(join(vault, '20_Projects', 'notes-only.md'), '---\ntype: project\n---\n# notes-only\n');
  assert.equal(projectFor(c, 'w', at('notes-only', 'a.md')), 'notes-only');
  assert.equal(projectFor(c, 'w', at('cards-only', 'a.md')), 'cards-only');
});

test('an empty project folder left in the vault does not make a project', () => {
  const { cfg: c, at, vault } = routing();
  fs.mkdirSync(at('trunk', 'src'), { recursive: true });
  fs.mkdirSync(join(vault, '20_Projects', 'trunk', 'Tasks'), { recursive: true });
  assert.equal(projectFor(c, 'w', at('trunk', 'src')), null);
  fs.writeFileSync(join(vault, '20_Projects', 'trunk', 'Tasks', 'Card.md'), '---\ntype: task\n---\n# Card\n');
  assert.equal(projectFor(c, 'w', at('trunk', 'src')), 'trunk');
});

test('an Obsidian vault folder is not a project unless it has a hub', () => {
  const { cfg: c, at, vault } = routing();
  fs.mkdirSync(at('notes', '.git'), { recursive: true });
  fs.mkdirSync(at('notes', '.obsidian'), { recursive: true });
  fs.mkdirSync(at('group', 'my-vault', '.git'), { recursive: true });
  fs.mkdirSync(at('group', 'my-vault', '.obsidian'), { recursive: true });
  assert.equal(projectFor(c, 'w', at('notes', 'a.md')), null);
  assert.equal(projectFor(c, 'w', at('group', 'x.md')), null);
  fs.mkdirSync(join(vault, '20_Projects'), { recursive: true });
  fs.writeFileSync(join(vault, '20_Projects', 'notes.md'), '---\ntype: project\n---\n# notes\n');
  assert.equal(projectFor(c, 'w', at('notes', 'a.md')), 'notes');
});
