// The commander's bubble and head as plain values (src/client/commander/bubble-state.js), walked with a clock of the
// test's own: the head's states (idle, listening, speaking, a warning's flash) and the moves between them, how long a
// line shows, the history (the last five, never the greeting), when the next change falls due, the flash again on a
// warning over a warning, and a new game's calm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calm, said, heard, shown, nextChange, reflash, SHOW_MS, WARN_MS, KEEP } from '../src/client/commander/bubble-state.js';
import { speakMs, WARN_FLASH_MS } from '../src/client/commander/characters.js';

const T0 = 10_000;

test('a new game: idle, no line, nothing due', () => {
  const s = calm();
  assert.deepEqual(shown(s, T0), { state: 'idle', text: '', warning: false, up: false });
  assert.equal(nextChange(s, T0), null);
  assert.deepEqual(s.lines, []);
  assert.notEqual(calm(), calm(), 'a fresh value each time (a game never shares one)');
  assert.notEqual(calm().lines, calm().lines);
});

test('a line: speaking while it takes to read, then idle; the line up for SHOW_MS, then fading with its words', () => {
  const line = 'Five per finished Data center.', s = said(calm(), `  ${line} `, {}, T0), talk = speakMs(line);
  assert.ok(talk < SHOW_MS, 'the head stops speaking before the line goes');
  assert.deepEqual(shown(s, T0), { state: 'speaking', text: line, warning: false, up: true }, 'trimmed');
  assert.equal(nextChange(s, T0), talk, 'due: the end of speaking');
  assert.equal(shown(s, T0 + talk - 1).state, 'speaking');
  assert.deepEqual(shown(s, T0 + talk), { state: 'idle', text: line, warning: false, up: true }, 'quiet, the line still up');
  assert.equal(nextChange(s, T0 + talk), SHOW_MS - talk, 'due next: the line going');
  assert.deepEqual(shown(s, T0 + SHOW_MS), { state: 'idle', text: line, warning: false, up: false }, 'gone (its words kept while it fades)');
  assert.equal(nextChange(s, T0 + SHOW_MS), null, 'nothing more due');
  assert.deepEqual(s.lines, [{ text: line, warning: false }]);
});

test('the mic: listening while it is open, speaking over it, back to listening, idle once closed', () => {
  let s = heard(calm(), true);
  assert.equal(shown(s, T0).state, 'listening');
  assert.equal(nextChange(s, T0), null, 'listening lasts until the mic closes: nothing due');
  s = said(s, 'On it.', {}, T0);
  assert.equal(shown(s, T0).state, 'speaking', 'a reply while the mic is open');
  assert.equal(shown(s, T0 + speakMs('On it.')).state, 'listening', 'then listening again');
  s = heard(s, false);
  assert.equal(shown(s, T0 + speakMs('On it.')).state, 'idle');
  assert.equal(shown(heard(calm(), 1), T0).state, 'listening', 'any truthy');
  assert.equal(heard(heard(calm(), true), 0).mood.listening, false);
});

test('a warning: the flash first, then speaking, then idle (or listening); bold and up for WARN_MS', () => {
  const text = 'They are attacking your main base', s = said(heard(calm(), true), text, { warning: true }, T0);
  assert.ok(WARN_FLASH_MS < speakMs(text) && speakMs(text) < WARN_MS);
  assert.deepEqual(shown(s, T0), { state: 'warning', text, warning: true, up: true });
  assert.equal(nextChange(s, T0), WARN_FLASH_MS, 'due: the flash ending');
  assert.equal(shown(s, T0 + WARN_FLASH_MS).state, 'speaking');
  assert.equal(shown(s, T0 + speakMs(text)).state, 'listening', 'the mic still open');
  assert.equal(shown(s, T0 + SHOW_MS).up, true, 'longer than a line');
  assert.equal(shown(s, T0 + WARN_MS - 1).up, true);
  assert.equal(shown(s, T0 + WARN_MS).up, false);
  assert.deepEqual(s.lines, [{ text, warning: true }]);
  // (the next plain line: not bold, the flash it had is over)
  const t = T0 + 2000, after = said(s, 'Holding the ridge.', {}, t);
  assert.deepEqual(shown(after, t), { state: 'speaking', text: 'Holding the ridge.', warning: false, up: true });
  assert.equal(after.mood.warnUntil, s.mood.warnUntil, 'a plain line keeps the flash as it was');
});

