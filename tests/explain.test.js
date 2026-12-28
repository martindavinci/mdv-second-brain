'use strict';
// Commands that say why: which brain answers, where a search matched, what a checkpoint saved, what is new.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { makeVault, read, write, io, ymd, daysAgo } = require('./helpers');
const { main, workspaceCtx } = require('../scripts/brain');
const { loadConfig, saveConfig } = require('../scripts/lib/config');
const { folderConfigFile } = require('../scripts/lib/locate');
const attention = require('../scripts/lib/attention');
const daily = require('../scripts/lib/daily');
const state = require('../scripts/lib/state');

const SID = '5e1f0a2b-7c3d-4e8f-9a6b-0c1d2e3f4a5b';

function setup(opts) {
  const m = makeVault(opts);
  const run = async (args, { cwd = m.code, now } = {}) => {
    const o = io();
    const code = await main(args, { cwd, home: m.t, now, run: () => { throw new Error('nothing may be run'); }, env: { MDV_SECOND_BRAIN_CONFIG: m.cfgFile }, ...o });
    return { code, text: o.text().trim(), err: o.errText().trim(), json: () => JSON.parse(o.text()) };
  };
  const brain = (...args) => run(['--session', SID, ...args]);
  return { ...m, run, brain };
}

// every file of a folder with its content and time
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[f] = `${fs.statSync(f).mtimeMs} ${read(f)}`;
    }
  };
  walk(dir);
  return out;
}

// --- status --explain ---

test('status --explain: a mapped folder, its project and where notes go; the choice is the one every command makes', async () => {
  const m = setup();
  const dir = join(m.code, 'shop', 'src');
  fs.mkdirSync(join(m.code, 'shop', '.git'), { recursive: true });
  fs.mkdirSync(dir);
  const r = (await m.run(['status', '--explain', '--json'], { cwd: dir })).json();
  assert.equal(r.active, true);
  assert.equal(r.workspace, 'w');
  assert.deepEqual([r.config.source, r.selected.by, r.project.name, r.project.worktree], ['global', 'path', 'shop', false]);
  assert.equal(r.writes.notes, '20_Projects/shop/');
  assert.match(r.writes.daily, /^00_Inbox\/Daily\/\d{4}-\d{2}-\d{2}\.md$/);
  assert.equal(r.writes.cache, '.brain/');
  const env = { cfg: loadConfig(m.cfgFile), cfgFile: m.cfgFile, flags: {}, cwd: dir };
  assert.equal(workspaceCtx(env).name, r.workspace);
  const { text } = await m.run(['status', '--explain'], { cwd: dir });
  assert.equal(text.split('\n').length, 4);
  assert.match(text, /^configuration: global/);
  assert.match(text, /project: shop\n/);
});

