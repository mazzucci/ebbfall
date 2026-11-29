import { randomUUID } from 'node:crypto';
import { DEFAULT_MAP, MAPS, offered, onlineMap } from '../../src/client/maps.js';
import { mulberry } from '../../src/engine/util.js';
import { now, span, Trace } from './trace.mjs';
import { limits } from './limits.mjs';
import { BotPipe } from './pipe.mjs';
import { Orders } from './orders.mjs';
import { botSeed, build, createGame, peoples, schema } from './game.mjs';

export async function play(options, source, game_seed, mapIndex = DEFAULT_MAP) {
  const { faction, vs, cap, deadline, ticks, out } = options;
  if (!offered(mapIndex)) throw Error('Bot matches require an offered 96x96 or 128x128 map');
  const race = Number(faction === 'expedition');
  const factions = [peoples[race], peoples[1-race]];
  const {seed:map_seed, ...map} = onlineMap({map:mapIndex, seed:game_seed, races:factions});
  // The menu draws a uint32 side. The sim uses it to turn the two seats around the map's starts.
  const side = (mulberry(game_seed)() * 2 ** 32) >>> 0;
  const setup = { map:{...map,side}, map_seed, game_seed, seat:0, factions,
    levels:[0, ['easy','medium','hard'].indexOf(vs)], ai:[0,1] };
  const game = createGame(setup);
  const match = { name:'ebbfall.match', trace_id:span(16), span_id:span(8), match_id:'match-' + randomUUID(),
    start_time_unix_nano:now(), settings:{as:faction,vs,map:MAPS[mapIndex].name}, ...setup, build_id:build.wasmSha256, versions:build,
    isolation:'linux-namespaces-chroot-seccomp-v1', limits:{...limits, cap, deadline, ticks}, bot_seed:botSeed(game_seed,0), bot_versions:[], observation_ms:0, missed_turns:0, drops:0 };
  const orders = new Orders(cap,schema);
  const staticMap = JSON.parse(game.botStaticMap());
  const trace = new Trace(out,match);
  let state = {}, receipts = [], pipe, fault;
  async function exchange(type, tick) {
    const decision = trace.decision(type,tick);
    try {
      let message;
      if (type === 'init') {
        match.bot_versions.push({...source.version,started_tick:tick});
        pipe = new BotPipe(source);
        message = {type,api:1,seat:game.me(),faction,staticMap,seed:match.bot_seed,state};
      } else {
        const start = performance.now();
        const obs = JSON.parse(game.botObservation());
        match.observation_ms += performance.now() - start;
        message = {type,tick,obs,state,receipts};
        receipts = [];
      }
      const reply = await pipe.request(message,deadline);
      if (!reply) {
        match.missed_turns++;
        decision.status = 'missed';
        await pipe.close();
        pipe = null;
        return;
      }
      state = reply.state;
      for (const [index,order] of reply.orders.entries()) {
        const receipt = {tick,round:decision.round,index,...orders.submit(game,tick,order)};
        if (receipt.dropped) match.drops++;
        receipts.push(receipt);
        decision.attempts.push({order,...receipt});
      }
      decision.notes = reply.notes;
      decision.status = 'answered';
    } catch (error) {
      fault = String(error.message ?? error);
      decision.status = 'fault';
      decision.failure = fault;
    } finally {
      trace.record(decision);
    }
  }
  try {
    await exchange('init',0);
    while (!fault && game.botWinner() < 0 && game.tick() < ticks) {
      game.advanceBot(Math.min(ticks, game.tick()+limits.turnTicks));
      const tick = game.tick();
      if (game.botWinner() >= 0 || tick === ticks) break;
      if (!pipe) await exchange('init',tick);
      if (pipe && !fault && game.botWinner() < 0) await exchange('turn',tick);
    }
    match.failure = fault;
    match.result = fault ? 'fault' : ['won','lost'][game.botWinner()] ?? 'capped';
    match.terminal_tick = game.tick();
    match.state_hash = game.stateHash();
    match.commands = JSON.parse(game.botCommandLog());
    const path = await trace.finish();
    return {result:match.result,tick:match.terminal_tick,missed:match.missed_turns,drops:match.drops,path};
  } finally {
    if (pipe) await pipe.close();
    game.free();
  }
}
