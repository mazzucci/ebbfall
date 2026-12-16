// The commander's turn text (site/commander/render.js): what the model reads of the enemy army.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerLines } from '../site/commander/render.js';

const header = (army) => ({
  at: '7:00', people: 'Kingdom', money: 'gold', gold: 55, income: 448, places: '39/48', workers: 16, army: 21, research: [],
  map: { w: 128, h: 128 },
  starts: [{ seat: 0, who: 'you', people: 'Kingdom', tx: 9, ty: 40 }, { seat: 1, who: 'enemy', people: 'Expedition', tx: 115, ty: 84 }],
  landmarks: [], mines: [], buildings: [], groups: {}, sites: {},
  enemy: { units: [], buildings: [], army },
});
const army = (o) => ({ count: 6, value: 600, units: { Sellsword: 6 }, at: '~40 tiles E of your main base', seen: '6:40', age: 20,
  peak: null, production: {}, now: false, partial: false, ...o });
const line = (h) => headerLines(h).find(l => l.startsWith('enemy army'));

test('the enemy army is "seen now" only while in sight; else when and where; a partial view is flagged', () => {
  assert.equal(line(header(army({ now: true, seen: '7:00' }))),
    'enemy army seen now at ~40 tiles E of your main base: 6 (6 Sellswords), value 600');
  assert.equal(line(header(army({ seen: '7:00' }))),
    'enemy army seen 0:00 ago at ~40 tiles E of your main base: 6 (6 Sellswords), value 600', 'this second, out of sight now');
  assert.equal(line(header(army({ partial: true }))),
    'enemy army seen 0:20 ago at ~40 tiles E of your main base: 6 (6 Sellswords), value 600 (partial view: none of their army buildings seen)');
  assert.equal(line(header(army({ seen: null, count: 0, units: {} }))), undefined, 'no army seen yet: no line');
});
