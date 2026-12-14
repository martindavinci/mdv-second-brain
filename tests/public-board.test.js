'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { read, write, makeVault, io } = require('./helpers');
const { main } = require('../scripts/brain');
const { loadConfig } = require('../scripts/lib/config');
const board = require('../scripts/lib/board');
const pub = require('../scripts/lib/publicboard');
const tasks = require('../scripts/lib/tasks');

const NOW = new Date(2026, 5, 10, 9, 0);
const HEAD = '---\n\nkanban-plugin: board\n\n---\n\n';
const settingsBlock = (o) => `%% kanban:settings\n\`\`\`\n${JSON.stringify({ 'kanban-plugin': 'board', ...o })}\n\`\`\`\n%%\n`;
const defaults = pub.settings({ workspaces: { w: {} } }, 'w');

function setup(text, ws = {}) {
  const m = makeVault({ ws });
  m.ctx.now = NOW;
  if (text !== undefined) write(m.board, HEAD + text + settingsBlock());
  return m;
}

const note = (m, name, data, project) => write(join(m.vault, ...(project ? ['20_Projects', project] : ['10_Notes']), 'Tasks', `${name}.md`), `---\ntype: task\n${Object.entries({ status: 'todo', ...(project ? { project: `"[[${project}]]"` } : {}), ...data }).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n# ${name}\n`);

async function cli(m, args, { cwd = m.code, now = NOW } = {}) {
  const o = io();
  const code = await main(['--config', m.cfgFile, '--session', 'sess-0001', '--workspace', 'w', ...args], { cwd, ...o, now });
  return { code, text: o.text(), err: o.errText() };
}

// what the page holds
const dataOf = (html) => JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)[1]);

test('parseCard: alias, status line, date and tags', () => {
  const c = pub.parseCard('[[Shop rework|New shop]] — prices show — all of them @{2026-06-01} #feature #waiting/team');
  assert.deepEqual([c.title, c.text, c.date, c.tags, c.link, c.alias], ['New shop', 'prices show — all of them', '2026-06-01', ['feature', 'waiting/team'], 'Shop rework', 'New shop']);
});

test('parseCard: a link without alias, with a path and a heading, shows the name; a title may hold a dash', () => {
  assert.equal(pub.parseCard('[[10_Notes/Tasks/Shop rework#Log]]').title, 'Shop rework');
  assert.equal(pub.parseCard('[[a|Release 2 — the shop]] — out').title, 'Release 2 — the shop');
  assert.equal(pub.parseCard('[[a|Release 2 — the shop]] — out').text, 'out');
});

test('parseCard: plain text splits at the first dash; markdown, comments, times and embeds are dropped', () => {
  const c = pub.parseCard('**Shop** — see [the page](https://example.com) %%ask QA%% ![[shot.png]] @@{10:30} @[[2026-06-02]]');
  assert.deepEqual([c.title, c.text, c.date, c.link, c.alias], ['Shop', 'see the page', '2026-06-02', null, null]);
  assert.deepEqual(pub.parseCard('Fix #12 in page/#top (#fix)').tags, ['fix']);
});

test('collect: skipped columns and tags, the Kanban archive, sub-lines and settings stay out', () => {
  const m = setup([
    '## ToDo\n', '- [ ] [[a|Alpha]] #feature', '\t- [ ] secret sub-line', '- [ ] [[b|Beta]] #internal #fix', '- [ ] [[c|Gamma]] #Internal/ops', '- [ ] [[d|Delta]]', '\tnot for others #internal', '',
    '## In Test (5)\n', '- [ ] [[e|Epsilon]] #area/server', '', '## Completed\n', '**Complete**', '- [x] [[f|Zeta]]', '', '## Discarded (3)\n', '- [ ] [[g|Eta]]', '', '***', '', '## Archive', '', '- [x] [[h|Theta]]', '', '',
  ].join('\n'));
  const r = pub.collect(m.ctx, { settings: defaults });
  assert.deepEqual(r.lanes.map((l) => [l.name, l.done, l.cards.map((c) => c.title)]), [['ToDo', false, ['Alpha']], ['In Test', false, ['Epsilon']], ['Completed', true, ['Zeta']]]);
  assert.deepEqual(r.lanes[1].cards[0].tags, []);
  assert.equal(r.hidden, 5);
  assert.doesNotMatch(JSON.stringify(r.lanes), /sub-line/);
});

