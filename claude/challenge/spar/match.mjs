import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { agent, budgetPass, newTokens } from './agent.mjs';

function start(config, socket, token, trace) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs',import.meta.url))], {
    env: { ...process.env, EBBFALL_SEAT_SOCKET: socket, EBBFALL_SPARRING_AUTH: token, EBBFALL_SPARRING: JSON.stringify(config), EBBFALL_CHALLENGE_STDIN_EXIT: '1' },
    stdio: ['pipe','pipe','inherit'],
  });
  let ended;
  const terminal = new Promise(resolve => { ended = resolve; });
  child.once('close', () => ended(false));
  const ready = new Promise((ok,no) => {
    const timer = setTimeout(() => no(new Error('Server did not start')), 20000);
    child.once('error', no);
    child.once('close', code => { clearTimeout(timer); no(new Error('Server exited '+code)); });
    createInterface({ input: child.stdout }).on('line', line => {
      const m = JSON.parse(line);
      if (m.ready) { clearTimeout(timer); ok(m); }
      if (m.event) {
        trace.event(m.event.kind,m.event.data,m.event.at);
        if (m.event.data.type === 'ebbfall:end') ended(true);
      }
    });
  });
  return { child, ready, terminal };
}

export async function play(browser, config, trace, dir) {
  const temp = mkdtempSync(join(tmpdir(), 'ebbfall-seat-'));
  const cwd = join(temp, 'work'), socket = join(temp, 'seat.sock');
  mkdirSync(cwd);
  const token = randomBytes(24).toString('hex');
  const { child, ready, terminal } = start(config, socket, token, trace);
  let page;
  const usageByRound = new Map();
  try {
    const { port, url } = await ready;
    const api = async (name, body) => {
      const res = await fetch(`http://127.0.0.1:${port}/claude/api/${name}`, { method: body ? 'POST' : 'GET',
        headers: { 'x-challenge-token': token, 'content-type':'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(65000) });
      const result = await res.json();
      if (!result.ok) throw new Error(result.error ?? 'Challenge API failed');
      return result;
    };
    const model = config.stub ? null : agent(config,cwd,socket);
    trace.match.session_id = model?.session ?? null;
    trace.match.preflight_usage = await model?.check?.() ?? null;
    if (model?.model) trace.match.settings.model = model.model;
    if (model?.effort) trace.match.settings.effort = model.effort;
    trace.match.new_tokens = newTokens(trace.match.preflight_usage);
    let budgetReason = model?.check ? budgetPass(trace.match.preflight_usage, trace.match.new_tokens, config.ceiling) : null;
    page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    // The browser never navigates to a credential-bearing URL.
    await page.route(new URL('/claude/api/**', url).href, route => route.continue({
      headers: { ...route.request().headers(), 'x-challenge-token': token },
    }));
    await page.goto(url);
    // Wait for the authenticated parent/iframe handshake before pressing the ordinary Start button.
    let seq = 0;
    const until = Date.now()+90000;
    for (;;) {
      const poll = await api('events?after='+seq+'&wait=2');
      if (poll.events.some(e => e.data.type === 'ebbfall:ready')) break;
      if (Date.now() >= until) throw new Error('Game handshake timed out');
      seq = poll.seq;
    }
    await page.frameLocator('#game').locator('#btnStart').click({ timeout: 30000 });
    let cursor = 0, last = Date.now();
    for (;;) {
      const u = await api('tool',{ tool: 'wait_for_update', after_cursor: cursor, timeout_s: 5 });
      if (u.kind === 'timeout') {
        if (Date.now()-last > (config.deadline+90)*1000) throw new Error('Game stopped publishing decisions');
        continue;
      }
      cursor = u.cursor;
      if (u.kind === 'end') {
        if (u.result === 'interrupted') throw new Error('Game ended before victory or cap');
        if (!await terminal) throw new Error('Server exited before logging the result');
        break;
      }
      // Keep completed rounds on disk even if the operator interrupts a long model call.
      trace.write(dir);
      if (u.expires > Date.now()) {
        if (model && !budgetReason) {
          let usage;
          try {
            usage = await model.decide(u);
          } catch (error) {
            usage = error.usage;
            throw error;
          } finally {
            trace.match.session_id = model.session;
            usageByRound.set(u.round, usage ?? null);
            const decision = trace.decisions.find(d => d.round === u.round);
            if (decision) decision.usage = usage ?? null;
            trace.match.new_tokens += newTokens(usage);
            budgetReason = budgetPass(usage, trace.match.new_tokens, config.ceiling);
          }
        } else {
          const budget = !!model;
          if (budget) trace.match.budget_pass_reason = budgetReason;
          const opening = !budget && u.round === 1;
          await api('tool', { tool: 'submit_order', match_id: config.match_id, round: u.round,
            request_id: (budget ? 'budget-' : 'stub-') + u.round, fields: opening ? '1.w99' : '', intents: [],
            ...(budget && { actor: 'budget' }), reason: budget ? budgetReason :
              opening ? 'Build up my mining crew.' : 'Keep the current plan.' });
        }
      }
      last = Date.now();
    }
    // HTTP and the server's stdout are separate pipes. Drain stdout through process close before finalizing the log.
  } finally {
    await page?.close().catch(() => {});
    const closed = child.exitCode !== null || child.signalCode ? Promise.resolve() : new Promise(ok => child.once('close',ok));
    child.kill('SIGTERM');
    await closed;
    for (const d of trace.decisions) d.usage = usageByRound.get(d.round) ?? null;
    rmSync(temp,{ recursive:true, force:true });
  }
}
