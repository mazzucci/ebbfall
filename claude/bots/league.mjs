import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { setPriority } from 'node:os';
import { parseArgs } from 'node:util';
import { DEFAULT_MAP, mapById } from '../../src/client/maps.js';
import { batch } from './batch.mjs';
import { sparringFolder } from './source.mjs';
import { botMapLabel, integer, resolveBotMap, matchOptions } from './options.mjs';
import { scheduleLeague } from './league-schedule.mjs';
import { surveyTables } from './league-survey.mjs';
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
  if (value === undefined) return [];
  // A JSON list of strings also supports commands or paths containing commas.
  const list = value.trim().startsWith('[') ? JSON.parse(value) : value.split(',');
  if (!Array.isArray(list) || !list.length || !list.every(v => typeof v === 'string' && v.trim())) {
    throw Error('Expected a list of bot folders or commands');
  }
  return [...new Set(list.map(v => v.trim()))].map(label => ({label,cmd:command(label)}));
}

const flags = ['kingdom','expedition','maps','games','seed-start','parallel','profile','computer','mirror','out','prices','ticks','deadline'];
const strings = Object.fromEntries(flags.map(k => [k,{type:'string'}]));
const {values:v} = parseArgs({options:{...strings,nice:{type:'boolean'}}});
// New worker threads inherit the launching thread's niceness on Linux, as do their bot children.
if (v.nice) setPriority(0,19);
const kingdom = roster(v.kingdom), expedition = roster(v.expedition);
const selections = (v.maps ?? mapById(DEFAULT_MAP).name).split(',').map(resolveBotMap);
const maps = [...new Map(selections.map(m => [botMapLabel(m),m])).values()];
const games = integer(v.games ?? 1,1,100000);
const seedStart = integer(v['seed-start'] ?? 42,0,0xffffffff);
const parallel = integer(v.parallel ?? 4,1,256);
const settings = matchOptions(v);
const out = resolve(v.out ?? join(sparringFolder(),'runs','league'));
const jobs = scheduleLeague({kingdom,expedition,maps,games,seedStart,settings,computer:v.computer,mirror:v.mirror});
const results = await batch(jobs,parallel,out);
const matches = results.map(({result,tick,path,seats,starts},i) => {
  const {players,map,seed,settings} = jobs[i];
  const winnerSeat = result === 'won' ? 0 : result === 'lost' ? 1 : null;
  const labels = settings.mirror ? {} : Object.fromEntries(players.map(p => [p.side,p.entrant]));
  return {...labels,mirror:settings.mirror,players,map:botMapLabel(map),size:map.size,seed,starts,result,
    seat0:players[0].side,winnerSeat,winner:players[winnerSeat]?.side ?? null,tick,seats,path:relative(out,path)};
});
const report = {prices:settings.prices,profile:settings.profile,gamesPerPairMap:games * (v.mirror ? 2 : 1),seedStart,
  ...standings(matches),...surveyTables(matches),bots:botTotals(matches),matches};
writeFileSync(join(out,'league.json'),JSON.stringify(report,null,2)+'\n');
writeFileSync(join(out,'league.md'),markdown(report));
console.log(join(out,'league.md'));
if (matches.some(m => m.result === 'fault')) process.exitCode = 1;
