// The player agent's mouth: timed orders spoken into the session as a microphone would, a continuous stream of 20 ms
// PCM16 frames at the provider's rate (silence between clips, as a live mic sends), paced by the wall clock. Each clip's
// first frame carries the hint `utteranceStart`, its last `utteranceEnd` with the transcript (the mock's ears; real
// providers ignore hints). The end of speech is taken exactly: the moment the clip's last frame was sent.
//
// Orders: [{at: "m:ss" (game clock) | seconds, text}]; `renderClips` (tts.mjs) gives each its audio first.
import { frames } from '../../src/client/commander/voice/pcm.js';

export const FRAME_MS = 20;

/** "1:30" or 90 as game seconds. */
export function secondsOf(at) {
  if (typeof at === 'number') return at;
  const m = /^(\d+):(\d\d)$/.exec(String(at).trim());
  if (!m) throw Error(`order time: "m:ss" or seconds, got ${JSON.stringify(at)}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export class Mouth {
  /**
   * @param {object} o
   * @param {import('../../src/client/commander/voice/session.js').VoiceSession} o.session
   * @param {() => number} o.now wall ms
   * @param {(e: {id, text, ms}) => void} o.onStart  @param {(e: {id, text, ms}) => void} o.onEnd
   * @param {(e: {at, pcm, rate}) => void} [o.onPlay] each clip as it starts (the soundtrack)
   */
  constructor({ session, now, onStart, onEnd, onPlay }) {
    Object.assign(this, { session, now, onStart, onEnd, onPlay });
    this.rate = session.inputRate;
    this.silence = new Int16Array(this.rate * FRAME_MS / 1000);
    this.queue = [];
    this.current = null;
    this.sent = 0;
    this.seq = 0;
    this.bg = [];
  }

  /** Sound in the room that is not the player (game speech from the speakers): mixed into the mic from now, with no
   *  hint, so only a provider's own ears can tell it apart. */
  background(pcm, gain = 0.3, loop = false) {
    this.bg.push({ pcm, gain, i: 0, loop });
    this.onPlay?.({ at: this.now(), pcm: Int16Array.from(pcm, x => x * gain), rate: this.rate, who: 'background' });
  }

  /** A frame with the background mixed in. */
  mixed(frame) {
    if (!this.bg.length) return frame;
    const out = Int16Array.from(frame);
    for (const b of this.bg) {
      for (let j = 0; j < out.length && b.i < b.pcm.length; j++, b.i++) {
        out[j] = Math.max(-32768, Math.min(32767, out[j] + b.pcm[b.i] * b.gain));
        if (b.loop && b.i === b.pcm.length - 1) b.i = -1;
      }
    }
    this.bg = this.bg.filter(b => b.i < b.pcm.length);
    return out;
  }

  /** Queue a clip ({text, pcm} at this rate): it starts after the one speaking. */
  say(clip) {
    if (clip.rate !== this.rate) throw Error(`clip at ${clip.rate} Hz, the session takes ${this.rate}`);
    this.queue.push({ ...clip, id: clip.id ?? `u${++this.seq}`, frames: frames(clip.pcm, this.rate, FRAME_MS), i: 0 });
  }

  get speaking() { return this.current !== null; }

  start() {
    this.t0 = this.now();
    this.timer = setInterval(() => this.pump(), 10);
  }

  /** Send every frame the clock says is due. */
  pump() {
    const due = Math.floor((this.now() - this.t0) / FRAME_MS);
    while (this.sent < due) {
      this.sent++;
      if (!this.current && this.queue.length) {
        this.current = this.queue.shift();
        const ms = this.current.frames.length * FRAME_MS;
        this.onStart?.({ id: this.current.id, text: this.current.text, ms });
        this.onPlay?.({ at: this.now(), pcm: this.current.pcm, rate: this.rate });
      }
      const c = this.current;
      if (!c) { this.session.sendAudio(this.mixed(this.silence)); continue; }
      const last = c.i === c.frames.length - 1;
      const hint = c.i === 0 ? { utteranceStart: true } : last ? { utteranceEnd: true, transcript: c.text } : undefined;
      this.session.sendAudio(this.mixed(c.frames[c.i++]), hint);
      if (last) {
        this.current = null;
        this.onEnd?.({ id: c.id, text: c.text, ms: c.frames.length * FRAME_MS });
      }
    }
  }

  stop() { clearInterval(this.timer); }
}
