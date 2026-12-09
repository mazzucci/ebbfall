import test from 'node:test';
import assert from 'node:assert/strict';
import { MAPS, onlineMap } from '../../../src/client/maps.js';
import { botMapLabel, duelStarts, mapIndex, resolveBotMap } from '../options.mjs';
import { scheduleLeague } from '../league-schedule.mjs';
import { surveyTables } from '../league-survey.mjs';
import { botTotals, markdown, standings } from '../league-report.mjs';

const entries = (...names) => names.map(label => ({label,cmd:'run '+label}));
const maps = ['Dust Quarter','kind:Heartland:128:5'].map(resolveBotMap);
const base = {kingdom:entries('k1','k2'),expedition:entries('e1','e2'),maps,games:2,seedStart:0xffffffff,
  settings:{profile:'master'}};

test('cross-only league retains one seeded start per game, including both computer factions', () => {
  const jobs = scheduleLeague({...base,computer:'hard'});
  assert.equal(jobs.length,32);
  assert.ok(jobs.every(j => !j.settings.mirror && !j.settings.swapStarts));
  assert.deepEqual(jobs.slice(0,4).map(j => [j.command,j.opponent,j.seed,j.map.name]),[
    ['run k1','run e1',0xffffffff,'Dust Quarter'],['run k1','run e1',0,'Dust Quarter'],
    ['run k1','run e1',0xffffffff,'kind:Heartland:128:5'],['run k1','run e1',0,'kind:Heartland:128:5']
  ]);
  assert.equal(jobs.filter(j => !j.opponent && j.settings.faction === 'expedition').length,8);
  assert.throws(() => scheduleLeague({...base,mirror:'all'}),/--mirror/);
});

test('a mirror-only league needs just the roster of the selected people', () => {
  for (const side of ['kingdom','expedition']) {
    const other = side === 'kingdom' ? 'expedition' : 'kingdom';
    const only = {...base,[other]:[]};
    const jobs = scheduleLeague({...only,mirror:side});
    assert.equal(jobs.length,3 * 2 * 2 * 2);
    assert.ok(jobs.every(j => j.settings.mirror && j.settings.faction === side));
    assert.throws(() => scheduleLeague(only),new RegExp('--'+other));
    assert.throws(() => scheduleLeague({...only,mirror:'both'}),new RegExp('--'+other));
  }
});

for (const mirror of ['kingdom','expedition','both']) {
  test('mirror '+mirror+' schedules every selected unordered pair including self, plus cross, from both starts', () => {
    const jobs = scheduleLeague({...base,mirror});
    const expected = ['k1/e1','k1/e2','k2/e1','k2/e2'];
    if (mirror !== 'expedition') expected.push('k1/k1','k1/k2','k2/k2');
    if (mirror !== 'kingdom') expected.push('e1/e1','e1/e2','e2/e2');
    const pairs = Map.groupBy(jobs,j => j.players.map(p => p.entrant).join('/'));
    assert.deepEqual([...pairs.keys()].sort(),expected.sort());
    for (const group of pairs.values()) {
      assert.equal(group.length,8);
      for (const map of maps) for (const seed of [0xffffffff,0]) {
        const legs = group.filter(j => j.map === map && j.seed === seed);
        assert.deepEqual(legs.map(j => j.settings.swapStarts),[false,true]);
        const [a,b] = legs.map(j => duelStarts(map.size,seed,j.settings.swapStarts));
        assert.notEqual(a.starts[0],a.starts[1]);
        assert.deepEqual(a.starts,b.starts.toReversed());
        const {players,settings} = legs[0];
        assert.equal(settings.mirror,players[0].side === players[1].side);
        assert.equal(settings.faction,players[0].side);
        assert.equal(settings.profile,'master');
      }
    }
  });
}

test('resolver uses menu maps or a fixed MapKind, size and terrain seed through onlineMap', () => {
  const catalog = structuredClone(MAPS);
  const replacement = MAPS.find(m => m.id === 14);
  assert.equal(resolveBotMap(replacement.name), replacement);
  assert.equal(mapIndex('Dust Quarter'),4);
  assert.equal(resolveBotMap('Dust Quarter'),MAPS[0]);
  assert.equal(botMapLabel(resolveBotMap('random')),'Random 96');
  assert.equal(botMapLabel(resolveBotMap('Random 128')),'Random 128');
  const setup = {seed:42};
  for (const [kind,name] of ['Standard','DeepFields','Heartland','OpenPlains','Labyrinth','Barren'].entries()) {
    for (const [size,seed] of [[96,0],[128,0xffffffff]]) {
      const spec = `kind:${name}:${size}:${seed}`;
      assert.deepEqual(onlineMap(setup,resolveBotMap(spec)),{name:spec,kind,size,seed});
    }
  }
  assert.equal(onlineMap(setup,resolveBotMap('Random')).seed,42);
  assert.equal(resolveBotMap(' kind:Barren:96:001 ').name,'kind:Barren:96:1');
  assert.deepEqual(MAPS,catalog);
});

