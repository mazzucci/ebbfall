import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { DEFAULT_MAP, mapById } from '../../src/client/maps.js';
import { integer, resolveBotMap, matchOptions, profileName } from './options.mjs';
import { batch, summary } from './batch.mjs';
import { sparringFolder } from './source.mjs';

function options() {
  const flags = ['bot','opponent','as','vs','profile','opponent-profile','games','seeds','seed','map','maps','parallel','prices','deadline','ticks','out'];
  const strings = Object.fromEntries(flags.map(k => [k,{type:'string'}]));
  const {values:v} = parseArgs({options:{...strings,mirror:{type:'boolean'}}});
  if (!v.bot || (v.seed !== undefined && v.seeds !== undefined)) throw Error('Supply --bot and choose --seed or --seeds');
  if (v.map !== undefined && v.maps !== undefined) throw Error('Choose --map or --maps');
  const maps = (v.maps === undefined ? [v.map ?? mapById(DEFAULT_MAP).name] : v.maps.split(',')).map(resolveBotMap);
  const seeds = v.seeds === undefined ? [integer(v.seed ?? 42,0,0xffffffff)]
    : v.seeds.split(',').map(s => integer(s,0,0xffffffff));
  const games = integer(v.games ?? seeds.length,1,100000);
  if (v.seeds && seeds.length !== games) throw Error('--games must match the explicit seed list');
  const faction = v.as ?? 'kingdom', vs = v.vs ?? 'easy';
  if (!['kingdom','expedition'].includes(faction) || !['easy','medium','hard'].includes(vs)) throw Error('Unknown faction or level');
  if (v.opponent !== undefined && !v.opponent.trim()) throw Error('Supply a command for --opponent');
  if (v.opponent && v.vs) throw Error('Choose --opponent or --vs');
  if (!v.opponent && v['opponent-profile']) throw Error('--opponent-profile requires --opponent');
  const common = matchOptions(v);
  return { ...common, opponentProfile:profileName(v['opponent-profile'] ?? common.profile),
    mirror:v.mirror, opponent:v.opponent, command:v.bot, faction, vs, maps, parallel:integer(v.parallel ?? 4,1,256),
    seeds:v.seeds ? seeds : Array.from({length:games},(_,i) => (seeds[0] + i) >>> 0),
    out:resolve(v.out ?? join(sparringFolder(),'runs')) };
}

const {command, opponent, parallel, seeds, maps, out, ...settings} = options();
const jobs = seeds.map((seed,i) => ({command,opponent,settings,seed,map:maps[i % maps.length]}));
const start = performance.now();
const matches = await batch(jobs,parallel,out,m => console.log(JSON.stringify(m)));
const stats = summary(matches);
console.log(JSON.stringify({...stats,gamesPerSecond:matches.length*1000/(performance.now()-start)}));
if (stats.faults) process.exitCode = 1;
