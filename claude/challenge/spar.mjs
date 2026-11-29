#!/usr/bin/env node
// One isolated challenge server, browser context, MCP connection and player session per match.
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import { options } from './spar/options.mjs';
import { strategyAt } from './spar/strategy.mjs';
import { braintrustExporter } from './spar/braintrust.mjs';
import { play } from './spar/match.mjs';
import { MatchTrace, batchSummary } from './spar/trace.mjs';

const opt = options(process.argv.slice(2));
const exporter = braintrustExporter(opt.braintrust);
const { strategies, ...settings } = opt;
const root = fileURLToPath(new URL('../../target/sparring/', import.meta.url));
mkdirSync(root, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dir = mkdtempSync(join(root, stamp + '-'));
console.log('Sparring logs', dir);

const traces = [];
const launch = chromium.launch({
  headless: !opt.watch,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
let next = 0;
async function worker() {
  while (next < opt.games) {
    const n = next++;
    const config = { ...settings, batch_id: basename(dir), strategy: strategyAt(strategies, n), seed: (opt.seed + n) >>> 0, match_id: `match-${String(n + 1).padStart(4, '0')}-${randomUUID()}` };
    const trace = new MatchTrace(config);
    traces.push(trace);
    trace.write(dir);
    let failure;
    try {
      await play(await launch, config, trace, dir);
      if (!trace.match.result) throw new Error('Missing terminal game record');
    } catch (e) {
      failure = e;
      console.error(config.match_id, e.message);
    }
    trace.save(dir, failure);
    try { await exporter.match(trace); }
    catch (error) { console.error(config.match_id, error.message); process.exitCode = 1; }
  }
}
try {
  await Promise.all(Array.from({ length: Math.min(opt.parallel, opt.games) }, worker));
} finally {
  await launch.then(browser => browser.close(), () => {});
}
const summary = batchSummary(traces);
writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(summary);
if (summary.failures) process.exitCode = 1;
