'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeVault, io } = require('./helpers');
const resources = require('../scripts/lib/resources');
const { main } = require('../scripts/brain');

const at = (h, m = 0) => new Date(2026, 11, 7, h, m);

test('a resource is held by one holder; the same holder refreshes it; others get claimed', () => {
  const { vault } = makeVault();
  const c = resources.claim(vault, ['Build-Machine'], 'session:aaaa1111', { now: at(14), note: 'nightly build' });
  assert.equal(c[0].name, 'Build-Machine');
  assert.equal(c[0].until, null);
  assert.throws(() => resources.claim(vault, ['build-machine'], 'session:bbbb2222', { now: at(14, 5) }), (e) => e.message === 'resource-claimed' && e.holder === 'session:aaaa1111' && e.note === 'nightly build');
  resources.claim(vault, ['build-machine'], 'session:AAAA1111', { now: at(15) });
  assert.equal(resources.list(vault, at(15))[0].since, at(14).toISOString());
  // "until done" lasts at most a day
  assert.deepEqual(resources.list(vault, new Date(2026, 11, 8, 15, 1)), []);
});

test('several resources at once: none is taken when one is held', () => {
  const { vault } = makeVault();
  resources.claim(vault, ['device2'], 'a', { now: at(9) });
  assert.throws(() => resources.claim(vault, ['device1', 'device2'], 'b', { now: at(9) }), /resource-claimed/);
  assert.deepEqual(resources.list(vault, at(9)).map((c) => c.name), ['device2']);
});

test('until a time or for a while; release by the holder, or forced', () => {
  const { vault } = makeVault();
  resources.claim(vault, ['upload'], 'a', { now: at(10), until: resources.parseUntil('11:30', at(10)) });
  assert.equal(resources.list(vault, at(11, 29)).length, 1);
  assert.equal(resources.list(vault, at(11, 31)).length, 0);
  assert.equal(resources.parseUntil('9:00', at(10)).getDate(), 8);
  assert.equal(resources.parseUntil('90m', at(10)).getTime(), at(11, 30).getTime());
  assert.equal(resources.parseUntil('2h', at(10)).getTime(), at(12).getTime());
  assert.equal(resources.parseUntil('done', at(10)), null);
  assert.throws(() => resources.parseUntil('soon', at(10)), /bad-until/);
  resources.claim(vault, ['upload'], 'a', { now: at(12) });
  assert.throws(() => resources.release(vault, ['upload'], 'b', { now: at(12) }), /resource-claimed/);
  assert.deepEqual(resources.release(vault, ['upload'], 'b', { now: at(12), force: true }), ['upload']);
  assert.deepEqual(resources.release(vault, ['upload'], 'a', { now: at(12) }), []);
});

test('othersLine names what other holders keep; empty when only mine', () => {
  const { vault } = makeVault();
  resources.claim(vault, ['vm'], 'session:aaaa1111', { now: at(14), note: 'deploy' });
  assert.equal(resources.othersLine(vault, 'session:aaaa1111', at(14)), null);
  assert.equal(resources.othersLine(vault, 'session:bbbb2222', at(14, 30)), 'held by others: vm (session:aaaa1111 since 14:00, until done: deploy) — do not use these; wait, or ask');
});

async function cli(m, args, sid = 'aaaa1111-0000-4000-8000-000000000000', now = at(14)) {
  const o = io();
  const code = await main(['--config', m.cfgFile, '--session', sid, ...args], { cwd: m.code, ...o, now });
  return { code, text: o.text(), err: o.errText() };
}

test('brain claim / release / claims between two sessions', async () => {
  const m = makeVault();
  let r = await cli(m, ['claim', 'vm', '--note', 'deploy']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /^claimed vm for session:aaaa1111 until done/);
  r = await cli(m, ['claim', 'vm'], 'bbbb2222-0000-4000-8000-000000000000');
  assert.equal(r.code, 9);
  assert.match(r.err, /vm is held by session:aaaa1111 since 14:00 \(deploy\) — wait, or ask that session or the user to release it/);
  r = await cli(m, ['claims'], 'bbbb2222-0000-4000-8000-000000000000');
  assert.match(r.text, /- vm — session:aaaa1111 since 14:00, until done: deploy/);
  r = await cli(m, ['release', 'vm'], 'bbbb2222-0000-4000-8000-000000000000');
  assert.equal(r.code, 9);
  r = await cli(m, ['release', 'vm', '--force'], 'bbbb2222-0000-4000-8000-000000000000');
  assert.match(r.text, /released vm/);
  r = await cli(m, ['claim', 'vm', '--until', 'later']);
  assert.equal(r.code, 2);
  assert.match(r.err, /bad --until/);
});

test('checkpoint reminds the holder of what it holds', async () => {
  const m = makeVault();
  await cli(m, ['claim', 'device2', '--until', '2h']);
  const r = await cli(m, ['checkpoint', '--log', 'x']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.text, /you hold: device2 \(until 16:00\) — brain release device2 when done/);
});
