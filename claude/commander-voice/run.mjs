#!/usr/bin/env node
// A voice commander game in real time (README.md): the runner (runner.mjs), the player agent's mouth speaking timed
// orders (mouth.mjs, tts.mjs), the commander's voice, the soundtrack, an optional browser view, and the measures.
//
//   run.mjs --out <dir> [--seed 1] [--vs easy|medium|hard] [--people kingdom|expedition] [--map ID]
//           [--provider mock|gemini-live] [--fake] [--live --key-file <path>] [--orders <file>] [--minutes 30]
//           [--no-tts] [--viewer <port>] [--wait-viewer]
//
// gemini-live runs against the local fake (`--fake`: its "model" answers each utterance with the mock's lines, so the
// real client, framing and voice detection are exercised) or, only with `--live` and an explicit `--key-file`, against
// Google. Nothing here looks for a key anywhere else.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VoiceRun } from './runner.mjs';
import { Mouth, secondsOf } from './mouth.mjs';
import { readWav, renderClips, Tts, VOICES, wavBytes } from './tts.mjs';
import { resample } from '../../src/client/commander/voice/pcm.js';
import { mix, Speaker, Track } from './soundtrack.mjs';
import { startFakeGemini } from './fake-gemini.mjs';
import { route } from '../../src/client/commander/voice/mock.js';
import { startFakeOpenAI } from './fake-openai.mjs';
import { braintrustKey, openaiKey } from './key.mjs';
import { redact } from '../commander-lab/keys.mjs';
import { priceOf } from '../../src/client/commander/voice/server.js';
import { Tracer } from './trace.mjs';
import { Spend } from './spend.mjs';
import data from '../../src/engine/pkg/data.js';
import { clock } from '../commander-lab/game.mjs';

const ORDERS = new URL('./orders/', import.meta.url);

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (['fake', 'live', 'no-tts', 'wait-viewer', 'quiet', 'push-to-talk', 'trace', 'no-trace', 'news-response', 'direct', 'no-direct', 'wide', 'fast-stop', 'aware'].includes(k)) o[k] = true;
    else o[k] = argv[++i];
  }
  return o;
}

/** The fakes' "voice": it cannot hear, so it reads the utterance the runner just logged (a stand-in for recognition)
 *  and routes it as the voice instructions say (mock.js `route`); the app's own lines ("Say exactly ...") it says. */
function fakeVoice(run, provider, silent = false) {
  const quoted = (s) => /Say exactly this, nothing more: "(.*)"/.exec(s ?? '')?.[1];
  if (provider === 'openai-realtime') {
    return async (api, { response }) => {
      const line = quoted(response.instructions);
      if (line) { await api.speak(line, Math.min(3000, 60 * line.length)); return; }
      if (!(response.output_modalities ?? ['audio']).includes('audio') || !run.lastUtterance) return;
      const [call, words] = route(run.lastUtterance.text, { direct: run.o.direct, wide: run.o.wide });
      api.call(call.name, call.args);
      if (!silent) await api.speak(words, Math.min(3000, 60 * words.length));
    };
  }
  return async (api, why) => {
    const line = why.kind === 'text' ? quoted(why.text) : null;
    if (line) { await api.speak(line, Math.min(3000, 60 * line.length)); return; }
    if (why.kind !== 'speech' || !run.lastUtterance) return;
    const [call, words] = route(run.lastUtterance.text);
    api.toolCall(call.name, call.args);
    await api.speak(words, Math.min(3000, 60 * words.length));
  };
}