test('collect: distil cards and notes tagged internal never show; a blocked note shows as blocked', () => {
  const m = setup('## ToDo\n\n- [ ] [[One]]\n- [ ] [[Two]]\n- [ ] [[Three]]\n\n');
  note(m, 'One', { distils: '"[[MEMORY]]"' });
  note(m, 'Two', { tags: '[internal]' });
  note(m, 'Three', { blocked: true });
  const cards = pub.collect(m.ctx, { settings: defaults }).lanes[0].cards;
  assert.deepEqual(cards.map((c) => [c.title, c.tags]), [['Three', ['blocked']]]);
});

test('collect: a project sees only its own cards, wherever its board is', () => {
  const m = setup('## ToDo\n\n- [ ] [[One]]\n- [ ] [[Two]]\n- [ ] loose card\n\n## In Progress\n\n');
  note(m, 'One', {}, 'shop');
  note(m, 'Two', {}, 'site');
  write(join(m.vault, '00_Inbox', 'site', 'site Plan.md'), `${HEAD}## ToDo\n\n- [ ] Own board card\n\n${settingsBlock()}`);
  const titles = (o) => pub.collect(m.ctx, { settings: defaults, ...o }).lanes.flatMap((l) => l.cards.map((c) => c.title)).sort();
  assert.deepEqual(titles({ project: 'shop' }), ['One']);
  assert.deepEqual(titles({ project: 'SITE' }), ['Own board card', 'Two']);
  assert.deepEqual(titles({}), ['One', 'Own board card', 'Two', 'loose card']);
  assert.deepEqual(pub.collect(m.ctx, { settings: defaults }).lanes.map((l) => l.name), ['ToDo', 'In Progress']);
});

test('collect: done cards newest first, the other lanes as on the board', () => {
  const m = setup('## ToDo\n\n- [ ] B @{2026-01-01}\n- [ ] A @{2026-05-01}\n\n## Done\n\n- [x] old @{2026-01-01}\n- [x] none\n- [x] new @{2026-05-01}\n\n');
  const [todo, done] = pub.collect(m.ctx, { settings: defaults }).lanes;
  assert.deepEqual(todo.cards.map((c) => c.title), ['B', 'A']);
  assert.deepEqual(done.cards.map((c) => c.title), ['new', 'old', 'none']);
});

test('tag colours come from the board settings; anything that is not a colour is left out', () => {
  const m = setup();
  write(m.board, `${HEAD}## ToDo\n\n${settingsBlock({ 'tag-colors': [{ tagKey: '#fix', color: '#333', backgroundColor: 'rgba(1, 2, 3, 0.5)' }, { tagKey: '#x', color: 'red;}body{display:none', backgroundColor: '' }] })}`);
  assert.deepEqual(pub.collect(m.ctx, { settings: defaults }).colors, { fix: { color: '#333', background: 'rgba(1, 2, 3, 0.5)' } });
});

test('lint names what should not be read outside', () => {
  const lint = (text, checked = false, done = false, words = []) => pub.lintCard({ ...pub.parseCard(text), checked }, { done, words }).map((p) => p.rule);
  assert.deepEqual(lint('[[a|Alpha]] — on the test server @{2026-06-01} #fix'), []);
  assert.deepEqual(lint('[[a|Alpha]] — in 1a2b3c4 @{2026-06-01}'), ['hash']);
  // words, plain numbers and dates are not hashes
  assert.deepEqual(lint('[[a|Alpha]] — defaced 12345678 effaced @{2026-06-01}'), []);
  for (const p of ['C:\\work\\x', 'src/shop/list.js', '/srv/www/shop', '~/notes', '\\\\host\\share']) assert.deepEqual(lint(`[[a|Alpha]] — in ${p} @{2026-06-01}`), ['path'], p);
  for (const p of ['client/server and/or 24/7', 'https://example.com/shop/list.html']) assert.deepEqual(lint(`[[a|Alpha]] — ${p} @{2026-06-01}`), [], p);
  assert.deepEqual(lint('[[a|Alpha]] — ask qa@example.com @{2026-06-01}'), ['email']);
  assert.deepEqual(lint('[[a|Alpha]] — second Lane, planed @{2026-06-01}', false, false, ['lane', 'plan']), ['word']);
  assert.deepEqual(lint('[[a]] @{2026-06-01}'), ['no-alias']);
  assert.deepEqual(lint('[[a|Alpha]]'), ['no-date']);
  assert.deepEqual(lint('[[a|Alpha]] @{2026-06-01}', true, false), ['state']);
  assert.deepEqual(lint('[[a|Alpha]] @{2026-06-01}', false, true), ['state']);
  assert.deepEqual(lint('Task 3 @{2026-06-01}'), ['placeholder']);
});

