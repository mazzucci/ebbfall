import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_MAP, mapById } from '../../src/client/maps.js';
import { batch } from './batch.mjs';
import { integer, mapIndex, matchOptions } from './options.mjs';
import { botTotals, markdown, standings } from './league-report.mjs';

function command(spec) {
  if (!statSync(spec,{throwIfNoEntry:false})?.isDirectory()) return spec;
  const files = ['bot.js','bot.mjs','bot.cjs','bot.py','bot'].filter(f => existsSync(join(spec,f)));
  if (files.length !== 1) throw Error('Supply an explicit command for ' + spec);
  const file = files[0], entry = resolve(spec,file);
  if (file === 'bot') return JSON.stringify([entry]);
  return JSON.stringify([file === 'bot.py' ? 'python3' : 'node',entry]);
}

function roster(value) {
  if (!value) throw Error('Supply --kingdom and --expedition');
  // A JSON list of strings also supports commands or paths containing commas.
  const list = value.trim().startsWith('[') ? JSON.parse(value) : value.split(',');
  if (!Array.isArray(list) || !list.length || !list.every(v => typeof v === 'string' && v.trim())) {
    throw Error('Expected a list of bot folders or commands');
  }
  return [...new Set(list.map(v => v.trim()))].map(label => ({label,cmd:command(label)}));
}

const flags = ['kingdom','expedition','maps','games','seed-start','parallel','profile','computer','out','ticks','deadline'];
const {values:v} = parseArgs({options:Object.fromEntries(flags.map(k => [k,{type:'string'}]))});
const kingdom = roster(v.kingdom), expedition = roster(v.expedition);
const maps = [...new Set((v.maps ?? mapById(DEFAULT_MAP).name).split(',').map(mapIndex))];
const games = integer(v.games ?? 1,1,100000);
const seedStart = integer(v['seed-start'] ?? 42,0,0xffffffff);
const parallel = integer(v.parallel ?? 4,1,256);
const settings = matchOptions(v);
const out = resolve(v.out ?? '/home/mazzucci/projects/ebbfall-sparring/runs/league');
const jobs = [];
function schedule(k,e) {
  const faction = k.cmd ? 'kingdom' : 'expedition';
  for (const map of maps) {
    for (let i = 0; i < games; i++) {
      jobs.push({command:k.cmd ?? e.cmd, opponent:k.cmd ? e.cmd : undefined,
        settings:{...settings, faction, vs:v.computer},map,seed:(seedStart+i) >>> 0,kingdom:k.label,expedition:e.label});
    }
  }
}
if (v.computer && !['easy','medium','hard'].includes(v.computer)) throw Error('Unknown computer level');
for (const k of kingdom) for (const e of expedition) schedule(k,e);
if (v.computer) {
  const ai = {label:'Computer (' + v.computer + ')'};
  for (const k of kingdom) schedule(k,ai);
  for (const e of expedition) schedule(ai,e);
}

const results = await batch(jobs,parallel,out);
const matches = results.map(({result,tick,path,seats},i) => {
  const {kingdom,expedition,settings,map,seed} = jobs[i];
  const first = settings.faction;
  const other = first === 'kingdom' ? 'expedition' : 'kingdom';
  const winner = result === 'won' ? first : result === 'lost' ? other : null;
  const name = mapById(map).random ? 'Random '+mapById(map).size : mapById(map).name;
  return {kingdom,expedition,map:name,seed,result,seat0:first,winner,tick,seats,path:relative(out,path)};
});
const report = {profile:settings.profile,gamesPerPairMap:games,seedStart,...standings(matches),bots:botTotals(matches),matches};
writeFileSync(join(out,'league.json'),JSON.stringify(report,null,2)+'\n');
writeFileSync(join(out,'league.md'),markdown(report));
console.log(join(out,'league.md'));
if (matches.some(m => m.result === 'fault')) process.exitCode = 1;
