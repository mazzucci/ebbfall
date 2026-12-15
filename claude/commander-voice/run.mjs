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
import { renderClips, Tts, VOICES, wavBytes } from './tts.mjs';
import { mix, Speaker, Track } from './soundtrack.mjs';
import { startFakeGemini } from './fake-gemini.mjs';
import { mockOrder, mockTurn } from '../commander-lab/mock.mjs';
import { heard } from '../../src/client/commander/voice/mock.js';
import data from '../../src/engine/pkg/data.js';
import { clock } from '../commander-lab/game.mjs';

const ORDERS = new URL('./orders/', import.meta.url);

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (['fake', 'live', 'no-tts', 'wait-viewer', 'quiet'].includes(k)) o[k] = true;
    else o[k] = argv[++i];
  }
  return o;
}

/** The fake server's "model": it cannot hear, so it reads the utterance the runner just logged (a stand-in for
 *  recognition), answers with the mock's lines as tool calls, and speaks its say lines as a tone. */
function fakeBrain(run) {
  let turns = 0;
  return async (api, why) => {
    const view = { tick: run.lab.tick, lines: [], header: run.lab.fresh(), status: run.status(),
      people: run.file.settings.people, size: run.file.settings.size, turn: ++turns };
    const text = why.kind === 'speech' && run.lastUtterance ? heard(run.lastUtterance.text) : null;
    const lines = text ? mockOrder(text, view) : mockTurn(view);
    const edits = lines.filter(l => !l.includes('"say"')), says = lines.filter(l => l.includes('"say"')).map(l => JSON.parse(l).say);
    if (edits.length) await api.toolCall('plan_edit', { lines: edits });
    for (const s of says) await api.speak(s, Math.min(3000, 60 * s.length));
  };
}

