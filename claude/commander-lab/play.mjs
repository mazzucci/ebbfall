// A whole game with a model as the commander (lab.mjs play): the system prompt is PROMPT.md, each turn's text the next
// user message, the conversation append-only (so the provider's prompt cache holds), the reply's JSON lines applied
// through `step`. The model is a brain (brain.mjs: provider-neutral); a turn is urgent (a `!!` line) or background (the
// heartbeat, `!` news), each with its own reasoning effort. Per call it records why, effort, latency, tokens, cost and
// the reply in calls.jsonl, counts the cost in the spend ledger, stops before the shared limit, and traces to
// Braintrust unless told not to.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { create, step } from './lab.mjs';
import { LabGame, readFile } from './game.mjs';
import { loadKey } from './keys.mjs';
import { makeBrain, parseModel, urgencyOf } from './brain.mjs';
import { Ledger } from './spend.mjs';
import { Tracer } from './trace.mjs';

export const PROMPT = new URL('./PROMPT.md', import.meta.url);
/** Consecutive failed calls before play stops (the game stays resumable). */
const FAILS_MAX = 3;

/** The efforts a game plays with: `effort` sets both; `effortUrgent`/`effortBackground` set one each; unset, `none`
 *  (terra at `none` on every turn won both Easy games of the Dec 16 bake-off, a first line at about 1.1 s). */
export const DEFAULT_EFFORT = 'none';
export const effortsOf = (opts) => ({ urgent: opts.effortUrgent ?? opts.effort ?? DEFAULT_EFFORT,
  background: opts.effortBackground ?? opts.effort ?? DEFAULT_EFFORT });
const effortName = (e) => e ?? 'default';

/** A turn's text as the user message: the lab's CLI pointers left out (the model has the rules as its system prompt and
 *  answers in the reply itself). */
export const userText = (output) => output.split('\n').filter(l => !/^(rules|answer): /.test(l)).join('\n');

const rows = (path) => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];

/** The conversation so far from a game directory: each turn's text and the reply to it. */
function history(dir) {
  const turns = rows(join(dir, 'turns.jsonl')), calls = rows(join(dir, 'calls.jsonl'));
  const input = [];
  for (const [i, t] of turns.entries()) {
    const c = calls.find(c => c.turn === i + 1);
    if (!c) return { input, last: t.output, turn: i + 1 };
    input.push({ role: 'user', content: userText(t.output) }, { role: 'assistant', content: c.reply });
  }
  return { input, last: null, turn: turns.length + 1 };
}

/** Play `dir` to its end with the model. Options: model ("openai:<id>"), effort or effortUrgent and effortBackground,
 *  trace (default true), the new game's settings when `dir` is new, and for tests: fetchImpl, keys {openai, braintrust},
 *  ledger, turns (a cap), log. */
export async function play(dir, opts = {}) {
  const { model } = parseModel(opts.model);
  const efforts = effortsOf(opts);
  const log = opts.log ?? ((s) => process.stdout.write(s));
  const key = opts.keys ? opts.keys.openai : loadKey('OPENAI_API_KEY');
  if (!key) throw Error('No OPENAI_API_KEY in ~/.config/ebbfall/openai.env');
  const traceKey = opts.trace === false ? null : (opts.keys ? opts.keys.braintrust : loadKey('BRAINTRUST_API_KEY'));
  const tracer = new Tracer({ key: traceKey, enabled: opts.trace !== false, fetchImpl: opts.traceFetch ?? opts.fetchImpl ?? fetch });
  const ledger = opts.ledger ?? new Ledger();
  const brain = makeBrain(opts.model, { keys: { openai: key }, fetchImpl: opts.fetchImpl ?? fetch });
  const instructions = readFileSync(PROMPT, 'utf8');

  let live = null;
  if (!existsSync(join(dir, 'game.json'))) {
    const r = create(dir, opts);
    live = r.live;
    log(r.output);
  }
  const file = readFile(join(dir, 'game.json'));
  live ??= LabGame.rebuild(file);
  const effortLabel = efforts.urgent === efforts.background ? effortName(efforts.urgent)
    : `urgent ${effortName(efforts.urgent)}, background ${effortName(efforts.background)}`;
  const label = `${dir} ${model} ${effortLabel}`;
  const settings = file.settings;
  tracer.startGame({ label, model, effort: effortLabel, ...settings });
  let { input, last, turn } = history(dir);
  if (last === null) throw Error(`${dir}: every turn has its reply already (the game is over or was played another way)`);

  let fails = 0, spent = 0, calls = 0, result = null, stopped = null;
  const maxTurns = opts.turns ?? Infinity;
  while (calls < maxTurns) {
    if (existsSync(join(dir, 'result.json'))) break;
    const user = { role: 'user', content: userText(last) };
    // urgent (a `!!` line) or background: the effort follows
    const why = urgencyOf(last);
    const effort = efforts[why];
    // the guard: this call's upper bound, from the whole conversation it sends
    const guard = ledger.check(brain.estimate({ instructions, input: [...input, user] }));
    if (!guard.ok) { stopped = guard.why; break; }
    const start = Date.now() / 1000;
    const r = await brain.reply({ instructions, input: [...input, user], effort, cacheKey: `ebbfall-lab-${tracer.gameId ?? 'game'}` });
    const end = Date.now() / 1000;
    const { tokens, cost, estimated, latency } = r;
    if (cost) ledger.add(label, cost, model);
    spent += cost;
    calls++;
    const row = { turn, model, why, effort: effortName(effort), status: r.status, latency, tokens,
      cost: Math.round(cost * 1e6) / 1e6, ...(estimated ? { estimated: true } : {}), reply: r.text,
      ...(r.error ? { error: r.error } : {}) };
    if (r.error || r.status !== 'completed') {
      fails++;
      appendFileSync(join(dir, 'calls.failed.jsonl'), JSON.stringify(row) + '\n');
      tracer.call({ turn, model, effort, why, input: user.content, reply: r.text, results: [], latency, tokens,
        cost, error: r.error ?? r.status, start, end });
      if (r.code === 'insufficient_quota' || fails >= FAILS_MAX) { stopped = `model calls failing: ${r.error ?? r.status}`; break; }
      continue;
    }
    fails = 0;
    appendFileSync(join(dir, 'calls.jsonl'), JSON.stringify(row) + '\n');
    const s = step(dir, r.text, live);
    live = s.live ?? live;
    const results = (s.patches ?? []).map(p => ({ line: p.line, ...(p.say !== undefined ? { said: true } : p.error ? { error: p.error }
      : p.refused ? { refused: p.refused } : { ok: true }) }));
    tracer.call({ turn, model, effort, why, input: user.content, reply: r.text, results, latency, tokens, cost, start, end });
    log(s.output);
    input.push(user, { role: 'assistant', content: r.text });
    last = s.output;
    turn++;
    if (s.done) { result = s.done; break; }
  }
  live?.lab?.free();
  tracer.endGame(result ?? { stopped: stopped ?? 'turn cap' }, { cost_usd: Math.round(spent * 1e6) / 1e6, calls });
  await tracer.flush();
  let counted;
  try { counted = `$${ledger.total().toFixed(4)}`; } catch { counted = 'the ledger unreadable'; }
  const note = `== ${model}: ${calls} calls, $${spent.toFixed(4)} this run, ${counted} counted of $${ledger.limit}`
    + (stopped ? ` | stopped: ${stopped}` : '') + (tracer.failures ? ` | ${tracer.failures} trace sends failed` : '') + '\n';
  log(note);
  return { result, stopped, calls, spent };
}

