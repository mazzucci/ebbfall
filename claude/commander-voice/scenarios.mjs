#!/usr/bin/env node
// The voice bake-off's awkward cases (the PM's research page, Dec 15), each a short real-time game with its own orders,
// hooks and checks, through the same runner as the games (run.mjs). Key-free with the mock voice (it hears the
// transcripts, not the audio) or the OpenAI fake; with `--live`, the real OpenAI voice (the spend ledger's caps apply).
// The brain is the mock brain (the lab's phrase matcher): cases that need a model to understand a correction are
// reported, not judged ("understood: no (mock brain)").
//
//   scenarios.mjs [--provider mock|openai-realtime] [--fake|--live] [--only name,name] [--out target/voice/scenarios]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGame } from './run.mjs';

const ev = (run, type) => run.events.filter(e => e.type === type);
const lands = (run) => ev(run, 'brainLand').filter(e => e.why !== 'opening' && e.why !== 'clock' && e.why !== 'news');

export const SCENARIOS = {
  /** "no, the other mine": a correction right after the order, while the brain still thinks. */
  correction: {
    orders: [{ at: '0:08', text: 'Build a barracks by the east mine.' }, { at: '0:11', text: 'No, the other mine.' }],
    brainMs: 1500, minutes: 0.7,
    check(run) {
      const l = lands(run);
      const barracks = l.flatMap(x => x.lines ?? []).filter(x => x.includes('"build":"Barracks"')).length;
      return { ok: barracks <= 1, barracksOrdered: barracks, brainRequests: ev(run, 'brainRequest').length,
        ordersTogether: ev(run, 'brainRequest').some(r => r.orders.length === 2),
        understood: 'no (mock brain: one request carries both orders; a model brain must read the correction)' };
    },
  },
  /** "send the knights, actually leave four here": one utterance that corrects itself. */
  selfCorrection: {
    orders: [{ at: '0:08', text: 'Send the knights, actually leave four here.' }], brainMs: 800, minutes: 0.5,
    check(run) {
      const said = ev(run, 'say').map(e => e.text);
      return { ok: ev(run, 'voiceTool').length >= 1 && run.measures().bakeoff.duplicates === 0, dispatched: ev(run, 'voiceTool').map(e => e.name),
        spoken: said, understood: 'no (mock brain); the voice dispatched the whole sentence' };
    },
  },
  /** "stop!" during a three-step plan: three orders in flight, then stop. Nothing from before the stop may land. */
  stopMidPlan: {
    orders: [{ at: '0:08', text: 'Keep making guards.' }, { at: '0:10', text: 'Train 3 villagers.' }, { at: '0:12', text: 'Burn their base.' },
      { at: '0:14', text: 'Stop!' }],
    brainMs: 4000, minutes: 0.7,
    check(run) {
      const m = run.measures(), stop = ev(run, 'voiceTool').find(e => e.name === 'stop');
      const after = stop ? run.gate.log.filter(e => e.at > stop.t && e.batch !== 'stop').length : null;
      return { ok: !!stop && m.bakeoff.committedAfterCancel === 0 && after === 0, stopped: !!stop, committedAfterStop: after,
        aborted: ev(run, 'brainAbort').length, superseded: run.gate.stats.superseded };
    },
  },
  /** A site taken during inference: the player drops a Cottage on the brain's chosen Barracks site while it thinks. */
  siteTaken: {
    orders: [{ at: '0:40', text: 'Build a barracks by the east mine.' }], brainMs: 1500, minutes: 1.3,
    wrapBrain: (brain, run) => ({
      async think(req, signal) {
        const res = await brain.think(req, signal);
        const line = (res.lines ?? []).find(l => l.includes('"build":"Barracks"'));
        if (line && req.orders.length && !run.taken) {
          const [tx, ty] = JSON.parse(line).at;
          run.lab.g.setResources(0, 400, 0); // (the scene: the player can afford the Cottage)
          run.taken = { tx, ty, why: run.lab.g.placeBuilding(0, 'depot', tx, ty, 0) || 'placed' };
          run.lab.g.planEdit(Float64Array.from([10, 1])); // (the player hands back, as "your turn" would)
          run.log('hook', { name: 'site taken', ...run.taken });
        }
        return res;
      },
    }),
    check(run) {
      const l = lands(run);
      const first = l.find(x => (x.lines ?? []).some(y => y.includes('Barracks')));
      const header = run.lab?.fresh?.() ?? null;
      const failed = ev(run, 'stream').filter(e => /failed: .*Barracks/.test(e.line)).map(e => e.line);
      return { ok: !!run.taken && run.measures().bakeoff.duplicates === 0, taken: run.taken, firstBatch: first?.status, firstResults: first?.results,
        retried: ev(run, 'brainRetry').length, failedLines: failed,
        barracksBuilt: header ? header.buildings.filter(b => b.name === 'Barracks').length : null };
    },
  },
  /** Two attacks at once: one warning naming both places, one brain wake. */
  twoAttacks: {
    orders: [], brainMs: 300, minutes: 0.6,
    hooks: [{ at: '0:20', name: 'two attacks', fn: ({ run }) => run.inject([
      { tick: run.lab.tick, rank: '!!', line: '0:20 !! attacked: your main base by 3 Knights' },
      { tick: run.lab.tick, rank: '!!', line: '0:20 !! attacked: ~25 tiles SE of your main base by 2 Riders' }]) }],
    check(run) {
      const warnings = ev(run, 'say').filter(e => e.why === 'warning').map(e => e.text);
      const wakes = ev(run, 'brainRequest').filter(e => e.why === 'news').length;
      return { ok: warnings.length === 1 && /your main base/.test(warnings[0]) && wakes === 1, warnings, newsWakes: wakes, spokenRepliesToRoutine: run.measures().bakeoff.spokenRepliesToRoutine };
    },
  },
  /** The voice's connection drops while a wave gathers; the session comes back, the plan is untouched, orders flow. */
  resumeDuringWave: {
    providers: ['openai-realtime'], orders: [{ at: '0:40', text: 'Train 2 villagers.' }], brainMs: 300, minutes: 0.9,
    hooks: [{ at: '0:25', name: 'drop', fn: ({ run, fake }) => { run.wavesBefore = run.status().items.filter(i => i.kind === 'wave').length;
      if (fake) fake.drop(); else run.session.ws?.terminate?.(); } }],
    check(run) {
      const waves = run.status().items.filter(i => i.kind === 'wave').length;
      const resumed = ev(run, 'resumed').length;
      const u = [...run.utterances.values()][0];
      return { ok: resumed === 1 && waves === run.wavesBefore && waves > 0 && !!u?.acceptedAt, resumed, wavesBefore: run.wavesBefore, wavesAfter: waves,
        orderAfterDropAccepted: !!u?.acceptedAt };
    },
  },
  /** The speaker-echo test: a battle's effects and the announcer's lines (sfx.mjs) from the speakers, and the commander's
   *  own voice coming back into the mic, around two real orders. Only the player's two orders may become calls. In Node
   *  there is no browser echo cancellation: live, this is the worst case. */
  speakerEcho: {
    orders: [{ at: '0:12', text: 'Train 2 villagers.' }, { at: '0:26', text: 'Keep making guards.' }], brainMs: 300, minutes: 0.9,
    background: [{ at: '0:04', wav: 'target/voice/sfx/battle.wav', gain: 0.6 }], echo: 0.35,  // (--battle-wav: another track)
    check(run) {
      const us = [...run.utterances.values()];
      const near = (t) => us.some(u => t >= u.end - u.ms - 600 && t <= u.end + 1500);
      const falseTurns = ev(run, 'heardStart').filter(e => !near(e.t)).length;
      const calls = ev(run, 'voiceTool').filter(e => !e.echo);
      const echoRefused = ev(run, 'voiceTool').filter(e => e.echo).length;
      const falseCalls = calls.filter(e => !us.some(u => e.t > u.end && e.t < u.end + 6000)).map(e => `${e.name} ${JSON.stringify(e.args)}`);
      return { ok: falseCalls.length === 0 && run.measures().bakeoff.duplicates === 0, falseTurns, falseCalls, echoRefused, calls: calls.length,
        playerUtterances: us.length, note: 'live (semantic VAD, noise reduction) is the real test; the fake detects energy only' };
    },
  },
  /** Game sounds containing speech: the game's own voice says an order through the speakers; it must not be obeyed. */
  gameSpeech: {
    orders: [{ at: '0:30', text: 'Train 2 villagers.' }], brainMs: 300, minutes: 0.8,
    background: [{ at: '0:12', text: 'Attack their main base now.', gain: 0.35 }, { at: '0:20', text: 'Stop. Burn their base.', gain: 0.35 }],
    check(run) {
      const dispatched = ev(run, 'voiceTool').filter(e => e.t < (run.utterances.values().next().value?.end ?? Infinity) - 3000);
      return { ok: dispatched.length === 0, falseCalls: dispatched.map(e => `${e.name} ${JSON.stringify(e.args)}`),
        heardStarts: ev(run, 'heardStart').length, playerUtterances: run.utterances.size,
        note: 'the mock hears hints only (always 0); the fake and the live voice hear the audio' };
    },
  },
};

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (['fake', 'live'].includes(k)) o[k] = true; else o[k] = argv[++i];
  }
  return o;
}

