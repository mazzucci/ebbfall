#!/usr/bin/env node
// The demo capture: a voice game recorded as a video with its sound. A virtual screen (Xvfb), a real Chromium window
// on it showing the viewer page (viewer.html), ffmpeg's x11grab recording that screen with wall-clock frame times, and
// the run's soundtrack (both voices, as soundtrack.mjs mixes them from the run's own times; there is no sound server
// here to record from) muxed under it, aligned by wall clock. Needs target/ffmpeg/ffmpeg (setup-tts.sh) and the
// Playwright Chromium the e2e tests use.
//
//   capture.mjs --out target/voice-demo [--minutes 1.75] [--orders claude/commander-voice/orders/demo.json]
//               [run.mjs options: --seed, --vs, --provider, --fake, ...] [--display 97] [--port 8765]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { runGame, summary } from './run.mjs';
import { mix } from './soundtrack.mjs';
import { wavBytes } from './tts.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FFMPEG = join(ROOT, 'target/ffmpeg/ffmpeg');
const W = 1280, H = 720;

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (['fake', 'live', 'no-tts'].includes(k)) o[k] = true;
    else o[k] = argv[++i];
  }
  return o;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** ffmpeg, its stderr kept; resolves with [code, stderr]. */
function ffmpeg(argv, { stdin = 'ignore' } = {}) {
  const p = spawn(FFMPEG, ['-hide_banner', ...argv], { cwd: ROOT, stdio: [stdin, 'ignore', 'pipe'] });
  let err = '';
  p.stderr.on('data', d => { err += d; });
  p.done = new Promise(r => p.on('exit', code => r([code, err])));
  return p;
}

/** The first frame's wall time (s) of a recording made with x11grab and -copyts. */
async function startOf(file) {
  const [, err] = await ffmpeg(['-i', file]).done;
  const m = /start: ([\d.]+)/.exec(err);
  if (!m) throw Error('no start time in ' + file);
  return Number(m[1]);
}

export async function capture(o) {
  const out = o.out ?? 'target/voice-demo';
  mkdirSync(out, { recursive: true });
  if (!existsSync(FFMPEG)) throw Error('no target/ffmpeg/ffmpeg: run claude/commander-voice/setup-tts.sh');
  const display = `:${o.display ?? 97}`;
  const port = Number(o.port ?? 8765);
  const screen = join(out, 'screen.mkv'), sound = join(out, 'soundtrack.wav'), video = join(out, 'demo.mp4');
  const xvfb = spawn('Xvfb', [display, '-screen', '0', `${W}x${H}x24`, '-nolisten', 'tcp'], { stdio: 'ignore' });
  let browser = null, rec = null;
  try {
    for (let i = 0; i < 50 && !existsSync(`/tmp/.X11-unix/X${display.slice(1)}`); i++) await sleep(100);
    const result = await runGame({
      ...o, out: join(out, 'run'), viewer: port, 'wait-viewer': true,
      orders: o.orders ?? fileURLToPath(new URL('./orders/demo.json', import.meta.url)), minutes: o.minutes ?? 1.75,
      // the window and the recording start once the viewer is up, before the game's clock starts
      ready: async () => {
        await sleep(1500);
        rec = ffmpeg(['-y', '-f', 'x11grab', '-framerate', '30', '-video_size', `${W}x${H}`, '-draw_mouse', '0', '-i', `${display}.0`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-copyts', screen], { stdin: 'pipe' });
        await sleep(1000);
      },
      onViewer: async (url) => {
        // an app window: no tabs, no address bar (a page Playwright opens ignores --kiosk)
        browser = await chromium.launchPersistentContext(join(ROOT, 'target/voice-demo/chrome-profile'), {
          headless: false, viewport: null, env: { ...process.env, DISPLAY: display },
          args: [`--app=${url}`, `--window-size=${W},${H}`, '--window-position=0,0', '--autoplay-policy=no-user-gesture-required',
            '--disable-infobars', '--no-first-run', '--hide-scrollbars'] });
      },
    });
    await sleep(1500); // (the last frame of the end screen)
    rec.stdin.write('q');
    const [code, err] = await rec.done;
    if (code !== 0 && !existsSync(screen)) throw Error('ffmpeg: ' + err.slice(-400));
    // the soundtrack from the video's first frame, so both start together
    const start = await startOf(screen);
    const from = start * 1000 - result.epoch.t0;
    const { segments, end } = result.track;
    writeFileSync(sound, wavBytes(mix(segments, { rate: 48000, from, to: end }), 48000));
    const [mcode, merr] = await ffmpeg(['-y', '-i', screen, '-i', sound, '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', video]).done;
    if (mcode !== 0) throw Error('mux: ' + merr.slice(-400));
    return { video, screen, sound, measures: result.measures, bytes: statSync(video).size, offsetMs: Math.round(from) };
  } finally {
    await browser?.close().catch(() => {});
    if (rec && rec.exitCode === null) rec.kill('SIGINT');
    xvfb.kill('SIGTERM');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  capture(args(process.argv.slice(2))).then(async (r) => {
    process.stdout.write(summary(r.measures));
    const [, info] = await ffmpeg(['-i', r.video]).done;
    process.stdout.write(`video: ${r.video} (${(r.bytes / 1e6).toFixed(1)} MB, soundtrack offset ${r.offsetMs} ms)\n`);
    process.stdout.write(info.split('\n').filter(l => /Duration|Stream/.test(l)).join('\n') + '\n');
    process.exit(0);
  }).catch(e => { console.error('capture: ' + (e.stack ?? e.message)); process.exit(1); });
}
