'use strict';
// Project mode: one folder, one vault in <folder>/SecondBrain, nothing outside the folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { join, dirname } = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { defaults, saveConfig, loadConfig, localConfigFile } = require('../scripts/lib/config');
const { findLocal, locate } = require('../scripts/lib/locate');
const { main } = require('../scripts/brain');
const { run } = require('../scripts/hook');
const state = require('../scripts/lib/state');

const HOOK = join(__dirname, '..', 'scripts', 'hook.js');
const gitIn = (dir, args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

function project({ repo = true } = {}) {
  const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-proj-'));
  const proj = join(t, 'work', 'my-app');
  fs.mkdirSync(join(proj, 'src', 'deep'), { recursive: true });
  if (repo) {
    gitIn(proj, ['init', '-q']);
    gitIn(proj, ['config', 'user.name', 'Repo Person']);
    gitIn(proj, ['config', 'user.email', 'repo@example.invalid']);
  }
  return { t, proj, globalFile: join(t, 'global', 'config.json'), vault: join(proj, 'SecondBrain') };
}

function io(cwd, env) {
  const out = [];
  const err = [];
  return { cwd, env, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, out, err };
}

async function initHere(p, ...extra) {
  const o = io(p.proj, { MDV_SECOND_BRAIN_CONFIG: p.globalFile });
  const code = await main(['--session', 's-proj-1', 'init', '--here', '--language', 'en', ...extra], o);
  assert.equal(code, 0, o.err.join(''));
  return o;
}

test('init --here creates the whole brain inside the folder and nothing global', async () => {
  const p = project();
  await initHere(p);
  const file = localConfigFile(p.proj);
  assert.ok(fs.existsSync(file));
  assert.ok(fs.existsSync(join(p.vault, 'Home.md')));
  assert.ok(fs.existsSync(join(p.vault, '.git')));
  assert.ok(!fs.existsSync(p.globalFile));
  assert.ok(!fs.existsSync(join(p.t, 'global')));
  assert.match(fs.readFileSync(join(p.proj, '.git', 'info', 'exclude'), 'utf8'), /SecondBrain/);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.local, true);
  assert.equal(saved.root, undefined);
  const ws = Object.values(saved.workspaces)[0];
  assert.equal(ws.paths, undefined);
  assert.equal(ws.vault, undefined);
  assert.equal(ws.git.identity.email, 'repo@example.invalid');
  assert.equal(Object.keys(saved.workspaces)[0], 'my-app');
  assert.equal(state.readIndex(join(p.vault, '.brain', 'local', 'state'), 's-proj-1').origin, 'my-app');
});

test('the project config follows the folder when it moves', async () => {
  const p = project({ repo: false });
  await initHere(p, '--git-mode', 'none');
  const moved = join(p.t, 'moved-app');
  fs.renameSync(p.proj, moved);
  const cfg = loadConfig(localConfigFile(moved));
  const ws = cfg.workspaces['my-app'];
  assert.deepEqual(ws.paths, [moved]);
  assert.equal(ws.vault, join(moved, 'SecondBrain'));
  saveConfig(cfg, localConfigFile(moved));
  assert.equal(JSON.parse(fs.readFileSync(localConfigFile(moved), 'utf8')).workspaces['my-app'].paths, undefined);
});

test('findLocal finds the project config from any subfolder or the vault, and nothing elsewhere', async () => {
  const p = project({ repo: false });
  await initHere(p, '--git-mode', 'none');
  const file = localConfigFile(p.proj);
  assert.equal(findLocal(join(p.proj, 'src', 'deep')), file);
  assert.equal(findLocal(p.proj), file);
  assert.equal(findLocal(join(p.vault, '00_Inbox')), file);
  assert.equal(findLocal(join(p.t, 'work')), null);
});

