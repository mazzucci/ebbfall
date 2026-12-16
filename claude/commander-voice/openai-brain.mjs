// An OpenAI text model as the voice commander's brain (brain.js's interface), through the Responses API: the text
// commander's rules (claude/commander-lab/PROMPT.md, the lab's section swapped for this one) as instructions, the turn
// as the lab renders it (header and plan, render.mjs) with the player's orders, the news and any refusals as input,
// and strict structured output: {lines: [JSON line], say: text}. Server side only (the key). Stateless: each request
// carries what it needs; the instructions stay the same, so they cache.
//   POST https://api.openai.com/v1/responses  (developers.openai.com/api/docs/guides/text, structured outputs)
import { readFileSync } from 'node:fs';
import { headerLines, planLines } from '../commander-lab/render.mjs';

/** Per 1M tokens: input, cached input, output (developers.openai.com/api/docs/pricing, Dec 16, 2026). */
export const TEXT_PRICES = {
  'gpt-6-luna': { in: 0.10, cached: 0.01, out: 0.50 },
  'gpt-6.1-terra': { in: 1.00, cached: 0.05, out: 5.00 },
  'gpt-6.2-sol': { in: 2.00, cached: 0.10, out: 10.00 },
  'gpt-6.3-astra': { in: 8.00, cached: 0.40, out: 40.00 },
};

const BRAIN_RULES = `## How you are called

You plan for a player who talks to a voice assistant; it hands you their words. You are called when the player gives
an order (their words, transcribed from speech: expect spoken numbers and small errors), on urgent news, and every 60
game-seconds. Answer with "lines" (the JSON lines below, one object each; empty when nothing should change) and "say"
(one short sentence the player hears only when you could not do what they asked or they asked a question; else "").
Several orders arrive in order: a later one may correct an earlier one ("no, the other mine"). Use item ids from the
"next id" up, never one in use; ids from 60000 up are the voice's own orders, never yours. Place words from the news ("your expansion", "~20 tiles NE of your main base") are not
mine roles: a mine field takes "your main", "your natural", "their main", "their natural" or a mine id; a point takes a
tile [tx, ty] or one of those roles.`;

export function brainInstructions(rules) {
  const kept = rules.split(/^(?=## )/m).filter(s => !/^## Lab play\b/.test(s)).map(s => s.trimEnd());
  return [...kept, BRAIN_RULES].join('\n\n') + '\n';
}

const SCHEMA = { type: 'object', additionalProperties: false, required: ['lines', 'say'],
  properties: { lines: { type: 'array', items: { type: 'string' } }, say: { type: 'string' } } };

/** The request's text: the orders, the news, refusals to fix, the header, the plan and the next free id. */
export function brainInput(req, nextId) {
  const out = [];
  if (req.orders.length) out.push('orders (oldest first):', ...req.orders.map(o => `  "${o.text}"`));
  else out.push(`no order: ${req.why === 'clock' ? 'your minute' : req.why === 'news' ? 'urgent news' : 'the game starts'}`);
  if (req.retry?.length) out.push('refused last time (fix these):', ...req.retry.map(r => '  ' + r));
  if (req.voiceOrders?.length) {
    out.push('edits the voice made (review each against the player\'s words; amend with a replace or a cancel if wrong):',
      ...req.voiceOrders.map(v => `  "${v.heard}" -> ${v.lines.join(' ')} (${v.results.join('; ')})`));
  }
  if (req.news.length) out.push('news:', ...req.news.slice(-20).map(n => '  ' + n));
  out.push(...headerLines(req.header), ...planLines(req.status), `next id: ${nextId}`);
  return out.join('\n');
}

/** The output text of a Responses API reply. */
function outputText(j) {
  if (typeof j.output_text === 'string') return j.output_text;
  for (const o of j.output ?? []) for (const c of o.content ?? []) if (c.type === 'output_text') return c.text;
  return '';
}

/** A text model's prices; a model with none is refused (never charged as free). */
export function textPrice(model) {
  const p = TEXT_PRICES[model];
  if (!p) throw Error(`no price for "${model}" (priced: ${Object.keys(TEXT_PRICES).join(', ')}): add it before using it`);
  return p;
}

export function textCost(model, u) {
  const p = textPrice(model);
  if (!u) return 0;
  const cached = u.input_tokens_details?.cached_tokens ?? 0;
  return ((u.input_tokens - cached) * p.in + cached * p.cached + u.output_tokens * p.out) / 1e6;
}

/** A request's cost when no usage came back (aborted or failed): its text as tokens at the full input price (about
 *  4 characters a token) and 300 output tokens. Charged, never assumed free. */
export function estimateCost(model, body) {
  const p = textPrice(model);
  return ((body.instructions.length + body.input.length) / 4 * p.in + 300 * p.out) / 1e6;
}

export class OpenAIBrain {
  /**
   * @param {object} o  @param {string} o.model e.g. gpt-6-luna  @param {string} o.apiKey (server side)
   * @param {string} o.rules PROMPT.md's text  @param {string} [o.effort] reasoning effort, when the model takes one
   * @param {Function} [o.fetch]  @param {string} [o.api]
   */
  constructor({ model, apiKey, rules, effort, fetch = globalThis.fetch, api = 'https://api.openai.com' }) {
    if (!apiKey) throw Error('openai brain: needs apiKey (server side)');
    textPrice(model); // (an unpriced model would be charged as free: refused at startup)
    Object.assign(this, { model, apiKey, effort, fetchFn: fetch, api });
    this.instructions = brainInstructions(rules ?? readFileSync(new URL('../commander-lab/PROMPT.md', import.meta.url), 'utf8'));
    this.nextId = 1;
  }

  async think(req, signal) {
    // (ids from 60000 up are the voice's own orders: the brain counts below them)
    const used = [...(req.status?.items ?? []).map(i => i.id), ...(req.status?.recent ?? []).map(i => i.id)].filter(i => i < 60000);
    this.nextId = Math.max(this.nextId, ...used.map(i => i + 1));
    const body = { model: this.model, instructions: this.instructions, input: brainInput(req, this.nextId), store: false,
      max_output_tokens: 4000, text: { format: { type: 'json_schema', name: 'plan_edits', strict: true, schema: SCHEMA } } };
    if (this.effort) body.reasoning = { effort: this.effort };
    // (aborted or failed: the error carries the estimate, for the ledger)
    const charged = (e) => Object.assign(e, { costUsd: estimateCost(this.model, body), estimated: true, model: this.model });
    let r, j;
    try {
      r = await this.fetchFn(`${this.api}/v1/responses`, { method: 'POST', signal, body: JSON.stringify(body),
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' } });
      j = await r.json();
    } catch (e) { throw charged(e); }
    if (!r.ok) throw charged(Error(`openai brain: ${r.status} ${String(j?.error?.code ?? j?.error?.type ?? '').slice(0, 60)}`));
    let out;
    try { out = JSON.parse(outputText(j)); } catch { out = { lines: [], say: '' }; }
    const lines = Array.isArray(out.lines) ? out.lines.filter(l => typeof l === 'string') : [];
    // ids the model used are taken from here on, even if refused
    for (const l of lines) { try { const id = JSON.parse(l).id; if (Number.isInteger(id) && id < 60000) this.nextId = Math.max(this.nextId, id + 1); } catch { /* not JSON */ } }
    return { lines, says: out.say ? [out.say] : [], usage: j.usage ?? null, model: this.model,
      costUsd: j.usage ? textCost(this.model, j.usage) : estimateCost(this.model, body), estimated: !j.usage };
  }
}
