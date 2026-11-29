#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { claudeFlags } from './lib/claude-flags.mjs';
import { runCli } from './spar/cli.mjs';
import { codexArgs, codexResult, prepareCodex } from './spar/codex.mjs';
import { validateAgent } from './spar/options.mjs';
import { braintrustExporter } from './spar/braintrust.mjs';
import { parseMatch, matchReview, matchInput, batchInput, batchReport } from './spar/review.mjs';

import { batchSummary } from './spar/trace.mjs';

async function ask(config, cwd, prompt) {
  let text;
  if (config.agent === 'codex') {
    const r = await runCli('codex', codexArgs({ ...config, cwd }), cwd, prompt, 300000);
    const result = codexResult(r.out);
    if (!r.expired && r.code === 0 && result.completed) text = result.message;
  } else {
    const args = ['-p', '--no-session-persistence', '--output-format', 'json',
      '--system-prompt', 'Review only the supplied Ebbfall evidence and follow the requested report format.',
      ...claudeFlags('{"mcpServers":{}}', [])];
    if (config.model) args.push('--model', config.model);
    const r = await runCli('claude', args, cwd, prompt, 300000);
    if (!r.expired && r.code === 0) {
      let answer;
      try { answer = JSON.parse(r.out); } catch { /* handled below */ }
      if (!answer?.is_error) text = answer?.result;
    }
  }
  if (typeof text !== 'string' || !text.trim()) throw new Error(config.agent + ' returned no successful coach report');
  return text.trim();
}

function save(path, text) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try { writeFileSync(temp, text.trimEnd() + '\n'); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
  console.log(path);
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    agent: { type: 'string', default: 'claude' }, model: { type: 'string' }, braintrust: { type: 'boolean' },
  } });
  if (positionals.length !== 1) throw new Error('Usage: coach.mjs <match.jsonl|batch directory> [--agent claude|codex] [--model NAME] [--braintrust]');
  validateAgent(values);
  const path = resolve(positionals[0]), batch = statSync(path).isDirectory();
  const files = batch ? readdirSync(path).filter(f => f.endsWith('.jsonl')).sort().map(f => join(path, f)) : [path];
  if (!files.length) throw new Error('Batch contains no match logs');
  const exporter = braintrustExporter(values.braintrust);
  const reviews = [];
  const temp = mkdtempSync(join(tmpdir(), 'ebbfall-coach-'));
  const cwd = join(temp, 'work');
  try {
    mkdirSync(cwd);
    if (values.agent === 'codex') Object.assign(values, prepareCodex(cwd, values.model));
    for (const file of files) {
      const trace = parseMatch(readFileSync(file, 'utf8'));
      const review = matchReview(trace.match, await ask(values, cwd, matchInput(trace)));
      const { report } = review;
      save(join(dirname(file), 'coach-' + basename(file, '.jsonl') + '.md'), report);
      reviews.push({ ...trace, report });
      try { await exporter.coach(trace, review); }
      catch (error) { console.error(trace.match.match_id, error.message); process.exitCode = 1; }
    }
    if (batch) {
      const start = Date.now();
      const report = batchReport(reviews, await ask(values, cwd, batchInput(reviews)));
      save(join(path, 'coach-batch.md'), report);
      await exporter.batch(reviews[0].match.settings.batch_id ?? basename(path), reviews.map(r => r.match),
        report, { matches: reviews.length, ...batchSummary(reviews) }, start, Date.now());
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
