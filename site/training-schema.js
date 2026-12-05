import { mapById, MAP_KINDS } from '../src/client/maps.js';
import { decode } from '../src/client/plan.js';

// Store only typed replay inputs. In particular neither a menu object nor an embed message is a replay.
const fields = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const uint = (v, max = 0xffffffff) => Number.isInteger(v) && v >= 0 && v <= max;
const units = new Set('villager guard archer healer balloon bot buggy sellsword rover drone medic ballista cannon android rider knight bruiser'.split(' '));

function plan(row, seats, ticks) {
  const delta = ticks !== undefined;
  if (!fields(row, delta ? ['tick', 'seat', 'code'] : ['seat', 'code']) || !uint(row.seat, seats.length - 1) ||
      !seats[row.seat] || (delta && !uint(row.tick, ticks))) return false;
  const p = decode(row.code, { delta });
  return p && (!p.p || units.has(p.p)) && (!p.n || p.n.every(k => units.has(k)));
}

export function validRecord(r) {
  if (!fields(r, ['setup', 'commands', 'deltas', 'ticks', 'result', 'build', 'input', 'device']) ||
      !uint(r.ticks) || !['won', 'lost', 'conceded'].includes(r.result) ||
      typeof r.build !== 'string' || !/^(dev|[0-9a-f]{40})$/.test(r.build) ||
      !['touch', 'mouse'].includes(r.input) || !['phone', 'tablet', 'desktop'].includes(r.device)) return false;
  const s = r.setup;
  if (!fields(s, ['map', 'kind', 'size', 'side', 'seed', 'gameSeed', 'diff', 'seats', 'peoples', 'teams', 'levels', 'plans']) ||
      !mapById(s.map) || mapById(s.map).size !== s.size || !uint(s.kind, MAP_KINDS.length - 1) || !uint(s.side) || !uint(s.seed) ||
      !(s.gameSeed === null || uint(s.gameSeed)) || !uint(s.diff, 3) || !Array.isArray(s.seats)) return false;
  const n = s.seats.length;
  const perSeat = (list, check) => Array.isArray(list) && list.length === n && list.every(check);
  return n >= 2 && n <= (s.size === 96 ? 4 : 8) && s.seats.every((ai, i) => ai === (i !== 0)) &&
    perSeat(s.peoples, p => ['humans', 'vael'].includes(p)) && perSeat(s.teams, t => uint(t, n - 1)) &&
    perSeat(s.levels, l => uint(l, 3)) && Array.isArray(s.plans) && s.plans.every(p => plan(p, s.seats)) &&
    Array.isArray(r.deltas) && r.deltas.every(d => plan(d, s.seats, r.ticks)) &&
    Array.isArray(r.commands) && r.commands.every(c => fields(c, ['tick', 'seat', 'wire']) &&
      uint(c.tick, r.ticks) && uint(c.seat, n - 1) && Array.isArray(c.wire) && c.wire.length > 0 && c.wire.every(Number.isFinite));
}