test('settings: defaults, and a broken block is an error that names the key', () => {
  assert.deepEqual([defaults.on, defaults.skipColumns, defaults.skipTags, defaults.doneMax, defaults.staleDays], [false, ['Discarded', 'Archive'], ['internal'], 12, 14]);
  assert.equal(pub.settings({ workspaces: { w: { publicBoard: {} } } }, 'w').on, true);
  for (const b of [{ nope: 1 }, { doneMax: 0 }, { accent: 'red' }, { skipTags: 'internal' }]) assert.throws(() => pub.settings({ workspaces: { w: { publicBoard: b } } }, 'w'), /invalid-public-board/);
});

test('board setup turns the public format on, keeps what it is not given, and --off turns it off', async () => {
  const m = setup();
  const ws = () => loadConfig(m.cfgFile).workspaces.w.publicBoard;
  assert.equal((await cli(m, ['board', 'setup'])).code, 0);
  assert.deepEqual(ws(), {});
  await cli(m, ['board', 'setup', '--title', 'Our game', '--skip-tag', '#ops', '--lint-word', 'lane', '--accent', '#0a5cff', '--done-max', '5']);
  assert.deepEqual(ws(), { title: 'Our game', skipTags: ['ops'], lintWords: ['lane'], accent: '#0a5cff', doneMax: 5 });
  await cli(m, ['board', 'setup', '--lint-word', 'none']);
  assert.deepEqual(ws().lintWords, []);
  assert.equal(ws().title, 'Our game');
  const bad = await cli(m, ['board', 'setup', '--accent', 'red']);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /accent/);
  assert.equal(ws().accent, '#0a5cff');
  // off: plain cards again, and what must not go out still does not
  await cli(m, ['board', 'setup', '--off']);
  assert.equal(ws().off, true);
  assert.deepEqual(ws().skipTags, ['ops']);
  assert.equal(pub.settings(loadConfig(m.cfgFile), 'w').on, false);
  await cli(m, ['board', 'setup']);
  assert.equal(ws().off, undefined);
});

test('board html writes one page with the filtered cards only, and says what it holds', async () => {
  const m = setup('## ToDo\n\n- [ ] [[Internal name|Alpha]] — soon @{2026-06-01} #fix\n- [ ] [[b|Beta]] #internal\n\n## Completed\n\n- [x] [[c|Gamma]] @{2026-06-02}\n\n');
  const r = await cli(m, ['--json', 'board', 'html', '--all', '--title', 'Our <game>', '--out', 'page.html']);
  assert.equal(r.code, 0, r.err);
  const v = JSON.parse(r.text);
  assert.equal(v.file, join(m.code, 'page.html'));
  assert.deepEqual([v.project, v.published, v.counts, v.hidden], [null, [], { ToDo: 1, Completed: 1 }, 1]);
  const html = read(v.file);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<title>Our &lt;game&gt;<\/title>/);
  assert.match(html, /<meta name="claude:search"/);
  assert.doesNotMatch(html, /Internal name|Beta/);
  assert.doesNotMatch(html, /(src|href)="http/);
  assert.deepEqual(dataOf(html).lanes[0].cards, [{ t: 'Alpha', s: 'soon', d: '2026-06-01', g: ['fix'] }]);
  // the title is remembered, the default file is in .brain (never in git)
  const again = JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text);
  assert.equal(again.file, join(m.vault, '.brain', 'public-board.html'));
  assert.match(read(again.file), /<title>Our &lt;game&gt;/);
});

