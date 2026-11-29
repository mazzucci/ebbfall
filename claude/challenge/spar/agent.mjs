import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { claudeFlags } from '../lib/claude-flags.mjs';
import { seatTools } from './tools.mjs';

const mcp = fileURLToPath(new URL('../mcp.mjs', import.meta.url));
const names = seatTools.map(t => 'mcp__ebbfall__' + t.name);
const guide = readFileSync(new URL('../../PLAN_VOCAB.md', import.meta.url), 'utf8');
const vocabulary = guide.slice(guide.indexOf('## The plan code'), guide.indexOf('## Deltas and intents'));
export const newTokens = u => (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.output_tokens ?? 0);

// Usage is only known when a CLI call finishes. If it is missing, the remaining budget is unknown.
export function budgetPass(usage, total, ceiling) {
  if (!Number.isFinite(usage?.input_tokens) || !Number.isFinite(usage?.output_tokens)) return 'No token count returned. Keep the current plan.';
  if (total >= ceiling) return 'Token ceiling reached. Keep the current plan.';
  return null;
}

function run(argv, cwd, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', argv, { cwd, stdio: ['ignore','pipe','pipe'] });
    let out = '', err = '', expired = false;
    child.stdout.on('data', s => { out += s; });
    child.stderr.on('data', s => { err = (err+s).slice(-1000); });
    const timer = setTimeout(() => { expired = true; child.kill('SIGKILL'); }, timeout);
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); resolve({ out, err, code, expired }); });
  });
}

export function agent(config, cwd, state) {
  const session = randomUUID();
  let resume = false;
  function flags(round) {
    const transport = {
      type: 'stdio', command: process.execPath, args: [mcp],
      env: { EBBFALL_CHALLENGE_STATE: state, EBBFALL_SEAT_TOOLS: '1', EBBFALL_SEAT_ROUND: String(round) },
    };
    return claudeFlags(JSON.stringify({ mcpServers: { ebbfall: transport } }), names);
  }
  const system = `You play seat 0 as ${config.as} against the built-in ${config.vs} computer of the other faction.
Your executor uses Hard AI. You see only your frozen seat digest. The game pauses every ${config.decision} game seconds for up to ${config.deadline} wall seconds.
Submit exactly one order for the given round. Every order, including a pass, needs a short honest reason stating your intent.
Use fields="" and intents=[] to pass. At tick zero use opening fields only. On refusal correct it using a fresh request_id before the deadline.
Intents during play: attack sends the wave now, hold delays waves two minutes, pull recalls a wave, mass gathers a larger wave.
End your turn after acceptance.\n${vocabulary}`;
  return {
    session,
    async check() {
      const r = await run(['-p','Reply OK.', '--output-format','stream-json','--verbose','--no-session-persistence','--system-prompt','Reply OK.', ...flags(0)],cwd,90000);
      const rows = r.out.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
      const init = rows.find(m => m.subtype === 'init'), servers = init?.mcp_servers ?? [];
      if (r.code || !init || JSON.stringify([...init.tools].sort()) !== JSON.stringify([...names].sort()) ||
          servers.length !== 1 || servers[0].name !== 'ebbfall' || servers[0].status !== 'connected') throw new Error('Claude seat tool isolation check failed: '+r.err);
      return rows.find(m => m.type === 'result')?.usage;
    },
    async decide(update) {
      const text = `Match ${config.match_id}, round ${update.round}, tick ${update.tick}. Digest: ${JSON.stringify(update.digest)}`;
      const call = flag => run(['-p', text, '--output-format', 'json', flag, session, '--system-prompt', system,
        ...flags(update.round)], cwd, Math.max(1, update.expires - Date.now() + 1000));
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
        const error = new Error(`Claude call failed (exit ${r.code}): ${String(answer?.result || r.err || r.out).slice(-500)}`);
        error.usage = answer?.usage;
        throw error;
      }
      return answer.usage ?? null;
    },
  };
}
