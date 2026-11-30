import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS, mapName } from '../../../src/client/maps.js';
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
  const result = await play({faction:'kingdom',vs:'easy',cap:4,deadline:2000,ticks:48,out},source,42);
  const [header,...turns] = readFileSync(result.path,'utf8').trimEnd().split('\n').map(JSON.parse);
  return {result,header,turns};
}

function cli(t, script, args) {
  const dir = temp(t);
  const stdout = openSync(join(dir,'stdout'),'w'), stderr = openSync(join(dir,'stderr'),'w');
  try {
    const run = spawnSync(process.execPath,[path(script),...args],{stdio:['ignore',stdout,stderr]});
    assert.ifError(run.error);
    return {status:run.status, stdout:readFileSync(join(dir,'stdout'),'utf8'), stderr:readFileSync(join(dir,'stderr'),'utf8')};
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
}

function batch(t, ...args) {
  return cli(t,'../run.mjs',['--bot','node ' + path('fixture/bot.cjs') + ' state',
    '--ticks','48','--deadline','2000','--out',temp(t),...args]);
}

function checkReplay(t, file, hash) {
  const replay = cli(t,'../replay.mjs',[file]);
  assert.equal(replay.status,0,replay.stderr);
  assert.equal(JSON.parse(replay.stdout).hash,hash);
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
  assert.equal(header.map.name,'Dust Quarter');
  assert.equal(header.map.size,96);
  assert.equal(header.map_seed,1291);
  assert.deepEqual(turns.map(x => x.observed_tick),[0,16,32]);
  assert.deepEqual(header.commands,[]);
  assert.match(header.bot_versions[0].sourceHash,/^[0-9a-f]{64}$/);
});

test('--map selects a large map and terminal-tick commands replay in a fresh process', t => {
  const run = batch(t,'--map','Gray Warrens');
  assert.equal(run.status,0,run.stderr + run.stdout);
  const result = JSON.parse(run.stdout.split('\n')[0]);
  const header = JSON.parse(readFileSync(result.path,'utf8').split('\n')[0]);
  assert.equal(header.map.name,'Gray Warrens');
  assert.equal(header.map.size,128);
  assert.equal(header.map.kind,4);
  assert.equal(header.map_seed,2);
  assert.equal(header.result,'lost');
  assert.deepEqual(header.commands.map(c => c.tick),[16,16,32]);
  checkReplay(t,result.path,header.state_hash);
});

test('the CLI refuses small maps before starting any games', t => {
  // (every 64x64 map is gone, Nov 29: the old names are refused, before any game starts)
  for (const name of ['Open Plains', 'Random 64']) {
    const run = batch(t,'--maps','Dust Quarter,' + name);
    assert.equal(run.status,1);
    assert.match(run.stderr,/64x64 maps are gone/);
    assert.equal(run.stdout,'');
  }
  const run = batch(t,'--map','Ashen Basin');
  assert.equal(run.status,1);
  assert.match(run.stderr,/Unknown bot map/);
  assert.ok(MAPS.every(m => m.size >= 96), 'no small map is left to choose');
});

test('eight parallel batch games rotate by input index and close their pipes cleanly', t => {
  const seeds = [17,3,29,42,7,51,6,42];
  const run = batch(t,'--maps','Iron Compass, Random, Dust Quarter, Random 128',
    '--seeds',seeds.join(','),'--parallel','4');
  assert.equal(run.status,0,run.stderr + run.stdout);
  assert.equal(run.stderr,'');
  const results = run.stdout.trim().split('\n').map(JSON.parse);
  const summary = results.pop();
  assert.equal(summary.games,8);
  assert.equal(summary.losses,8); // the fixture concedes at tick 32
  assert.equal(summary.faults,0);
  assert.equal(summary.missedTurns,0);
  const headers = results.map(result => JSON.parse(readFileSync(result.path,'utf8').split('\n')[0]));
  assert.deepEqual(headers.map(m => m.game_seed).sort((a,b) => a-b),seeds.slice().sort((a,b) => a-b));
  const rotation = [
    {name:'Iron Compass',size:128,seed:5}, {name:'Random',size:96},
    {name:'Dust Quarter',size:96,seed:1291}, {name:'Random',size:128}
  ];
  for (const [i,m] of headers.entries()) {
    const expected = rotation[seeds.indexOf(m.game_seed) % rotation.length];
    const random = expected.name === 'Random';
    assert.equal(m.settings.map,expected.name);
    assert.equal(m.map.size,expected.size);
    assert.equal(m.map.name,random ? mapName(m.game_seed) : expected.name);
    assert.equal(m.map_seed,expected.seed ?? m.game_seed);
    assert.equal(m.map.kind,random ? m.game_seed % 6 : 0);
    assert.deepEqual(m.ai,[0,1]);
    assert.equal(m.factions.length,2);
    assert.deepEqual(m.commands.map(c => c.tick),[16,16,32]);
    checkReplay(t,results[i].path,m.state_hash);
  }
  const large = headers.filter(m => m.map.name === 'Iron Compass');
  assert.notEqual(large[0].map.side,large[1].map.side);
  const repeated = headers.filter(m => m.game_seed === 42);
  assert.deepEqual(repeated[0].map,repeated[1].map);
  assert.equal(repeated[0].state_hash,repeated[1].state_hash);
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