test('a warning over a warning flashes again; anything else does not restart it', () => {
  assert.equal(reflash('warning', true), true);
  for (const state of ['idle', 'listening', 'speaking']) assert.equal(reflash(state, true), false, state);
  for (const state of ['idle', 'listening', 'speaking', 'warning']) assert.equal(reflash(state, false), false, state);
  // (the flash runs again from the second warning)
  let s = said(calm(), 'First', { warning: true }, T0);
  const t = T0 + 400;
  assert.equal(reflash(shown(s, t).state, true), true);
  s = said(s, 'Second', { warning: true }, t);
  assert.equal(shown(s, T0 + WARN_FLASH_MS + 100).state, 'warning', 'still flashing past the first one\'s end');
  assert.equal(shown(s, t + WARN_FLASH_MS).state, 'speaking');
  assert.equal(shown(s, t).text, 'Second');
});

test('a later line takes over: its own time to show, the head speaking again', () => {
  const a = said(calm(), 'Barracks by the east mine', {}, T0), t = T0 + 3000, b = said(a, 'Train five Knights', {}, t);
  assert.equal(shown(b, t).state, 'speaking');
  assert.equal(shown(b, T0 + SHOW_MS).up, true, 'not cut short by the first line\'s time');
  assert.equal(shown(b, t + SHOW_MS).up, false);
  assert.deepEqual(b.lines.map(l => l.text), ['Barracks by the east mine', 'Train five Knights']);
});

test('nothing to say: no change at all', () => {
  const s = said(calm(), 'On it.', {}, T0);
  for (const empty of ['', '   ', null, undefined]) assert.equal(said(s, empty, {}, T0 + 100), s, JSON.stringify(empty));
  assert.equal(said(s, 0, {}, T0 + 100).line.text, '0', 'a number is words');
});

test('the history: the last five lines, oldest first, warnings marked; the greeting shows but is never kept', () => {
  let s = said(calm(), 'Tap the mic and give me your orders', { keep: false }, T0);
  assert.equal(shown(s, T0).text, 'Tap the mic and give me your orders');
  assert.equal(shown(s, T0).state, 'speaking', 'the greeting speaks too');
  assert.deepEqual(s.lines, [], 'not a line to look back at');
  for (let i = 1; i <= 7; i++) s = said(s, `line ${i}`, { warning: i === 6 }, T0 + i * 1000);
  assert.equal(KEEP, 5);
  assert.deepEqual(s.lines, [3, 4, 5, 6, 7].map(i => ({ text: `line ${i}`, warning: i === 6 })));
  const before = s.lines;
  s = said(s, 'line 8', {}, T0 + 9000);
  assert.deepEqual(before.map(l => l.text), ['line 3', 'line 4', 'line 5', 'line 6', 'line 7'], 'a new value: the old history untouched');
});

test('the next change falls on the earliest of the line going, the flash ending and speaking ending', () => {
  const s = said(calm(), 'x'.repeat(500), { warning: true }, T0); // (speaking capped at 4 s)
  const due = [];
  for (let now = T0, wait; (wait = nextChange(s, now)) !== null; now += wait) due.push([now - T0 + wait, shown(s, now + wait).state, shown(s, now + wait).up]);
  assert.deepEqual(due, [[WARN_FLASH_MS, 'speaking', true], [4000, 'idle', true], [WARN_MS, 'idle', false]]);
});

test('a new game after a busy one: calm again', () => {
  let s = heard(said(calm(), 'Under attack', { warning: true }, T0), true);
  assert.equal(shown(s, T0).state, 'warning');
  s = calm();
  assert.deepEqual(shown(s, T0), { state: 'idle', text: '', warning: false, up: false });
  assert.deepEqual(s.lines, []);
});
