import { BotPipe, StderrTail } from './pipe.mjs';
import { botSeed } from './game.mjs';
import { encode, opName, rallyUnchanged } from './orders.mjs';
import { attentionMap, Budget, effectiveApm } from './profile.mjs';
import { now } from './trace.mjs';
import { limits } from './limits.mjs';

export class BotSeat {
  constructor(game, seat, source, profile, trace, schema) {
    this.schema = schema;
    this.seat = seat;
    this.source = source;
    this.profile = profile;
    this.trace = trace;
    this.budget = new Budget(profile);
    this.map = JSON.parse(game.botStaticMapFor(seat));
    this.seed = botSeed(trace.match.game_seed,seat);
    this.state = {};
    this.receipts = [];
    this.pending = [];
    this.decisions = [];
    this.stderr = new StderrTail();
    this.missed = this.delayed = this.applied = 0;
    this.missedAt = []; // (each missed reply: its tick, its kind and the deadline it had)
  }

  stats(ticks) {
    const dropReasons = this.budget.drops;
    return {seat:this.seat, profile:this.profile.name, delayed:this.delayed, applied:this.applied,
      drops:dropReasons.cap + dropReasons.burst + dropReasons.attention, dropReasons,
      missed:this.missed, missedAt:this.missedAt, effectiveApm:effectiveApm(this.applied,ticks)};
  }

  finishOrder(attempt, result) {
    Object.assign(attempt,result);
    const {order,...receipt} = attempt;
    this.receipts.push({...receipt,op:opName(order)});
  }

  flushTrace() {
    while (this.decisions.length && this.decisions[0].attempts.every(a => a.ok !== undefined)) {
      this.trace.record(this.decisions.shift());
    }
  }

  execute(game, tick) {
    while (this.pending.length && this.pending[0].attempt.applyTick === tick) {
      const {attempt,wire} = this.pending.shift();
      const result = JSON.parse(game.botSubmitFor(this.seat,wire));
      if (result.ok) this.applied++;
      this.finishOrder(attempt,result);
    }
    this.flushTrace();
  }

  end() {
    for (const {attempt} of this.pending) this.finishOrder(attempt,{ok:false,reason:'Match ended before execution'});
    this.flushTrace();
  }

  // A rally the building already has costs nothing, unless a scheduled rally will change it first.
  rallyDone(order, obs) {
    return rallyUnchanged(order,obs.buildings,this.map)
      && !this.pending.some(({attempt:{order:o}}) => o.op === 'rally' && o.bldg === order.bldg);
  }

  async exchange(game, type, tick, deadline) {
    const decision = this.trace.decision(type,tick,this.seat);
    const match = this.trace.match;
    this.decisions.push(decision);
    try {
      const start = performance.now();
      const obs = JSON.parse(game.botObservationFor(this.seat));
      match.observation_ms += performance.now() - start;
      let message;
      if (type === 'init') {
        match.bot_versions.push({...this.source.version,seat:this.seat,started_tick:tick});
        this.stderr.flush(); // a killed process's unfinished line
        this.pipe = new BotPipe(this.source,this.stderr);
        message = {type,api:1,seat:this.seat,faction:this.map.faction,staticMap:this.map,seed:this.seed,
          state:this.state,profile:this.profile};
      } else {
        this.receipts.sort((a,b) => a.round-b.round || a.index-b.index);
        message = {type,tick,obs,state:this.state,receipts:this.receipts};
      }
      // (a process just started, and its first turn after, get at least `limits.firstDeadlineMs`: a JIT-less runtime under a
      // shared machine's load can take longer than a turn's deadline to load and answer the first time)
      const first = type === 'init' || this.turnsSinceInit === 0;
      this.turnsSinceInit = type === 'init' ? 0 : (this.turnsSinceInit ?? 0) + 1;
      const wait = first ? Math.max(deadline,limits.firstDeadlineMs) : deadline;
      const reply = await this.pipe.request(message,wait);
      if (!reply) {
        this.missed++;
        this.missedAt.push({tick,type,deadlineMs:wait});
        decision.status = 'missed';
        await this.pipe.close();
        this.pipe = null;
        return;
      }
      this.state = reply.state;
      if (type === 'turn') this.receipts = [];
      let touched;
      for (const [index,order] of reply.orders.entries()) {
        const attempt = {tick,round:decision.round,index,order};
        decision.attempts.push(attempt);
        const wire = encode(order,this.schema);
        // A site needs a builder, as a player's placement sends the nearest selected worker.
        const reason = !wire ? 'Malformed order' : order.op === 'place' && order.builder == null ? 'Builder required'
          : game.botCheck(this.seat,wire);
        if (!reason && this.rallyDone(order,obs)) {
          this.finishOrder(attempt,{ok:true,unchanged:true});
          continue;
        }
        let refusal = this.budget.charge(tick);
        if (!refusal) {
          if (reason) refusal = {ok:false,reason};
          else {
            touched ??= attentionMap(this.map,obs);
            refusal = this.budget.attend(tick,touched(order));
            if (!refusal) {
              attempt.applyTick = tick + this.profile.delayTicks;
              this.delayed++;
              this.pending.push({attempt,wire});
            }
          }
        }
        if (refusal) this.finishOrder(attempt,refusal);
      }
      decision.notes = reply.notes;
      decision.status = 'answered';
    } catch (error) {
      decision.status = 'fault';
      decision.failure = String(error.message ?? error);
      this.failure = decision.failure;
    } finally {
      decision.end_time_unix_nano = now();
      this.flushTrace();
    }
  }
}
