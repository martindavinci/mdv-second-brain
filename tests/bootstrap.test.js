'use strict';
// brain bootstrap: the git repos under a workspace's folders become project hubs, re-runnable.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { read, write, io, asOtherAccount } = require('./helpers');
const { main } = require('../scripts/brain');
const { defaults, saveConfig } = require('../scripts/lib/config');
const frontmatter = require('../scripts/lib/frontmatter');

const g = (dir, args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function repo(dir, { remote, files = {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, ['init', '-q', '-b', 'main']);
  g(dir, ['config', 'user.name', 'T']);
  g(dir, ['config', 'user.email', 't@example.invalid']);
  write(join(dir, 'README.md'), '# repo\n');
  for (const [f, s] of Object.entries(files)) write(join(dir, f), s);
  g(dir, ['add', '-A']);
  g(dir, ['commit', '-q', '-m', 'init']);
  if (remote) g(dir, ['remote', 'add', 'origin', remote]);
}

// A workspace folder with repos of every kind the bootstrap meets, and the vault inside it.
async function workspace() {
  const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-boot-'));
  const code = join(t, 'code');
  repo(join(code, 'app'), { remote: 'https://someone:s3cr3t@example.invalid/me/app.git', files: { 'package.json': '{"scripts":{"build":"x","test":"y"}}' } });
  repo(join(code, 'site-src'), { files: { 'scripts/build.js': "const out = path.resolve(ROOT, '..', 'site');\nconst old = path.resolve(ROOT, '..', 'old-name');\n" } });
  repo(join(code, 'site'));
  repo(join(code, 'tmpl'));
  repo(join(code, 'content'));
  g(join(code, 'content'), ['remote', 'add', 'template', join(code, 'tmpl')]);
  repo(join(code, 'legacy'));
  repo(join(code, 'tools'));
  fs.mkdirSync(join(code, 'plain-folder'));
  const cfgFile = join(t, 'cfg', 'config.json');
  const cfg = defaults();
  cfg.root = join(t, 'root');
  cfg.ignore = [join(code, 'legacy')];
  saveConfig(cfg, cfgFile);
  const env = { MDV_SECOND_BRAIN_CONFIG: cfgFile };
  const vault = join(code, 'Brain');
  const brain = async (...args) => {
    const o = { cwd: code, env, ...io() };
    const code_ = await main(['--session', 's-boot', ...args], o);
    return { code: code_, text: o.text(), err: o.errText(), json: () => JSON.parse(o.text()) };
  };
  assert.equal((await brain('init', 'w', '--path', code, '--vault', vault, '--language', 'en', '--git-mode', 'per-workspace')).code, 0);
  return { t, code, vault, brain, hub: (p) => join(vault, '20_Projects', `${p}.md`) };
}

const byProject = (plan) => Object.fromEntries(plan.repos.map((r) => [r.project, r]));

test('bootstrap --dry-run lists new, existing and excluded repos and writes nothing', async () => {
  const w = await workspace();
  assert.equal((await w.brain('project', 'add', 'site')).code, 0);
  const r = await w.brain('--json', 'bootstrap', '--dry-run');
  assert.equal(r.code, 0, r.err);
  const plan = r.json();
  const repos = byProject(plan);
  assert.equal(repos.app.status, 'new');
  assert.equal(repos.site.status, 'existing');
  assert.deepEqual([repos.legacy.status, repos.legacy.reason], ['excluded', 'ignore']);
  assert.deepEqual([repos.Brain.status, repos.Brain.reason], ['excluded', 'vault']);
  assert.equal(repos.tools.status, 'name-taken');
  assert.equal(repos['plain-folder'], undefined);
  assert.ok(!fs.existsSync(w.hub('app')));
  assert.doesNotMatch(r.text, /s3cr3t/);
  const text = await w.brain('bootstrap', '--dry-run');
  assert.match(text.text, /app — new/);
  assert.match(text.text, /legacy — excluded \(ignore\)/);
});

test('bootstrap creates the missing hubs with a generated Repo section and keeps prose on re-runs', async () => {
  const w = await workspace();
  assert.equal((await w.brain('project', 'add', 'site')).code, 0);
  const first = await w.brain('--json', 'bootstrap');
  assert.equal(first.code, 0, first.err);
  assert.ok(first.json().created.includes('app'));
  const hub = read(w.hub('app'));
  assert.match(hub, /<!-- brain:repo -->\n## Repo\n[\s\S]*<!-- \/brain:repo -->\n\n<!-- brain:project-index -->/);
  assert.match(hub, /origin https:\/\/example\.invalid\/me\/app\.git/);
  assert.doesNotMatch(hub, /s3cr3t/);
  assert.match(hub, /branch main · 1 commit · last \d{4}-\d{2}-\d{2}/);
  assert.match(hub, /Working tree: clean/);
  assert.match(hub, /package\.json \(scripts: build, test\)/);
  assert.match(read(w.hub('site')), /<!-- brain:repo -->/);
  assert.match(read(w.hub('content')), /template \.\.\/tmpl/);
  assert.ok(!fs.existsSync(w.hub('legacy')));
  assert.match(read(join(w.vault, 'Home.md')), /\[\[app\]\]/);

  fs.writeFileSync(w.hub('app'), read(w.hub('app')).replace('# app', '# app\n\nHand-written prose.'));
  write(join(w.code, 'app', 'new.txt'), 'x');
  const again = await w.brain('--json', 'bootstrap');
  assert.deepEqual(again.json().created, []);
  assert.match(read(w.hub('app')), /Hand-written prose\./);
  assert.match(read(w.hub('app')), /Working tree: uncommitted changes/);
  assert.equal(read(w.hub('app')).match(/<!-- brain:repo -->/g).length, 1);
});

test('bootstrap proposes relations with their evidence and reports broken sibling references', async () => {
  const w = await workspace();
  const plan = (await w.brain('--json', 'bootstrap', '--dry-run')).json();
  const has = (a, rel, b) => plan.candidates.some((c) => c.a === a && c.rel === rel && c.b === b);
  assert.ok(has('site-src', 'source_of', 'site'), JSON.stringify(plan.candidates));
  assert.ok(has('tmpl', 'source_of', 'content'), JSON.stringify(plan.candidates));
  assert.equal(plan.candidates.filter((c) => [c.a, c.b].sort().join() === 'site,site-src').length, 1);
  assert.deepEqual(plan.broken.map((b) => [b.project, b.file, b.ref]), [['site-src', 'scripts/build.js:2', '../old-name']]);

  assert.equal((await w.brain('bootstrap')).code, 0);
  assert.equal((await w.brain('project', 'relate', 'site-src', '--source-of', 'site')).code, 0);
  const later = (await w.brain('--json', 'bootstrap', '--dry-run')).json();
  assert.ok(!later.candidates.some((c) => c.a === 'site-src' && c.b === 'site'));
});

test('prose and test fixtures never count as broken references', async () => {
  const w = await workspace();
  repo(join(w.code, 'docs-heavy'), {
    files: {
      'AGENTS.md': 'Example: `../ghost-folder` is where a sibling would be.\n',
      'tests/x.test.js': "const fake = path.resolve(ROOT, '..', 'ghost-fixture');\n",
      'fixtures/conf.json': '{ "out": "../ghost-out" }\n',
    },
  });
  const plan = (await w.brain('--json', 'bootstrap', '--dry-run')).json();
  assert.deepEqual(plan.broken.filter((b) => b.project === 'docs-heavy'), []);
});

test('the same repo name under two folders of the workspace gets one hub; the other is reported', async () => {
  const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-boot-dup-'));
  const [a, b] = [join(t, 'a'), join(t, 'b')];
  repo(join(a, 'shared'));
  repo(join(b, 'shared'));
  const cfgFile = join(t, 'cfg', 'config.json');
  const cfg = defaults();
  cfg.root = join(t, 'root');
  cfg.workspaces.w = { paths: [a, b], language: 'en', git: { mode: 'none' } };
  saveConfig(cfg, cfgFile);
  const o = { cwd: a, env: { MDV_SECOND_BRAIN_CONFIG: cfgFile }, ...io() };
  assert.equal(await main(['--session', 's-dup', '--json', 'bootstrap'], o), 0, o.errText());
  const r = JSON.parse(o.text());
  assert.deepEqual(r.created, ['shared']);
  assert.deepEqual(r.repos.map((x) => x.status).sort(), ['name-taken', 'new']);
});

test('a repo git cannot read keeps its Repo section and record instead of looking empty', async () => {
  const w = await workspace();
  assert.equal((await w.brain('bootstrap')).code, 0);
  const before = read(w.hub('app'));
  const record = read(join(w.vault, '.brain', 'repos.json'));
  const r = await asOtherAccount(() => w.brain('--json', 'bootstrap'));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().repos.find((x) => x.project === 'app').status, 'unreadable');
  assert.equal(read(w.hub('app')), before);
  assert.equal(read(join(w.vault, '.brain', 'repos.json')), record);
});

test('remote URLs: a password with @ is stripped whole, a local path with spaces stays one remote', async () => {
  const w = await workspace();
  const dir = join(w.code, 'odd');
  repo(dir);
  g(dir, ['remote', 'add', 'origin', 'https://me:p@ss@example.invalid/odd.git']);
  repo(join(w.code, 'tmpl dir'));
  g(dir, ['remote', 'add', 'template', join(w.code, 'tmpl dir')]);
  const plan = (await w.brain('--json', 'bootstrap', '--dry-run')).json();
  const remotes = plan.repos.find((x) => x.project === 'odd').facts.remotes;
  assert.deepEqual(remotes.map((x) => [x.name, x.url]), [['origin', 'https://example.invalid/odd.git'], ['template', '../tmpl dir']]);
});

test('brain status counts repos without a hub and hubs whose repo folder is gone', async () => {
  const w = await workspace();
  assert.match((await w.brain('status')).text, /repos: 5 without hub · 0 hubs without their repo folder → brain bootstrap --dry-run/);
  await w.brain('bootstrap');
  assert.doesNotMatch((await w.brain('status')).text, /repos:/);
  fs.rmSync(join(w.code, 'tmpl'), { recursive: true, force: true });
  assert.match((await w.brain('status')).text, /repos: 0 without hub · 1 hubs without their repo folder/);
});

test('bootstrap is refused in project mode', async () => {
  const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-boot-local-'));
  const proj = join(t, 'app');
  fs.mkdirSync(proj, { recursive: true });
  const env = { MDV_SECOND_BRAIN_CONFIG: join(t, 'cfg', 'config.json') };
  const o = { cwd: proj, env, ...io() };
  assert.equal(await main(['--session', 's1', 'init', '--here', '--language', 'en', '--git-mode', 'none'], o), 0, o.errText());
  const b = { cwd: proj, env, ...io() };
  assert.equal(await main(['--session', 's1', 'bootstrap'], b), 2);
  assert.match(b.errText(), /project mode/);
});

test('a hub frontmatter stays readable after bootstrap', async () => {
  const w = await workspace();
  await w.brain('bootstrap');
  assert.equal(frontmatter.parse(read(w.hub('app'))).data.type, 'project');
});

test('bootstrap proposes decision-shaped commits as decisions, once, and never routine ones', async () => {
  const w = await workspace();
  const app = join(w.code, 'app');
  const commit = (msg) => {
    fs.appendFileSync(join(app, 'log.txt'), msg + '\n');
    g(app, ['add', '-A']);
    g(app, ['commit', '-q', '-m', msg]);
    return g(app, ['log', '-1', '--format=%h']);
  };
  const sw = commit('refactor: switch the store to SQLite');
  commit('fix: typo in the header');
  const rep = commit('feat: replace moment with date-fns');
  commit('docs: migrate the wiki to the README');
  commit('chore: v1.2.0');
  const it = commit('build: passa a pnpm al posto di npm');
  const ins = commit('fix: drop passwords that contain an @');
  const prose = commit('perf: the walls drawn in 22 calls a frame instead of 525');
  const loose = commit("feat: the hub's hidden flag is for every note: switched, it applies to the open notes and every new one from now on");
  const long = commit('refactor: replace the old loader with the new one, and also the parser, the lexer, the cache, the logs, the docs and the build scripts');
  const plan = (await w.brain('--json', 'bootstrap', '--dry-run')).json();
  const mine = plan.decisions.filter((d) => d.project === 'app');
  assert.deepEqual(mine.map((d) => d.hash), [it, rep, sw]);
  for (const h of [ins, prose, loose, long]) assert.ok(!mine.some((d) => d.hash === h), h);
  assert.match(mine[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(mine[2].subject, 'refactor: switch the store to SQLite');
  assert.ok((await w.brain('bootstrap', '--dry-run')).text.includes(`decision? app ${sw} ${mine[2].date} — refactor: switch the store to SQLite`));

  // a decision already written (with its hash) is not proposed again
  fs.appendFileSync(join(w.vault, 'DECISIONS.md'), `\n- 2026-10-30 — SQLite store (${sw}) → [[app]]\n`);
  const later = (await w.brain('--json', 'bootstrap', '--dry-run')).json();
  assert.deepEqual(later.decisions.filter((d) => d.project === 'app').map((d) => d.hash), [it, rep]);
});

test('bootstrap skips an Obsidian vault repo unless it has a hub', () => {
  const { makeVault } = require('./helpers');
  const repos = require('../scripts/lib/repos');
  const { cfg, code, vault: v } = makeVault();
  fs.mkdirSync(join(code, 'app', '.git'), { recursive: true });
  fs.mkdirSync(join(code, 'notes', '.git'), { recursive: true });
  fs.mkdirSync(join(code, 'notes', '.obsidian'), { recursive: true });
  const reasons = () => Object.fromEntries(repos.discover(cfg, 'w', v).map((r) => [r.folder, r.reason]));
  assert.deepEqual(reasons(), { app: null, notes: 'vault' });
  write(join(v, '20_Projects', 'notes.md'), '---\ntype: project\n---\n# notes\n');
  assert.deepEqual(reasons(), { app: null, notes: null });
});
