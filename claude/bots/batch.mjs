// Share frozen sources across jobs. Each worker owns one WASM instance and one game at a time.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { on } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepare } from './source.mjs';
import { effectiveApm } from './profile.mjs';

export async function batch(jobs, parallel, out, onMatch = () => {}) {
  mkdirSync(out,{recursive:true});
  const sources = new Map();
  const matches = [];
  const pool = [];
  let stopping = false;
  // Only remove the exact directory allocated by this batch, even on process exit.
  let root;
  function cleanup() {
    if (root === undefined) return;
    rmSync(root,{recursive:true,force:true});
    root = undefined;
  }
  const interrupt = () => process.exit(130);
  const terminate = () => process.exit(143);
  process.once('exit',cleanup);
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',terminate);
  try {
    root = mkdtempSync(join(realpathSync(tmpdir()),'ebbfall-source-'));
    for (const job of jobs) {
      for (const cmd of [job.command,job.opponent]) {
        if (cmd && !sources.has(cmd)) sources.set(cmd,prepare(cmd,mkdtempSync(join(root,'bot-')),out));
      }
    }
    if ([...sources.values()].some(source => !source.version.sourceArchived)) {
      console.warn('Source archive was skipped for output folder ' + JSON.stringify(out));
    }
    const pending = jobs.entries();
    for (let i = 0; i < Math.min(parallel,jobs.length); i++) {
      // The FIFO Socket closes its own descriptor. Worker teardown must not close its reused number.
      const w = new Worker(new URL(import.meta.url),{workerData:{out,sources},trackUnmanagedFds:false});
      function next() {
        const {done,value} = pending.next();
        w.postMessage(done || stopping ? null : value);
      }
      pool.push(new Promise((resolve,reject) => {
        w.once('error',reject);
        w.once('exit',code => code ? reject(Error('Worker exited ' + code)) : resolve());
        w.on('message',({index,result}) => {
          matches[index] = result;
          try { onMatch(result,index); }
          catch (error) { stopping = true; reject(error); }
          next();
        });
        next();
      }));
    }
    await Promise.all(pool);
    return matches;
  } finally {
    stopping = true;
    await Promise.allSettled(pool);
    cleanup();
    process.off('exit',cleanup);
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',terminate);
  }
}

export function summary(matches) {
  const count = result => matches.filter(m => m.result === result).length;
  const sum = key => matches.reduce((n,m) => n+m[key],0);
  const seats = matches[0].seats.map(({seat,profile}) => {
    const rows = matches.map(m => m.seats[seat]);
    const total = key => rows.reduce((n,s) => n+s[key],0);
    return {seat,profile,drops:total('drops'),delayed:total('delayed'),applied:total('applied'),
      effectiveApm:effectiveApm(total('applied'),sum('tick'))};
  });
  return {games:matches.length,wins:count('won'),losses:count('lost'),capped:count('capped'),
    faults:count('fault'),missedTurns:sum('missed'),drops:sum('drops'),seats,meanLengthTicks:sum('tick')/matches.length};
}

if (!isMainThread) {
  const {play} = await import('./match.mjs');
  const {out,sources} = workerData;
  for await (const [entry] of on(parentPort,'message')) {
    if (!entry) break;
    const [index,job] = entry;
    const result = await play({...job.settings,out},sources.get(job.command),job.seed,job.map,sources.get(job.opponent));
    parentPort.postMessage({index,result});
  }
  parentPort.close();
}
