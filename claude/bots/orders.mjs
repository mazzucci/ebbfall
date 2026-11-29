// Tagged pipe records -> existing Command wire layout, still using seat-local handles here.
// Rust resolves the handles, validates the command and submits it through Game.
import { limits } from './limits.mjs';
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
function encode(order, schema) {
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

export class Orders {
  constructor(cap, schema) {
    this.cap = cap;
    this.schema = schema;
    this.ticks = [];
  }
  submit(game, tick, order) {
    this.ticks = this.ticks.filter(t => tick - t < limits.windowTicks);
    if (this.ticks.length >= this.cap) return { ok: false, reason: 'Action cap', dropped: true };
    this.ticks.push(tick);
    const wire = encode(order, this.schema);
    return wire ? JSON.parse(game.botSubmit(wire)) : { ok: false, reason: 'Malformed order' };
  }
}
