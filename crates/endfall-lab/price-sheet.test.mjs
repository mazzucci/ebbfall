import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedData, overrideLookup, resolveSheet } from './price-sheet.mjs';

const data = {
  units: { umbra: { cost: [525, 0], build: 50, supply: 5 } },
  buildings: { eclipse: { cost: [350, 0], build: 60, supply: 0 } },
  upgrades: { trade: { levels: 2, cost: [[150, 0], [175, 0], [175, 0]], time: [60, 75, 75] } },
};

test('canonical manifest and resolved values use base gold, seconds and real upgrade levels', () => {
  const { manifest, resolved } = resolveSheet({
    upgrades: { trade: { time_x: [1.5, 1], cost: [0, 150] } },
    bldgs: { eclipse: { time_x: 1.3, cost: 250 } },
    units: { umbra: { supply: 0, time: 25, cost: 450 } },
  }, data);
  assert.deepEqual(Object.keys(manifest), ['bldgs', 'units', 'upgrades']);
  assert.deepEqual(resolved.bldgs.eclipse.time, { old: 60, new: 78 });
  assert.deepEqual(resolved.upgrades.trade.cost, { old: [150, 175], new: [0, 150] });
  const after = expectedData(data, resolved);
  assert.deepEqual(after.buildings.eclipse, { cost: [250, 0], build: 78, supply: 0 });
  assert.deepEqual(after.units.umbra, { cost: [450, 0], build: 25, supply: 0 });
  assert.deepEqual(after.upgrades.trade, { levels: 2, cost: [[0, 0], [150, 0], [175, 0]], time: [90, 75, 75] });
  assert.deepEqual(resolveSheet({ units: { umbra: {} } }, data), { manifest: {}, resolved: {} });
});

test('reject unknown names, unsupported fields, malformed or out-of-range values', () => {
  const unit = fields => ({ units: { umbra: fields } });
  const upgrade = fields => ({ upgrades: { trade: fields } });
  for (const sheet of [
    null, [], { buildings: {} }, { units: [] }, { units: { android: {} } },
    { upgrades: { weapons: {} } }, { bldgs: { umbra: {} } }, unit(null),
    JSON.parse('{"__proto__":{}}'), unit({ hp: 5 }), unit({ time: 1, time_x: 1 }),
    ...[-1, 1.5, 1_000_001, '1', null, true, [450]].map(cost => unit({ cost })),
    ...[-1, 1001, 1.2].map(supply => unit({ supply })),
    ...[0, -1, Infinity, '0.1'].map(time => unit({ time })),
    unit({ time_x: Number.MAX_VALUE }), upgrade({ cost: 100 }), upgrade({ supply: 2 }),
    upgrade({ cost: [1] }), upgrade({ cost: [1, 2, 3] }), upgrade({ time: [20, 0] }),
  ]) assert.throws(() => resolveSheet(sheet, data), Error, JSON.stringify(sheet));
});

test('require an unambiguous definition lookup when applying an override', () => {
  const arm = '        Umbra => vael::UMBRA,';
  const change = { cost: { old: 525, new: 450 } };
  assert.match(overrideLookup(arm, 'units', 'umbra', change), /UnitDef \{ cost: \[450, 0\], \.\.vael::UMBRA \}/);
  for (const src of [arm.replace('=>', ':'), arm + '\n' + arm]) {
    assert.throws(() => overrideLookup(src, 'units', 'umbra', change), /no longer applies cleanly/);
  }
});
