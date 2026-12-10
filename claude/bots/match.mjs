import { randomUUID } from 'node:crypto';
import { DEFAULT_MAP, mapById, onlineMap } from '../../src/client/maps.js';
import { duelStarts } from './options.mjs';
import { now, span, Trace } from './trace.mjs';
import { limits } from './limits.mjs';
import { BotSeat } from './seat.mjs';
import { profiles } from './profile.mjs';
import { botSeed, createGame, loadEngine, peoples } from './game.mjs';

export async function play(options, source, game_seed, selection = DEFAULT_MAP, opponent) {
  const { faction, deadline, ticks, out, profile = 'master', opponentProfile = profile } = options;
  const definition = typeof selection === 'number' ? mapById(selection) : selection;
  if (!definition) throw Error('Bot matches require a 96x96 or 128x128 map');
  const race = Number(faction === 'expedition');
  const factions = [peoples[race], peoples[options.mirror ? race : 1-race]];
  const {seed:map_seed, ...map} = onlineMap({seed:game_seed}, definition);
  const {side, starts} = duelStarts(map.size,game_seed,options.swapStarts);
  const vs = opponent ? null : options.vs ?? 'easy';
  const setup = { map:{...map,side}, map_seed, game_seed, seat:0, factions,
    levels:[0, vs ? ['easy','medium','hard'].indexOf(vs) : 0], ai:[0,Number(!opponent)] };
  const { Game, schema, build } = loadEngine(options.prices);
  const game = createGame(setup, Game);
  const sources = opponent ? [source,opponent] : [source];
  const rules = sources.map((_,i) => profiles[i ? opponentProfile : profile]);
  const match = { name:'ebbfall.match', trace_id:span(16), span_id:span(8), match_id:'match-' + randomUUID(),
    start_time_unix_nano:now(), settings:{as:faction,vs,map:definition.name}, ...setup, build_id:build.wasmSha256, versions:build,
    prices:options.prices,
    isolation:'linux-namespaces-chroot-seccomp-v1', limits:{...limits,profiles:rules,deadline,ticks},
    bot_seed:botSeed(game_seed,0), bot_seeds:sources.map((_,i) => botSeed(game_seed,i)), bot_versions:[], observation_ms:0 };
  const trace = new Trace(out,match);
  const seats = sources.map((s,i) => new BotSeat(game,i,s,rules[i],trace,schema));
  const failed = () => seats.find(s => s.failure !== undefined);
  try {
    for (const s of seats) await s.exchange(game,'init',0,deadline);
    let turn = limits.turnTicks;
    while (!failed() && game.botWinner() < 0 && game.tick() < ticks) {
      const due = seats.map(s => s.pending[0]?.attempt.applyTick ?? Infinity);
      game.advanceBot(Math.min(turn,ticks,...due));
      const tick = game.tick();
      if (game.botWinner() >= 0) break;
      for (const s of seats) s.execute(game,tick);
      if (game.botWinner() >= 0 || tick === ticks) break;
      if (tick === turn) {
        for (const s of seats) {
          if (!s.pipe) await s.exchange(game,'init',tick,deadline);
          if (s.pipe && !s.failure) await s.exchange(game,'turn',tick,deadline);
        }
        turn += limits.turnTicks;
      }
    }
    for (const s of seats) s.end();
    // Closed first, so the tail holds everything each process wrote.
    await Promise.all(seats.map(s => s.pipe?.close()));
    match.stderr_tail = seats.map(s => ({seat:s.seat,...s.stderr.toJSON()}));
    match.failure = failed()?.failure;
    match.fault_seat = failed()?.seat;
    match.result = failed() ? 'fault' : ['won','lost'][game.botWinner()] ?? 'capped';
    match.terminal_tick = game.tick();
    match.seats = seats.map(s => s.stats(match.terminal_tick));
    match.missed_turns = match.seats.reduce((n,s) => n+s.missed,0);
    match.drops = match.seats.reduce((n,s) => n+s.drops,0);
    match.state_hash = game.stateHash();
    // Each computer seat's opening as drawn at its first turn (null for a pipe bot's seat), only now the match is over:
    // never in anything a bot sees. Replay forces it before play, as the replay page does.
    match.openings = JSON.parse(game.aiOpenings());
    match.commands = JSON.parse(game.botCommandLog());
    const path = await trace.finish();
    // (a fault says why and whose, on the summary line too: the match log may live where a reader cannot open it)
    return {starts,result:match.result,...(match.failure ? {failure:match.failure,faultSeat:match.fault_seat} : {}),
      tick:match.terminal_tick,missed:match.missed_turns,drops:match.drops,seats:match.seats,path};
  } finally {
    await Promise.all(seats.map(s => s.pipe?.close()));
    game.free();
  }
}
