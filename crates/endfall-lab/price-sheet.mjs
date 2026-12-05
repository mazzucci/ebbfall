// Resolve against data_json() from the unmodified, pinned native sim. The same
// resolved fields drive the Rust definitions, the post-build check and the report.
const tables = { units: 'units', bldgs: 'buildings', upgrades: 'upgrades' };

function entries(object, path) {
  if (object === null || typeof object !== 'object' || Array.isArray(object)) {
    throw new Error(`${path} must be an object`);
  }
  return Object.entries(object).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function value(field, n, path) {
  if (field === 'time' || field === 'time_x') {
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${path} must be positive and finite`);
  } else {
    const max = field === 'cost' ? 1_000_000 : 1000;
    if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${path} must be an integer in 0..${max}`);
  }
  return n;
}

export function resolveSheet(sheet, data) {
  const manifest = {}, resolved = {};
  for (const [group, kinds] of entries(sheet, 'price sheet')) {
    if (group === 'caps') {
      for (const [key, cap] of entries(kinds, group)) {
        if (!['pop_max', 'grid_max'].includes(key)) throw new Error(`unknown cap caps.${key}`);
        if (!Number.isInteger(cap) || cap < 40 || cap > 400) {
          throw new Error(`caps.${key} must be an integer in 40..400`);
        }
        (manifest.caps ??= {})[key] = cap;
        (resolved.caps ??= {})[key] = { old: data.consts[key], new: cap };
      }
      continue;
    }
    if (!Object.hasOwn(tables, group)) throw new Error(`unknown price table ${group}`);
    const upgrades = group === 'upgrades';
    for (const [key, fields] of entries(kinds, group)) {
      const path = `${group}.${key}`;
      const defs = data[tables[group]];
      if (!Object.hasOwn(defs, key)) throw new Error(`unknown kind ${path}`);
      const def = defs[key];
      const input = {}, changes = {};
      for (const [field, raw] of entries(fields, path)) {
        const location = `${path}.${field}`;
        if (!['cost', 'time', 'time_x'].includes(field) && !(field === 'supply' && !upgrades)) {
          throw new Error(`unknown field ${location}`);
        }
        const name = field === 'time_x' ? 'time' : field;
        if (Object.hasOwn(changes, name)) throw new Error(`${path}: choose time or time_x`);
        const original = name === 'time' && !upgrades ? def.build : def[name];
        const change = (base, n) => {
          const old = name === 'cost' ? base[0] : base;
          const requested = value(field, n, location);
          const next = field === 'time_x' ? value('time', old * requested, location) : requested;
          return { old, new: next };
        };
        if (upgrades) {
          if (!Array.isArray(raw) || raw.length !== def.levels) {
            throw new Error(`${location} needs ${def.levels} level value(s)`);
          }
          const levels = raw.map((n, i) => change(original[i], n));
          changes[name] = { old: levels.map(x => x.old), new: levels.map(x => x.new) };
        } else {
          changes[name] = change(original, raw);
        }
        input[field] = raw;
      }
      if (Object.keys(input).length) {
        (manifest[group] ??= {})[key] = input;
        (resolved[group] ??= {})[key] = changes;
      }
    }
  }
  return { manifest, resolved };
}

const float = n => /[.e]/.test(String(n)) ? String(n) : n + '.0';

function priceRule(group, kinds) {
  const [kind, type] = { units: ['UnitKind', 'UnitDef'], bldgs: ['BldgKind', 'BldgDef'],
    upgrades: ['Upgrade', 'UpgradeDef'] }[group];
  const upgrade = group === 'upgrades';
  const arms = [];
  for (const [key, changes] of Object.entries(kinds)) {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(key)) throw new Error(`unsupported kind key ${key}`);
    const variant = 'Self::' + key[0].toUpperCase() + key.slice(1);
    const base = variant + '.base_def()';
    const fields = [];
    for (const [name, { new: next }] of Object.entries(changes)) {
      const field = !upgrade && name === 'time' ? 'build' : name;
      const literal = n => name === 'cost' ? `[${n}, 0]` : name === 'time' ? float(n) : String(n);
      // Preserve unused slots of one- and two-level upgrades.
      const value = upgrade ? '[' + Array.from({ length: 3 }, (_, i) =>
        i < next.length ? literal(next[i]) : `${base}.${field}[${i}]`).join(', ') + ']' : literal(next);
      fields.push(`${field}: ${value}`);
    }
    arms.push(`${variant} => const { &${type} { ${fields.join(', ')}, ..*${base} } },`);
  }
  return `    ($kind:expr, ${kind}) => { match $kind {\n        ${arms.join('\n        ')}\n        _ => $kind.base_def(),\n    } };\n`;
}

// The sim's kinds! macro also declares abilities. Every untreated lookup falls
// through to the original match, including kinds this generator doesn't name.
export function priceLookup(resolved) {
  const { caps = {}, ...kinds } = resolved;
  const capRules = Object.entries(caps).map(([key, change]) => `    (${key}, $base:literal) => { ${change.new} };\n`);
  const rules = Object.entries(kinds).map(([group, defs]) => priceRule(group, defs));
  return 'macro_rules! lab_cap {\n' + capRules.join('') + '    ($key:ident, $base:literal) => { $base };\n}\n'
    + 'macro_rules! lab_price {\n' + rules.join('') + '    ($kind:expr, $type:ident) => { $kind.base_def() };\n}\n';
}

// Predict the full data export so that a misapplied override (or collateral
// change to an inherited definition) fails before a binary enters the cache.
export function expectedData(data, resolved) {
  const copy = structuredClone(data);
  for (const [group, kinds] of Object.entries(resolved)) {
    for (const [key, fields] of Object.entries(kinds)) {
      if (group === 'caps') {
        copy.consts[key] = fields.new;
        continue;
      }
      const def = copy[tables[group]][key];
      for (const [name, { new: next }] of Object.entries(fields)) {
        const price = n => name === 'cost' ? [n, 0] : n;
        if (group === 'upgrades') def[name].splice(0, next.length, ...next.map(price));
        else def[name === 'time' ? 'build' : name] = price(next);
      }
    }
  }
  return copy;
}