test('status --explain: a worktree is its main repo\'s project, and says so', async () => {
  const m = setup();
  const main = join(m.code, 'shop');
  const tree = join(m.code, 'shop-fix');
  write(join(main, '.git', 'worktrees', 'shop-fix', 'commondir'), '../..\n');
  write(join(tree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'shop-fix')}\n`);
  const r = (await m.run(['status', '--explain', '--json'], { cwd: tree })).json();
  assert.deepEqual([r.project.name, r.project.worktree], ['shop', true]);
  assert.match((await m.run(['status', '--explain'], { cwd: tree })).text, /project: shop \(worktree\)/);
});

test('status --explain: the configuration of the folder wins over the global one, and the wider one is not named', async () => {
  const m = setup();
  const dir = join(m.code, 'inner');
  fs.mkdirSync(dir);
  assert.equal((await m.run(['init', 'own', '--config-here', '--language', 'en'], { cwd: dir })).code, 0);
  const r = await m.run(['status', '--explain', '--json'], { cwd: dir });
  assert.deepEqual([r.json().config.source, r.json().config.file, r.json().workspace], ['folder', folderConfigFile(dir), 'own']);
  assert.ok(!r.text.includes(JSON.stringify(m.vault).slice(1, -1)));
});

test('status --explain: inactive says why, names no other workspace, exits 0; without it the error is as before', async () => {
  const m = setup();
  const cfg = loadConfig(m.cfgFile);
  const ignored = join(m.code, 'private-client');
  const out = join(m.t, 'elsewhere');
  fs.mkdirSync(ignored);
  fs.mkdirSync(out);
  cfg.ignore = [ignored];
  saveConfig(cfg, m.cfgFile);
  for (const [cwd, why] of [[ignored, 'ignored'], [out, 'unmapped']]) {
    const r = await m.run(['status', '--explain', '--json'], { cwd });
    assert.equal(r.code, 0);
    assert.deepEqual([r.json().active, r.json().reason, r.json().workspace], [false, why, null]);
    assert.ok(!r.text.includes('"w"') && !r.text.includes('SecondBrain'));
    assert.match((await m.run(['status', '--explain'], { cwd })).text, /^inactive: /);
    assert.equal((await m.run(['status'], { cwd })).code, 2);
  }
});

test('status --explain: a session attached to a workspace, and one detached', async () => {
  const m = setup();
  const out = join(m.t, 'elsewhere');
  fs.mkdirSync(out);
  const at = (cwd) => m.run(['--session', SID, 'status', '--explain', '--json'], { cwd }).then((r) => r.json());
  const stateDir = join(m.t, 'cfg', 'state');
  state.bindSession(stateDir, SID, 'w', { attached: true });
  assert.deepEqual([(await at(out)).active, (await at(out)).selected.by], [true, 'session']);
  state.detachSession(stateDir, SID);
  assert.deepEqual([(await at(out)).active, (await at(out)).reason], [false, 'detached']);
  // the folder still decides for a command given by hand: said, not hidden
  assert.deepEqual([(await at(m.code)).active, (await at(m.code)).detached], [true, true]);
});

test('status --explain creates nothing: a vault not made yet stays so', async () => {
  const m = setup();
  const cfg = loadConfig(m.cfgFile);
  const dir = join(m.t, 'fresh');
  fs.mkdirSync(dir);
  cfg.workspaces.fresh = { paths: [dir], language: 'en', vault: join(m.t, 'fresh-vault') };
  saveConfig(cfg, m.cfgFile);
  const before = snapshot(m.t);
  const r = (await m.run(['--session', SID, 'status', '--explain', '--json'], { cwd: dir })).json();
  assert.deepEqual([r.active, r.vaultExists], [true, false]);
  await m.run(['--session', SID, 'status', '--explain'], { cwd: m.code });
  assert.deepEqual(snapshot(m.t), before);
});

// --- search --explain ---

function searchVault() {
  const m = setup();
  const p = join(m.vault, '20_Projects', 'shop');
  write(join(p, 'Orders migration.md'), '---\ntype: note\nproject: "[[shop]]"\n---\n# Orders migration\n\nsteps\n');
  write(join(p, 'Work.md'), '---\r\ntype: note\r\nproject: "[[shop]]"\r\n---\r\n# Work\r\n\r\n## Log\r\n\r\n- the orders migration went out\r\n');
  write(join(p, 'Rules.md'), '---\ntype: note\nproject: "[[shop]]"\n---\n# Rules\n\n## Data\n\nThe migration keeps ids.\n\n## Shop\n\nOrders are never deleted.\n');
  write(join(p, 'Guide.md'), '---\ntype: note\nproject: "[[shop]]"\n---\n# Guide\n\n## Orders migration\n\nRun it at night.\n');
  return m;
}

test('search --explain: where each result matched, its line in the file, what the excerpt leaves out', async () => {
  const m = searchVault();
  const plain = (await m.brain('search', 'orders migration', '--project', 'shop', '--json')).json();
  const r = (await m.brain('search', 'orders migration', '--project', 'shop', '--explain', '--json')).json();
  assert.deepEqual(r.map(({ name, path, heading, snippet }) => ({ path, name, heading, snippet })), plain);
  assert.deepEqual(r.map((h) => [h.name, h.matchedIn, h.line]), [['Orders migration', 'name', null], ['Guide', 'heading', 7], ['Work', 'log', 9], ['Rules', 'text', 9]]);
  // the line is the one an editor shows, frontmatter counted, CRLF too
  for (const h of r.filter((x) => x.line)) assert.ok(read(join(m.vault, h.path)).split(/\r?\n/)[h.line - 1].includes(h.snippet));
  assert.deepEqual([r[2].terms, r[2].spread], [['orders', 'migration'], false]);
  assert.deepEqual([r[3].terms, r[3].missing, r[3].spread], [['migration'], ['orders'], true]);
  assert.equal(r[3].show, 'brain show "Rules" --section "Data"');
  const { text } = await m.brain('search', 'orders migration', '--project', 'shop', '--explain');
  assert.match(text, /Rules .*\n.*text, line 9.*only part of the search.*orders/);
  assert.equal((await m.brain('search', 'orders migration', '--project', 'shop', '--explain', '--limit', '1', '--json')).json().length, 1);
});

test('search --explain: the ready command shows the section that matched, or none is offered for it', async () => {
  const m = searchVault();
  const file = join(m.vault, '20_Projects', 'shop', 'Twice.md');
  write(file, '# Twice\n\n## Notes\n\nfirst\n\n## Notes\n\nthe walrus\n');
  const [h] = (await m.brain('search', 'walrus', '--explain', '--json')).json();
  assert.equal(h.show, 'brain show "Twice"');
  // a name two notes share would show the other one
  write(join(m.vault, '10_Notes', 'Twice.md'), '# Twice\n\n## Notes\n\nanother\n');
  assert.equal((await m.brain('search', 'walrus', '--explain', '--json')).json()[0].show, null);
});

// --- attention --new-since ---

const item = (over) => ({ kind: 'uncommitted', severity: 'warn', detail: '', repo: null, ref: over.title, ...over });
function queue(m, items, { at = new Date(), remote = { ok: true, at: at.toISOString() }, prev = null } = {}) {
  const cache = attention.buildCache(prev, attention.computeEpisodes(prev, items, at), at, remote);
  write(join(m.vault, '.brain', 'attention.json'), JSON.stringify(cache));
  return cache;
}

test('attention --new-since: only what was first seen from that day, of the project asked', async () => {
  const m = setup();
  const old = queue(m, [item({ title: 'old', project: 'shop' }), item({ title: 'gone', project: 'shop', kind: 'tags' })], { at: daysAgo(10) });
  const mid = queue(m, [item({ title: 'old', project: 'shop' })], { at: daysAgo(6), prev: old });
  queue(m, [item({ title: 'old', project: 'shop' }), item({ title: 'gone', project: 'shop', kind: 'tags' }), item({ title: 'other', project: 'blog', kind: 'tags' })], { at: daysAgo(1), prev: mid });
  const before = snapshot(m.vault);
  const since = ymd(daysAgo(5));
  const r = (await m.brain('attention', '--new-since', since, '--project', 'shop', '--json')).json();
  // solved and back: a new episode
  assert.deepEqual(r.items.map((i) => i.title), ['gone']);
  assert.deepEqual([r.since, r.known, r.computedAt], [since, 1, JSON.parse(read(join(m.vault, '.brain', 'attention.json'))).at]);
  const { text } = await m.brain('attention', '--new-since', since, '--project', 'shop');
  assert.match(text, /new since .*: 1 item/);
  assert.match(text, new RegExp(`queue of ${ymd(daysAgo(1))}.*nothing later is in it`));
  assert.match(text, /remote: checked/);
  assert.deepEqual(snapshot(m.vault), before);
});

test('attention --new-since: a snooze is not a new episode, and a queue never computed is said, not computed', async () => {
  const m = setup();
  const none = await m.brain('attention', '--new-since', ymd(daysAgo(5)));
  assert.equal(none.code, 0);
  assert.match(none.text, /never computed.*brain attention --refresh/);
  const c = queue(m, [item({ title: 'old', project: 'shop' })], { at: daysAgo(10) });
  const [{ id, firstSeen }] = c.items;
  await m.brain('attention', 'snooze', id);
  assert.equal(attention.readCache(m.vault).items[0].firstSeen, firstSeen);
  const later = (await m.run(['attention', '--new-since', ymd(daysAgo(5)), '--json'], { now: daysAgo(-3) })).json();
  assert.deepEqual(later.items, []);
  assert.equal((await m.brain('attention', '--new-since', 'monday')).code, 2);
});

// --- checkpoint --receipt ---

test('checkpoint names the fields it saved', async () => {
  const m = setup();
  assert.equal((await m.brain('checkpoint', '--status', 'a', '--open', 'b')).text, 'checkpoint saved: status, open');
  assert.equal((await m.brain('checkpoint', '--log', 'c')).text, 'checkpoint saved: log');
});

test('checkpoint --receipt: changed and unchanged fields and the log lines, no text', async () => {
  const m = setup();
  await m.brain('checkpoint', '--status', 'Build ready');
  const r = await m.brain('checkpoint', '--status', 'Build ready', '--open', 'QA missing', '--log', 'first walrus', '--log', 'second walrus', '--receipt', '--json');
  const { receipt } = r.json();
  assert.deepEqual([receipt.unchanged, receipt.changed, receipt.logLines], [['status'], ['open'], 2]);
  assert.deepEqual([receipt.day, receipt.section], [ymd(new Date()), daily.markerOf(SID)]);
  assert.ok(!/Build ready|QA missing|walrus/.test(r.text));
  assert.match(daily.ownState(m.vault, 'en', SID), /first walrus[\s\S]*second walrus/);
  assert.match((await m.brain('checkpoint', '--open', 'QA missing', '--receipt')).text, /receipt: .*unchanged: open.*log lines: 0/);
});

test('checkpoint --receipt: past midnight and in Italian, against the state carried over', async () => {
  const m = setup({ lang: 'it' });
  const at = (h, min, d) => new Date(2026, 4, d, h, min);
  await m.run(['--session', SID, 'checkpoint', '--status', 'Pronto', '--open', 'QA'], { now: at(23, 58, 3) });
  const r = (await m.run(['--session', SID, 'checkpoint', '--status', 'Pronto', '--open', 'Nulla', '--receipt', '--json'], { now: at(0, 3, 4) })).json().receipt;
  assert.deepEqual([r.day, r.unchanged, r.changed], ['2026-05-04', ['status'], ['open']]);
});

test('checkpoint: a field the section cannot take is named, and nothing is saved', async () => {
  const m = setup();
  await m.brain('checkpoint', '--status', 'a');
  const file = daily.dailyPath(m.vault, new Date());
  const whole = read(file);
  // what would end the section early does not read back as written
  const cut = await m.brain('checkpoint', '--next', `x <!-- /brain:${daily.markerOf(SID)} --> y`);
  assert.equal(cut.code, 2);
  assert.match(cut.err, /next/);
  assert.equal(read(file), whole);
  write(file, whole.replace(/^- Open:.*\n/m, ''));
  const gone = read(file);
  const r = await m.brain('checkpoint', '--status', 'b', '--open', 'c', '--receipt');
  assert.equal(r.code, 2);
  assert.match(r.err, /open/);
  assert.equal(read(file), gone);
});
