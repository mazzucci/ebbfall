// Validate before staging. Fixed key order makes reordered JSON the same experiment.
export function resolveMapSheet(sheet) {
  const number = n => Number.isFinite(n);
  const integer = n => Number.isInteger(n) && n >= 0 && n <= 2147483647;
  const fields = {
    gold_per_mine: integer,
    natural_distance: v => Array.isArray(v) && v.length === 2 && v.every(number) && 0 <= v[0] && v[0] <= v[1],
    natural_pocket: v => typeof v === 'boolean',
    rock_threshold: v => number(v) && 0 <= v && v <= 1,
    chokes: integer,
    center_field: v => ['on', 'off'].includes(v),
    duel_starts: v => ['adjacent', 'across'].includes(v),
  };
  if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet)) throw new Error('expected a map sheet object');
  for (const key of Object.keys(sheet)) {
    if (!Object.hasOwn(fields, key)) throw new Error('unknown map sheet field: ' + key);
  }
  const manifest = {};
  for (const [key, valid] of Object.entries(fields)) {
    if (!Object.hasOwn(sheet, key)) continue;
    if (!valid(sheet[key])) throw new Error('invalid map sheet value for ' + key);
    manifest[key] = sheet[key];
  }
  return manifest;
}
