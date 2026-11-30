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
  const cell = (tx,ty) => Math.floor(tx/24) + ',' + Math.floor(ty/16);
  const point = (x,y) => cell(x/map.tileSize,y/map.tileSize);
  for (const mine of map.mines) cells.set(mine.id,cell(mine.tx,mine.ty));
  for (const list of [obs.units,obs.buildings,obs.visibleUnits,obs.visibleBuildings]) {
    for (const entity of list) cells.set(entity.id,point(entity.x,entity.y));
  }
  return order => {
    switch (order.op) {
      case 'move': case 'attackMove': case 'rally':
      case 'formation': case 'groupAttackMove':
        return point(order.x,order.y);
      case 'attack': return cells.get(order.target);
      case 'gather': return cells.get(order.node);
      case 'build': case 'repair': return cells.get(order.bldg);
      case 'place': return cell(order.tx,order.ty);
      case 'stop': case 'hold': return cells.get(order.unit);
      case 'cast': return cells.get(order.units[0]);
    }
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

  attend(tick, area) {
    if (area === undefined) return;
    for (const [area,last] of this.recentAreas) {
      if (last <= tick - 3*second) this.recentAreas.delete(area);
    }
    if (!this.recentAreas.has(area) && this.recentAreas.size >= this.profile.areas) return this.drop('attention');
    this.recentAreas.set(area,tick);
  }

  drop(kind) {
    this.drops[kind]++;
    return {ok:false, dropped:true, reason:{cap:'Action cap',burst:'Burst limit',attention:'Attention limit'}[kind]};
  }
}
