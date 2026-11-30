// All clocks use completed simulation ticks. Each seat owns one limiter across process restarts.
import { limits } from './limits.mjs';
const second = limits.ticksPerSecond;
export const profiles = {
  easy:   {name:'easy',   apm:40,  burst:1, delayTicks:75, areas:1},
  medium: {name:'medium', apm:80,  burst:1, delayTicks:45, areas:1},
  hard:   {name:'hard',   apm:120, burst:2, delayTicks:24, areas:2},
  master: {name:'master', apm:150, burst:3, delayTicks:15, areas:3}
};

export const effectiveApm = (applied, ticks) => ticks ? applied * 60 * second / ticks : 0;

// Only use coordinates available to the seat. Ignore extra fields on protocol orders.
export function attentionMap(map, obs) {
  const cells = new Map();
  const cell = (tx,ty) => Math.floor(tx/16) + ',' + Math.floor(ty/16);
  const point = (x,y) => cell(x/map.tileSize,y/map.tileSize);
  for (const mine of map.mines) cells.set(mine.id,cell(mine.tx,mine.ty));
  for (const list of [obs.units,obs.buildings,obs.visibleUnits,obs.visibleBuildings]) {
    for (const entity of list) cells.set(entity.id,point(entity.x,entity.y));
  }
  return order => {
    const areas = new Set();
    function entity(id) { if (cells.has(id)) areas.add(cells.get(id)); }
    switch (order.op) {
      case 'move': case 'attackMove':
        entity(order.unit); areas.add(point(order.x,order.y)); break;
      case 'formation': case 'groupAttackMove':
        order.units.forEach(entity); areas.add(point(order.x,order.y)); break;
      case 'cast': order.units.forEach(entity); break;
      case 'attack': entity(order.unit); entity(order.target); break;
      case 'stop': case 'hold': entity(order.unit); break;
      case 'gather': entity(order.unit); entity(order.node); break;
      case 'build': case 'repair': entity(order.unit); entity(order.bldg); break;
      case 'place': entity(order.builder); areas.add(cell(order.tx,order.ty)); break;
      case 'rally': entity(order.node); areas.add(point(order.x,order.y)); entity(order.bldg); break;
      case 'queue': case 'cancelQueue': case 'research': case 'cancelResearch': case 'cancelConstruction':
        entity(order.bldg); break;
    }
    return areas;
  };
}

export class Budget {
  constructor(profile) {
    this.profile = profile;
    this.actions = [];
    this.recentAreas = new Map();
    this.drops = {cap:0, burst:0, attention:0};
  }

  charge(tick) {
    this.actions = this.actions.filter(t => t > tick - 60*second);
    if (this.actions.length >= this.profile.apm) return this.drop('cap');
    if (this.actions.at(-this.profile.burst) > tick - second) return this.drop('burst');
    this.actions.push(tick);
  }

  attend(tick, areas) {
    for (const [area,last] of this.recentAreas) {
      if (last <= tick - 3*second) this.recentAreas.delete(area);
    }
    const distinct = new Set([...this.recentAreas.keys(), ...areas]);
    if (distinct.size > this.profile.areas) return this.drop('attention');
    for (const area of areas) this.recentAreas.set(area,tick);
  }

  drop(kind) {
    this.drops[kind]++;
    return {ok:false, dropped:true, reason:{cap:'Action cap',burst:'Burst limit',attention:'Attention limit'}[kind]};
  }
}
