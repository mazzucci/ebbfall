// A scripted seat through the real WASM, watch scheduler, strict embed messages, receipt cache and coach log.
// The same flow through Chromium and loopback is available with spar.mjs --stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as wasm from '../src/engine/pkg/endfall_sim.js';
import * as E from '../src/engine/core.js';
import { watchDecisions } from '../src/client/spar-watch.js';
import { noteBuildings, resetMemory, shownBldgs } from '../src/client/memory.js';
import { parseTrace } from '../src/client/replay/log.js';
import { startTrace } from '../src/client/replay/playback.js';
import { readMessage } from '../src/client/embed.js';
import { SparSeat } from '../claude/challenge/spar/orders.mjs';
import { MatchTrace, batchSummary } from '../claude/challenge/spar/trace.mjs';

test('scripted seat completes a capped match, writes coach evidence and replays to the recorded hash', async t => {
  wasm.initSync({ module:readFileSync(new URL('../src/engine/pkg/endfall_sim_bg.wasm',import.meta.url)) });
  const dir = mkdtempSync(join(tmpdir(),'spar-trace-'));
  t.after(() => rmSync(dir,{ recursive:true }));
  const config = { match_id:'script', as:'expedition', vs:'easy', decision:2, deadline:10, cap:5, seed:12 };
  const trace = new MatchTrace(config);
  const polls = new Set();
  let cursor = 0;
  const seat = new SparSeat(config.match_id, ({ send }) => { clock.order(readMessage({ ...send,v:1 })); return 1; }, (k,m) => trace.event(k,m));
  const post = (type,m) => {
    const msg = { ...m,type:'ebbfall:'+type };
    seat.game(msg);
    for (const wake of polls) wake();
    trace.event('game',msg);
  };
  E.resetGameSeats(1291,2,0,0,['vael','humans'],[],[true,true],0,96,[2,0]);
  assert.equal(E.setGameSeed(config.seed),null);
  assert.equal(E.setPlan(0,'1'),null);
  E.watch();
  E.recordCheckIns(0);
  post('ready',{ build:'local-test' });
  post('start',{ map:{ name:'Dust Quarter',size:96 }, map_seed:1291,map_kind:0,seed:config.seed,peoples:E.G.factions,
    levels:[E.diffOf(0),E.diffOf(1)],plan:E.planCode(0),adjusted:[] });
  const clock = watchDecisions(config,0,post);
  for (let frame=0;E.G.tick < 150;frame++) {
    assert.ok(frame < 100);
    clock.frame();
    if (seat.phase !== 'decision') continue;
    const update = await seat.tool({ tool:'wait_for_update', after_cursor:cursor, timeout_s:0 },polls);
    cursor = update.cursor;
    assert.equal(update.kind,'decision');
    const { round,digest } = await seat.tool({ tool:'read_state',match_id:'script' },polls);
    assert.deepEqual(digest,update.digest);
    const order = { match_id:'script',round,request_id:'r'+round,fields:round === 1 ? '1.w99' : '',intents:round === 2 ? ['mass'] : [],reason:'Build a larger force.' };
    const receipt = await seat.tool({ tool:'submit_order',...order },polls);
    assert.equal(receipt.applied_tick,E.G.tick);
    assert.deepEqual(await seat.tool({ tool:'submit_order',...order },polls),receipt);
  }
  post('end',{ result:'timeout',tick:E.G.tick,state_hash:E.stateHash(),digest:E.decisionDigest() });
  const end = await seat.tool({ tool:'wait_for_update',after_cursor:cursor,timeout_s:0 },polls);
  assert.deepEqual(end, { ok:true,cursor:4,kind:'end',match_id:'script',tick:150,result:'timeout' });
  trace.save(dir);
  const [match,...rounds] = readFileSync(join(dir,'script.jsonl'),'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(match.levels,[2,0]);
  assert.equal(match.opening_plan,'1.w20');
  assert.equal(match.terminal_tick,150);
  assert.deepEqual(rounds.map(d => d.observed_tick),[0,60,120]);
  assert.deepEqual(rounds.map(d => d.digest.since_last.from),['0:00','0:00','0:02']);
  assert.equal(match.terminal_digest.since_last.from,'0:04');
  assert.ok(rounds[0].adjusted.length);
  for (const d of rounds) {
    assert.equal(d.attempts.length,1); assert.equal(d.status,'accepted');
    assert.equal(d.trace_id,match.trace_id); assert.equal(d.parent_span_id,match.span_id);
    assert.match(d.span_id,/^[a-f0-9]{16}$/); assert.ok(d.latency_ms >= 0);
  }
  assert.match(readFileSync(join(dir,'script.md'),'utf8'),/Build a larger force/);
  assert.deepEqual(batchSummary([trace]),{ wins:0,losses:0,timeouts:1,failures:0,missed_decisions:0,mean_length_seconds:5 });
  assert.equal(E.startReplay(),true);
  while (E.G.tick < match.terminal_tick) E.step();
  assert.equal(E.stateHash(),match.state_hash);
  const replay = parseTrace(readFileSync(join(dir, 'script.jsonl'), 'utf8'));
  const advanceTo = startTrace(replay, assert.fail);
  advanceTo(match.terminal_tick + 1);
  assert.equal(E.G.tick, match.terminal_tick);
  assert.equal(E.stateHash(), match.state_hash);
});

test('the replay viewer loads a Gray Warrens trace with its recorded terrain and hash', () => {
  wasm.initSync({ module: readFileSync(new URL('../src/engine/pkg/endfall_sim_bg.wasm', import.meta.url)) });
  // The saved match header includes the setup ID and the resolved terrain. The hash is from ID 10 on main.
  const log = parseTrace(JSON.stringify({
    name: 'ebbfall.match', settings: { map: 10 }, map: { name: 'Gray Warrens', size: 128, kind: 4, side: 0 },
    map_seed: 2, game_seed: 42, factions: ['Expedition', 'Kingdom'], levels: [2, 2], opening_plan: '1',
    terminal_tick: 30, state_hash: 2999251952, result: 'timeout',
  }));
  const advance = startTrace(log, assert.fail);
  advance(log.match.terminal_tick);
  assert.deepEqual([E.G.seed, E.G.mapKind, E.MW], [2, 4, 128]);
  assert.equal(E.stateHash(), log.match.state_hash);
});

// (the fixture's end re-pinned on Dec 1 for the AI's hands: its seat's plan and deltas replayed under them, the Kingdom's
// Hard AI wins at 18:41, not 9:53; its header's digests are the recorded game's. Dec 2, Hard's buildings clear of its
// own crowds: the Kingdom's Hard AI wins at 8:37, its end 12 ticks after, as recorded, the two decisions after it dropped;
// in step 3b, Hard's Kingdom playing its drawn opening, it wins at 18:31, the recorded decisions all back; Dec 2, the honest
// income bonus (Hard's 1.18, every load times it, trips as long as anyone's): it wins at 8:31, its end 12 ticks after, the
// two decisions after it dropped; Dec 5, Hard's Vanguard and Archer company taking their natural at 9:00 on 96: it wins
// at 8:43, its end 12 ticks after, at 8:44. Dec 6, with the new supply rules and the 9:00 natural, the Kingdom wins
// at tick 22835. With the Cottage trimmed to 12, it wins at tick 15061. Dec 8, how the AI spends early (Hard's producers
// added when kept busy, not by the clock): it wins at tick 14853, its end 12 ticks after. Dec 9, phase 4, Hard plays fair
// (the player's income, crews at the knee, taking control, its Cavalry and siege held out of the draw): it wins at tick
// 16255, its end 12 ticks after. With field recovery and machine repairs, all 17 decisions still fit and the
// terminal hash is 459546557. Dec 10, the Hard Kingdom pass: its header names the openings it was recorded with
// (`openings`: the Motor pool for the bot's seat, the Vanguard for Hard's), forced on replay, so a change to the openings
// a seat may draw (`HELD`, the table) leaves it as recorded.)
test('the exported Dust Quarter defeat replays from disk with its own sight and terminal hash', () => {
  wasm.initSync({ module: readFileSync(new URL('../src/engine/pkg/endfall_sim_bg.wasm', import.meta.url)) });
  const log = parseTrace(readFileSync(new URL('./fixtures/sparring-hard.jsonl', import.meta.url), 'utf8'));
  assert.deepEqual([log.decisions.length, log.match.result, log.match.terminal_tick], [17, 'lost', 16267]);
  const go = startTrace(log, assert.fail);
  const enemy = E.G.bldgs.find(b => b.team === 1);
  assert.equal(E.visibleEnt(enemy), false);
  resetMemory();
  E.revealAll(true);
  noteBuildings();
  assert.ok(shownBldgs().includes(enemy));
  E.revealAll(false);
  assert.ok(!shownBldgs().some(b => b.id === enemy.id), 'full-map playback did not give the agent a memory of the enemy base');
  const victoryTick = log.match.terminal_tick - 12; // the trace records its final hash 12 ticks after victory
  for (let tick = 0; tick < victoryTick; tick += 240) go(tick);
  go(victoryTick - 1);
  assert.equal(E.G.over, false);
  go(victoryTick);
  assert.equal(E.G.over, true);
  go(log.match.terminal_tick);
  assert.equal(E.stateHash(), log.match.state_hash);
  assert.equal(E.G.over, true);
  assert.equal(E.G.winner, 1);
});