test('locate: global only, project only, neither, and the nearest mapping wins', async () => {
  const p = project({ repo: false });
  const deep = join(p.proj, 'src', 'deep');
  assert.equal(locate(deep, { globalFile: p.globalFile }), null);
  const g = defaults();
  g.root = join(p.t, 'root');
  g.workspaces.outer = { paths: [join(p.t, 'work')], language: 'en', git: { mode: 'none' } };
  saveConfig(g, p.globalFile);
  assert.equal(locate(deep, { globalFile: p.globalFile }), p.globalFile);
  await initHere(p, '--git-mode', 'none');
  const file = localConfigFile(p.proj);
  assert.equal(locate(deep, { globalFile: p.globalFile }), file, 'project inside a wider workspace: the project wins');
  assert.equal(locate(join(p.t, 'work'), { globalFile: p.globalFile }), p.globalFile);
  g.workspaces.inner = { paths: [join(p.proj, 'src')], language: 'en', git: { mode: 'none' } };
  saveConfig(g, p.globalFile);
  assert.equal(locate(deep, { globalFile: p.globalFile }), p.globalFile, 'a workspace mapped inside the project wins there');
  assert.equal(locate(p.proj, { globalFile: p.globalFile }), file);
});

test('CLI in a subfolder finds the project without --config; subfolders are not projects', async () => {
  const p = project({ repo: false });
  await initHere(p, '--git-mode', 'none');
  const o = io(join(p.proj, 'src', 'deep'), { MDV_SECOND_BRAIN_CONFIG: p.globalFile });
  assert.equal(await main(['--session', 's-proj-1', 'task', 'add', 'Login flow'], o), 0, o.err.join(''));
  assert.ok(fs.existsSync(join(p.vault, '10_Notes', 'Tasks', 'Login flow.md')));
  assert.ok(!fs.existsSync(join(p.vault, '20_Projects', 'src')));
  assert.ok(!fs.existsSync(p.globalFile));
});

test('a sandbox that forbids writing the config gets a clear way out, not a bare EPERM', async () => {
  const p = project({ repo: false });
  const real = fs.writeFileSync;
  fs.writeFileSync = (file, ...rest) => {
    if (dirname(String(file)) === dirname(p.globalFile)) throw Object.assign(new Error(`EPERM: operation not permitted, open '${file}'`), { code: 'EPERM', path: String(file) });
    return real(file, ...rest);
  };
  try {
    const o = io(p.proj, { MDV_SECOND_BRAIN_CONFIG: p.globalFile });
    const code = await main(['--session', 's1', 'init', 'app', '--language', 'en', '--git-mode', 'none'], o);
    assert.equal(code, 8);
    const msg = o.err.join('');
    assert.ok(msg.includes(p.globalFile), msg);
    assert.match(msg, /approve/);
    assert.match(msg, /writable_roots/);
    assert.match(msg, /init --here/);
    assert.match(msg, /--config-here/);
  } finally {
    fs.writeFileSync = real;
  }
});

const folderConfig = (dir) => join(dir, '.config', 'mdv-second-brain', 'config.json');

test('init --config-here keeps the config in the folder, copying the global one, which stays untouched', async () => {
  const p = project();
  const g = defaults();
  g.root = join(p.t, 'root');
  g.ignore = [join(p.t, 'work', 'old')];
  saveConfig(g, p.globalFile);
  const before = fs.readFileSync(p.globalFile, 'utf8');
  const o = io(p.proj, { MDV_SECOND_BRAIN_CONFIG: p.globalFile });
  assert.equal(await main(['--session', 's-fold-1', 'init', 'app', '--config-here', '--language', 'en', '--git-mode', 'none'], o), 0, o.err.join(''));
  const saved = loadConfig(folderConfig(p.proj));
  assert.deepEqual(saved.ignore, [join(p.t, 'work', 'old')]);
  assert.deepEqual(saved.workspaces.app.paths, [p.proj]);
  assert.equal(fs.readFileSync(p.globalFile, 'utf8'), before);
  assert.ok(state.readIndex(join(p.proj, '.config', 'mdv-second-brain', 'state'), 's-fold-1'));
  assert.match(fs.readFileSync(join(p.proj, '.git', 'info', 'exclude'), 'utf8'), /^\/\.config\/mdv-second-brain\/$/m);
});