test('resolver rejects unknown characters, retired maps, bad sizes, malformed and out-of-range seeds', () => {
  for (const input of ['No map','Open Plains','Random 64','kind:EtherStorm:96:1','kind:Other:96:1','kind::96:1',
    'kind:Barren:64:42','kind:Barren:096:1','kind:Barren','kind:Barren:96','kind:Barren:96:',
    ...['-1','1.5','1e2','0xff','4294967296','NaN','5:junk'].map(seed => 'kind:Barren:96:'+seed)]) {
    assert.throws(() => resolveBotMap(input),/bot map|64x64 maps/,input);
  }
  assert.throws(() => mapIndex('kind:Barren:96:42'),/Unknown bot map/);
});

const k = {side:'kingdom',entrant:'same'}, e = {side:'expedition',entrant:'same'};
const k2 = {side:'kingdom',entrant:'k2'};
function game(first,second,result,tick,starts = [0,2],map = 'Dust Quarter') {
  const players = [first,second], mirror = first.side === second.side;
  const winnerSeat = {won:0,lost:1}[result] ?? null;
  return {players,mirror,seat0:first.side,kingdom:'same',expedition:'same',map,size:96,
    result,tick,winnerSeat,winner:players[winnerSeat]?.side ?? null,starts,
    seats:[0,1].map(seat => ({seat,profile:'master',drops:0,delayed:0,applied:0}))};
}

test('summary, mirror grids and fairness use the correct seats, denominators and intervals', () => {
  const matches = [
    game(k,e,'won',900), game(k,e,'capped',54000), game(k,e,'fault',0),
    game(k,k2,'lost',1800), game(k,k2,'lost',3600,[2,0]), game(k,k,'won',2700),
    game(e,e,'capped',54000), game(e,e,'fault',1,[1,3],'Gold Crown')
  ];
  const report = {...standings(matches),...surveyTables(matches),bots:botTotals(matches),
    profile:'master',gamesPerPairMap:2,seedStart:42};
  const [summary,empty] = report.mapSummary;
  assert.equal(summary.kingdom.rate,0.5);
  assert.equal(summary.expedition.rate,0);
  assert.equal(summary.played,6);
  assert.equal(summary.medianTicks,3150);
  assert.equal(summary.timeoutShare,2/6);
  assert.deepEqual(summary.diversity,{kingdom:1,expedition:0});
  assert.equal(empty.kingdom.interval,null);
  assert.equal(empty.medianTicks,null);
  assert.equal(empty.timeoutShare,null);
  assert.equal(report.maps[0].games,3); // the legacy tables cover cross only
  const [kg,eg] = report.mirrors;
  assert.deepEqual(kg.bots,['same','k2']);
  assert.deepEqual(kg.rows.map(r => r.cells.map(c => c.rate)),[[0.5,0],[1,null]]);
  assert.equal(kg.rows[0].overall.rate,0.25);
  assert.deepEqual(eg.rows[0].cells[0],{wins:0,played:2,rate:0});
  assert.deepEqual(report.fairness.slice(0,4).map(s => [s.start,s.wins,s.played]),[[0,2,4],[1,0,0],[2,1,4],[3,0,0]]);
  const [lo,hi] = report.fairness[0].interval;
  assert.ok(Math.abs(lo-0.15004)<0.00001 && Math.abs(hi-0.84996)<0.00001);
  assert.equal(report.fairness[1].interval,null);
  assert.deepEqual(report.bots.map(b => [b.side,b.entrant,b.games]),[['kingdom','same',7],['expedition','same',7],['kingdom','k2',2]]);
  const md = markdown(report);
  assert.equal(md.split('\n').find(line => line.startsWith('## ')),'## Map summary');
  assert.match(md,/Dust Quarter \| 2 \| 50\.0% \(9\.5%–90\.5%\) \| 0\.0%.*\| 6 \| 1\.75 \| 33\.3% \| 1 \| 0/);
  assert.match(md,/Mirror start fairness[\s\S]*Dust Quarter \| 0 \| 4 \| 2 \| 50\.0% \(15\.0%–85\.0%\)/);
  assert.match(md,/Mirror win rates · Dust Quarter · kingdom[\s\S]*same \| 25\.0% \| 50\.0% \| 0\.0%/);
});

test('plan diversity includes exactly 40% across the roster and excludes computer benchmarks', () => {
  const ai = {entrant:'Computer (hard)',side:'expedition',computer:true};
  const results = [game(k,e,'won',100),game(k,e,'lost',200),game(k,e,'lost',900),
    game(k,k2,'won',300),game(k,k2,'lost',400),game(k,ai,'lost',500)];
  const r = surveyTables(results).mapSummary[0];
  assert.deepEqual(r.diversity,{kingdom:2,expedition:1});
  assert.equal(r.medianTicks,350);
});

test('an archived cross-only league can still be summarized from its original match fields', () => {
  const m = {kingdom:'Computer (hard)',expedition:'bot',map:'Dust Quarter',seed:123,seat0:'expedition',
    winner:'expedition',result:'won',tick:1800,seats:[{seat:0,profile:'hard',drops:1,delayed:3,applied:2}]};
  const report = {...standings([m]),bots:botTotals([m]),matches:[m],profile:'master',gamesPerPairMap:1,seedStart:123};
  assert.equal(report.bots[0].entrant,'bot');
  assert.match(markdown(report),/Dust Quarter \| 1 \| 0\.0%.*100\.0%.*\| 1 \| 1\.00 \| 0\.0% \| 0 \| 0/);
});