test('board html: a card cannot close the data block or add markup', async () => {
  const m = setup('## ToDo\n\n- [ ] </script><script>alert(1)</script> — <img src=x onerror=alert(1)>\n\n## <b>Lane</b>\n\n');
  const html = read(JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text).file);
  assert.doesNotMatch(html, /<script>alert|<img src=x|<b>Lane/);
  assert.equal(dataOf(html).lanes[0].cards[0].t, '</script><script>alert(1)</script>');
  assert.doesNotMatch(html, /innerHTML|insertAdjacentHTML|document\.write/);
});

test('board html refuses a card that looks like a secret and writes nothing', async () => {
  const m = setup('## ToDo\n\n- [ ] Login — password: hunter2hunter2\n\n');
  const r = await cli(m, ['board', 'html', '--all', '--out', 'page.html']);
  assert.equal(r.code, 5);
  assert.match(r.err, /ToDo, card 1/);
  assert.doesNotMatch(r.err, /hunter2/);
  assert.ok(!fs.existsSync(join(m.code, 'page.html')));
});

test('board html: the project is the cwd\'s; --all takes every project; an unknown one is an error', async () => {
  const m = setup('## ToDo\n\n- [ ] [[One]]\n- [ ] [[Two]]\n\n');
  note(m, 'One', {}, 'shop');
  note(m, 'Two', {}, 'site');
  const cwd = join(m.code, 'shop');
  fs.mkdirSync(join(cwd, '.git'), { recursive: true });
  const titles = async (args) => dataOf(read(JSON.parse((await cli(m, ['--json', 'board', 'html', ...args], { cwd })).text).file)).lanes.flatMap((l) => l.cards.map((c) => c.t));
  assert.deepEqual(await titles([]), ['One']);
  assert.deepEqual(await titles(['--all']), ['One', 'Two']);
  assert.deepEqual(await titles(['--project', 'site']), ['Two']);
  const r = await cli(m, ['board', 'html', '--project', 'shpo']);
  assert.equal(r.code, 2);
  assert.match(r.err, /shpo/);
});

test('board lint lists the cards that would be published, with the reason; it never fails', async () => {
  const m = setup('## ToDo\n\n- [ ] [[a|Alpha]] — in 1a2b3c4 @{2026-06-01}\n- [ ] [[b|Beta]] — 1a2b3c4 #internal\n\n');
  const r = await cli(m, ['board', 'lint', '--all']);
  assert.equal(r.code, 0);
  assert.match(r.text, /^1 card to fix/);
  assert.match(r.text, /- Alpha \(ToDo\) — hash: 1a2b3c4/);
  assert.doesNotMatch(r.text, /Beta/);
  const ok = await cli(setup('## ToDo\n\n'), ['board', 'lint', '--all']);
  assert.match(ok.text, /nothing to fix/);
});

test('published: slug and version come back in a later session; changed cards are new', async () => {
  const m = setup('## ToDo\n\n- [ ] [[a|Alpha]] @{2026-06-01}\n- [ ] [[b|Beta]] @{2026-06-01}\n\n## In Progress\n\n');
  const none = await cli(m, ['board', 'published', '--all', '--slug', 's-1', '--version', 'v1']);
  assert.equal(none.code, 2);
  assert.match(none.err, /brain board html/);
  await cli(m, ['board', 'html', '--all']);
  assert.equal((await cli(m, ['board', 'published', '--all', '--slug', 's-1', '--version', 'v1'])).code, 0);
  assert.equal((await cli(m, ['board', 'published', '--all', '--slug', 's-1'])).code, 2);

  write(m.board, read(m.board).replace('- [ ] [[b|Beta]] @{2026-06-01}\n', '').replace('## In Progress\n\n', '## In Progress\n\n- [ ] [[b|Beta]] @{2026-06-09}\n'));
  const v = JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text);
  assert.deepEqual(v.published, [{ target: 'artifact', slug: 's-1', version: 'v1', url: null }]);
  const d = dataOf(read(v.file));
  assert.deepEqual(d.lanes.flatMap((l) => l.cards.map((c) => [c.t, !!c.n])), [['Alpha', false], ['Beta', true]]);

  assert.equal((await cli(m, ['board', 'published', '--all', '--forget'])).code, 0);
  assert.equal(JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text).published.length, 0);
});