/** Run one game; resolves with the run, its measures and the files written. */
export async function runGame(o) {
  const out = o.out ?? 'target/voice/run';
  mkdirSync(out, { recursive: true });
  const provider = o.provider ?? 'mock';
  const capTicks = Math.round(Number(o.minutes ?? 30) * 60 * 30);
  const people = o.people ?? 'kingdom';
  const orders = JSON.parse(readFileSync(o.orders ?? new URL(`${people}.json`, ORDERS), 'utf8')).orders
    .map(x => ({ ...x, tick: secondsOf(x.at) * 30 })).filter(x => x.tick < capTicks).sort((a, b) => a.tick - b.tick);
  const tts = !o['no-tts'];
  // the player's clips, at the provider's input rate (16 kHz for both the mock and Gemini), kept with their transcripts
  const rate = provider === 'openai-realtime' ? 24000 : 16000;
  const { clips, kind } = await renderClips(orders.map(x => x.text), { dir: 'target/voice/clips', rate });
  if (tts && kind === 'noise') console.error('voice: no local TTS (claude/commander-voice/setup-tts.sh): noise stand-ins');
  if (!tts && kind !== 'noise') { /* (clips were rendered with the TTS; --no-tts only silences the commander) */ }
  const cmdVoice = tts && provider === 'mock' && Tts.available(VOICES.commander) ? new Tts(VOICES.commander) : null;
  if (cmdVoice) await cmdVoice.ready;

  const viewer = o.viewer ? await (await import('./viewer.mjs')).startViewer({ port: Number(o.viewer) }) : null;
  if (viewer) {
    console.error(`voice: viewer at ${viewer.url}`);
    if (o.onViewer) await o.onViewer(viewer.url);
    if (o['wait-viewer']) while (!viewer.clients) await new Promise(r => setTimeout(r, 100));
  }
  if (o.ready) await o.ready();

  let fake = null, providerOpts = {};
  let run;
  if (provider === 'gemini-live') {
    const { WebSocket } = await import('ws');
    if (o.fake) {
      let brain = null;
      fake = await startFakeGemini({ respond: (api, why) => (brain ??= fakeBrain(run))(api, why) });
      providerOpts = { apiKey: 'fake', host: fake.host, WebSocket };
    } else if (o.live && o['key-file']) {
      providerOpts = { apiKey: readFileSync(o['key-file'], 'utf8').trim(), WebSocket };
    } else throw Error('gemini-live: --fake, or --live with --key-file <path> (live runs need the owner\'s go-ahead)');
  }

  const track = new Track();
  const end = new Promise((resolve) => {
    let mouth, next = 0, modelText = false;
    const speaker = new Speaker(track, () => run.now());
    const frameHud = (r) => {
      const h = r.lab.header;
      return { tick: r.lab.tick, clock: clock(r.lab.tick), people: h.people, vs: r.file.settings.vs, money: h.money,
        gold: h.gold, income: h.income, workers: h.workers, army: h.army, places: h.places };
    };
    run = new VoiceRun({
      seed: Number(o.seed ?? 1), vs: o.vs ?? 'easy', people, map: o.map === undefined ? undefined : Number(o.map), provider,
      providerOpts, capTicks, speak: cmdVoice ? (text) => cmdVoice.say(text, 24000) : null, model: o.model, voice: o.voice,
      onAudio: (e) => { speaker.play(e.pcm, e.rate); viewer?.audio('model', e.pcm, e.rate); },
      onTurnEnd: (e) => { if (e.interrupted) { speaker.stop(); viewer?.send({ t: 'stop' }); } },
      onLog: (e) => {
        if (!viewer) return;
        if (e.type === 'context') viewer.send({ t: 'news', text: e.text });
        else if (e.type === 'turnStart') modelText = false;
        else if (e.type === 'transcript' && e.role === 'model') { viewer.send({ t: 'say', who: 'commander', text: (modelText ? ' ' : '') + e.text, append: modelText }); modelText = true; }
        else if (e.type === 'speechStart') viewer.send({ t: 'say', who: 'player', text: e.text });
        else if (e.type === 'commander' && e.x !== undefined) viewer.send({ t: 'ping', x: e.x, y: e.y });
        else if (e.type === 'end') viewer.send({ t: 'end', text: `${e.result === 'win' ? 'Won' : 'Lost'} at ${e.at}` });
      },
      onTick: (r) => {
        const tick = r.lab.tick;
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
            run.session.interrupt();
            speaker.stop();
            viewer?.send({ t: 'stop' });
          }
          run.markSpeechStart(e);
          viewer?.send({ t: 'mic', on: true });
        },
        onEnd: (e) => { run.markSpeechEnd(e); viewer?.send({ t: 'mic', on: false }); },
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
  m.commanderVoice = cmdVoice ? VOICES.commander : null;
  const files = { events: join(out, 'events.jsonl'), turns: join(out, 'turns.jsonl'), measures: join(out, 'measures.json'),
    soundtrack: join(out, 'soundtrack.wav') };
  writeFileSync(files.events, run.events.map(e => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(files.turns, run.rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(files.measures, JSON.stringify(m, null, 1) + '\n');
  writeFileSync(files.soundtrack, wavBytes(mix(track.segments, { rate: 48000, to: run.now() }), 48000));
  const epoch = { t0: run.epoch0 };
  const sound = { segments: track.segments, end: run.now() };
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
  const v = m.voice, f = (s) => s.n ? `median ${s.median} ms, p90 ${s.p90} (n ${s.n})` : 'none';
  return [`result: ${m.result.result}${m.result.how === 'timeout' ? ' (cap reached)' : ''} at ${m.result.at} (${m.provider}, clips ${m.clips})`,
    `voice: ${v.utterances} utterances; end of speech to first audio ${f(v.toFirstAudio)}; to first word ${f(v.toFirstWord)}`,
    `  to first tool call ${f(v.toFirstTool)}; to first edit ${f(v.toFirstEdit)}; to first announced action ${f(v.toFirstAnnounced)}`,
    `play: ${m.play.changesPerMinute} plan changes a minute, ${m.play.actions.perMinute} actions a minute (standing share ${m.play.actions.standingShare}),`
      + ` wakes ${m.play.wakes.total} (changed ${m.play.wakes.changed}), attack response median ${m.play.attackResponse} s`,
    `session: calls ${JSON.stringify(m.session.calls)}, context ${m.session.context.messages} messages (${m.session.context.urgent} urgent, ${m.session.context.bytes} bytes), model audio ${m.session.modelAudioSeconds} s, interruptions ${m.session.interruptions}, errors ${m.session.errors}`,
  ].join('\n') + '\n';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = args(process.argv.slice(2));
  runGame(o).then(({ measures, files }) => {
    process.stdout.write(summary(measures));
    process.stdout.write(`files: ${Object.values(files).join(' ')}\n`);
    process.exit(0);
  }).catch(e => { console.error('voice: ' + (e.stack ?? e.message)); process.exit(1); });
}
