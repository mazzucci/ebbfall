// A scripted seat through the real WASM, watch scheduler, strict embed messages, receipt cache and coach log.
// The same flow through Chromium and loopback is available with spar.mjs --stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as wasm from '../src/engine/pkg/endfall_sim.js';
import * as E from '../src/engine/core.js';
import { runFast, watchDecisions } from '../src/client/spar-watch.js';
import { noteBuildings, resetMemory, shownBldgs } from '../src/client/memory.js';
import { parseTrace } from '../src/client/replay/log.js';
import { startTrace } from '../src/client/replay/playback.js';
import { readMessage } from '../src/client/embed.js';
import { SparSeat } from '../claude/challenge/spar/orders.mjs';
import { MatchTrace, batchSummary } from '../claude/challenge/spar/trace.mjs';

wasm.initSync({ module:readFileSync(new URL('../src/engine/pkg/endfall_sim_bg.wasm',import.meta.url)) });

test('scripted seat completes a capped match, writes coach evidence and replays to the recorded hash', async t => {
  const dir = mkdtempSync(join(tmpdir(),'spar-trace-'));
  t.after(() => rmSync(dir,{ recursive:true }));
  const config = { match_id:'script', as:'expedition', vs:'easy', decide:'every', decision:2, deadline:10, cap:5, seed:12 };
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
    assert.deepEqual(receipt.trigger,update.trigger);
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

test('the exported Dust Quarter defeat replays from disk with its own sight and terminal hash', () => {
  wasm.initSync({ module: readFileSync(new URL('../src/engine/pkg/endfall_sim_bg.wasm', import.meta.url)) });
  const log = parseTrace(readFileSync(new URL('./fixtures/sparring-hard.jsonl', import.meta.url), 'utf8'));
  const go = startTrace(log, assert.fail);
  const enemy = E.G.bldgs.find(b => b.team === 1);
  assert.equal(E.visibleEnt(enemy), false);
  resetMemory();
  E.revealAll(true);
  noteBuildings();
  assert.ok(shownBldgs().includes(enemy));
  E.revealAll(false);
  assert.ok(!shownBldgs().some(b => b.id === enemy.id), 'full-map playback did not give the agent a memory of the enemy base');
  for (let tick = 0; tick < log.match.terminal_tick; tick += 240) go(tick);
  go(log.match.terminal_tick);
  assert.equal(E.stateHash(), log.match.state_hash);
  assert.equal(E.G.over, true);
  assert.equal(E.G.winner, 1);
});

test('the yielding fast driver and frame driver produce the same scripted decisions, result and state hash', async t => {
  const config = { decision:30, decide:'every', checkin:60, deadline:30, cap:120 };
  async function game(fast) {
    E.resetGameSeats(1291,2,0,0,['vael','humans'],[],[true,true],0,96,[2,2]);
    E.setGameSeed(42);
    E.setPlan(0,'1');
    E.watch();
    E.recordCheckIns(0);
    let clock, resumed;
    const decisions = [], intervals = [];
    function boundary() {
      if (resumed !== undefined) intervals.push((performance.now() - resumed) / 1000);
    }
    clock = watchDecisions({ ...config, render:!fast }, 0, (type, m) => {
      if (type === 'receipt') {
        assert.deepEqual(m.trigger, decisions.at(-1).trigger);
        resumed = performance.now();
        return;
      }
      boundary();
      decisions.push({ tick:m.tick, digest:m.digest, trigger:m.trigger });
      queueMicrotask(() => clock.order({ round:m.round, request_id:'stub-'+m.round, code:m.round === 1 ? '1.w99' : '' }));
    });
    const finished = () => E.G.over || E.G.tick >= config.cap * 30;
    if (fast) await runFast(clock);
    else while (!finished()) { clock.frame(); E.G.events.length = 0; await Promise.resolve(); }
    boundary();
    if (fast) t.diagnostic('Fast WASM wall seconds per 30 game-seconds: ' + intervals.map(s => s.toFixed(3)).join(', '));
    return { tick:E.G.tick, over:E.G.over, winner:E.G.winner, decisions, digest:E.decisionDigest(), hash:E.stateHash() };
  }
  const frames = await game(false);
  assert.deepEqual(frames.decisions.map(d => d.tick), [0,900,1800,2700]);
  assert.equal(frames.tick,3600);
  assert.deepEqual(await game(true),frames);
});

test('a real sighting interrupts a WASM chunk exactly on its tick and survives the cooldown', () => {
  for (const spawnAt of [0, 120]) {
    E.resetGameSeats(1291,2,0,0,['vael','humans'],[],[true,true],0,96,[2,0]);
    E.setPlan(0,'1'); E.watch(); E.recordCheckIns(0);
    const seen = [];
    const clock = watchDecisions({ decide:'events', decision:2, checkin:12, deadline:60, cap:20 }, 0,
      (type, event) => { if (type === 'decision') seen.push(event); });
    clock.order({ round:1, request_id:'open', code:'' });
    if (spawnAt) clock.frame();
    assert.equal(E.G.tick,spawnAt);
    const base = E.G.bldgs.find(b => b.team === 0);
    assert.ok(E.debugSpawn(1,'trooper',base.x + 100,base.y));
    clock.frame();
    const event = seen[1];
    assert.equal(event.tick, Math.max(60,spawnAt+1));
    assert.ok(event.trigger.includes('first enemy army seen'));
    assert.ok(event.trigger.every(reason => event.digest.why.includes(reason)));
    assert.equal(event.digest.since_last.from,'0:00');
    clock.frame();
    assert.equal(E.G.tick,event.tick);
  }
});