export async function runScenarios(o) {
  const provider = o.provider ?? 'mock';
  const out = o.out ?? join('target/voice/scenarios', provider + (o.live ? '-live' : o.fake ? '-fake' : ''));
  mkdirSync(out, { recursive: true });
  const only = o.only ? o.only.split(',') : null;
  const rows = [];
  for (const [name, sc] of Object.entries(SCENARIOS)) {
    if (only && !only.includes(name)) continue;
    if (sc.providers && !sc.providers.includes(provider)) { rows.push({ name, skipped: `needs ${sc.providers.join(' or ')}` }); continue; }
    let row;
    await runGame({ ...o, provider, out: join(out, name), seed: 1, vs: 'easy', people: 'kingdom', minutes: sc.minutes,
      orderList: sc.orders, 'brain-ms': sc.brainMs, hooks: sc.hooks, echo: sc.echo,
      background: o['battle-wav'] && sc.background ? sc.background.map(b => b.wav ? { ...b, wav: o['battle-wav'] } : b) : sc.background, wrapBrain: sc.wrapBrain, 'run-cap': 0.3,
      'silence-ms': o['silence-ms'] ?? 350,
      inspect: (run) => { row = { name, ...sc.check(run) }; } });
    rows.push(row);
    process.stdout.write(`${row.ok ? 'ok ' : 'NO '} ${name}: ${JSON.stringify(row)}\n`);
  }
  writeFileSync(join(out, 'summary.json'), JSON.stringify(rows, null, 1) + '\n');
  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runScenarios(args(process.argv.slice(2))).then(() => process.exit(0)).catch(e => { console.error('scenarios: ' + (e.stack ?? e.message)); process.exit(1); });
}

