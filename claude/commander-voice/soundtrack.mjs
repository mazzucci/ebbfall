// The run's audio as a listener would hear it: the player's clips when the mouth spoke them, and the model's audio
// played as it arrives, one chunk after another (a speaker's queue), cut where the player barged in. Mixed into one
// WAV for the demo video (the capture muxes it under the screen recording), from the same times the measures use.
import { resample } from '../../src/client/commander/voice/pcm.js';

export class Track {
  constructor() { this.segments = []; }

  /** A segment of `pcm` at `rate` starting at `at` ms. */
  add(at, pcm, rate, who) {
    const seg = { at, pcm, rate, who, end: at + pcm.length * 1000 / rate };
    this.segments.push(seg);
    return seg;
  }
}

/** The model's voice: chunks queue behind each other; `stop(t)` cuts the one playing at t and drops the rest. */
export class Speaker {
  constructor(track, now) {
    this.track = track;
    this.now = now;
    this.endAt = 0;
    this.playing = [];
  }

  play(pcm, rate) {
    const at = Math.max(this.now(), this.endAt);
    const seg = this.track.add(at, pcm, rate, 'model');
    this.endAt = seg.end;
    this.playing.push(seg);
    this.playing = this.playing.filter(s => s.end > this.now());
    return seg;
  }

  /** Barge-in: silence from now. */
  stop() {
    const t = this.now();
    for (const s of this.playing) {
      if (s.at >= t) s.pcm = s.pcm.subarray(0, 0);
      else if (s.end > t) s.pcm = s.pcm.subarray(0, Math.floor((t - s.at) * s.rate / 1000));
      s.end = Math.min(s.end, t);
    }
    this.playing = [];
    this.endAt = t;
  }

  get busy() { return this.endAt > this.now(); }

  /** How much of the answer playing now has been heard (ms), for truncating the model's context at a barge-in. */
  playedMs() {
    const first = this.playing[0];
    return first ? Math.max(0, this.now() - first.at) : undefined;
  }
}

/** Every segment mixed at `rate` from `from` ms to `to` ms (PCM16, clipped). */
export function mix(segments, { rate = 48000, from = 0, to = Math.max(0, ...segments.map(s => s.end)) } = {}) {
  const n = Math.max(0, Math.round((to - from) * rate / 1000));
  const acc = new Float32Array(n);
  for (const s of segments) {
    if (!s.pcm.length) continue;
    const pcm = resample(s.pcm, s.rate, rate);
    const at = Math.round((s.at - from) * rate / 1000);
    for (let i = 0; i < pcm.length; i++) {
      const j = at + i;
      if (j >= 0 && j < n) acc[j] += pcm[i];
    }
  }
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(acc[i])));
  return out;
}
