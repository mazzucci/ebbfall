import { runCli } from './cli.mjs';
import { codexArgs, codexResult, prepareCodex } from './codex.mjs';
import { directives } from './strategy.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { claudeFlags } from '../lib/claude-flags.mjs';
import { seatTools } from './tools.mjs';

const mcp = fileURLToPath(new URL('../mcp.mjs', import.meta.url));
const names = seatTools.map(t => 'mcp__ebbfall__' + t.name);
const guide = readFileSync(new URL('../../PLAN_VOCAB.md', import.meta.url), 'utf8');
const vocabulary = guide.slice(guide.indexOf('## The plan code'), guide.indexOf('## Deltas and intents'));
export function newTokens(usage) {
  const uncached = Math.max(0, (usage?.input_tokens ?? 0) - (usage?.cached_input_tokens ?? 0));
  return uncached + (usage?.cache_creation_input_tokens ?? 0) + (usage?.output_tokens ?? 0);
}

// Usage is only known when a CLI call finishes. If it is missing, the remaining budget is unknown.
export function budgetPass(usage, total, ceiling) {
  if (!Number.isFinite(usage?.input_tokens) || !Number.isFinite(usage?.output_tokens)) return 'No token count returned. Keep the current plan.';
  if (total >= ceiling) return 'Token ceiling reached. Keep the current plan.';
  return null;
}

export function agent(config, cwd, socket) {
  const session = randomUUID();
  let resume = false;
  function transport(round) {
    return {
      type: 'stdio', command: process.execPath, args: [mcp],
      env: { EBBFALL_SEAT_SOCKET: socket, EBBFALL_SEAT_TOOLS: '1', EBBFALL_SEAT_ROUND: String(round) },
    };
  }
  const modelArgs = config.model ? ['--model', config.model] : [];
  function flags(round) {
    return [...modelArgs, ...claudeFlags(JSON.stringify({ mcpServers: { ebbfall: transport(round) } }), names)];
  }
  const system = `You play seat 0 as ${config.as} against the built-in ${config.vs} computer of the other faction.
Your executor uses Hard AI. You see only your frozen seat digest. The game pauses ${config.decide === 'events' ? `on key events, at least ${config.decision}s apart, or after ${Math.max(config.checkin, config.decision)}s without a decision` : `every ${config.decision} game seconds`} for up to ${config.deadline} wall seconds.
Submit exactly one order for the given round. Every order, including a pass, needs a short honest reason stating your intent.
Use fields="" and intents=[] to pass. At tick zero use opening fields only. On refusal correct it using a fresh request_id before the deadline.
Intents during play: attack sends the wave now, hold delays waves two minutes, pull recalls a wave, mass gathers a larger wave.
Use only read_state, submit_order and wait_for_update. End your turn after acceptance.\n${vocabulary}\n${directives[config.strategy ?? 'free']}`;
  const decisionText = u => `Match ${config.match_id}, round ${u.round}, tick ${u.tick} (${u.trigger?.join(', ')}). Digest: ${JSON.stringify(u.digest)}`;
  if (config.agent === 'codex') {
    const backend = prepareCodex(cwd, config.model, transport(0));
    let thread;
    return {
      model: backend.model, effort: config.effort ?? backend.defaultEffort,
      get session() { return thread ?? null; },
      async decide(u) {
        const server = transport(u.round);
        const args = codexArgs({ ...config, ...backend, cwd, transport: server, thread, instructions: system });
        const r = await runCli('codex', args, cwd, decisionText(u), Math.max(1, u.expires - Date.now() + 1000));
        const result = codexResult(r.out, server, r.expired);
        thread ??= result.thread;
        if (!r.expired && (r.code || !result.completed || !thread || (result.thread && result.thread !== thread))) {
          throw Object.assign(new Error(`Codex seat call failed (exit ${r.code}). Check CLI access and model settings.`), { usage: result.usage });
        }
        return result.usage ?? null;
      },
    };
  }
  return {
    session,
    async check() {
      const r = await runCli('claude', ['-p', '--output-format','stream-json','--verbose','--no-session-persistence','--system-prompt','Reply OK.', ...flags(0)],cwd,'Reply OK.',90000);
      const rows = r.out.trim().split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
      const init = rows.find(m => m.subtype === 'init'), servers = init?.mcp_servers ?? [];
      if (r.code || !init || JSON.stringify([...init.tools].sort()) !== JSON.stringify([...names].sort()) ||
          servers.length !== 1 || servers[0].name !== 'ebbfall' || servers[0].status !== 'connected') throw new Error('Claude seat tool isolation check failed');
      this.model = init.model ?? config.model;
      return rows.find(m => m.type === 'result')?.usage;
    },
    async decide(update) {
      const call = flag => runCli('claude', ['-p', '--output-format', 'json', flag, session, '--system-prompt', system,
        ...flags(update.round)], cwd, decisionText(update), Math.max(1, update.expires - Date.now() + 1000));
      let r = await call(resume ? '--resume' : '--session-id');
      // A deadline can kill the very first process before it persists the session.
      if (resume && r.code && /no conversation found|session .*not found/i.test(r.out + r.err) && Date.now() < update.expires) {
        r = await call('--session-id');
      }
      resume = true;
      if (r.expired) return null;
      let answer;
      try { answer = JSON.parse(r.out); } catch { /* A failed CLI may only write stderr. */ }
      if (r.code || !answer || answer.is_error) {
        const error = new Error(`Claude call failed (exit ${r.code})`);
        error.usage = answer?.usage;
        throw error;
      }
      return answer.usage ?? null;
    },
  };
}
