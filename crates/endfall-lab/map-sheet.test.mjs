import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMapSheet } from './map-sheet.mjs';

test('map sheets preserve explicit zero, false, fractional tile bands and canonical order', () => {
  const fields = { gold_per_mine: 0, natural_distance: [24.25, 31], natural_pocket: false,
    rock_threshold: 0, chokes: 0, center_field: 'off', duel_starts: 'across' };
  assert.deepEqual(resolveMapSheet({}), {});
  const reversed = Object.fromEntries(Object.entries(fields).reverse());
  assert.equal(JSON.stringify(resolveMapSheet(reversed)), JSON.stringify(fields));
  assert.deepEqual(resolveMapSheet({ center_field: 'on', duel_starts: 'adjacent' }),
    { center_field: 'on', duel_starts: 'adjacent' });
});

test('invalid map fields fail before building, geometrically impossible bands remain valid requests', () => {
  for (const invalid of [null, [], 0, '', { seed: 9 }, { toString: true }, { gold_per_mine: -1 },
    { gold_per_mine: 0.5 }, { gold_per_mine: 2**31 }, { natural_distance: [2] },
    { natural_distance: [-1, 9] }, { natural_distance: [3, 2] }, { natural_distance: [1, Infinity] },
    { natural_distance: ['1', 2] }, { natural_pocket: 0 }, { rock_threshold: 1.1 }, { rock_threshold: null },
    { chokes: -1 }, { chokes: 1.5 }, { center_field: true }, { duel_starts: 'opposite' }]) {
    assert.throws(() => resolveMapSheet(invalid), /map sheet/);
  }
  assert.deepEqual(resolveMapSheet({ natural_distance: [500, 500] }), { natural_distance: [500, 500] });
});
