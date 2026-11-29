// Batch driver. Each worker has its own WASM instance and runs one sandboxed opponent at a time.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { on } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_MAP, MAPS, offered } from '../../src/client/maps.js';
import { prepare } from './source.mjs';

function mapIndex(value) {
  const name = value.trim().toLowerCase();
  const random = /^random(?: (64|96|128)(?:x\1)?)?$/.exec(name);
  const index = random
    ? MAPS.findIndex(m => m.name === 'Random' && m.size === Number(random[1] ?? MAPS[DEFAULT_MAP].size))
    : MAPS.findIndex(m => m.name.toLowerCase() === name);
  if (name === 'open plains' || MAPS[index]?.size === 64) throw Error('64x64 maps are disabled for bots: ' + value);
  if (!offered(index)) throw Error('Unknown bot map "' + value + '". Choose an offered 96x96 or 128x128 map.');
  return index;
}

function options() {
  const flags = ['bot','as','vs','games','seeds','seed','map','maps','parallel','cap','deadline','ticks','out'];
  const { values:v } = parseArgs({ options:Object.fromEntries(flags.map(k => [k,{type:'string'}])) });
  function integer(value, min, max) {
    const n = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw Error('Integer outside allowed range: ' + value);
    return n;
  }
  if (!v.bot || (v.seed !== undefined && v.seeds !== undefined)) throw Error('Supply --bot and choose --seed or --seeds');
  if (v.map !== undefined && v.maps !== undefined) throw Error('Choose --map or --maps');
  const maps = (v.maps === undefined ? [v.map ?? MAPS[DEFAULT_MAP].name] : v.maps.split(',')).map(mapIndex);
  const seeds = v.seeds === undefined ? [integer(v.seed ?? 42,0,0xffffffff)]
    : v.seeds.split(',').map(s => integer(s,0,0xffffffff));
  const games = integer(v.games ?? seeds.length,1,100000);
  if (v.seeds && seeds.length !== games) throw Error('--games must match the explicit seed list');
  const faction = v.as ?? 'kingdom', vs = v.vs ?? 'easy';
  if (!['kingdom','expedition'].includes(faction) || !['easy','medium','hard'].includes(vs)) throw Error('Unknown faction or level');
  return { command:v.bot, faction, vs, maps, parallel:integer(v.parallel ?? 4,1,256), cap:integer(v.cap ?? 4,0,65536),
    deadline:integer(v.deadline ?? 200,1,60000), ticks:integer(v.ticks ?? 54000,1,0xffffffff),
    seeds:v.seeds ? seeds : Array.from({length:games},(_,i) => (seeds[0] + i) >>> 0),
    out:resolve(v.out ?? '/home/mazzucci/projects/ebbfall-sparring/runs') };
}

async function batch() {
  const opts = options();
  mkdirSync(opts.out,{recursive:true});
  const snapshot = mkdtempSync(join(tmpdir(),'ebbfall-source-'));
  const start = performance.now();
  const matches = [];
  const pool = [];
  let stopping = false;
  try {
    const source = prepare(opts.command,snapshot,opts.out);
    const pending = opts.seeds.entries();
    for (let i = 0; i < Math.min(opts.parallel,opts.seeds.length); i++) {
      // BotPipe transfers openSync FDs to net.Socket, which closes them through libuv.
      // A worker tracking those stale numbers could close another worker's reused FD on exit.
      const w = new Worker(new URL(import.meta.url),{workerData:{opts,source},trackUnmanagedFds:false});
      function next() {
        const {done,value} = pending.next();
        if (done || stopping) return w.postMessage(null);
        const [index,seed] = value;
        w.postMessage({seed,map:opts.maps[index % opts.maps.length]});
      }
      pool.push(new Promise((resolve,reject) => {
        w.once('error',reject);
        w.once('exit',code => code ? reject(Error('Worker exited ' + code)) : resolve());
        w.on('message',m => { matches.push(m); console.log(JSON.stringify(m)); next(); });
        next();
      }));
    }
    await Promise.all(pool);
    const count = result => matches.filter(m => m.result === result).length;
    const sum = key => matches.reduce((n,m) => n+m[key],0);
    console.log(JSON.stringify({games:matches.length,wins:count('won'),losses:count('lost'),capped:count('capped'),
      faults:count('fault'),missedTurns:sum('missed'),drops:sum('drops'),meanLengthTicks:sum('tick')/matches.length,
      gamesPerSecond:matches.length*1000/(performance.now()-start)}));
    if (count('fault')) process.exitCode = 1;
  } finally {
    // On a worker failure, let in-flight matches close their bot processes before removing the snapshot.
    stopping = true;
    await Promise.allSettled(pool);
    rmSync(snapshot,{recursive:true,force:true});
  }
}

if (isMainThread) {
  await batch();
} else {
  const {play} = await import('./match.mjs');
  for await (const [job] of on(parentPort,'message')) {
    if (job === null) break;
    parentPort.postMessage(await play(workerData.opts, workerData.source, job.seed, job.map));
  }
  parentPort.close();
}
