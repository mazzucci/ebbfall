import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Orders } from '../orders.mjs';
import { play } from '../match.mjs';
import { prepare } from '../source.mjs';

const path = name => fileURLToPath(new URL(name, import.meta.url));
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ebbfall-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function match(t, mode) {
  const out = temp(t);
  const source = prepare('node ' + path('fixture/bot.cjs') + ' ' + mode, temp(t), out);
  const result = await play({faction:'kingdom',vs:'easy',cap:4,deadline:mode === 'timeout' ? 500 : 2000,ticks:48,out},source,42);
  const [header,...turns] = readFileSync(result.path,'utf8').trimEnd().split('\n').map(JSON.parse);
  return {result,header,turns};
}

test('rolling cap charges refusals and a group costs one', () => {
  const cap = new Orders(4,{});
  const game = {botSubmit: w => JSON.stringify(w[0] === 17 ? {ok:true} : {ok:false, reason:'Unknown own entity'})};
  const group = {op:'groupAttackMove',units:[3,4,6],x:10,y:20};
  assert.ok(cap.submit(game,16,group).ok);
  assert.equal(cap.submit(game,16,{op:'hold',unit:1000}).reason,'Unknown own entity');
  assert.equal(cap.submit(game,16,{op:'garbage'}).reason,'Malformed order');
  assert.ok(cap.submit(game,32,group).ok);
  assert.ok(cap.submit(game,45,group).dropped);
  assert.ok(cap.submit(game,46,group).ok);
});

test('the match trace records charged refusals and each excess attempt', async t => {
  const {header,turns} = await match(t,'cap');
  const receipts = turns[1].attempts;
  assert.equal(header.drops,2);
  assert.equal(receipts.length,6);
  assert.deepEqual(receipts.map(r => r.reason),[
    'Unknown own entity','Unknown own entity','Unknown own entity','Unknown own entity','Action cap','Action cap'
  ]);
  assert.deepEqual(header.commands,[]);
});

test('pass runs to cap and logs a versioned source snapshot', async t => {
  const {header,turns} = await match(t,'pass');
  assert.equal(header.result,'capped');
  assert.deepEqual(turns.map(x => x.observed_tick),[0,16,32]);
  assert.deepEqual(header.commands,[]);
  assert.match(header.bot_versions[0].sourceHash,/^[0-9a-f]{64}$/);
});

test('state and receipts round trip and terminal-tick commands replay in a fresh process', async t => {
  const {header,result} = await match(t,'state');
  assert.equal(header.result,'lost');
  assert.deepEqual(header.commands.map(c => c.tick),[16,16,32]);
  const output = join(temp(t),'replayed.json');
  const fd = openSync(output, 'w');
  try { execFileSync(process.execPath,[path('../replay.mjs'),result.path],{stdio:['ignore',fd,'inherit']}); }
  finally { closeSync(fd); }
  assert.equal(JSON.parse(readFileSync(output)).hash,header.state_hash);
});

for (const mode of ['invalid','oversize','crash']) {
  test(mode + ' ends the match as a logged fault', async t => {
    const {header,turns} = await match(t,mode);
    assert.equal(header.result,'fault');
    assert.ok(header.failure);
    assert.equal(turns.at(-1).status,'fault');
    assert.deepEqual(header.commands,[]);
  });
}
test('a missed reply spends no actions and the replacement resumes from host state', async t => {
  const {header,turns} = await match(t,'timeout');
  assert.equal(header.result,'capped');
  assert.equal(header.missed_turns,1);
  assert.deepEqual(header.bot_versions.map(v => v.started_tick),[0,32]);
  assert.deepEqual(turns.map(d => d.status),['answered','missed','answered','answered']);
  assert.equal(turns.at(-1).notes,'restored 2');
  assert.deepEqual(header.commands,[]);
});

test('sandbox blocks sockets and host files and provides writable private temp', async t => {
  const {header} = await match(t,'isolation');
  assert.equal(header.result,'capped',header.failure);
  assert.equal(header.missed_turns,0);
});