test('the reminder speaks only when what others see changed', async () => {
  const m = setup('## ToDo\n\n- [ ] [[a|Alpha]] @{2026-06-01}\n- [ ] [[b|Beta]] #internal\n\n');
  const cfg = () => loadConfig(m.cfgFile);
  const remind = () => pub.reminder(cfg(), 'w', m.ctx);
  assert.equal(remind(), null);
  await cli(m, ['board', 'html', '--all']);
  assert.equal(remind(), null);
  await cli(m, ['board', 'published', '--all', '--slug', 's-1', '--version', 'v1']);
  assert.equal(remind(), null);
  write(m.board, read(m.board).replace('[[b|Beta]]', '[[b|Beta two]]'));
  assert.equal(remind(), null);
  // a page made but not published does not count as published
  write(m.board, read(m.board).replace('|Alpha]]', '|Alpha two]] — in 1a2b3c4'));
  await cli(m, ['board', 'html', '--all']);
  assert.match(remind(), /public board.*changed since.*2026-06-10.*brain board html.*1 card to fix/);
  const c = await cli(m, ['commit', '-m', 'x']);
  assert.match(c.text, /public board.*changed since/);
});

const cardsOf = (m) => read(m.board).split('\n').filter((l) => l.startsWith('- ['));

test('with the public board on, cards are born with alias and date; a lane change moves the date', () => {
  const m = setup();
  m.ctx.publicCards = true;
  tasks.addItem(m.ctx, 'task', { title: 'New shop' });
  assert.deepEqual(cardsOf(m), ['- [ ] [[New shop|New shop]] @{2026-06-10}']);
  write(m.board, read(m.board).replace('[[New shop|New shop]] @{2026-06-10}', '[[New shop|The shop]] — soon @{2026-06-10} #fix'));
  m.ctx.now = new Date(2026, 5, 12, 9, 0);
  tasks.moveItem(m.ctx, 'New shop', 'in-progress');
  assert.deepEqual(cardsOf(m), ['- [ ] [[New shop|The shop]] — soon @{2026-06-12} #fix']);
  // the same lane again is not a change
  m.ctx.now = new Date(2026, 5, 13, 9, 0);
  tasks.moveItem(m.ctx, 'New shop', 'in-progress');
  assert.deepEqual(cardsOf(m), ['- [ ] [[New shop|The shop]] — soon @{2026-06-12} #fix']);
  // dragged in Obsidian
  write(m.board, read(m.board).replace(/- \[ \] .*\n/, '').replace('## Completed\n', '## Completed\n\n- [ ] [[New shop|The shop]] — soon @{2026-06-12} #fix'));
  m.ctx.now = new Date(2026, 5, 14, 9, 0);
  tasks.syncFromBoard(m.ctx);
  assert.deepEqual(cardsOf(m), ['- [x] [[New shop|The shop]] — soon @{2026-06-14} #fix']);
});

test('with the public board off, cards stay as they were', () => {
  const m = setup();
  tasks.addItem(m.ctx, 'task', { title: 'New shop' });
  tasks.moveItem(m.ctx, 'New shop', 'in-progress');
  assert.deepEqual(cardsOf(m), ['- [ ] [[New shop]]']);
});

test('brain task add uses the public format once board setup ran', async () => {
  const m = setup();
  await cli(m, ['board', 'setup']);
  await cli(m, ['task', 'add', 'New shop']);
  assert.match(cardsOf(m)[0], /^- \[ \] \[\[New shop\|New shop\]\] @\{\d{4}-\d{2}-\d{2}\}$/);
});

test('a card typed in Obsidian keeps its date and tags out of the note name', () => {
  const m = setup('## ToDo\n\n- [ ] New shop @{2026-06-01} #fix #waiting/team\n- [ ] Fix #12 in C #\n\n');
  tasks.syncFromBoard(m.ctx);
  assert.deepEqual(cardsOf(m), ['- [ ] [[New shop]] @{2026-06-01} #fix #waiting/team', '- [ ] [[Fix 12 in C|Fix #12 in C #]]']);
  assert.ok(tasks.findNote(m.vault, 'New shop'));
});

