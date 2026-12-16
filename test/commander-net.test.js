// The commander's connection as the player sees it (src/client/commander/net.js: the dot's states and each refusal's
// own words) and the guards that stop an abandoned game costing (guard.js: a hidden tab, an absent player, "Still
// there?"). Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusal, dotOf, lastConnected } from '../src/client/commander/net.js';
import { Guard, guardConfig, GUARD } from '../src/client/commander/guard.js';

test('the dot: green when live, amber connecting, reconnecting or set aside, red with each refusal\'s own reason', () => {
  assert.equal(dotOf({ status: 'live' }).state, 'live');
  assert.deepEqual([dotOf({ status: 'connecting' }).state, dotOf({ status: 'connecting' }).label], ['amber', 'Connecting…']);
  assert.deepEqual([dotOf({ status: 'reconnecting' }).state, dotOf({ status: 'reconnecting' }).label], ['amber', 'Reconnecting…']);
  assert.match(dotOf({ status: 'reconnecting', queued: 2 }).detail, /Your 2 orders go/);
  assert.equal(dotOf({ status: 'parked' }).label, 'Paused');
  const red = (code, message) => dotOf({ status: 'reconnecting', refused: { code, message } });
  const labels = { limit: 'Daily limit reached', cap: 'Commander unavailable', off: 'Commander unavailable', auth: 'Signed out',
    terms: 'New terms to accept', notopen: 'Not open yet', busy: 'In another tab', maxtime: 'Game time is up', closed: "Can't reach the commander" };
  for (const [code, label] of Object.entries(labels)) {
    const d = red(code);
    assert.equal(d.state, 'red', code); assert.equal(d.label, label, code);
    assert.doesNotMatch(d.label + d.detail, /not connected|try again later/i, code);
  }
  assert.equal(red('limit', "You've played today's commander games. More tomorrow.").detail, "You've played today's commander games. More tomorrow.", "the relay's own words");
  assert.equal(red('busy').retry, 'here'); assert.equal(red('limit').retry, null); assert.equal(red('closed').retry, 'reconnect');
  assert.equal(refusal('weird').short, 'Commander unavailable');
});

test('last connected: a clock time and how long ago', () => {
  const at = Date.UTC(2026, 11, 16, 14, 41);
  assert.match(lastConnected(at, at + 3 * 60000, 'en-US'), /, 3 min ago$/);
  assert.match(lastConnected(at, at + 2000), /just now/);
  assert.equal(lastConnected(0, at), '');
});

test('the guard: a hidden tab set aside after hiddenS; an absent player asked "Still there?", then set aside; any input resets', () => {
  const g = new Guard({ hiddenS: 120, idleS: 600, idleGraceS: 60 }, 0);
  const on = { drives: 'commander', paused: false };
  assert.equal(g.check(599000, on), null);
  assert.deepEqual(g.check(600000, on), { ask: 60 });
  assert.deepEqual(g.check(645000, on), { ask: 15 });
  g.input(650000); assert.equal(g.check(650000, on), null, 'answered');
  assert.deepEqual(g.check(650000 + 660000, on), { park: 'idle' });
  // watching while the player drives or the game is paused: no clock
  const h = new Guard(GUARD, 0);
  assert.equal(h.check(10_000_000, { drives: 'player', paused: false }), null);
  assert.equal(h.check(10_000_001, { drives: 'commander', paused: false }), null, 'its clock starts when the commander drives again');
  h.hidden(true, 1000); assert.equal(h.check(120999, { drives: 'player', paused: true }), null);
  assert.deepEqual(h.check(121000, { drives: 'player', paused: true }), { park: 'hidden' });
  h.hidden(false, 121001); assert.equal(h.check(121002, { drives: 'player', paused: true }), null);
});

test("the guard's numbers from the relay's config, else the defaults", () => {
  assert.deepEqual(guardConfig({ pingS: 5, hiddenS: 3, idleS: 4, idleGraceS: 2 }), { pingS: 5, hiddenS: 3, idleS: 4, idleGraceS: 2 });
  assert.deepEqual(guardConfig({ pingS: 'x', hiddenS: -1, idleS: null }), GUARD);
  assert.deepEqual(guardConfig(null), GUARD);
});
