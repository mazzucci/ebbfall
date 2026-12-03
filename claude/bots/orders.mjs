// Tagged pipe records -> existing Command wire layout, still using seat-local handles here.
// Rust resolves the handles, validates the command and submits it through Game.
import { isObject } from './pipe.mjs';

const layouts = [
  ['move','unit x y'], ['attackMove','unit x y'], ['attack','unit target'], ['stop','unit'], ['hold','unit'],
  ['gather','unit node'], ['build','unit bldg'], ['repair','unit bldg'], ['place','buildingKind tx ty builder?'],
  ['queue','bldg unitKind'], ['cancelQueue','bldg index'], ['research','bldg up'], ['cancelResearch','bldg'],
  ['cancelConstruction','bldg'], ['rally','bldg x y node?'], ['formation','units x y'], ['cast','units ability'],
  ['groupAttackMove','units x y'], ['concede',''], ['setRetreat','on']
];
const ops = new Map(layouts.map(([name, fields], code) => [name, { code, fields: fields.split(' ').filter(Boolean) }]));
const names = { buildingKind: ['kind','bldgKinds'], unitKind: ['kind','unitKinds'], up: ['up','upgrades'], ability: ['ability','abilities'] };
export function encode(order, schema) {
  const op = isObject(order) && ops.get(order.op);
  if (!op) return null;
  const wire = [op.code];
  for (const field of op.fields) {
    if (Object.hasOwn(names, field)) {
      const [key, table] = names[field];
      const index = schema[table].indexOf(order[key]);
      if (index < 0) return null;
      wire.push(index);
    } else if (field === 'units') {
      const ids = order.units;
      if (!Array.isArray(ids) || ids.length > 255 || !ids.every(Number.isSafeInteger)) return null;
      wire.push(ids.length, ...ids);
    } else if (field === 'on') {
      if (typeof order.on !== 'boolean') return null;
      wire.push(Number(order.on));
    } else {
      const optional = field.endsWith('?');
      const value = optional ? order[field.slice(0,-1)] : order[field];
      if (optional && value == null) wire.push(0);
      else if (!Number.isFinite(value) || (optional && value === 0)) return null;
      else wire.push(value);
    }
  }
  return wire;
}

// A receipt repeats the order's op when it is one of the table's.
export const opName = order => isObject(order) && ops.has(order.op) ? order.op : null;

// The sim keeps a rally point 16 px inside the map, and a point on the building itself without a mine clears it
// (World::set_rally). A checked rally that would store what the building already has is already carried out.
export function rallyUnchanged(order, buildings, map) {
  if (order.op !== 'rally') return false;
  const b = buildings.find(b => b.id === order.bldg);
  if (!b) return false;
  const tile = map.tileSize, edge = 16, node = order.node ?? null;
  const x = Math.min(Math.max(order.x,edge),map.width*tile - edge);
  const y = Math.min(Math.max(order.y,edge),map.height*tile - edge);
  const onItself = node === null && x >= b.tx*tile && x < (b.tx+b.w)*tile && y >= b.ty*tile && y < (b.ty+b.h)*tile;
  if (onItself) return b.rally === null;
  return b.rally !== null && b.rally.x === x && b.rally.y === y && (b.rally.node ?? null) === node;
}