test('a date kept as a link is not the card\'s note', () => {
  assert.equal(board.linkOf('@[[2026-06-01]] [[New shop|The shop]]'), 'New shop');
  const m = setup('## ToDo\n\n- [ ] New shop @[[2026-06-01]]\n\n');
  tasks.syncFromBoard(m.ctx);
  assert.deepEqual(cardsOf(m), ['- [ ] [[New shop]] @[[2026-06-01]]']);
});

test('a board with a long Done stays a small page', async () => {
  const cards = Array.from({ length: 120 }, (_, i) => `- [x] [[note ${i}|Finished thing number ${i}]] — live for everyone since the last update @{2026-05-${String((i % 28) + 1).padStart(2, '0')}} #feature #content`);
  const m = setup(`## ToDo\n\n## Completed\n\n${cards.join('\n')}\n\n`);
  const file = JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text).file;
  assert.ok(fs.statSync(file).size < 100 * 1024, String(fs.statSync(file).size));
  const d = dataOf(read(file));
  assert.equal(d.lanes[1].cards.length, 120);
  assert.equal(d.doneMax, 12);
});

test('board html, lint and published ask for a scope when the folder has no project', async () => {
  const m = setup('## ToDo\n\n- [ ] [[a|Alpha]]\n\n');
  for (const args of [['html'], ['lint'], ['published', '--slug', 's', '--version', 'v'], ['html', '--project']]) {
    const r = await cli(m, ['board', ...args]);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.err, /--project/);
  }
  assert.ok(!fs.existsSync(join(m.vault, '.brain', 'public-board.html')));
});

test('the command to run after publishing names the scope; a page belongs to one scope', async () => {
  const m = setup('## ToDo\n\n- [ ] [[One]]\n\n');
  note(m, 'One', {}, 'shop');
  await cli(m, ['board', 'html', '--all']);
  const r = await cli(m, ['board', 'html', '--project', 'shop']);
  assert.match(r.text, /brain board published --project "shop" --slug/);
  assert.equal(JSON.parse((await cli(m, ['--json', 'board', 'html', '--project', 'shop'])).text).project, 'shop');
  assert.equal((await cli(m, ['board', 'published', '--project', 'shop', '--slug', 's-1', '--version', 'v1'])).code, 0);
  const other = await cli(m, ['board', 'published', '--all', '--slug', 's-1', '--version', 'v2']);
  assert.equal(other.code, 2);
  assert.match(other.err, /s-1.*shop/);
});

test('a page may live in several places, each with its own address', async () => {
  const m = setup('## ToDo\n\n- [ ] [[a|Alpha]] @{2026-06-01}\n\n');
  const places = async () => JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text).published;
  await cli(m, ['board', 'html', '--all']);
  await cli(m, ['board', 'published', '--all', '--slug', 's-1', '--version', 'v1']);
  // another host may have no versions
  assert.equal((await cli(m, ['board', 'published', '--all', '--target', 'site', '--slug', 'x-9', '--url', 'https://example.com/b'])).code, 0);
  assert.deepEqual(await places(), [{ target: 'artifact', slug: 's-1', version: 'v1', url: null }, { target: 'site', slug: 'x-9', version: null, url: 'https://example.com/b' }]);
  write(m.board, read(m.board).replace('Alpha', 'Alpha two'));
  await cli(m, ['board', 'html', '--all']);
  await cli(m, ['board', 'published', '--all', '--slug', 's-1', '--version', 'v2']);
  // only the place left behind is named
  assert.match(pub.reminder(loadConfig(m.cfgFile), 'w', m.ctx), /published on 2026-06-10 \(site\)/);
  await cli(m, ['board', 'published', '--all', '--forget', '--target', 'site']);
  assert.equal(pub.reminder(loadConfig(m.cfgFile), 'w', m.ctx), null);
  assert.equal((await places()).length, 1);
});

test('off: the reminder is silent and the exclusions stay', async () => {
  const m = setup('## ToDo\n\n- [ ] [[a|Alpha]]\n\n## Review\n\n- [ ] [[b|Beta]]\n\n');
  await cli(m, ['board', 'setup', '--skip-column', 'Review']);
  await cli(m, ['board', 'html', '--all']);
  await cli(m, ['board', 'published', '--all', '--slug', 's-1', '--version', 'v1']);
  await cli(m, ['board', 'setup', '--off']);
  write(m.board, read(m.board).replace('Alpha', 'Alpha two'));
  assert.equal(pub.reminder(loadConfig(m.cfgFile), 'w', m.ctx), null);
  assert.doesNotMatch(read(JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text).file), /Beta|Review/);
});

