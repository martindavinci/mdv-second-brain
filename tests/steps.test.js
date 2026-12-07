'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { makeVault, io, write } = require('./helpers');
const steps = require('../scripts/lib/steps');
const { main } = require('../scripts/brain');

const at = (h, m = 0, d = 7) => new Date(2026, 11, d, h, m);

test('a step ends the open one of the same session; end closes it; other sessions are apart', () => {
  const { vault } = makeVault();
  steps.start(vault, { session: 'aaaa1111', name: 'build', now: at(9) });
  steps.start(vault, { session: 'bbbb2222', name: 'review', now: at(9, 10) });
  steps.start(vault, { session: 'aaaa1111', name: 'deploy', now: at(9, 40) });
  assert.deepEqual(steps.end(vault, { session: 'aaaa1111', now: at(10, 25) }).name, 'deploy');
  assert.equal(steps.end(vault, { session: 'aaaa1111', now: at(10, 30) }), null);
  const mine = steps.read(vault).filter((s) => s.session === 'aaaa1111');
  assert.deepEqual(mine.map((s) => [s.name, s.end]), [['build', at(9, 40).toISOString()], ['deploy', at(10, 25).toISOString()]]);
  assert.equal(steps.read(vault).find((s) => s.session === 'bbbb2222').end, null);
});

test('timeline: durations, untracked gaps, running step, checkpoint markers, totals by time', () => {
  const entries = [
    { session: 'aaaa1111', name: 'build', start: at(9).toISOString(), end: at(9, 40).toISOString() },
    { session: 'aaaa1111', name: 'deploy', start: at(10, 5).toISOString(), end: at(10, 50).toISOString() },
    { session: 'aaaa1111', name: 'smoke test', start: at(10, 52).toISOString(), end: null },
  ];
  const t = steps.timeline(entries, { from: at(0), now: at(11, 4), markers: [{ at: at(10, 30), text: 'package uploaded' }] });
  assert.equal(steps.text(t, { title: 'timeline 2026-12-07 (this session)' }), [
    'timeline 2026-12-07 (this session)',
    '09:00–09:40  40m  build',
    '09:40–10:05  25m  untracked',
    '10:05–10:50  45m  deploy',
    '  10:30 · package uploaded',
    '10:52–now    12m  smoke test (running)',
    'by time: deploy 45m (37%), build 40m (33%), untracked 25m (20%), smoke test 12m (10%)',
  ].join('\n'));
  assert.equal(steps.fmt(65 * 60000), '1h05m');
  assert.equal(steps.fmt(20000), '<1m');
});

test('steps older than 30 days are dropped', () => {
  const { vault } = makeVault();
  steps.start(vault, { session: 's', name: 'old', now: at(9, 0, 1) });
  steps.end(vault, { session: 's', now: at(10, 0, 1) });
  steps.start(vault, { session: 's', name: 'new', now: new Date(2027, 0, 15, 9) });
  assert.deepEqual(steps.read(vault).map((s) => s.name), ['new']);
});

test('cli step start / end and timeline with the session\'s checkpoint lines', async () => {
  const m = makeVault();
  const sid = 'sess-aaaa1111-x';
  const run = async (args, now) => {
    const o = io();
    const code = await main(['--config', m.cfgFile, '--session', sid, ...args], { cwd: m.code, ...o, now });
    return { code, out: o.text(), err: o.errText() };
  };
  let r = await run(['step', 'start', 'build', 'the', 'installer'], at(9));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'step started: build the installer (09:00)\n');
  r = await run(['checkpoint', '--log', 'build green'], at(9, 20));
  assert.equal(r.code, 0, r.err);
  r = await run(['step', 'start', 'upload'], at(9, 30));
  assert.equal(r.out, 'ended: build the installer (30m)\nstep started: upload (09:30)\n');
  r = await run(['step', 'end'], at(9, 45));
  assert.equal(r.out, 'ended: upload (15m)\n');
  assert.equal((await run(['step', 'end'], at(9, 46))).out, 'no step running\n');
  r = await run(['timeline'], at(10));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^timeline since 2026-12-07 00:00 \(this session\)\n09:00–09:30  30m  build the installer\n  09:20 · build green\n09:30–09:45  15m  upload\nby time: build the installer 30m \(67%\), upload 15m \(33%\)\n$/);
  // another session's steps only with --all
  const o = io();
  await main(['--config', m.cfgFile, '--session', 'sess-bbbb2222-y', 'step', 'start', 'review'], { cwd: m.code, ...o, now: at(9, 50) });
  assert.doesNotMatch((await run(['timeline'], at(10))).out, /review/);
  assert.match((await run(['timeline', '--all'], at(10))).out, /09:50–now    10m  review \(running\) · sess-bbb/);
  assert.match((await run(['timeline', '--since', '30m'], at(10))).out, /^timeline since 2026-12-07 09:30/);
  assert.equal((await run(['timeline', '--since', 'yesterday'], at(10))).code, 2);
});
