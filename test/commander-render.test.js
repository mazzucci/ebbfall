// The commander's turn text (site/commander/render.js): what the model reads of the enemy army.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enemyArmyLine } from '../site/commander/render.js';

const army = (o) => ({ count: 6, value: 600, units: { Sellsword: 6 }, at: '~40 tiles E of your main base', seen: '6:40', age: 0, ago: 20,
  peak: null, production: {}, now: false, partial: false, ...o });

test('the enemy army is "seen now" only while in sight; else how long ago; a partial view is flagged', () => {
  assert.equal(enemyArmyLine(army({ now: true, ago: 0 })),
    'enemy army seen now: 6 (6 Sellswords) at ~40 tiles E of your main base, value 600');
  assert.equal(enemyArmyLine(army({})),
    'enemy army seen 0:20 ago: 6 (6 Sellswords) at ~40 tiles E of your main base, value 600',
    'some army seen this second, but not the one shown');
  assert.equal(enemyArmyLine(army({ partial: true, production: {} })),
    'enemy army seen 0:20 ago: 6 (6 Sellswords) at ~40 tiles E of your main base, value 600 | partial view: none of their army buildings seen');
  assert.equal(enemyArmyLine(army({ now: undefined, ago: undefined, age: 40 })),
    'enemy army seen 0:40 ago: 6 (6 Sellswords) at ~40 tiles E of your main base, value 600', 'a header without the labels');
});