test('internal and the Kanban archive stay out whatever the lists say', () => {
  const m = setup('## ToDo\n\n- [ ] [[a|Alpha]] #internal\n- [ ] [[b|Beta]] #ops\n\n## Archive\n\n- [ ] [[c|Gamma]]\n\n');
  const s = pub.settings({ workspaces: { w: { publicBoard: { skipTags: [], skipColumns: [] } } } }, 'w');
  assert.deepEqual(pub.collect(m.ctx, { settings: s }).lanes.map((l) => [l.name, l.cards.map((c) => c.title)]), [['ToDo', ['Beta']]]);
});

test('internal on the note counts however it is written', () => {
  const m = setup(`## ToDo\n\n${['A', 'B', 'C', 'D', 'E'].map((n) => `- [ ] [[${n}]]`).join('\n')}\n- [ ] [[F]]\n    detail\n    \n    #internal\n\n`);
  note(m, 'A', { tags: 'internal, x' });
  note(m, 'B', { tags: 'x internal' });
  note(m, 'C', { tag: 'internal' });
  note(m, 'D', {});
  write(join(m.vault, '10_Notes', 'Tasks', 'D.md'), `${read(join(m.vault, '10_Notes', 'Tasks', 'D.md'))}\nfor us only #internal\n`);
  note(m, 'E', { tags: 'x' });
  assert.deepEqual(pub.collect(m.ctx, { settings: defaults }).lanes[0].cards.map((c) => c.title), ['E']);
});

test('the page names no tag that is not on it', async () => {
  const m = setup();
  write(m.board, `${HEAD}## ToDo\n\n- [ ] [[a|Alpha]] #Fix\n\n${settingsBlock({ 'tag-colors': ['#fix', '#internal/client', '#area/secret'].map((tagKey) => ({ tagKey, color: '#333' })) })}`);
  const html = read(JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text).file);
  assert.deepEqual(dataOf(html).colors, { fix: { color: '#333' } });
});

test('lint: a second link that shows a note name, an empty title, a secret', () => {
  const lint = (text) => pub.lintCard({ ...pub.parseCard(text), checked: false }, {}).map((p) => p.rule);
  assert.deepEqual(lint('[[a|Alpha]] — see [[Private name]] @{2026-06-01}'), ['no-alias']);
  assert.deepEqual(lint('[[a|Alpha]] — see [[b|the plan]] @{2026-06-01}'), []);
  assert.deepEqual(lint('[[a|]] @{2026-06-01}'), ['no-title']);
  assert.deepEqual(lint('![[shot.png]] @{2026-06-01}'), ['no-title']);
  assert.deepEqual(lint('[[a|Alpha]] — password: hunter2hunter2 @{2026-06-01}'), ['secret']);
  assert.deepEqual(lint('[[a|Alpha]] — https://me:pw12@example.com/x @{2026-06-01}'), ['secret']);
  // the report never repeats the secret
  assert.doesNotMatch(JSON.stringify(pub.lintCard({ ...pub.parseCard('[[a|Alpha]] — password: hunter2hunter2'), checked: false }, {})), /hunter2/);
});

test('parseCard: HTML comments, an unclosed comment and line breaks do not show', () => {
  assert.equal(pub.parseCard('[[a|Alpha]] — one<br>two <!-- for us --> three').text, 'one two three');
  assert.equal(pub.parseCard('[[a|Alpha]] — one %% for us').text, 'one');
  assert.equal(pub.parseCard('[[a|Alpha]] — one <!-- for us').text, 'one');
});

test('a typed card with a date link or an embed before its end is left as it is', () => {
  const typed = ['- [ ] @[[2026-06-01]] leading date', '- [ ] mid @[[2026-06-01]] date', '- [ ] ![[img.png]] embed first', '- [ ] ![[img.png]]'];
  const m = setup(`## ToDo\n\n${typed.join('\n')}\n\n`);
  tasks.syncFromBoard(m.ctx);
  assert.deepEqual(cardsOf(m), typed);
  assert.equal(tasks.itemFiles(m.vault).length, 0);
});

