// Visible play's choreography (src/client/commander/choreo.js): the steps a player takes for each kind of order through
// the HUD, a repeat's lighter touch, and when each step lands in the lead the sim gives (its last click as the action is
// carried out).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepsOf, stepTimes, phaseAt, GLIDE } from '../src/client/commander/choreo.js';

const names = (steps) => steps.map(s => `${s.act}:${s.id ?? s.to}`);

test('each kind of order: select, the command card, the target', () => {
  assert.deepEqual(names(stepsOf('train', 'guard')), ['select:bldg', 'press:t_guard']);
  assert.deepEqual(names(stepsOf('research', 'armor')), ['select:bldg', 'press:r_armor']);
  assert.deepEqual(names(stepsOf('attack', '', { units: true })), ['select:units', 'press:attack', 'click:target']);
  assert.deepEqual(names(stepsOf('hold', '', { units: true })), ['select:units', 'press:hold']);
  for (const k of ['move', 'gather', 'repair']) assert.deepEqual(names(stepsOf(k, '', { units: true })), ['select:units', 'click:target'], `${k}: a right click`);
  assert.deepEqual(names(stepsOf('build', 'barracks', { units: true })), ['select:units', 'mode:build', 'press:b_barracks', 'click:target']);
  assert.deepEqual(names(stepsOf('build', 'workshop', { units: true, advanced: true })), ['select:units', 'mode:build', 'mode:build2', 'press:b_workshop', 'click:target'], 'the second page');
  const b = stepsOf('build', 'barracks', { units: true });
  assert.deepEqual([b[1].mode, b[2].ghost], ['build', true], 'the build page opened; the ghost from the building\'s button on');
});

test('a repeat (already selected) is a lighter touch: no new selection', () => {
  assert.deepEqual(names(stepsOf('train', 'guard', { selected: true })), ['press:t_guard'], 'standing production: the button again');
  assert.deepEqual(names(stepsOf('attack', '', { units: true, selected: true })), ['press:attack', 'click:target']);
});

test('the steps share the lead evenly, the last click as the sim carries it out; each glides, rests, then clicks', () => {
  // the sim's leads: a train or a move 20 ticks, an attack 27, a build 34, a produce repeat 13
  const ms = (ticks) => ticks * 1000 / 30;
  assert.deepEqual(stepTimes(2, ms(20)).map(Math.round), [333, 667]);
  assert.deepEqual(stepTimes(3, ms(27)).map(Math.round), [300, 600, 900]);
  assert.deepEqual(stepTimes(4, ms(34)).map(Math.round), [283, 567, 850, 1133]);
  assert.deepEqual(stepTimes(1, ms(13)).map(Math.round), [433]);
  assert.deepEqual(stepTimes(3, 100), [120, 240, 360], 'a late announcement (a fast-forward): never under 120 ms a step');
  const t = stepTimes(2, 600);
  assert.deepEqual(phaseAt(t, 0), { i: 0, glide: 0, clicked: false });
  assert.deepEqual(phaseAt(t, 300 * GLIDE), { i: 0, glide: 1, clicked: false }, 'there, resting before the click');
  assert.equal(phaseAt(t, 299).i, 0); assert.equal(phaseAt(t, 300).i, 1, 'the first click at 300: the second step from then');
  assert.ok(Math.abs(phaseAt(t, 300 + 90).glide - 0.5) < 1e-9);
  assert.deepEqual(phaseAt(t, 600), { i: 1, glide: 1, clicked: true }, 'the last click: done');
  assert.deepEqual(phaseAt(t, 5000), { i: 1, glide: 1, clicked: true });
});
