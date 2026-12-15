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
      if (!c) { this.session.sendAudio(this.silence); continue; }
      const last = c.i === c.frames.length - 1;
      const hint = c.i === 0 ? { utteranceStart: true } : last ? { utteranceEnd: true, transcript: c.text } : undefined;
      this.session.sendAudio(c.frames[c.i++], hint);
      if (last) {
        this.current = null;
        this.onEnd?.({ id: c.id, text: c.text, ms: c.frames.length * FRAME_MS });
      }
    }
  }

  stop() { clearInterval(this.timer); }
}