test('a date in another format is left alone', () => {
  assert.equal(board.setDate('[[a|Alpha]] @{31-01-2027}', '2026-06-01'), '[[a|Alpha]] @{31-01-2027}');
  assert.equal(board.setDate('[[a|Alpha]] @@{10:30}', '2026-06-01'), '[[a|Alpha]] @@{10:30} @{2026-06-01}');
});

test('off: a card put back for a note is the plain link', () => {
  const m = setup('## ToDo\n\n');
  note(m, 'Orphan', { title: '"Orphan: a title"' });
  tasks.syncFromBoard(m.ctx);
  assert.deepEqual(cardsOf(m), ['- [ ] [[Orphan]]']);
});

test('renaming a project keeps where its page is', async () => {
  const m = setup('## ToDo\n\n- [ ] [[One]]\n\n');
  note(m, 'One', {}, 'shop');
  tasks.addProjectHub(m.ctx, 'shop');
  await cli(m, ['board', 'html', '--project', 'shop']);
  await cli(m, ['board', 'published', '--project', 'shop', '--slug', 's-1', '--version', 'v1']);
  assert.equal((await cli(m, ['project', 'rename', 'shop', 'store'])).code, 0);
  const r = await cli(m, ['--json', 'board', 'html', '--project', 'store']);
  assert.equal(JSON.parse(r.text).published[0].slug, 's-1');
});

test('board: a flag without its value is an error; --out may be a folder', async () => {
  const m = setup('## ToDo\n\n');
  for (const args of [['html', '--out', '--all'], ['setup', '--title', '--lang', 'it']]) assert.equal((await cli(m, ['board', ...args])).code, 2, args.join(' '));
  assert.ok(!fs.existsSync(join(m.code, '--all')));
  const r = JSON.parse((await cli(m, ['--json', 'board', 'html', '--all', '--out', '.'])).text);
  assert.equal(r.file, join(m.code, 'public-board.html'));
});

test('--skip-column adds to Discarded; none drops the default', async () => {
  const m = setup();
  const cols = () => pub.settings(loadConfig(m.cfgFile), 'w').skipColumns;
  await cli(m, ['board', 'setup', '--skip-column', 'Review']);
  assert.deepEqual(cols(), ['Discarded', 'Review', 'Archive']);
  await cli(m, ['board', 'setup', '--skip-column', 'none', '--skip-column', 'Review']);
  assert.deepEqual(cols(), ['Review', 'Archive']);
});

test('a secret is never quoted, not even its first words', async () => {
  const m = setup('## ToDo\n\n- [ ] password: hunter2222 for the box\n- [ ] [[Box note|password: hunter2222]]\n\n');
  const html = await cli(m, ['board', 'html', '--all']);
  const lint = await cli(m, ['board', 'lint', '--all']);
  assert.equal(html.code, 5);
  assert.doesNotMatch(html.err + lint.text, /hunter/);
  assert.match(html.err, /ToDo, card 1; Box note/);
  assert.match(lint.text, /ToDo, card 1.*secret/);
});

test('published keeps the url it knows, and a target without a name is an error', async () => {
  const m = setup('## ToDo\n\n');
  await cli(m, ['board', 'html', '--all']);
  await cli(m, ['board', 'published', '--all', '--target', 'site', '--slug', 'x', '--url', 'https://example.com/b']);
  await cli(m, ['board', 'published', '--all', '--target', 'site', '--slug', 'x']);
  assert.equal(JSON.parse((await cli(m, ['--json', 'board', 'html', '--all'])).text).published[0].url, 'https://example.com/b');
  assert.equal((await cli(m, ['board', 'published', '--all', '--slug', 'y', '--version', 'v', '--target'])).code, 2);
});

test('--out with a trailing slash is a folder, made when missing; a title may start with dashes', async () => {
  const m = setup('## ToDo\n\n');
  const r = JSON.parse((await cli(m, ['--json', 'board', 'html', '--all', '--out', 'new/sub/', '--title=--all hands--'])).text);
  assert.equal(r.file, join(m.code, 'new', 'sub', 'public-board.html'));
  assert.equal(r.title, '--all hands--');
});
