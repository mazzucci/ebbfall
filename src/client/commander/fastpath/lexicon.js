import data from '../../../engine/pkg/data.js';
import { plural } from '../../../engine/util.js';

// vocabulary() decides which aliases belong to this seat (notably "Medic").
// Keep their original word boundaries, which the wire adapter's lookup discards.
const books = new WeakMap();
export function names(vocab) {
  if (books.has(vocab)) return books.get(vocab);
  function table(indices, defs, allowed) {
    const entries = new Map();
    indices.forEach((key, i) => {
      const name = defs[key].name;
      for (const alias of [name.toLowerCase(), key.toLowerCase()]) {
        if (allowed.get(alias.replace(/[^a-z]/g, '')) !== i) continue;
        for (const form of [alias, plural(alias)]) {
          const old = entries.get(form);
          // "Barracks" is itself a building name. "Cottages" asks for an
          // unspecified number, so a single build must defer.
          const pluralOnly = form !== alias && old?.pluralOnly !== false;
          entries.set(form, old === undefined || old?.key === key ? { key, name, pluralOnly } : null);
        }
      }
    });
    return entries;
  }
  const book = {
    units: table(data.schema.unitKinds, data.units, vocab.unit),
    buildings: table(data.schema.bldgKinds, data.buildings, vocab.bldg),
  };
  books.set(vocab, book);
  return book;
}

export const canTrain = (building, unit) => data.buildings[building.key].trains.includes(unit.key);

const placeName = name => name.toLowerCase().replace(/^(?:our|my) /, 'your ')
  .replace(/^(?:the enemy's|enemy's|enemy) /, 'their ');

export const isTile = p => p && [p.tx, p.ty].every(n => Number.isInteger(n) && n >= 0 && n <= 4096);

// A role stays a role in the JSON. A landmark is a tile. Require exactly one match
// across both lists, even when aliases or duplicated header names collide.
export function place(ctx, words, mineOnly = false) {
  const name = mineOnly && words === 'the natural' ? 'your natural' : placeName(words);
  const matches = [];
  for (const mine of ctx.mines ?? []) {
    if (mine.role && placeName(mine.role) === name) matches.push({ tile: mine, point: mine.role });
  }
  if (!mineOnly) {
    for (const mark of ctx.landmarks ?? []) {
      if (placeName(mark.name) === name) matches.push({ tile: mark, point: [mark.tx, mark.ty] });
    }
  }
  if (matches.length === 1 && isTile(matches[0].tile)) return matches[0];
}

// The header supplies legal top-left candidates. Its list is small and can contain
// only home sites even for an order at a distant natural. In that case defer.
export function buildAt(ctx, building, location) {
  const dest = location && place(ctx, location, true);
  if (location && !dest) return;
  if (dest && building.key === ctx.vocab.hq) return { build: building.name, mine: dest.point };
  const sites = (ctx.sites?.[building.name] ?? []).filter(isTile);
  let site = sites[0];
  if (dest) {
    const distance = p => Math.hypot(p.tx - dest.tile.tx, p.ty - dest.tile.ty);
    site = sites.reduce((best, p) => !best || distance(p) < distance(best) ? p : best, null);
    if (!site || distance(site) > 12) return;
  }
  if (site) return { build: building.name, at: [site.tx, site.ty] };
}
