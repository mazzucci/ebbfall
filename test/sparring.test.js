import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromSearch } from '../src/client/plan.js';
import { readMessage } from '../src/client/embed.js';
import { decisionClock } from '../src/client/sparring.js';
import { options } from '../claude/challenge/spar/options.mjs';
import { orderError, SparSeat } from '../claude/challenge/spar/orders.mjs';
import { longPoll } from '../claude/challenge/lib/long-poll.mjs';

test('sparring parameters are isolated from Simple and challenge links', () => {
  assert.equal(fromSearch('?side=kingdom&level=1&vs=hard'), null);
  const p = fromSearch('?spar=1&sparAs=kingdom&sparVs=easy&seed=0');
  assert.deepEqual(p, { watch:true, code:'1', seed:0, spar: { faction:'kingdom', opponent:'easy', decide:'events', checkin:60, render:true, decision:15, cap:1800, deadline:120 } });
  assert.equal(fromSearch('?spar=1&sparEvery=3.5'), null);
  assert.equal(options(['--map','Gold Crown']).map,5);
  assert.deepEqual([options([]).parallel, options(['--headed']).watch, options(['--watch']).parallel], [4,true,2]);
  assert.equal(options(['--watch','--parallel','3']).parallel,3);
  for (const args of [['--parallel','0'], ['--decide','sometimes'], ['--checkin','0']]) assert.throws(() => options(args));
  const message = { type:'ebbfall:order', v:1, request_id:'a', round:2, code:'1.xpull.xmass' };
  assert.equal(readMessage(message).code, message.code);
  for (const extra of [{ surprise:1 },{ round:-1 },{ request_id:[] },{ code:'💥' }]) assert.equal(readMessage({ ...message,...extra }),null);
});

test('the decision clock freezes exactly, expires late orders, and stops at the cap or victory', () => {
  for (const end of [Infinity, 1087]) {
    let tick = 0, time = 100, applied = 0;
    const observed = [], receipts = [];
    const clock = decisionClock({ decide:'every', decision:30, deadline:10, cap:46 }, {
      tick:() => tick, now:() => time, over:() => tick === end,
      advanceTo:t => { tick = Math.min(end,t); }, observe:r => observed.push([r,tick]),
      apply:() => { applied++; return { ok:true }; }, receipt:r => receipts.push(r),
    });
    clock.frame();
    for (let i=0;i<20;i++) clock.frame();
    assert.equal(tick,0);
    clock.order({ round:1, request_id:'one', code:'' });
    for (let i=0;i<20;i++) clock.frame();
    assert.deepEqual(observed,[[1,0],[2,900]]);
    time += 10000;
    clock.order({ round:2, request_id:'late', code:'1.xattack' });
    assert.equal(receipts[1].missed,true);
    assert.equal(receipts[2].ok,false);
    for (let i=0;i<20;i++) clock.frame();
    assert.equal(tick,Math.min(end,1380));
    assert.equal(applied,1);
    assert.equal(observed.length,2);
  }
});

test('round ownership, validation and idempotency include in-flight and refused receipts', async () => {
  const sent = [], seat = new SparSeat('a', m => sent.push(m.send), () => {});
  const order = { match_id:'a', round:1, request_id:'req', fields:'1.w99', intents:[], reason:'  Grow  ' };
  assert.equal(orderError(order),undefined);
  for (const bad of [{ reason:' ' }, { reason:'a'.repeat(141) },{ reason:'line\nbreak' },{ intents:['hold'] },
    { fields:null }, { intents:null }, { fields:'1.xmass' }, { request_id:'../' }]) assert.ok(orderError({ ...order,...bad }));
  const open = round => seat.game({ type:'ebbfall:decision', round, tick:(round-1)*900, digest:{ plan:seat.plan } });
  open(1);
  assert.equal(seat.submit({ ...order,match_id:'b' }).ok,false);
  const first = seat.submit(order), retry = seat.submit(order);
  assert.equal(seat.submit({ ...order,request_id:'other' }).ok,false);
  assert.equal(seat.submit({ ...order,reason:'changed' }).ok,false);
  seat.game({ type:'ebbfall:receipt', round:1, request_id:'req', tick:0, ok:true, plan:'1.w20', adjusted:['clamped'] });
  assert.deepEqual(await first,await retry);
  open(2);
  assert.deepEqual(await seat.submit(order),await first);
  assert.equal((await first).applied_tick,0);
  assert.equal(sent.length,1);
  const second = { ...order,round:2,request_id:'two',fields:'1.nrover' };
  const refused = seat.submit(second);
  seat.game({ type:'ebbfall:receipt', round:2, request_id:'two', tick:900, ok:false, error:'start only', plan:'1.w20', adjusted:[] });
  assert.deepEqual(await refused,await seat.submit(second));
  assert.equal((await refused).applied_tick,null);
  seat.submit({ ...second,request_id:'three', fields:'', intents:['pull','mass'] });
  assert.equal(sent.at(-1).code,'1.xpull.xmass');
});