test('the home folder\'s .config is the global config, never a folder config', () => {
  const p = project({ repo: false });
  const keys = ['HOME', 'USERPROFILE'];
  const saved = keys.map((k) => process.env[k]);
  for (const k of keys) process.env[k] = p.t;
  try {
    fs.mkdirSync(join(p.t, '.config', 'mdv-second-brain'), { recursive: true });
    fs.writeFileSync(folderConfig(p.t), '{}');
    assert.equal(findLocal(join(p.proj, 'src')), null);
  } finally {
    keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
  }
});

test('a folder config is found from subfolders by the CLI and the hooks', async () => {
  const p = project({ repo: false });
  const env = { MDV_SECOND_BRAIN_CONFIG: p.globalFile };
  const vaultDir = join(p.proj, 'Notes');
  assert.equal(await main(['--session', 's-fold-2', 'init', 'app', '--config-here', '--language', 'en', '--git-mode', 'none', '--vault', vaultDir], io(p.proj, env)), 0);
  const sub = join(p.proj, 'src', 'deep');
  assert.equal(findLocal(sub), folderConfig(p.proj));
  const o = io(sub, env);
  assert.equal(await main(['--session', 's-fold-2', 'task', 'add', 'Thing'], o), 0, o.err.join(''));
  assert.ok(fs.readdirSync(vaultDir, { recursive: true }).some((f) => String(f).endsWith('Thing.md')));
  assert.ok(!fs.existsSync(p.globalFile));
  const out = run('session-start', { session_id: 's-fold-3', cwd: sub, source: 'startup' }, { globalFile: p.globalFile, cli: '/x/brain.js' }).stdout;
  assert.ok(JSON.parse(out).hookSpecificOutput.additionalContext.includes(`--config "${folderConfig(p.proj)}"`));
});

test('workspace commands are refused in project mode', async () => {
  const p = project({ repo: false });
  await initHere(p, '--git-mode', 'none');
  const o = io(p.proj, { MDV_SECOND_BRAIN_CONFIG: p.globalFile });
  assert.equal(await main(['workspace', 'add', 'other', '--language', 'en'], o), 2);
  assert.match(o.err.join(''), /project mode/);
});

test('hooks find the project config: context names the CLI with --config', async () => {
  const p = project({ repo: false });
  await initHere(p, '--git-mode', 'none');
  const cwd = join(p.proj, 'src');
  const out = run('session-start', { session_id: 's-proj-2', cwd, source: 'startup' }, { globalFile: p.globalFile, cli: '/x/brain.js' }).stdout;
  const c = JSON.parse(out).hookSpecificOutput.additionalContext;
  assert.match(c, /workspace=my-app/);
  assert.ok(c.includes(`--config "${localConfigFile(p.proj)}"`), c);
  assert.equal(run('session-start', { session_id: 's-proj-3', cwd: join(p.t, 'work'), source: 'startup' }, { globalFile: p.globalFile }).stdout, '');
});

test('hook.js process with no global config activates inside a project', async () => {
  const p = project({ repo: false });
  await initHere(p, '--git-mode', 'none');
  const input = { hook_event_name: 'SessionStart', session_id: 's-proj-4', cwd: join(p.proj, 'src'), source: 'startup' };
  const r = spawnSync(process.execPath, [HOOK], { cwd: join(p.proj, 'src'), input: JSON.stringify(input), env: { ...process.env, MDV_SECOND_BRAIN_CONFIG: p.globalFile }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /workspace=my-app/);
  assert.ok(!fs.existsSync(p.globalFile));
});

test('findLocal stops at the home folder reached through another form of its path', () => {
  const t = fs.mkdtempSync(join(os.tmpdir(), 'sb-home-'));
  const home = join(t, 'home');
  const global = join(home, '.config', 'mdv-second-brain', 'config.json');
  fs.mkdirSync(join(home, 'a', 'b'), { recursive: true });
  fs.mkdirSync(join(global, '..'), { recursive: true });
  fs.writeFileSync(global, '{}');
  const link = join(t, 'link');
  fs.symlinkSync(home, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(findLocal(join(link, 'a', 'b'), { home }), null);
  assert.equal(findLocal(join(link, 'a', 'b'), { home, except: global }), null);
});