/** Run one game; resolves with the run, its measures and the files written. */
export async function runGame(o) {
  const out = o.out ?? 'target/voice/run';
  mkdirSync(out, { recursive: true });
  const provider = o.provider ?? 'mock';
  const capTicks = Math.round(Number(o.minutes ?? 30) * 60 * 30);
  const people = o.people ?? 'kingdom';
  const orders = (o.orderList ?? JSON.parse(readFileSync(o.orders ?? new URL(`${people}.json`, ORDERS), 'utf8')).orders)
    .map(x => ({ ...x, tick: secondsOf(x.at) * 30 })).filter(x => x.tick < capTicks).sort((a, b) => a.tick - b.tick);
  const tts = !o['no-tts'];
  // the player's clips, at the provider's input rate (16 kHz for both the mock and Gemini), kept with their transcripts
  const rate = provider === 'openai-realtime' ? 24000 : 16000;
  const { clips, kind } = await renderClips(orders.map(x => x.text), { dir: 'target/voice/clips', rate });
  if (tts && kind === 'noise') console.error('voice: no local TTS (claude/commander-voice/setup-tts.sh): noise stand-ins');
  if (!tts && kind !== 'noise') { /* (clips were rendered with the TTS; --no-tts only silences the commander) */ }
  // scenario hooks: [{at, fn, name}] at game times; background speech in the room: [{at, text, gain}]
  const hooks = (o.hooks ?? []).map(h => ({ ...h, tick: secondsOf(h.at) * 30 })).sort((a, b) => a.tick - b.tick);
  // (--battle <wav>: the game's sound effects, no announcer, looping into the mic from 0:05 for the whole game)
  const battle = o.battle ? [{ at: '0:05', wav: o.battle, gain: Number(o['battle-gain'] ?? 0.35), loop: true }] : [];
  const bg = [...(o.background ?? []), ...battle].map(b => ({ ...b, tick: secondsOf(b.at) * 30 })).sort((a, b) => a.tick - b.tick);
  // (a background is spoken text in the commander's voice, or a WAV: the game's battle sound from sfx.mjs)
  const spokenBg = bg.filter(b => !b.wav);
  const rendered = spokenBg.length ? (await renderClips(spokenBg.map(b => b.text), { dir: 'target/voice/clips', rate, voice: VOICES.commander })).clips : [];
  const bgClips = bg.map(b => {
    if (!b.wav) return rendered[spokenBg.indexOf(b)];
    const w = readWav(b.wav);
    return { text: b.wav, pcm: resample(w.pcm, w.rate, rate), rate };
  });
  const cmdVoice = tts && provider === 'mock' && Tts.available(VOICES.commander) ? new Tts(VOICES.commander) : null;
  if (cmdVoice) await cmdVoice.ready;

  const viewer = o.viewer ? await (await import('./viewer.mjs')).startViewer({ port: Number(o.viewer) }) : null;
  if (viewer) {
    console.error(`voice: viewer at ${viewer.url}`);
    if (o.onViewer) await o.onViewer(viewer.url);
    if (o['wait-viewer']) while (!viewer.clients) await new Promise(r => setTimeout(r, 100));
  }
  if (o.ready) await o.ready();

  let fake = null, providerOpts = {}, spend = null;
  const secrets = [];
  let run;
  if (provider === 'gemini-live' || provider === 'openai-realtime') {
    const { WebSocket } = await import('ws');
    if (o.fake) {
      fake = provider === 'gemini-live' ? await startFakeGemini({ respond: (api, why) => fakeVoice(run, provider)(api, why) })
        : await startFakeOpenAI({ respond: (api, why) => fakeVoice(run, provider, o.silentVoice)(api, why), hear: () => run.lastUtterance?.text ?? '' });
      providerOpts = { apiKey: 'fake', host: fake.host, WebSocket };
    } else if (o.live && provider === 'openai-realtime') {
      // the owner's go-ahead (Dec 15): OpenAI only, the key read in code from its one file, a spend cap per run and in all
      // (the voice model must have a price, or the ledger would count it as free: refused before any call)
      priceOf(o.model ?? 'gpt-realtime-2.1-mini');
      providerOpts = { apiKey: openaiKey(), WebSocket };
      secrets.push(providerOpts.apiKey);
      spend = new Spend({ runCap: Number(o['run-cap'] ?? 1.5), label: `${out} ${o.vs ?? 'easy'} ${o.minutes ?? 30} min` });
      if (spend.over) throw Error(`runaway guard: $${spend.everything} of $${spend.guard} spent on the commander`);
    } else throw Error(`${provider}: --fake, or --live (OpenAI only: live runs need the owner's go-ahead)`);
    if (o['push-to-talk']) providerOpts.pushToTalk = true;
    if (o['silence-ms']) providerOpts.silenceMs = Number(o['silence-ms']);
    if (o.vad) providerOpts.vad = o.vad;
    if (o.eagerness) providerOpts.eagerness = o.eagerness;
    if (o.noise) providerOpts.noise = o.noise;
  }

  // the brain: the mock (the lab's phrase matcher), or an OpenAI text model (`openai:<model id>`, server side)
  let brain = null, brainName = 'mock';
  if (o.brain && o.brain !== 'mock') {
    const m = /^openai:(.+)$/.exec(o.brain);
    if (!m) throw Error('--brain mock|openai:<model id>');
    if (!o.live) throw Error('--brain openai:... is a live run: pass --live');
    const { OpenAIBrain } = await import('./openai-brain.mjs');
    brain = new OpenAIBrain({ model: m[1], apiKey: openaiKey(), effort: o['brain-effort'] });
    secrets.push(brain.apiKey);
    brainName = m[1];
    spend ??= new Spend({ runCap: Number(o['run-cap'] ?? 1.5), label: `${out} ${o.vs ?? 'easy'} ${o.minutes ?? 30} min` });
  }
  // traces: on for live runs, opt-in (--trace) for the rest, off with --no-trace; never in a run's way
  let trace = null;
  if (!o['no-trace'] && (o.live || o.trace)) {
    try { const k = braintrustKey(); secrets.push(k); trace = await Tracer.create({ key: k }); } catch { trace = null; }
    if (!trace) console.error('voice: tracing unavailable, running without it');
  }

  const track = new Track();
  const end = new Promise((resolve) => {
    let mouth, next = 0, bgNext = 0, modelText = false;
    const speaker = new Speaker(track, () => run.now());
    const frameHud = (r) => {
      const h = r.lab.header;
      return { tick: r.lab.tick, clock: clock(r.lab.tick), people: h.people, vs: r.file.settings.vs, money: h.money,
        gold: h.gold, income: h.income, workers: h.workers, army: h.army, places: h.places };
    };
    run = new VoiceRun({
      seed: Number(o.seed ?? 1), vs: o.vs ?? 'easy', people, map: o.map === undefined ? undefined : Number(o.map), provider,
      brainMs: o['brain-ms'] === undefined ? 800 : Number(o['brain-ms']), spend, wrapBrain: o.wrapBrain, brain, brainName, trace,
      providerName: provider,
      newsResponse: !!o['news-response'], direct: !o['no-direct'], wide: !!o.wide, fastStop: !!o['fast-stop'], aware: !!o.aware, secrets,
      providerOpts, capTicks, speak: cmdVoice ? (text) => cmdVoice.say(text, 24000) : null, model: o.model, voice: o.voice,
      onAudio: (e) => {
        speaker.play(e.pcm, e.rate);
        viewer?.audio('model', e.pcm, e.rate);
        // the speakers heard by the mic: the commander's own voice comes back in (no echo cancellation here)
        if (o.echo && mouth) mouth.background(resample(e.pcm, e.rate, mouth.rate), Number(o.echo));
      },
      onTurnEnd: (e) => { if (e.interrupted) { speaker.stop(); viewer?.send({ t: 'stop' }); } },
      onLog: (e) => {
        if (!viewer) return;
        if (e.type === 'stream' && e.rank !== '.') viewer.send({ t: 'news', text: e.line });
        else if (e.type === 'brainLand' && e.lines?.length && e.status !== 'superseded') viewer.send({ t: 'news', text: `commander: ${e.status}, ${e.lines.length} edits (${e.why})` });
        else if (e.type === 'turnStart') modelText = false;
        else if (e.type === 'transcript' && e.role === 'model') { viewer.send({ t: 'say', who: 'commander', text: e.full ?? e.text, replace: modelText }); modelText = true; }
        else if (e.type === 'speechStart') viewer.send({ t: 'say', who: 'player', text: e.text });
        else if (e.type === 'commander' && e.x !== undefined) viewer.send({ t: 'ping', x: e.x, y: e.y });
        else if (e.type === 'preview') viewer.send({ t: 'cursor', tx: e.tx, ty: e.ty });
        else if (e.type === 'end') viewer.send({ t: 'end', text: `${e.result === 'win' ? 'Won' : 'Lost'} at ${e.at}` });
      },
      onTick: (r) => {
        const tick = r.lab.tick;
        while (hooks.length && hooks[0].tick <= tick) { const h = hooks.shift(); h.fn({ run: r, fake, mouth }); r.log('hook', { name: h.name ?? 'hook' }); }
        while (mouth && bgNext < bg.length && bg[bgNext].tick <= tick) { mouth.background(bgClips[bgNext].pcm, bg[bgNext].gain ?? 0.3, !!bg[bgNext].loop); r.log('background', { text: bg[bgNext].text }); bgNext++; }
        while (mouth && next < orders.length && orders[next].tick <= tick) { mouth.say({ ...clips[next], id: `u${next + 1}` }); next++; }
        if (viewer && tick % 3 === 0) {
          if (tick % 30 === 0) r.lab.fresh();
          viewer.frame(r.lab.g, frameHud(r), tick % 15 === 0);
          if (tick % 30 === 0) viewer.send({ t: 'plan', text: planText(r.status()) });
        }
      },
      onEnd: () => resolve(),
    });
    run.start().then(() => {
      mouth = new Mouth({ session: run.session, now: () => run.now(),
        onStart: (e) => {
          // barge-in on the client: the model's words may all have arrived while the speaker still plays them
          if (speaker.busy || run.session.busy) {
            run.log('bargeIn', { id: e.id });
            run.session.interrupt(speaker.playedMs());
            speaker.stop();
            viewer?.send({ t: 'stop' });
          }
          run.markSpeechStart(e);
          if (o['push-to-talk']) run.session.pushToTalk(true);
          viewer?.send({ t: 'mic', on: true });
        },
        onEnd: (e) => {
          run.markSpeechEnd(e);
          if (o['push-to-talk']) run.session.pushToTalk(false);
          viewer?.send({ t: 'mic', on: false });
        },
        onPlay: (e) => { track.add(e.at, e.pcm, e.rate, 'player'); viewer?.audio('player', e.pcm, e.rate); } });
      run.mouth = mouth;
      if (viewer) viewer.map(run.lab.g, data);
      mouth.start();
    });
  });
  await end;
  run.mouth?.stop();
  await new Promise(r => setTimeout(r, 1500)); // (the last words finish)
  const m = run.measures();
  m.clips = kind;
  if (spend) {
    let shared = null;
    try { shared = spend.everything; } catch { /* unreadable: reported as null */ }
    m.spend = { run: spend.run.usd, estimatedCharges: spend.run.estimated, ledger: shared, guard: spend.guard };
  }
  if (trace) { await trace.close(); m.trace = { sent: trace.sent, failed: trace.failed, gameId: run.root?.gameId ?? null }; }
  m.commanderVoice = cmdVoice ? VOICES.commander : null;
  const files = { events: join(out, 'events.jsonl'), turns: join(out, 'turns.jsonl'), measures: join(out, 'measures.json'),
    soundtrack: join(out, 'soundtrack.wav') };
  writeFileSync(files.events, run.events.map(e => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(files.turns, run.rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(files.measures, JSON.stringify(m, null, 1) + '\n');
  writeFileSync(files.soundtrack, wavBytes(mix(track.segments, { rate: 48000, to: run.now() }), 48000));
  const epoch = { t0: run.epoch0 };
  const sound = { segments: track.segments, end: run.now() };
  o.inspect?.(run);
  run.close();
  cmdVoice?.close();
  await fake?.close();
  viewer?.close();
  return { run, measures: m, files, epoch, track: sound };
}

/** The plan as a few lines for the viewer. */
function planText(s) {
  if (!s?.on) return 'commander off';
  const head = `${s.driver === 'player' ? 'the player drives' : 'commander drives'}${s.paused ? ', paused' : ''}, hands ${s.actions.minute}/${s.actions.perMinute}`;
  return [head, ...s.items.slice(0, 7).map(it => `#${it.id} ${it.what.slice(0, 44)}: ${it.state}${it.reason ? ', ' + it.reason.slice(0, 24) : ''}`)].join('\n');
}

/** A short summary of the measures. */
export function summary(m) {
  const v = m.voice, b = m.bakeoff, f = (s) => s.n ? `median ${s.median} ms, p95 ${s.p95} (n ${s.n})` : 'none';
  return [`result: ${m.result.result}${m.result.how === 'timeout' ? ' (cap reached)' : ''} at ${m.result.at} (${m.provider}, clips ${m.clips})`,
    `voice: ${v.utterances} utterances; end of speech to first audio ${f(v.toFirstAudio)}; to first tool call ${f(v.toFirstTool)}`,
    `  to the game accepting a command ${f(v.toAccepted)}; to first announced action ${f(v.toFirstAnnounced)}`,
    `  stages (median/p95 ms): ${Object.entries(v.stages).map(([k, s]) => `${k} ${s.median}/${s.p95}`).join(', ')}`,
    `  transcript (median/p95 ms): ${['deltaFromEnd', 'completedFromEnd', 'deltaVsTool', 'completedVsTool', 'completedVsResponse']
      .map(k => `${k} ${v.transcript[k].median}/${v.transcript[k].p95}`).join(', ')}; completed before the tool call`
      + ` ${v.transcript.completedBeforeTool} of ${v.transcript.withBoth}`,
    `bake-off: valid first tool calls ${b.validFirstToolShare}, duplicates ${b.duplicates}, committed after a cancel ${b.committedAfterCancel},`
      + ` spoken replies to routine news ${b.spokenRepliesToRoutine}, voice cost $${b.costUsd} ($${b.costPer20MinUsd} per 20 min)`,
    `brain: ${m.brain.requests} requests (${m.brain.aborted} aborted, ${m.brain.retries} retries), land median ${m.brain.landMs.median} ms;`
      + ` gate ${JSON.stringify(m.gate)}`,
    `play: ${m.play.changesPerMinute} plan changes a minute, ${m.play.actions.perMinute} actions a minute, wakes ${m.play.wakes.total},`
      + ` attack response median ${m.play.attackResponse} s`,
    `session: calls ${JSON.stringify(m.session.calls)}, spoken by policy ${m.session.spoken} (${m.session.warnings} warnings), voice context`
      + ` ${m.session.voiceContext}, model audio ${m.session.modelAudioSeconds} s, player audio ${m.session.playerAudioSeconds} s,`
      + ` barge-ins ${m.session.bargeIns}, errors ${m.session.errors}`,
  ].join('\n') + '\n';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = args(process.argv.slice(2));
  runGame(o).then(({ measures, files }) => {
    process.stdout.write(summary(measures));
    process.stdout.write(`files: ${Object.values(files).join(' ')}\n`);
    process.exit(0);
  }).catch(e => { console.error('voice: ' + redact(e.stack ?? e.message)); process.exit(1); });
}