test('a long poll waits through unrelated events and times out with no update',async () => {
  const polls = new Set();
  let update;
  const wait = longPoll(polls,() => update,500);
  for (const wake of polls) wake();
  assert.equal(polls.size,1);
  update = 'end';
  for (const wake of polls) wake();
  assert.equal(await wait,'end');
  assert.equal(await longPoll(polls,() => null,1),null);
  assert.equal(polls.size,0);
});

test('expiry closes an in-flight request, preserves its original receipt, and keeps reads seat-only', async () => {
  const polls = new Set(), seat = new SparSeat('test', () => 1, () => {});
  const post = m => { seat.game(m); for (const wake of polls) wake(); };
  const wait = seat.tool({ tool:'wait_for_update', after_cursor:0, timeout_s:1 },polls);
  post({ type:'ebbfall:decision',tick:0,round:1,digest:{ plan:'1', you:{} } });
  assert.equal((await wait).round,1);
  const order = { tool:'submit_order',match_id:'test',round:1,request_id:'late',fields:'1.w14',intents:[],reason:'More workers.' };
  const pending = seat.tool(order,polls);
  post({ type:'ebbfall:receipt',round:1,tick:0,missed:true,plan:'1' });
  assert.equal((await pending).status,'refused');
  assert.deepEqual(await seat.tool(order,polls),await pending);
  assert.equal((await seat.tool({ tool:'read_state',match_id:'test' },polls)).plan,'1');
  for (const tool of ['set_plan','save_notes','say']) assert.equal((await seat.tool({ tool },polls)).ok,false);
  post({ type:'ebbfall:end',tick:30,result:'timeout',digest:{ plan:'1' },summary:{ hidden:'hidden' } });
  const end = await seat.tool({ tool:'wait_for_update',after_cursor:1,timeout_s:0 },polls);
  assert.equal(end.kind,'end'); assert.equal(end.summary,undefined);
  assert.equal((await seat.tool({ tool:'read_state',match_id:'another' },polls)).ok,false);
});

test('a missed decision spans the whole wait and remains separate from a match timeout', async () => {
  const { MatchTrace, batchSummary } = await import('../claude/challenge/spar/trace.mjs');
  const t = new MatchTrace({ match_id:'timing',seed:22 });
  t.event('game',{ type:'ebbfall:decision',round:1,tick:0,digest:{ plan:'1' } },10000);
  t.event('spar_order',{ round:1,request_id:'bad',fields:'1.nguard',intents:[],reason:'',error:'Give a short reason' },11000);
  t.event('game',{ type:'ebbfall:receipt',round:1,missed:true,tick:0,plan:'1',adjusted:[] },13000);
  t.event('game',{ type:'ebbfall:end',result:'won',tick:29,state_hash:123 },13001);
  const [d] = t.decisions;
  assert.deepEqual([d.status,d.applied_tick,d.order,d.latency_ms],['missed',null,null,3000]);
  assert.equal(d.attempts[0].accepted,false);
  const batch = batchSummary([t]);
  assert.deepEqual([batch.wins,batch.timeouts,batch.missed_decisions],[1,0,1]);
});

test('token accounting excludes cache reads and passes when the remaining budget is exhausted or unknown', async () => {
  const { newTokens, budgetPass } = await import('../claude/challenge/spar/agent.mjs');
  const usage = { input_tokens:5, output_tokens:10, cache_creation_input_tokens:2, cache_read_input_tokens:100 };
  assert.equal(newTokens(usage),17);
  assert.equal(budgetPass(usage,17,18),null);
  assert.match(budgetPass(usage,17,17),/ceiling/);
  assert.match(budgetPass(null,0,17),/No token count/);
});

test('events accumulated during cooldown wake at the first eligible tick, before a check-in or cap', () => {
  for (const checkin of [1, 8]) {
    let tick = 0, pending = false;
    const seen = [];
    const clock = decisionClock({ decide:'events', decision:3, checkin, deadline:60, cap:22 }, {
      tick: () => tick, over: () => false,
      advanceTo(target, earliest) {
        while (tick < target) {
          tick++;
          if ([19, 58, 204].includes(tick)) pending = true;
          if (pending && tick >= earliest) return true;
        }
        return false;
      },
      observe(round, expires, cause) { seen.push([tick, cause]); pending = false; },
      receipt() {}, apply: () => ({ ok:true }),
    });
    while (tick < 660) {
      clock.frame();
      if (clock.waiting) clock.order({ round:seen.length, code:'' });
    }
    const expected = checkin === 8 ? [[0,'opening'],[90,'events'],[204,'events'],[444,'check-in']]
      : [[0,'opening'],[90,'events'],[180,'check-in'],[270,'events'],[360,'check-in'],[450,'check-in'],[540,'check-in'],[630,'check-in']];
    assert.deepEqual(seen,expected);
  }
});
