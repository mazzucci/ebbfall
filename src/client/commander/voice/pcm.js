// PCM16 helpers for the voice commander: base64 framing (the providers' wire), linear resampling (TTS voices and
// microphones run at their own rates) and frames of a fixed length. Pure and browser-safe: no Buffer, no I/O.

/** Mono PCM16 samples as base64 of their little-endian bytes. */
export function pcmToBase64(pcm) {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** base64 of little-endian PCM16 bytes as samples (an odd last byte is dropped). */
export function base64ToPcm(b64) {
  const s = atob(b64);
  const out = new Int16Array(s.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = (s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8)) << 16 >> 16;
  return out;
}

/** Linear resampling of mono PCM16 from `from` Hz to `to` Hz. */
export function resample(pcm, from, to) {
  if (from === to) return pcm;
  const n = Math.max(1, Math.round(pcm.length * to / from));
  const out = new Int16Array(n);
  const step = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * step, j = Math.floor(x), f = x - j;
    const a = pcm[Math.min(j, pcm.length - 1)], b = pcm[Math.min(j + 1, pcm.length - 1)];
    out[i] = Math.round(a + (b - a) * f);
  }
  return out;
}

/** Samples cut into frames of `ms` at `rate` (the last one padded with silence). */
export function frames(pcm, rate, ms = 20) {
  const len = Math.round(rate * ms / 1000), out = [];
  for (let i = 0; i < pcm.length; i += len) {
    const f = new Int16Array(len);
    f.set(pcm.subarray(i, Math.min(i + len, pcm.length)));
    out.push(f);
  }
  return out;
}

/** Duration in ms of `n` samples at `rate`. */
export const durationMs = (n, rate) => n * 1000 / rate;
