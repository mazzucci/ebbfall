// Batch driver. Each worker has its own WASM instance and runs one sandboxed opponent at a time.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { on } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { prepare } from './source.mjs';

function options() {
  const flags = ['bot','as','vs','games','seeds','seed','parallel','cap','deadline','ticks','out'];
  const { values:v } = parseArgs({ options:Object.fromEntries(flags.map(k => [k,{type:'string'}])) });
  function integer(value, min, max) {
    const n = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw Error('Integer outside allowed range: ' + value);
    return n;
  }
  if (!v.bot || (v.seed !== undefined && v.seeds !== undefined)) throw Error('Supply --bot and choose --seed or --seeds');
  const seeds = v.seeds === undefined ? [integer(v.seed ?? 42,0,0xffffffff)]
    : v.seeds.split(',').map(s => integer(s,0,0xffffffff));
  const games = integer(v.games ?? seeds.length,1,100000);
  if (v.seeds && seeds.length !== games) throw Error('--games must match the explicit seed list');
  const faction = v.as ?? 'kingdom', vs = v.vs ?? 'easy';
  if (!['kingdom','expedition'].includes(faction) || !['easy','medium','hard'].includes(vs)) throw Error('Unknown faction or level');
  return { command:v.bot, faction, vs, parallel:integer(v.parallel ?? 4,1,256), cap:integer(v.cap ?? 4,0,65536),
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
  const workers = [];
  try {
    const source = prepare(opts.command,snapshot,opts.out);
    const pending = opts.seeds.values();
    const pool = Array.from({length:Math.min(opts.parallel,opts.seeds.length)},() => {
      const w = new Worker(new URL(import.meta.url),{workerData:{opts,source}});
      workers.push(w);
      function next() {
        const {done,value} = pending.next();
        w.postMessage(done ? null : value);
      }
      return new Promise((resolve,reject) => {
        w.once('error',reject);
        w.once('exit',code => code ? reject(Error('Worker exited ' + code)) : resolve());
        w.on('message',m => { matches.push(m); console.log(JSON.stringify(m)); next(); });
        next();
      });
    });
    await Promise.all(pool);
    const count = result => matches.filter(m => m.result === result).length;
    const sum = key => matches.reduce((n,m) => n+m[key],0);
    console.log(JSON.stringify({games:matches.length,wins:count('won'),losses:count('lost'),capped:count('capped'),
      faults:count('fault'),missedTurns:sum('missed'),drops:sum('drops'),meanLengthTicks:sum('tick')/matches.length,
      gamesPerSecond:matches.length*1000/(performance.now()-start)}));
    if (count('fault')) process.exitCode = 1;
  } finally {
    await Promise.all(workers.map(w => w.terminate()));
    rmSync(snapshot,{recursive:true,force:true});
  }
}

if (isMainThread) {
  await batch();
} else {
  const {play} = await import('./match.mjs');
  for await (const [seed] of on(parentPort,'message')) {
    if (seed === null) break;
    parentPort.postMessage(await play(workerData.opts, workerData.source, seed));
  }
  parentPort.close();
}
