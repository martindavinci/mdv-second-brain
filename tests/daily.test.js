'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { read, write, makeVault, daysAgo, ymd } = require('./helpers');
const daily = require('../scripts/lib/daily');
const markers = require('../scripts/lib/markers');

test('dailyPath uses the local date', () => {
  const { vault: v } = makeVault();
  assert.equal(daily.dailyPath(v, new Date(2026, 9, 21, 23, 59)), join(v, '00_Inbox', 'Daily', '2026-10-21.md'));
});

test('ensureSessionSection is idempotent and per-session', () => {
  const { vault: v } = makeVault();
  const start = new Date(2026, 9, 21, 9, 5);
  const a = daily.ensureSessionSection(v, 'en', 'aaaaaaaa-0000-4000-8000-000000000000', start);
  const b = daily.ensureSessionSection(v, 'en', 'bbbbbbbb-0000-4000-8000-000000000000', new Date(2026, 9, 21, 10, 30));
  daily.ensureSessionSection(v, 'en', 'aaaaaaaa-0000-4000-8000-000000000000', start);
  assert.equal(a.file, b.file);
  assert.equal(a.marker, 'session:aaaaaaaa');
  const text = read(a.file);
  assert.equal(text.match(/<!-- brain:session:aaaaaaaa -->/g).length, 1);
  assert.match(text, /## 09:05 — Session\n<!-- brain:session:aaaaaaaa -->\n- Status:/);
  assert.match(text, /## 10:30 — Session\n<!-- brain:session:bbbbbbbb -->/);
});

test('checkpoint after midnight goes to the new day with a back-link', () => {
  const { vault: v } = makeVault();
  daily.ensureSessionSection(v, 'en', 'cccccccc', new Date(2026, 9, 21, 23, 50));
  const r = daily.checkpoint(v, 'en', 'cccccccc', { status: 'later' }, new Date(2026, 9, 22, 0, 10));
  assert.ok(r.file.endsWith('2026-10-22.md'));
  const sec = markers.getSection(read(r.file), 'session:cccccccc');
  assert.match(sec, /^- continued from \[\[2026-10-21\]\]\n/);
  assert.match(sec, /- Status: later/);
  assert.doesNotMatch(read(daily.dailyPath(v, new Date(2026, 9, 21))), /later/);
});

test('checkpoint on the same day keeps one section and no back-link', () => {
  const { vault: v } = makeVault();
  daily.ensureSessionSection(v, 'it', 'dddddddd', new Date(2026, 9, 21, 9, 0));
  daily.checkpoint(v, 'it', 'dddddddd', { status: 'uno' }, new Date(2026, 9, 21, 10, 0));
  const r = daily.checkpoint(v, 'it', 'dddddddd', { log: 'due' }, new Date(2026, 9, 21, 11, 0));
  const text = read(r.file);
  assert.equal(text.match(/<!-- brain:session:dddddddd -->/g).length, 1);
  assert.match(text, /## 09:00 — Sessione/);
  assert.doesNotMatch(text, /continued from/);
});

test('continued from skips days without the session', () => {
  const { vault: v } = makeVault();
  daily.ensureSessionSection(v, 'en', 'aaaaaaaa', new Date(2026, 9, 20, 9, 0));
  daily.ensureSessionSection(v, 'en', 'bbbbbbbb', new Date(2026, 9, 21, 9, 0));
  const r = daily.checkpoint(v, 'en', 'aaaaaaaa', { status: 'back' }, new Date(2026, 9, 22, 8, 30));
  assert.match(markers.getSection(read(r.file), 'session:aaaaaaaa'), /^- continued from \[\[2026-10-20\]\]/);
  assert.match(read(r.file), /## 08:30 — Session/);
  assert.equal(daily.previousSection(v, 'bbbbbbbb', '2026-10-21'), null);
});

test('lastSessionState skips the current session and returns only the checkpoint', () => {
  const { vault: v } = makeVault();
  const r = daily.ensureSessionSection(v, 'en', 'old11111', new Date(2026, 9, 20, 8, 0));
  const text = read(r.file);
  write(r.file, markers.setSection(text, 'session:old11111', '- Status: parser half done\n- Next: wire the CLI\n- Open: naming of flags\n\nLog:\n- 08:00 started\n- 09:00 lots of noise here'));
  daily.ensureSessionSection(v, 'en', 'cur22222', new Date(2026, 9, 21, 8, 0));
  const last = daily.lastSessionState(v, 'cur22222-full-id');
  assert.match(last, /parser half done/);
  assert.match(last, /wire the CLI/);
  assert.doesNotMatch(last, /noise|Log/);
  assert.ok(last.length <= 600);
  assert.equal(daily.lastSessionState(makeVault().vault, 'x'), null);
});

test('rollover moves dailies older than 7 days', () => {
  const { vault: v } = makeVault();
  const now = new Date();
  for (const n of [0, 7, 8, 30]) write(daily.dailyPath(v, daysAgo(n, now)), `# ${n}\n`);
  const moved = daily.rollover(v, now, 7);
  assert.equal(moved.length, 2);
  assert.ok(fs.existsSync(join(v, '90_Archive', 'Daily', `${ymd(daysAgo(8, now))}.md`)));
  assert.ok(fs.existsSync(daily.dailyPath(v, daysAgo(7, now))));
  assert.ok(fs.existsSync(daily.dailyPath(v, now)));
});

test('the first section of a new day carries Status, Next and Open; the Log starts again', () => {
  const { vault: v } = makeVault({ lang: 'it' });
  const d1 = new Date(2026, 9, 21, 9, 0);
  daily.checkpoint(v, 'it', 'aaaaaaaa', { status: 'parser a metà', next: 'collegare la CLI', open: 'nome dei flag', log: 'primo giro' }, d1);
  const r = daily.ensureSessionSection(v, 'it', 'aaaaaaaa', new Date(2026, 9, 22, 8, 30));
  const sec = markers.getSection(read(r.file), 'session:aaaaaaaa');
  assert.match(sec, /^- continued from \[\[2026-10-21\]\]\n- Stato: parser a metà\n- Next: collegare la CLI\n- Aperto: nome dei flag\n/);
  assert.doesNotMatch(sec, /primo giro/);
  assert.match(sec, /- 08:30 iniziata/);
});

test('a carried field may hold what a replacement pattern would expand', () => {
  const { vault: v } = makeVault();
  daily.checkpoint(v, 'en', 'aaaaaaaa', { status: "costs $& and $1 and $'" }, new Date(2026, 9, 21, 9, 0));
  const r = daily.ensureSessionSection(v, 'en', 'aaaaaaaa', new Date(2026, 9, 22, 8, 30));
  assert.ok(read(r.file).includes("- Status: costs $& and $1 and $'\n"));
});

test('a session that outlives the rollover writes to today and never brings the old daily back', () => {
  const { vault: v } = makeVault();
  const start = new Date(2026, 9, 1, 9, 0);
  const later = new Date(2026, 9, 10, 9, 0);
  daily.checkpoint(v, 'en', 'aaaaaaaa', { status: 'half done' }, start);
  assert.equal(daily.rollover(v, later, 7).length, 1);
  const r = daily.checkpoint(v, 'en', 'aaaaaaaa', { log: 'back' }, later, { startedAt: start.toISOString() });
  assert.equal(r.file, daily.dailyPath(v, later));
  assert.ok(!fs.existsSync(daily.dailyPath(v, start)));
  // its previous section is found in the archive
  assert.match(markers.getSection(read(r.file), 'session:aaaaaaaa'), /^- continued from \[\[2026-10-01\]\]\n- Status: half done\n/);
  assert.equal(daily.rollover(v, later, 7).length, 0);
  assert.deepEqual(fs.readdirSync(join(v, '90_Archive', 'Daily')), ['2026-10-01.md']);
});

test('of several archived copies of a day the last one is continued', () => {
  const { vault: v } = makeVault();
  const sec = (s) => `# 2026-10-01\n\n## 09:00 — Session\n<!-- brain:session:aaaaaaaa -->\n- Status: ${s}\n- Next: —\n- Open: —\n<!-- /brain:session:aaaaaaaa -->\n`;
  write(join(v, '90_Archive', 'Daily', '2026-10-01.md'), sec('first'));
  write(join(v, '90_Archive', 'Daily', '2026-10-01 (2).md'), sec('second'));
  write(join(v, '90_Archive', 'Daily', '2026-10-01 (10).md'), sec('tenth'));
  const r = daily.ensureSessionSection(v, 'en', 'aaaaaaaa', new Date(2026, 9, 10, 9, 0));
  assert.match(read(r.file), /- continued from \[\[2026-10-01 \(10\)\]\]\n- Status: tenth\n/);
});

test('days before the session started are not searched for its previous section', () => {
  const { vault: v } = makeVault();
  const now = new Date(2026, 9, 10, 9, 0);
  daily.ensureSessionSection(v, 'en', 'aaaaaaaa', new Date(2026, 9, 1, 9, 0));
  assert.equal(daily.previousSection(v, 'aaaaaaaa', '2026-10-10', '2026-10-02'), null);
  assert.equal(daily.previousSection(v, 'aaaaaaaa', '2026-10-10', '2026-10-01').name, '2026-10-01');
  assert.equal(daily.ensureSessionSection(v, 'en', 'aaaaaaaa', now, { startedAt: now.toISOString() }).continuedFrom, null);
});

test('a daily saved with CRLF carries clean lines', () => {
  const { vault: v } = makeVault();
  const r = daily.checkpoint(v, 'en', 'aaaaaaaa', { status: 'half' }, new Date(2026, 9, 21, 9, 0));
  write(r.file, read(r.file).replace(/\n/g, '\r\n'));
  const next = daily.ensureSessionSection(v, 'en', 'aaaaaaaa', new Date(2026, 9, 22, 8, 30));
  assert.match(read(next.file), /- Status: half\n/);
});

test('ownState: the session\'s own fields and last log lines, null while nothing was written', () => {
  const { vault: v } = makeVault();
  const now = new Date(2026, 9, 21, 9, 0);
  daily.checkpoint(v, 'en', 'other111', { status: 'not mine' }, now);
  daily.ensureSessionSection(v, 'en', 'mine2222', now);
  assert.equal(daily.ownState(v, 'en', 'mine2222', now), null);
  daily.checkpoint(v, 'en', 'mine2222', { status: 'parser half done', log: 'one' }, now);
  for (const log of ['two', 'three', 'four']) daily.checkpoint(v, 'en', 'mine2222', { log }, now);
  assert.equal(daily.ownState(v, 'en', 'mine2222', now), '2026-10-21\n- Status: parser half done\n- 09:00 two\n- 09:00 three\n- 09:00 four');
  // resumed the next day, before anything is written there
  assert.match(daily.ownState(v, 'en', 'mine2222', new Date(2026, 9, 22, 9, 0), { startedAt: now.toISOString() }), /parser half done/);
});
