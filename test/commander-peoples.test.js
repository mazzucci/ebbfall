import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderPeoples, withPeoples } from '../claude/commander-lab/peoples.mjs';
import { BUILDINGS, UNITS } from '../src/engine/constants.js';

test('PROMPT.md contains today’s Peoples block', () => {
  const prompt = readFileSync(new URL('../claude/commander-lab/PROMPT.md', import.meta.url), 'utf8');
  assert.equal(prompt, withPeoples(prompt), 'Regenerate with npm run prompt:peoples');
});

test('every trainable unit and every building has its own roster line', () => {
  // Count row names before the cost, so a mention as a counter or prerequisite cannot pass.
  const names = renderPeoples().split('\n').flatMap(line => {
    const row = line.match(/^\s*(.+?) \d+(?:\/\d+)? \d+\/\d+/);
    return row ? [row[1]] : [];
  });
  const trainable = new Set(Object.values(BUILDINGS).flatMap(b => b.trains));
  const units = Object.entries(UNITS).filter(([k]) => trainable.has(k)).map(([, d]) => d);
  const expected = [...units, ...Object.values(BUILDINGS)].map(d => d.name);
  assert.deepEqual(names.sort(), expected.sort());
});

test('a Peoples note must name a sim key', () => {
  assert.throws(() => renderPeoples({ retiredKind: 'Flank.' }), /Unknown Peoples note: retiredKind/);
});
