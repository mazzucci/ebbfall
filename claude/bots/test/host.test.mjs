import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS, mapName } from '../../../src/client/maps.js';
import { attentionMap, Budget, profiles } from '../profile.mjs';
import { standings } from '../league-report.mjs';
import { play } from '../match.mjs';
import { prepare } from '../source.mjs';
import { createGame, loadEngine } from '../game.mjs';
import { BotPipe, StderrTail } from '../pipe.mjs';
import { limits } from '../limits.mjs';

const path = name => fileURLToPath(new URL(name, import.meta.url));
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ebbfall-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function match(t, mode, options = {}) {
  const out = temp(t);
  const source = prepare('node ' + path('fixture/bot.cjs') + ' ' + mode, temp(t), out);
  const result = await play({faction:'kingdom',vs:'easy',deadline:2000,ticks:48,out,...options},source,42);
  const [header,...turns] = readFileSync(result.path,'utf8').trimEnd().split('\n').map(JSON.parse);
  return {result,header,turns};
}

function cli(t, script, args, env = {}) {
  const dir = temp(t);
  const stdout = openSync(join(dir,'stdout'),'w'), stderr = openSync(join(dir,'stderr'),'w');
  try {
    const run = spawnSync(process.execPath,[path(script),...args],{
      stdio:['ignore',stdout,stderr], env:{...process.env,EBBFALL_SPARRING:dir,...env}
    });
    assert.ifError(run.error);
    return {status:run.status, stdout:readFileSync(join(dir,'stdout'),'utf8'), stderr:readFileSync(join(dir,'stderr'),'utf8')};
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
}

function batch(t, ...args) {
  const out = temp(t);
  return cli(t,'../run.mjs',['--bot','node ' + path('fixture/bot.cjs') + ' state',
    '--ticks','64','--deadline','2000','--out',out,...args],{EBBFALL_SPARRING:out});
}

test('archives follow the real output and sources directories and preserve the replay hash', t => {
  const dir = temp(t), privateRoot = join(dir,'sparring'), outside = join(dir,'sparring-lab');
  const env = {EBBFALL_SPARRING:privateRoot,TMPDIR:temp(t)};
  const entry = path('fixture/bot.cjs');
  const args = ['--bot','node '+entry+' pass','--opponent','node '+entry+' concede','--ticks','32','--deadline','2000'];
  const privateOut = join(privateRoot,'runs');
  mkdirSync(privateOut,{recursive:true});
  mkdirSync(outside);
  const alias = join(privateRoot,'lab');
  symlinkSync(outside,alias);
  const redirected = join(privateRoot,'redirected');
  mkdirSync(redirected);
  symlinkSync(outside,join(redirected,'sources'));
  let sourceHash;
  for (const out of [privateOut,outside,alias,redirected]) {
    const archived = out === privateOut;
    const run = cli(t,'../run.mjs',archived ? args : [...args,'--out',out],env);
    assert.equal(run.status,0,run.stderr+run.stdout);
    assert.equal(run.stderr,archived ? '' : 'Source archive was skipped for output folder '+JSON.stringify(out)+'\n');
    const result = JSON.parse(run.stdout.split('\n')[0]);
    const header = JSON.parse(readFileSync(result.path,'utf8').split('\n')[0]);
    for (const version of header.bot_versions) {
      sourceHash ??= version.sourceHash;
      assert.equal(version.sourceHash,sourceHash);
      assert.equal(version.sourceArchived,archived);
    }
    const replay = cli(t,'../replay.mjs',[result.path]);
    assert.equal(replay.status,0,replay.stderr);
    assert.equal(JSON.parse(replay.stdout).hash,header.state_hash);
    assert.equal(replay.stderr.includes('Source archive was skipped'),!archived);
    assert.deepEqual(readdirSync(env.TMPDIR),[]);
  }
  const archive = readFileSync(join(privateOut,'sources',sourceHash+'.json'));
  assert.equal(createHash('sha256').update(archive).digest('hex'),sourceHash);
  assert.equal(JSON.parse(archive).find(f => f.path === 'bot.cjs').base64,readFileSync(entry,'base64'));
  assert.equal(existsSync(join(outside,'sources')),false);
  assert.equal(existsSync(join(outside,sourceHash+'.json')),false);
});

test('a preparation error removes the partially prepared batch', t => {
  const tmp = temp(t), out = temp(t);
  const run = cli(t,'../run.mjs',['--bot','node '+path('fixture/bot.cjs'),'--opponent','node '+join(out,'missing.cjs'),
    '--out',out],{TMPDIR:tmp,EBBFALL_SPARRING:out});
  assert.equal(run.status,1);
  assert.match(run.stderr,/ENOENT.*missing\.cjs/);
  assert.deepEqual(readdirSync(tmp),[]);
});

for (const [signal,code] of [['SIGINT',130],['SIGTERM',143]]) {
  test(signal+' removes only the active batch snapshot', {timeout:10000}, async t => {
    const tmp = temp(t), neighbor = 'ebbfall-source-neighbor';
    mkdirSync(join(tmp,neighbor));
    const watcher = watch(tmp);
    t.after(() => watcher.close());
    const created = once(watcher,'change');
    const child = spawn(process.execPath,[path('../run.mjs'),'--bot','node '+path('fixture/bot.cjs'),
      '--games','100','--parallel','1','--out',temp(t)],{
      env:{...process.env,TMPDIR:tmp,EBBFALL_SPARRING:temp(t)},stdio:'ignore'
    });
    t.after(() => child.kill('SIGKILL'));
    const closed = once(child,'close');
    const [,name] = await created;
    assert.match(name,/^ebbfall-source-/);
    assert.equal(readdirSync(tmp).filter(n => n.startsWith('ebbfall-source-')).length,2);
    child.kill(signal);
    assert.deepEqual(await closed,[code,null]);
    assert.deepEqual(readdirSync(tmp).filter(n => n.startsWith('ebbfall-source-')),[neighbor]);
  });
}

function checkReplay(t, file, hash) {
  const replay = cli(t,'../replay.mjs',[file]);
  assert.equal(replay.status,0,replay.stderr);
  assert.equal(JSON.parse(replay.stdout).hash,hash);
}

test('each profile expires charges exactly at the rolling window boundary', () => {
  for (const profile of Object.values(profiles)) {
    const budget = new Budget(profile);
    for (let n = 0; n < profile.burst; n++) assert.equal(budget.charge(0),undefined);
    assert.equal(budget.charge(29).reason,'Burst limit');
    assert.equal(budget.charge(30),undefined);
    for (let area = 0; area < profile.areas; area++) assert.equal(budget.attend(0,area),undefined);
    assert.equal(budget.attend(89,'far').reason,'Attention limit');
    assert.equal(budget.attend(90,'far'),undefined);
  }
  const budget = new Budget(profiles.easy);
  for (let n = 0; n < 40; n++) assert.equal(budget.charge(n*30),undefined);
  assert.equal(budget.charge(1799).reason,'Action cap');
  assert.equal(budget.charge(1800),undefined);
});

test('the match trace records charged refusals and each excess attempt', async t => {
  const {header,turns} = await match(t,'cap');
  const receipts = turns[1].attempts;
  assert.equal(header.drops,3);
  assert.equal(receipts.length,6);
  assert.deepEqual(receipts.map(r => r.reason),[
    'Unknown own entity','Unknown own entity','Unknown own entity','Burst limit','Burst limit','Burst limit'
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
  const run = batch(t,'--map','id:10');
  assert.equal(run.status,0,run.stderr + run.stdout);
  const result = JSON.parse(run.stdout.split('\n')[0]);
  const header = JSON.parse(readFileSync(result.path,'utf8').split('\n')[0]);
  assert.equal(header.map.name,'Gray Warrens');
  assert.equal(header.map.size,128);
  assert.equal(header.map.kind,4);
  assert.equal(header.map_seed,2);
  assert.equal(header.result,'lost');
  assert.deepEqual(header.commands.map(c => c.tick),[31,31,63]);
  checkReplay(t,result.path,header.state_hash);
});

// Every key and value under a parsed JSON value, depth first.
function* walk(value) {
  if (value && typeof value === 'object') for (const [k,v] of Object.entries(value)) { yield [k,v]; yield* walk(v); }
}

test('a match against the computer writes its drawn opening into the log header after play, and replays forcing it', async t => {
  // (every message a bot is sent, and when the host reads the openings)
  const sent = [], reads = [];
  const {request} = BotPipe.prototype, {aiOpenings} = loadEngine().Game.prototype;
  BotPipe.prototype.request = function(message, wait) { sent.push(message); return request.call(this,message,wait); };
  loadEngine().Game.prototype.aiOpenings = function() { reads.push(sent.length); return aiOpenings.call(this); };
  t.after(() => { BotPipe.prototype.request = request; loadEngine().Game.prototype.aiOpenings = aiOpenings; });
  const {result,header} = await match(t,'state',{vs:'hard',ticks:64});
  assert.equal(header.result,'lost');
  const [bot,computer] = header.openings;
  assert.equal(bot,null);
  assert.equal(typeof computer,'string');
  assert.ok(computer.length);
  // Read once, after the last message to a bot; no message names an opening, no observation or receipt carries it.
  assert.deepEqual(reads,[sent.length]);
  assert.deepEqual(sent.map(m => m.type),['init','turn','turn','turn']);
  assert.ok(sent.some(m => m.receipts?.length));
  for (const m of sent) {
    for (const [key,value] of walk(m)) {
      assert.doesNotMatch(key,/opening/i);
      if (m.type === 'turn') assert.notEqual(value,computer);
    }
  }
  checkReplay(t,result.path,header.state_hash);
  // An older log, without the field, replays as before; a name no seat can play stops the replay.
  const [line,...rest] = readFileSync(result.path,'utf8').split('\n');
  const dir = temp(t), old = join(dir,'old.jsonl'), wrong = join(dir,'wrong.jsonl');
  const {openings,...older} = JSON.parse(line);
  writeFileSync(old,[JSON.stringify(older),...rest].join('\n'));
  checkReplay(t,old,header.state_hash);
  writeFileSync(wrong,[JSON.stringify({...older,openings:[null,'No such opening']}),...rest].join('\n'));
  const refused = cli(t,'../replay.mjs',[wrong]);
  assert.notEqual(refused.status,0);
  assert.match(refused.stderr,/Recorded opening: No opening "No such opening" for that seat/);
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
  assert.equal(summary.losses,8); // the fixture concedes at tick 63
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
    assert.deepEqual(m.commands.map(c => c.tick),[31,31,63]);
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
    const {result,header,turns} = await match(t,mode);
    assert.equal(header.result,'fault');
    assert.ok(header.failure);
    // (the summary line says why and whose too)
    assert.equal(result.failure,header.failure);
    assert.equal(result.faultSeat,0);
    assert.equal(turns.at(-1).status,'fault');
    assert.deepEqual(header.commands,[]);
  });
}
test('a missed reply spends no actions and the replacement resumes from host state', async t => {
  const {header,turns} = await match(t,'timeout');
  assert.equal(header.result,'capped');
  assert.equal(header.missed_turns,1);
  assert.deepEqual(header.seats[0].missedAt,[{tick:16,type:'turn',deadlineMs:2000}]);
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

test('easy bot hits its rolling minute cap and resumes after its first charge expires', async t => {
  const {header,turns} = await match(t,'pace',{profile:'easy',ticks:1904});
  assert.equal(header.result,'capped',header.failure);
  const attempts = turns.flatMap(d => d.attempts);
  const first = attempts.find(a => a.ok);
  assert.equal(first.tick,16);
  assert.equal(first.applyTick,91);
  assert.equal(header.commands[0].tick,91);
  assert.equal(attempts.find(a => a.tick === 32).reason,'Burst limit');
  assert.equal(attempts.find(a => a.tick === 1296).reason,'Action cap');
  assert.ok(attempts.find(a => a.tick === 1824).ok);
  assert.equal(header.seats[0].effectiveApm,header.commands.length*1800/header.terminal_tick);
});

test('orders focus on their target, actor, or no screen, with 24×16 tile boundaries', () => {
  const tileSize = 32;
  const entity = (id,tx,ty) => ({id,x:tx*tileSize,y:ty*tileSize});
  const focus = attentionMap({tileSize,mines:[{id:5,tx:48,ty:32}]},{
    units:[entity(1,23,15),entity(2,24,16)],buildings:[entity(3,48,0)],
    visibleUnits:[entity(4,0,32)],visibleBuildings:[]
  });
  const fields = {unit:1,units:[1,2],builder:1,bldg:3,target:4,node:5,x:24*tileSize,y:15*tileSize,tx:23,ty:16};
  for (const [area,ops] of [
    ['1,0',['move','attackMove','formation','groupAttackMove','rally']],
    ['0,2',['attack']], ['2,2',['gather']], ['2,0',['build','repair']], ['0,1',['place']],
    ['0,0',['stop','hold','cast']],
    [undefined,['queue','cancelQueue','research','cancelResearch','cancelConstruction','setRetreat','concede']]
  ]) {
    for (const op of ops) assert.equal(focus({op,...fields}),area,op);
  }
  assert.equal(focus({op:'cast',units:[2,1]}),'1,1');
});

test('easy can move across the map and queue at home before a second focus is dropped', async t => {
  const {header,turns} = await match(t,'far-move',{profile:'easy',ticks:128});
  assert.equal(header.result,'capped',header.failure);
  const [move,queue,returnHome] = turns.flatMap(d => d.attempts);
  assert.ok(Math.abs(move.order.x-returnHome.order.x) > header.map.size*32/2);
  assert.deepEqual([move,queue,returnHome].map(a => [a.tick,a.order.op,a.ok]),[
    [16,'move',true],[48,'queue',true],[80,'move',false]
  ]);
  assert.equal(returnHome.reason,'Attention limit');
  assert.deepEqual(header.commands.map(c => c.tick),[91,123]);
  assert.deepEqual(header.seats[0].dropReasons,{cap:0,burst:0,attention:1});
});

test('a group occupies one burst slot and its destination consumes attention', async t => {
  const {header,turns} = await match(t,'attention',{profile:'medium',ticks:96});
  assert.equal(header.result,'capped',header.failure);
  const attempts = turns.flatMap(d => d.attempts);
  assert.ok(attempts[0].order.units.length > 1);
  assert.ok(attempts[0].ok);
  assert.equal(attempts[0].applyTick,61);
  assert.equal(attempts[1].reason,'Burst limit');
  assert.equal(attempts[2].reason,'Attention limit');
  assert.equal(header.seats[0].dropReasons.attention,2);
});

test('duel seats keep separate views, budgets, state, receipts, jails and versions', t => {
  const entry = path('fixture/bot.cjs');
  const dir = temp(t), challenger = join(dir,'challenger.cjs');
  writeFileSync(join(dir,'role'),'challenger');
  writeFileSync(challenger,"if (require('node:fs').readFileSync('role','utf8') !== 'challenger') throw Error('Wrong bot folder');\n"
    + readFileSync(entry,'utf8'));
  for (const mirror of [false,true]) {
    const run = cli(t,'../run.mjs',['--bot','node '+entry+' duel','--opponent','node '+challenger+' duel','--as','expedition',
      '--opponent-profile','hard','--ticks','100','--deadline','2000','--out',temp(t),...(mirror ? ['--mirror'] : [])]);
    assert.equal(run.status,0,run.stdout+run.stderr);
    const [m,summary] = run.stdout.trim().split('\n').map(JSON.parse);
    const header = JSON.parse(readFileSync(m.path,'utf8').split('\n')[0]);
    assert.equal(m.result,'won',header.failure);
    assert.deepEqual(header.factions,['Expedition',mirror ? 'Expedition' : 'Kingdom']);
    assert.deepEqual(header.ai,[0,0]);
    assert.deepEqual(header.openings,[null,null]); // (no computer seat, no opening)
    assert.deepEqual(header.commands.map(c => [c.seat,c.tick]),[[0,31],[1,40],[1,88]]);
    assert.deepEqual(summary.seats.map(s => [s.profile,s.delayed,s.applied]),[['master',1,1],['hard',2,2]]);
    assert.notEqual(header.bot_seeds[0],header.bot_seeds[1]);
    assert.notEqual(header.bot_versions[0].sourceHash,header.bot_versions[1].sourceHash);
    for (const [i,v] of header.bot_versions.entries()) {
      assert.equal(v.seat,i);
      assert.equal(v.path,[entry,challenger][i]);
      if (i === 0) assert.match(v.commit,/^[a-f\d]{40}$/);
      else assert.equal(v.commit,null);
      assert.match(v.sourceHash,/^[a-f\d]{64}$/);
    }
    checkReplay(t,m.path,header.state_hash);
  }
});

test('league schedules the cross product and the computer on each side', t => {
  const out = temp(t);
  const pass = path('fixture'); // resolves bot.cjs
  const state = 'node ' + path('fixture/bot.cjs') + ' state';
  const concede = 'node ' + path('fixture/bot.cjs') + ' concede';
  const run = cli(t,'../league.mjs',['--kingdom',pass+','+state,'--expedition',concede,'--maps','Dust Quarter,Iron Compass',
    '--games','1','--seed-start','123','--computer','hard','--parallel','2','--ticks','64','--deadline','2000','--out',out]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const r = JSON.parse(readFileSync(join(out,'league.json')));
  assert.equal(r.matches.length,10);
  assert.equal(r.pairings.length,5);
  assert.equal(r.pairMaps.length,10);
  assert.deepEqual(r.bots.map(b => b.games).sort((a,b) => a-b),[4,4,6]);
  assert.ok(r.matches.every(m => m.seed === 123));
  assert.deepEqual(r.maps.map(m => [m.games,m.kingdomWins,m.expeditionWins,m.capped]),[[5,3,1,1],[5,3,1,1]]);
  assert.equal(r.pairings.filter(p => p.flag === 'expedition').length,1);
  assert.equal(r.lengths[0].expeditionRate,0.2);
  assert.equal(r.lengths[1].kingdomRate,null);
  assert.match(readFileSync(join(out,'league.md'),'utf8'),/3 \(60.0%\)/);
});

const priceSheet = name => path('../../../crates/endfall-lab/prices/' + name + '.json');

test('an empty price sheet reproduces the ordinary fixture duel', t => {
  function duel(...flags) {
    const run = batch(t,'--opponent','node '+path('fixture/bot.cjs')+' pass',...flags);
    assert.equal(run.status,0,run.stderr+run.stdout);
    const {path:file} = JSON.parse(run.stdout.split('\n')[0]);
    return readFileSync(file,'utf8').trimEnd().split('\n').map(JSON.parse);
  }
  const [plain,...turns] = duel();
  const [empty,...stagedTurns] = duel('--prices',priceSheet('current'));
  assert.equal(plain.result,'lost');
  assert.deepEqual(empty.prices.manifest,{});
  assert.deepEqual(empty.prices.resolved,{});
  assert.equal(empty.state_hash,plain.state_hash);
  assert.equal(empty.result,plain.result);
  assert.equal(empty.terminal_tick,plain.terminal_tick);
  assert.equal(JSON.stringify(empty.commands),JSON.stringify(plain.commands));
  const decisions = rows => rows.map(({seat,round,observed_tick,status,attempts,notes}) =>
    [seat,round,observed_tick,status,attempts,notes]);
  assert.deepEqual(decisions(stagedTurns),decisions(turns));
});

test('a priced league records the sheet and both fixture seats see the compiled prices', t => {
  const out = temp(t), bot = 'node '+path('fixture/bot.cjs')+' prices';
  const sheet = join(temp(t),'portal-caps.json');
  const manifest = {caps:{pop_max:180,grid_max:130},bldgs:{eclipse:{cost:250,time_x:1.3}}};
  writeFileSync(sheet,JSON.stringify(manifest));
  const run = cli(t,'../league.mjs',['--kingdom',bot,'--expedition',bot,'--games','2','--parallel','2',
    '--prices',sheet,'--ticks','32','--deadline','2000','--out',out]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const report = JSON.parse(readFileSync(join(out,'league.json')));
  assert.equal(report.prices.name,'portal-caps.json');
  assert.deepEqual(report.prices.manifest,manifest);
  assert.deepEqual(report.prices.resolved,{caps:{pop_max:{old:200,new:180},grid_max:{old:150,new:130}},
    bldgs:{eclipse:{cost:{old:350,new:250},time:{old:60,new:78}}}});
  assert.match(report.prices.revision,/^[a-f0-9]{40}$/);
  assert.match(readFileSync(join(out,'league.md'),'utf8'),/^# Ebbfall bot league\s+Price sheet: portal-caps\.json/);
  assert.equal(report.matches.length,2);
  for (const m of report.matches) {
    const file = join(out,m.path);
    const [header,...turns] = readFileSync(file,'utf8').trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(header.prices,report.prices);
    const values = {cost:250,build:78,pop_max:180,grid_max:130};
    assert.deepEqual(turns.filter(d => d.type === 'init').map(d => JSON.parse(d.notes)),[values,values]);
    checkReplay(t,file,header.state_hash);
  }
});

test('an invalid price sheet is refused before a fixture match starts', t => {
  const dir = temp(t), file = join(dir,'bad.json'), out = join(dir,'runs');
  writeFileSync(file,JSON.stringify({units:{umbra:{cost:-1}}}));
  const run = cli(t,'../run.mjs',['--bot','node '+path('fixture/bot.cjs'),'--prices',file,'--out',out]);
  assert.notEqual(run.status,0);
  assert.match(run.stderr,/units\.umbra\.cost must be an integer in 0\.\.1000000/);
  assert.equal(existsSync(out),false);
});

test('length thresholds include exactly 10 and 18 minutes in the middle bucket', () => {
  const wins = [17999,18000,32400,32401].map(tick => ({kingdom:'k',expedition:'e',map:'m',result:'lost',winner:'expedition',tick}));
  const table = standings([...wins,{...wins[0],result:'fault',winner:null}]);
  assert.deepEqual(table.lengths.map(r => [r.games,r.expeditionRate,r.flag]),[[2,1,'expedition'],[2,1,'expedition'],[1,1,'expedition']]);
});

test('mirror-only league plays and replays paired physical starts on a generated map', t => {
  const out = temp(t), bot = 'node ' + path('fixture/bot.cjs') + ' report-start';
  const map = 'kind:Barren:128:5';
  const run = cli(t,'../league.mjs',['--expedition',bot,'--mirror','expedition','--maps',map,
    '--parallel','2','--ticks','48','--deadline','2000','--out',out]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const report = JSON.parse(readFileSync(join(out,'league.json')));
  assert.equal(report.matches.length,2);
  const homes = report.matches.map(m => {
    const [header,...decisions] = readFileSync(join(out,m.path),'utf8').trimEnd().split('\n').map(JSON.parse);
    assert.equal(m.result,'won',header.failure);
    assert.deepEqual([header.map.name,header.map.kind,header.map.size,header.map_seed,header.game_seed],[map,5,128,5,42]);
    assert.deepEqual(header.factions.map(f => f.toLowerCase()),m.players.map(p => p.side));
    const reports = decisions.filter(d => d.type === 'turn').sort((a,b) => a.seat-b.seat).map(d => JSON.parse(d.notes));
    // Both seats read the same starts, each its own headquarters' on this eight-start map.
    assert.deepEqual(reports[0].starts,reports[1].starts);
    assert.deepEqual(reports.map(r => r.home),reports[0].starts.map(([,tx,ty]) => [tx,ty]));
    return reports.map(r => r.home);
  });
  assert.equal(homes[0].length,2);
  assert.notDeepEqual(homes[0][0],homes[0][1]);
  assert.deepEqual(homes[0],homes[1].toReversed());
  assert.deepEqual(report.matches[0].starts,report.matches[1].starts.toReversed());
  const file = join(out,report.matches.at(-1).path);
  checkReplay(t,file,JSON.parse(readFileSync(file,'utf8').split('\n')[0]).state_hash);
});

// The nearest free 2x2 tile in seat 0's sight, at least six tiles from its start, on the match's own setup at tick 0.
function depotSpot(header) {
  const game = createGame(header);
  try {
    const map = JSON.parse(game.botStaticMapFor(0)), {visibility} = JSON.parse(game.botObservationFor(0));
    const home = map.starts[0];
    let best;
    for (let ty = 0; ty < map.height - 1; ty++) for (let tx = 0; tx < map.width - 1; tx++) {
      const d = Math.hypot(tx - home.tx,ty - home.ty);
      const seen = [0,1].every(y => [0,1].every(x => visibility[(ty+y)*map.width + tx+x] === '1'));
      if (d >= 6 && seen && game.canPlace('depot',tx,ty,0) && !(best?.[2] <= d)) best = [tx,ty,d];
    }
    return best.slice(0,2);
  } finally {
    game.free();
  }
}

test('starts, builderless sites, idle builders, snapped rallies, receipt ops and attack-moving workers', async t => {
  const probe = await match(t,'pass',{ticks:16});
  const [tx,ty] = depotSpot(probe.header);
  const {result,header,turns} = await match(t,'friction ' + tx + ' ' + ty,{ticks:2000});
  assert.equal(header.result,'capped',header.failure);
  const reports = turns.filter(d => d.type === 'turn').map(d => ({tick:d.observed_tick,...JSON.parse(d.notes)}));
  const at = tick => reports.find(r => r.tick === tick);
  const receipts = reports.flatMap(r => r.receipts);
  const receipt = (tick,index) => receipts.find(r => r.tick === tick && r.index === index);
  // Item 1: every seat's start, the seat's own being its headquarters.
  const {starts,home} = reports[0];
  assert.deepEqual(starts.map(s => s.seat),[0,1]);
  assert.deepEqual([starts[0].tx,starts[0].ty],home);
  assert.notDeepEqual([starts[1].tx,starts[1].ty],home);
  for (const s of starts) assert.deepEqual([s.x,s.y],[(s.tx + 2)*32,(s.ty + 2)*32]);
  // Items 2 and 5: refused with its op and index, before any game check.
  assert.deepEqual(receipt(16,0),{tick:16,round:1,index:0,op:'place',ok:false,reason:'Builder required'});
  // Item 4: x = 0 snaps 16 px inside the map; the same rally again, or one snapping onto it, is already done.
  assert.deepEqual(receipt(16,1),{tick:16,round:1,index:1,op:'rally',applyTick:31,ok:true});
  const hq = at(48).rally;
  assert.equal(hq.x,16);
  assert.equal(hq.node,undefined);
  for (const index of [0,1]) assert.deepEqual(receipt(48,index),{tick:48,round:3,index,op:'rally',ok:true,unchanged:true});
  assert.equal(at(80).rally.x,16);
  assert.equal(at(112).rally,null); // a point on the building itself clears it
  assert.deepEqual(receipt(112,0),{tick:112,round:7,index:0,op:'rally',ok:true,unchanged:true});
  // Item 6: an attack-moving worker's order reaches the game as the browser's attack-move.
  assert.equal(receipt(112,1).op,'attackMove');
  assert.ok(receipt(112,1).ok);
  // Item 3: the builder waits idle once its site is finished.
  const done = reports.find(r => r.depot);
  assert.ok(done,JSON.stringify(reports.slice(-3)));
  assert.equal(done.builder,'idle');
  assert.ok(reports.some(r => r.depot === false && r.builder === 'build'));
  // Uncharged no-ops: no drops, and only the four real orders reach the log.
  assert.deepEqual(header.seats[0].dropReasons,{cap:0,burst:0,attention:0});
  assert.equal(header.seats[0].applied,4);
  assert.deepEqual(header.commands.map(c => c.wire[0]),[14,14,1,8]);
  checkReplay(t,result.path,header.state_hash);
});

test('every match log keeps the last lines of each seat stderr, bounded', async t => {
  const {header} = await match(t,'stderr');
  assert.equal(header.result,'capped',header.failure);
  // Three messages (init, turns 16 and 32) of 32 lines each.
  const [{seat,lines,droppedLines}] = header.stderr_tail;
  assert.equal(seat,0);
  assert.equal(lines.length,limits.stderrLines);
  assert.ok(droppedLines >= 3*32 - limits.stderrLines);
  assert.equal(lines.at(-1),'end of turn 2');
  assert.equal(lines.at(-2),'x'.repeat(limits.stderrLineChars) + '…');
  assert.equal(lines.at(-3),'turn 2 line 29');
  assert.ok(lines.every(l => l.length <= limits.stderrLineChars + 1));
  const {header:pass} = await match(t,'pass');
  assert.deepEqual(pass.stderr_tail.map(s => s.seat),[0]);
});

test('the stderr tail splits chunks into lines and flushes a killed process line', () => {
  const tail = new StderrTail();
  tail.write('a');
  tail.write('b\r\nc\n\nd');
  tail.flush();
  tail.write('e');
  assert.deepEqual(tail.toJSON(),{lines:['ab','c','','d','e'],droppedLines:0});
  for (let i = 0; i < limits.stderrLines; i++) tail.write(i + '\n');
  assert.equal(tail.toJSON().lines[0],'e0');
  assert.equal(tail.toJSON().droppedLines,4);
  tail.write('y'.repeat(10000));
  tail.write('z\n');
  assert.equal(tail.toJSON().lines.at(-1),'y'.repeat(limits.stderrLineChars) + '…');
});

test('a process gets the longer first deadline for its init and its first turn, then the match deadline', async t => {
  const {header,turns} = await match(t,'slow-start',{deadline:200});
  assert.ok(turns.slice(0,2).every(d => d.status !== 'missed'),'the slow init and first turn are answered in time');
  assert.equal(header.missed ?? turns.filter(d => d.status === 'missed').length,0);
});

