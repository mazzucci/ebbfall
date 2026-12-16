#!/usr/bin/env node
// A battle's sound for the speaker-echo test: the game's own effects (src/client/audio.js `renderSfx`, the trailer's
// offline path) and its announcer's spoken lines (voice.js `speak`: "Base under attack", "Not enough gold"), rendered
// in headless Chromium from a local Vite server into an OfflineAudioContext, written as a mono WAV under target/.
//   sfx.mjs [--seconds 40] [--out target/voice/sfx/battle.wav] [--no-speech]  (--no-speech: the effects without the announcer)
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { wavBytes } from './tts.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RATE = 48000;
const PORT = 5199;

/** A battle: shots, impacts, deaths and alarms through `seconds`, with the announcer every few seconds. */
export function battle(seconds, seed = 7) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const kinds = ['shell', 'bolt', 'melee', 'blade', 'hit', 'boom', 'kill', 'lost', 'missile', 'slam', 'lance'];
  const events = [];
  for (let t = 0.5; t < seconds - 1; t += 0.08 + rnd() * 0.35) {
    const name = kinds[Math.floor(rnd() * kinds.length)];
    events.push({ name, t: +t.toFixed(3), gain: 0.4 + rnd() * 0.6, pan: rnd() * 2 - 1, r: 1 + rnd() * 2, big: rnd() < 0.3 });
  }
  for (let t = 3; t < seconds - 3; t += 9) events.push({ name: 'alert', t, gain: 0.8, pan: 0 });
  const said = [];
  for (let t = 4; t < seconds - 3; t += 7) said.push({ key: rnd() < 0.7 ? 'attack' : 'gold', t });
  return { events, said };
}

export async function renderBattle({ seconds = 40, out = join(ROOT, 'target/voice/sfx/battle.wav'), speech = true } = {}) {
  const vite = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
    { cwd: ROOT, stdio: 'ignore' });
  let browser;
  try {
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/src/client/voice.js`)).ok) break; } catch { /* starting */ }
      await new Promise(r => setTimeout(r, 200));
    }
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/src/client/voice.js`);
    const { events, said: lines } = battle(seconds);
    const said = speech ? lines : [];
    const b64 = await page.evaluate(async ({ events, said, seconds, rate }) => {
      const audio = await import('/src/client/audio.js');
      const voice = await import('/src/client/voice.js');
      const ctx = new OfflineAudioContext(1, Math.round(seconds * rate), rate);
      audio.renderSfx(ctx, events, { from: 0, to: seconds });
      for (const s of said) voice.speak(ctx, ctx.destination, s.key, 'humans', s.t);
      const buf = await ctx.startRendering();
      const d = buf.getChannelData(0), pcm = new Int16Array(d.length);
      for (let i = 0; i < d.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(d[i] * 32767)));
      let bin = '';
      const bytes = new Uint8Array(pcm.buffer);
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }, { events, said, seconds, rate: RATE });
    const raw = Buffer.from(b64, 'base64');
    const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, wavBytes(pcm, RATE));
    return { out, seconds, effects: events.length, phrases: said.length };
  } finally {
    await browser?.close();
    vite.kill('SIGTERM');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? undefined : a[i + 1]; };
  renderBattle({ seconds: Number(opt('seconds') ?? 40), out: opt('out'), speech: !a.includes('--no-speech') }).then(r => { console.log(JSON.stringify(r)); process.exit(0); })
    .catch(e => { console.error('sfx: ' + e.message); process.exit(1); });
}
