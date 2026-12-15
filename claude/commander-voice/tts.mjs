// Local text-to-speech for the voice runner: piper (target/tts/, set up by setup-tts.sh) kept running with one voice
// loaded (tts_server.py), so a line costs its synthesis only. `Tts.available()` says whether it is set up; without it
// the runner falls back to `noiseSpeech` (a voiced noise burst as long as the words would take: enough for a voice
// detector, with the transcript alongside for the mock).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resample } from '../../src/client/commander/voice/pcm.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const TTS_DIR = join(ROOT, 'target/tts');
export const PYTHON = join(TTS_DIR, 'venv/bin/python');
const SERVER = fileURLToPath(new URL('./tts_server.py', import.meta.url));
/** The player agent's voice and the mock commander's: public domain and CC BY-SA 4.0 data (README.md). */
export const VOICES = { player: 'en_US-ljspeech-medium', commander: 'en_GB-northern_english_male-medium' };
export const voicePath = (name) => join(TTS_DIR, 'voices', name + '.onnx');

export class Tts {
  static available(name) { return existsSync(PYTHON) && existsSync(voicePath(name)); }

  constructor(name) {
    this.name = name;
    this.waiting = new Map();
    this.seq = 0;
    // (-I: the venv's python ignores the environment and the current directory; run from the worktree, not target/)
    this.proc = spawn(PYTHON, ['-I', SERVER, voicePath(name)], { cwd: ROOT, stdio: ['pipe', 'pipe', 'ignore'] });
    const rl = createInterface({ input: this.proc.stdout });
    this.ready = new Promise((resolve, reject) => {
      this.proc.on('error', reject);
      this.proc.on('exit', (code) => reject(Error(`tts exited ${code}`)));
      rl.on('line', (line) => {
        const m = JSON.parse(line);
        if (m.ready) { this.rate = m.rate; resolve(); return; }
        const done = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        const b = Buffer.from(m.pcm, 'base64');
        done?.({ pcm: new Int16Array(b.buffer, b.byteOffset, b.length >> 1), rate: m.rate });
      });
    });
  }

  /** `text` as PCM16 at `rate` (the voice's own when not given). */
  async say(text, rate) {
    await this.ready;
    const id = ++this.seq;
    const r = await new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.proc.stdin.write(JSON.stringify({ id, text }) + '\n');
    });
    return rate ? resample(r.pcm, r.rate, rate) : r.pcm;
  }

  close() { this.proc.stdin.end(); }
}

/** A stand-in for speech without a TTS: voiced noise, about 0.33 s a word, at `rate`. */
export function noiseSpeech(text, rate) {
  const words = text.trim().split(/\s+/).length;
  const n = Math.round(rate * (0.25 + 0.33 * words));
  const pcm = new Int16Array(n);
  let seed = 7;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const env = Math.sin(Math.PI * (i % (rate / 3)) / (rate / 3));
    pcm[i] = Math.round(((seed / 0x7fffffff) * 2 - 1) * 6000 * env);
  }
  return pcm;
}

/** Speech without the voice's leading and trailing silence (20 ms kept each side), so a clip ends where the words do:
 *  the end of speech the latencies are measured from. */
export function trimSilence(pcm, rate, level = 300) {
  const win = Math.round(rate / 100), keep = 2 * win;
  const loud = (i) => { let s = 0; for (let j = i; j < Math.min(i + win, pcm.length); j++) s += Math.abs(pcm[j]); return s / win >= level; };
  let a = 0, b = pcm.length;
  while (a < pcm.length && !loud(a)) a += win;
  while (b > a && !loud(Math.max(0, b - win))) b -= win;
  return pcm.slice(Math.max(0, a - keep), Math.min(pcm.length, b + keep));
}

/** A PCM16 mono WAV file's bytes. */
export function wavBytes(pcm, rate) {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36);
  b.writeUInt32LE(pcm.length * 2, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(b, 44);
  return b;
}

/** A WAV file's samples (PCM16 mono, as wavBytes writes them) and rate. */
export function readWav(path) {
  const b = readFileSync(path);
  const rate = b.readUInt32LE(24);
  let at = 12;
  while (at < b.length - 8 && b.toString('ascii', at, at + 4) !== 'data') at += 8 + b.readUInt32LE(at + 4);
  const len = b.readUInt32LE(at + 4);
  const data = Buffer.from(b.subarray(at + 8, at + 8 + len));
  return { pcm: new Int16Array(data.buffer, data.byteOffset, data.length >> 1), rate };
}

/**
 * The player's clips for a list of orders, rendered once and kept under `dir` (a WAV at `rate` and its transcript
 * beside it, named by the text's hash): [{text, pcm, rate, wav, txt}]. Without the TTS: noise stand-ins, also kept.
 */
export async function renderClips(texts, { dir, rate, voice = VOICES.player }) {
  const tts = Tts.available(voice) ? new Tts(voice) : null;
  const kind = tts ? voice : 'noise';
  const out = [];
  mkdirSync(join(dir, kind), { recursive: true });
  for (const text of texts) {
    const h = createHash('sha1').update(`${kind}/${rate}/trimmed/${text}`).digest('hex').slice(0, 12);
    const wav = join(dir, kind, h + '.wav'), txt = join(dir, kind, h + '.txt');
    let pcm;
    if (existsSync(wav)) pcm = readWav(wav).pcm;
    else {
      pcm = trimSilence(tts ? await tts.say(text, rate) : noiseSpeech(text, rate), rate);
      mkdirSync(dirname(wav), { recursive: true });
      writeFileSync(wav, wavBytes(pcm, rate));
      writeFileSync(txt, text + '\n');
    }
    out.push({ text, pcm, rate, wav, txt });
  }
  tts?.close();
  return { clips: out, kind };
}
