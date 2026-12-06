import test from 'node:test';
import assert from 'node:assert/strict';
import { PING, PING_EDGE, simPingKind } from '../src/client/pings.js';

test('a building and research finish with the same mint check, and danger keeps the red rings', () => {
  const ping = { t: 'ping' }, sfx = name => ({ t: 'sfx', name });
  const events = [ping, sfx('done'), sfx('researched'), ping, sfx('alert'), ping, { t: 'toast', bad: 1 }, ping];
  assert.deepEqual([0, 3, 5, 7].map(i => simPingKind(events, i)), ['done', 'done', 'danger', 'notice']);
  assert.deepEqual(PING.done, { color: '#abf1cd', shape: 'check' });
  assert.deepEqual(PING.danger, { color: '#ff5a5a', shape: 'rings' });
  assert.notEqual(PING.notice.color, PING.danger.color);
});

test('the completion mark or its outline contrasts with light terrain, dark terrain and fog', () => {
  const luminance = hex => {
    const channels = hex.match(/[a-f\d]{2}/gi).map(s => {
      const v = parseInt(s, 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const ink = luminance(PING.done.color), edge = luminance(PING_EDGE);
  assert.ok(contrast(ink, edge) >= 4.5);
  for (const background of ['#05070b', '#627638', '#22361c', '#a8a08c', '#467c80', '#1d3658', '#ffd84a']) {
    const land = luminance(background);
    assert.ok(Math.max(contrast(ink, land), contrast(edge, land)) >= 3, background);
  }
});
