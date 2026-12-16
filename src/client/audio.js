// Synthesized sound: no asset files. Each effect is a short recipe of tones (oscillators with pitch slides) and
// noise bursts (filtered white noise) through a master compressor. Effects with a world position are panned and
// faded by where they happen relative to the camera, so a fight off screen is a distant rumble. A quiet wind bed
// plays under a game only (`gameSound`: never on the menu, faded out when the game ends). A hidden tab is silent: the
// context is suspended until the page is back in view. Units answer orders with short radio chirps, pitched by unit type.
import { UNIT_VOICE } from './look.js';
import { speak } from './voice.js';
import { canSpeak, speakLine, stopSpeech, unlockSpeech } from './speech.js';
import { store } from './store.js';

let actx = null, master = null, noiseBuf = null, wind = null;
/** The master level (levelNow): full, the battle setting's share while the mic is open, a third of that while the voice speaks. */
const FULL = 0.9, UNDER_VOICE = 1 / 3;
export const BATTLE_DEFAULT = 15;
export const audio = {
  muted: false,
  voice: 'humans', // the announcer's race: this side's faction key
  // The announcer (`say`): off until it has a voice we like (the owner, 2026-10-28); the toasts it goes with stay.
  // 'device': the device's own voice (speech.js), each race's synth style A where the device has none; 'synth': each
  // race's synth style A (voice.js STYLES[race]); null: silent. voice-lab.html plays them all.
  announcer: null,
  /** The commander's voice is on (commander/voice-run.js): the announcer stays silent (its lines would be heard back as
   *  orders), the game's sound ducks while the voice speaks (`duck`). */
  voiceOn: false,
  /** The game's sound is ducked under the commander's voice now (tests read it). */
  ducked: false,
  /** The game's sound while the commander's mic is open, 0..1 of its usual level (OPTIONS' "battle sound while
   *  talking", remembered): low by default, so the voice does not take the battle for the player's words. */
  battle: battleStored(),
  /** The master level the game's sound is at, or heading to (tests read it). */
  level: 0.9,
  /** Set by main.js: the camera's view in world px ({ x, y, w, h }), for panning and distance. */
  view: () => null,
  /** The clock the repeat gaps are measured on (ms); tests step it instead of waiting. */
  now: () => performance.now(),
  /** The trailer's recorder only (tools/trailer): a function that takes each effect the game asks for, placed and
   *  thinned as it would play ({ name, at: audio.now(), gain, pan, unit, r, big }), instead of playing it; `renderSfx`
   *  plays the log offline. Null in play. */
  record: null,
};
/** The audio context's state for the debug handle: 'none' until a gesture first opened it, then 'suspended' (not yet
 *  allowed, or the pause card's `holdSound`), 'running', 'interrupted' (iOS: a call, another app), ... */
export const audioState = () => (actx ? actx.state : 'none');
const last = {};

// When sound may start. Browsers let a page's audio start only inside a gesture they count as the user's: on iPad and
// iPhone (WebKit) that is a touch's end, a click or a key, NOT a finger going down (pointerdown, touchstart), and older
// WebKit also wants a sound actually started inside that gesture. So the context is made, resumed and fed a silent
// one-sample buffer only there (`wake`), on every such gesture until it is seen running after one (`unlocked`), and
// again whenever it has stopped since: iOS's 'interrupted' (a call, the app sent to the background) comes back on the
// next gesture, or on the page coming back into view where the browser allows it. Nothing else makes the context, and
// nothing plays into one that is not running (`live`): sounds asked for before would otherwise all come at once.
// The audio session is 'ambient' (Safari 17+): a game's effects, mixed with the player's music and silenced by Silent
// Mode. Silent Mode (the ringer switch, or Control Center's bell on iPad) silences web audio on iOS by design: a
// silent iPad is first of all worth that check. Not 'playback', which would cut other apps' audio and ignore the switch.
let unlocked = false;
/** The pause card: the output suspended (`holdSound`), the player's sound setting untouched. */
let held = false;
/** A game on (`gameSound`): the wind bed plays only then. The menu's clicks play either way. */
let game = false;
/** The tab out of view: the context suspended, nothing scheduled (an online game's turns run on a timer meanwhile). */
let hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
/** Until when (audio.now()) a context woken by this very gesture takes sounds before it says 'running' (the gesture's
 *  own click, say; a context made in a click starts 'suspended' and runs a moment later). */
let grace = 0;
const GRACE_MS = 300;

function battleStored() {
  const v = Number(store.get('voiceBattle'));
  return (store.get('voiceBattle') !== null && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : BATTLE_DEFAULT) / 100;
}
const levelNow = () => FULL * (audio.voiceOn ? audio.battle : 1) * (audio.ducked ? UNDER_VOICE : 1);
/** The master gain eased to its level now (never cut: a step would click). */
function applyLevel() {
  audio.level = levelNow();
  if (!master || !actx) return;
  try { master.gain.setTargetAtTime(audio.level, actx.currentTime, 0.08); } catch { master.gain.value = audio.level; }
}

function make() {
  try { if (navigator.audioSession) navigator.audioSession.type = audio.voiceOn ? 'play-and-record' : 'ambient'; } catch { /* not this browser */ }
  actx = new (window.AudioContext || window.webkitAudioContext)();
  const comp = actx.createDynamicsCompressor();
  comp.threshold.value = -18; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.15;
  master = actx.createGain(); master.gain.value = audio.level = levelNow();
  master.connect(comp).connect(actx.destination);
  noiseBuf = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
  const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
}

/** A gesture the browser counts (or the sound switched on, or the pause card closed by one): open the context, or bring
 *  it back, until it runs. */
function wake() {
  if (audio.muted || held || hidden) return;
  if (audio.announcer === 'device') unlockSpeech(); // (iPhone and iPad: speech too starts only in a gesture)
  try {
    if (!actx) make();
    if (unlocked && actx.state === 'running') return;
    if (actx.state === 'suspended') grace = audio.now() + GRACE_MS; // (not 'interrupted': iOS gives it back when it will)
    const s = actx.createBufferSource(); s.buffer = actx.createBuffer(1, 1, actx.sampleRate); s.connect(actx.destination); s.start(0);
    const c = actx;
    // (a resume that did not take shuts the window: no sounds queued for a context that will not run)
    Promise.resolve(c.resume()).then(() => { if (c.state === 'running') unlocked = true; else grace = 0; }, () => { grace = 0; });
  } catch { /* no audio available */ }
}
for (const t of ['touchend', 'click', 'keydown']) addEventListener(t, wake, { capture: true, passive: true });
// Out of view (another tab, another app, the docs opened from "Learn more"): suspended, as the pause card does, the card
// and the sound setting untouched. Back into view (iOS: back from another app or a call): resumed at once unless held or
// muted; if the browser wants a gesture, the next one does it.
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  hidden = document.visibilityState === 'hidden';
  if (hidden) { grace = 0; stopSpeech(); try { actx?.suspend().catch(() => {}); } catch { /* no audio available */ } return; }
  if (!actx || held || audio.muted || actx.state === 'running') return;
  try { actx.resume().catch(() => {}); } catch { /* no audio available */ }
});

/** Whether a sound may be scheduled now: sound on, not held, in view, a context running (or just woken by this gesture). A page
 *  the user has already acted on (a reload by script, an online rejoin: Chrome remembers the activation) makes its
 *  context on the first sound instead of waiting for the next gesture. */
function live() {
  if (!actx && !held && !hidden && !audio.muted && globalThis.navigator?.userActivation?.hasBeenActive) wake();
  return !!actx && !held && !hidden && !audio.muted && (actx.state === 'running' || audio.now() < grace);
}

/** The game's music and effects dip further under the commander's voice while it speaks (`on`), and come back after:
 *  the master gain eased, never cut. */
export function duck(on) {
  audio.ducked = !!on;
  applyLevel();
}

/** OPTIONS' "battle sound while talking", 0..100 (%): remembered, and applied at once if the mic is open. */
export function setBattleSound(pct) {
  const p = Math.min(100, Math.max(0, Math.round(Number(pct) || 0)));
  audio.battle = p / 100;
  store.set('voiceBattle', String(p));
  applyLevel();
}

/** The commander's mic opened or closed: while it is open, the game's sound at the battle setting (the browser's echo
 *  cancellation can't be counted on for the game's own sound: the voice would take explosions for words), the announcer
 *  off, and (iOS) the page's audio session set to play and record, so the game's sounds and the voice play together;
 *  all back after. */
export function voiceAudio(on) {
  audio.voiceOn = !!on;
  if (!on) audio.ducked = false;
  applyLevel();
  if (on) stopSpeech();
  try { if (navigator.audioSession) navigator.audioSession.type = on ? 'play-and-record' : 'ambient'; } catch { /* not this browser */ }
}

/** Open or resume the game's audio inside a gesture (the commander's mic toggle: iPhone and iPad start audio only from
 *  a tap). */
export function unlockAudio() { wake(); }

/** The pause card up (`on`) or closed: the game's sound (effects, the wind, the voice) stops where it is and goes on
 *  after. The sound setting is not touched. Closed by a gesture (BACK TO GAME, P), the context resumes inside it. */
export function holdSound(on) {
  if (held === on) return;
  held = on;
  if (on) { grace = 0; stopSpeech(); try { actx?.suspend().catch(() => {}); } catch { /* no audio available */ } } else wake();
}

/** A game started (`on`) or over, or left for the menu: the wind bed starts on the game's first sound and only in a
 *  game; once it is over it fades out and stops (the end card's and the menu's clicks still play). */
export function gameSound(on) {
  game = on;
  if (!on) stopWind();
}

/** Where a sound sits: [gain 0..1, pan -1..1] from its world position (none = in the player's ear). */
function place(at) {
  const v = at && audio.view();
  if (!v) return [1, 0];
  const cx = v.x + v.w / 2, cy = v.y + v.h / 2, dx = at.x - cx, dy = at.y - cy;
  const out = Math.max(0, Math.hypot(dx / (v.w * 0.6), dy / (v.h * 0.6)) - 1); // 0 on screen, grows off it
  return [Math.max(0, 1 / (1 + out * 2.5) - 0.06), Math.max(-0.8, Math.min(0.8, dx / (v.w * 0.7)))]; // never all in one ear
}

/** One voice: a tone or a noise burst, enveloped, into a bus. */
function tone(bus, t, { f = 440, to, dur = 0.1, type = 'sine', vol = 0.1, att = 0.004, delay = 0 }) {
  const o = actx.createOscillator(), g = actx.createGain(), s = t + delay;
  o.type = type; o.frequency.setValueAtTime(f, s); if (to) o.frequency.exponentialRampToValueAtTime(to, s + dur);
  g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(vol, s + att); g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
  o.connect(g).connect(bus); o.start(s); o.stop(s + dur + 0.02);
}
function noise(bus, t, { dur = 0.1, vol = 0.1, filter = 'lowpass', f = 1200, to, q = 0.8, att = 0.003, delay = 0 }) {
  const n = actx.createBufferSource(), fl = actx.createBiquadFilter(), g = actx.createGain(), s = t + delay;
  n.buffer = noiseBuf; n.loop = true; fl.type = filter; fl.Q.value = q;
  fl.frequency.setValueAtTime(f, s); if (to) fl.frequency.exponentialRampToValueAtTime(to, s + dur);
  g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(vol, s + att); g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
  n.connect(fl).connect(g).connect(bus); n.start(s, Math.random() * 0.5); n.stop(s + dur + 0.02);
}

/** Radio chirp pitch by unit type (src/client/look.js). */
const VOICE = UNIT_VOICE;

const SFX = {
  // interface
  select: (b, t, o) => { const p = VOICE[o.unit] || 600; tone(b, t, { f: p, to: p * 1.25, dur: 0.05, type: 'square', vol: 0.06 }); tone(b, t, { f: p * 1.5, dur: 0.05, type: 'square', vol: 0.05, delay: 0.055 }); },
  move: (b, t, o) => { const p = VOICE[o.unit] || 520; tone(b, t, { f: p * 1.2, to: p, dur: 0.07, type: 'triangle', vol: 0.09 }); noise(b, t, { dur: 0.05, vol: 0.02, filter: 'bandpass', f: 2500, q: 2 }); },
  attack: (b, t, o) => { const p = (VOICE[o.unit] || 480) * 0.8; tone(b, t, { f: p, to: p * 0.6, dur: 0.1, type: 'sawtooth', vol: 0.07 }); tone(b, t, { f: p * 0.6, dur: 0.08, type: 'sawtooth', vol: 0.06, delay: 0.09 }); },
  build: (b, t) => { tone(b, t, { f: 400, to: 600, dur: 0.08, type: 'triangle', vol: 0.06 }); noise(b, t, { dur: 0.06, vol: 0.03, filter: 'highpass', f: 3000, delay: 0.03 }); },
  error: (b, t) => { tone(b, t, { f: 170, dur: 0.09, type: 'square', vol: 0.05 }); tone(b, t, { f: 150, dur: 0.11, type: 'square', vol: 0.05, delay: 0.11 }); },
  alert: (b, t) => { for (let k = 0; k < 2; k++) { tone(b, t, { f: 620, to: 940, dur: 0.16, type: 'square', vol: 0.05, delay: k * 0.34 }); tone(b, t, { f: 940, to: 620, dur: 0.16, type: 'square', vol: 0.05, delay: k * 0.34 + 0.17 }); } },
  // news
  done: (b, t) => [523, 659, 784].forEach((f, k) => tone(b, t, { f, dur: 0.22, type: 'triangle', vol: 0.07, delay: k * 0.09 })),
  researched: (b, t) => { SFX.done(b, t); say('research', 0.35); }, // (after the chime)
  ready: (b, t) => { tone(b, t, { f: 440, dur: 0.08, type: 'triangle', vol: 0.05 }); tone(b, t, { f: 660, dur: 0.12, type: 'triangle', vol: 0.05, delay: 0.08 }); },
  tick: (b, t) => tone(b, t, { f: 1250, dur: 0.035, type: 'triangle', vol: 0.05 }), // (a finger held on the map: the box is armed)
  coin: (b, t) => tone(b, t, { f: 1500, to: 1900, dur: 0.035, type: 'sine', vol: 0.018 }),
  // a unit of ours lost (heard wherever it falls), an enemy killed
  lost: (b, t) => { tone(b, t, { f: 330, to: 165, dur: 0.24, type: 'triangle', vol: 0.06 }); tone(b, t, { f: 247, to: 124, dur: 0.24, type: 'triangle', vol: 0.04, delay: 0.05 }); },
  kill: (b, t) => tone(b, t, { f: 220, to: 110, dur: 0.1, type: 'square', vol: 0.025 }),
  // weapons
  bolt: (b, t) => { tone(b, t, { f: 1700, to: 420, dur: 0.07, type: 'square', vol: 0.03 }); noise(b, t, { dur: 0.04, vol: 0.015, filter: 'highpass', f: 4000 }); },
  shell: (b, t) => { tone(b, t, { f: 110, to: 40, dur: 0.22, type: 'sine', vol: 0.14 }); noise(b, t, { dur: 0.18, vol: 0.08, filter: 'lowpass', f: 900, to: 200 }); },
  missile: (b, t) => { noise(b, t, { dur: 0.32, vol: 0.06, filter: 'bandpass', f: 900, to: 3200, q: 1.6, att: 0.04 }); tone(b, t, { f: 300, to: 900, dur: 0.18, type: 'sawtooth', vol: 0.02 }); },
  melee: (b, t) => noise(b, t, { dur: 0.05, vol: 0.04, filter: 'bandpass', f: 1800, q: 3 }),
  // Abilities (the cast event names them).
  entrench: (b, t) => { noise(b, t, { dur: 0.18, vol: 0.04, filter: 'lowpass', f: 600 }); tone(b, t + 0.05, { f: 140, to: 90, dur: 0.15, type: 'square', vol: 0.025 }); }, // (Brace: spears set)
  deploy: (b, t) => { // (heavy: legs down, barrel up)
    noise(b, t, { dur: 0.16, vol: 0.06, filter: 'lowpass', f: 600, to: 200 }); tone(b, t + 0.05, { f: 140, to: 90, dur: 0.18, type: 'square', vol: 0.03 });
    tone(b, t + 0.15, { f: 75, to: 45, dur: 0.35, type: 'sine', vol: 0.08 });
  },
  // The Expedition: glass and ceramic instead of powder and steel.
  lance: (b, t) => { tone(b, t, { f: 2400, to: 1300, dur: 0.12, type: 'sine', vol: 0.035 }); tone(b, t, { f: 3600, to: 1950, dur: 0.09, type: 'triangle', vol: 0.015 }); },
  slam: (b, t) => { tone(b, t, { f: 90, to: 55, dur: 0.35, type: 'sine', vol: 0.13 }); tone(b, t + 0.01, { f: 660, to: 520, dur: 0.3, type: 'triangle', vol: 0.025 }); noise(b, t, { dur: 0.12, vol: 0.04, filter: 'lowpass', f: 700 }); },
  blade: (b, t) => { noise(b, t, { dur: 0.07, vol: 0.035, filter: 'bandpass', f: 3200, to: 1400, q: 4 }); tone(b, t + 0.02, { f: 1500, to: 1100, dur: 0.06, type: 'sine', vol: 0.015 }); },
  // impacts and deaths
  knock: (b, t) => { noise(b, t, { dur: 0.06, vol: 0.03, filter: 'lowpass', f: 420, to: 160, att: 0.002 }); tone(b, t, { f: 150, to: 95, dur: 0.05, type: 'sine', vol: 0.025 }); }, // (a builder at work: short, low, soft)
  hit: (b, t, o) => { // (its weight by how hard it hits, look.js HIT_LOOK: 0 a light tick, 1 a firmer one, 2 a dull knock, 3 a shell's thud; none given: the sim's `big`, a shell's)
    const w = o.weight ?? (o.big ? 3 : 0);
    if (w >= 3) noise(b, t, { dur: 0.16, vol: 0.09, filter: 'lowpass', f: 700, to: 150 });
    else if (w === 2) noise(b, t, { dur: 0.09, vol: 0.06, filter: 'lowpass', f: 1200, to: 300 });
    else noise(b, t, { dur: 0.04, vol: w ? 0.04 : 0.03, filter: 'bandpass', f: w ? 1800 : 2200, q: 1.5 });
  },
  boom: (b, t, o) => {
    const big = (o.r || 20) > 30;
    noise(b, t, { dur: big ? 0.9 : 0.45, vol: big ? 0.22 : 0.13, filter: 'lowpass', f: big ? 1400 : 1800, to: 120, att: 0.006 });
    tone(b, t, { f: big ? 70 : 95, to: 28, dur: big ? 0.8 : 0.4, type: 'sine', vol: big ? 0.2 : 0.1 });
    if (big) noise(b, t, { dur: 0.5, vol: 0.05, filter: 'highpass', f: 2500, delay: 0.12 }); // debris
  },
};

/** Minimum gap between two of the same effect (ms): busy fights stay readable. */
const GAP = { knock: 110, bolt: 45, melee: 70, hit: 40, coin: 120, missile: 90, shell: 70, lost: 250, kill: 120, lance: 45, slam: 80, blade: 70 };
const lastGain = {};

/** The announcer (`audio.announcer`: off, the device's voice or the synth) in this side's race's voice (`audio.voice`,
 *  a faction key): a phrase, at most once per its gap (an attack every 20 s), muted and held with the rest. */
const SAY_GAP = { attack: 20000, research: 3000, gold: 2500, energy: 2500 }, said = {};
let voiceBus = null, busyUntil = 0;
/** `after`: seconds to wait first (to follow the chime or siren it goes with instead of talking over it). One phrase
 *  at a time: a new one while another plays is dropped. Not while the audio is suspended (an iOS interruption), or
 *  the phrases would all come at once later. */
export function say(key, after = 0) {
  if (!audio.announcer || audio.muted || audio.voiceOn) return;
  const now = audio.now();
  if (said[key] !== undefined && now - said[key] < (SAY_GAP[key] ?? 3000)) return;
  if (!live()) return;
  if (audio.announcer === 'device' && deviceSay(key, after)) { said[key] = now; return; }
  try {
    if (actx.currentTime < busyUntil) return;
    said[key] = now;
    if (!voiceBus) { voiceBus = actx.createGain(); voiceBus.connect(master); }
    voiceBus.gain.cancelScheduledValues(actx.currentTime); voiceBus.gain.setValueAtTime(1, actx.currentTime);
    const at = actx.currentTime + 0.05 + after;
    busyUntil = at + speak(actx, voiceBus, key, audio.voice, at);
  } catch { /* no audio available */ }
}

/** The device's voice, if it has one for this race (false: the synth speaks instead). An attack cuts a line still
 *  speaking; any other line is dropped while one speaks. */
function deviceSay(key, after) {
  const style = `${audio.voice}Device`;
  if (!canSpeak(style)) return false;
  const go = () => { if (!audio.muted && !held && !hidden) speakLine(key, style, { urgent: key === 'attack' }); };
  if (after > 0) setTimeout(go, after * 1000); else go();
  return true;
}

/**
 * Play an effect. `o` may carry a world position ({ x, y }: panned and faded by the camera), a unit type
 * ({ unit }: the radio voice), `big` (impacts) or `r` (explosion size).
 */
export function sfx(name, o = {}) {
  if (audio.muted) return;
  const recipe = SFX[name]; if (!recipe || (!audio.record && !live())) return;
  const now = audio.now();
  try {
    const [g, pan] = place(o.x === undefined ? null : o);
    if (g <= 0.01) return; // too far to hear
    // One of a kind per short gap, unless this one is louder (an on-screen shot beats a distant one).
    if (last[name] && now - last[name] < (GAP[name] ?? 60) && g <= lastGain[name]) return;
    last[name] = now; lastGain[name] = g;
    if (audio.record) { audio.record({ name, at: now, gain: g, pan, unit: o.unit, r: o.r, big: o.big, weight: o.weight }); return; }
    const bus = actx.createGain(); bus.gain.value = g;
    if (pan && actx.createStereoPanner) { const p = actx.createStereoPanner(); p.pan.value = pan; bus.connect(p).connect(master); } else bus.connect(master);
    recipe(bus, actx.currentTime, o);
    startWind();
  } catch { /* no audio available */ }
}

/** The wind: filtered noise, its color drifting slowly; very quiet, under everything. */
function startWind() {
  if (wind || !game || audio.muted || !actx) return;
  const n = actx.createBufferSource(), f = actx.createBiquadFilter(), g = actx.createGain(), lfo = actx.createOscillator(), depth = actx.createGain();
  n.buffer = noiseBuf; n.loop = true; f.type = 'bandpass'; f.frequency.value = 420; f.Q.value = 0.7;
  lfo.frequency.value = 0.07; depth.gain.value = 180; lfo.connect(depth).connect(f.frequency);
  g.gain.setValueAtTime(0.0001, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.03, actx.currentTime + 3);
  n.connect(f).connect(g).connect(master); n.start(); lfo.start();
  wind = { n, lfo, g };
}
/** Sound switched on or off: the wind follows; switched on (a click), the context wakes. */
export function soundToggled() {
  if (!audio.muted) wake(); else stopSpeech();
  if (audio.muted && voiceBus) { try { voiceBus.gain.setTargetAtTime(0, actx.currentTime, 0.03); busyUntil = 0; } catch { /* no audio */ } } // (a phrase stops mid-word)
  if (audio.muted) stopWind();
}
/** The wind out: faded over a second while the context runs; at once where it does not (held by the pause card, the tab
 *  hidden), so that no tail of it is left to play when the context runs again. */
function stopWind() {
  if (!wind) return;
  const w = wind; wind = null;
  try {
    if (actx.state === 'running') { w.g.gain.setTargetAtTime(0.0001, actx.currentTime, 0.2); w.n.stop(actx.currentTime + 1); w.lfo.stop(actx.currentTime + 1); }
    else { w.n.stop(); w.lfo.stop(); w.g.disconnect(); }
  } catch { /* already stopped */ }
}

/**
 * The trailer's sound (tools/trailer/sound.mjs): effects logged by `audio.record` ({ name, t: seconds, gain, pan, unit,
 * r, big }) played into `ctx` (an OfflineAudioContext) through the game's own recipes and master chain, with the wind
 * bed from `wind.from` to `wind.to` (seconds). Returns once scheduled; the caller renders. The live context, if any, is
 * left as it was.
 */
export function renderSfx(ctx, list, wind = null) {
  const keep = [actx, master, noiseBuf];
  try {
    actx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.15;
    master = ctx.createGain(); master.gain.value = 0.9; master.connect(comp).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    for (const e of list) {
      const bus = ctx.createGain(); bus.gain.value = e.gain;
      const p = ctx.createStereoPanner(); p.pan.value = e.pan; bus.connect(p).connect(master);
      SFX[e.name]?.(bus, e.t, e);
    }
    if (wind) {
      const n = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), lfo = ctx.createOscillator(), depth = ctx.createGain();
      n.buffer = noiseBuf; n.loop = true; f.type = 'bandpass'; f.frequency.value = 420; f.Q.value = 0.7;
      lfo.frequency.value = 0.07; depth.gain.value = 180; lfo.connect(depth).connect(f.frequency);
      const up = Math.min(3, (wind.to - wind.from) / 2), down = Math.max(wind.from + up, wind.to - 0.3); // (in over 3 s, out over 0.3 s)
      g.gain.setValueAtTime(0.0001, wind.from); g.gain.exponentialRampToValueAtTime(0.03, wind.from + up);
      g.gain.setValueAtTime(0.03, down); g.gain.exponentialRampToValueAtTime(0.0001, Math.max(down + 0.01, wind.to));
      n.connect(f).connect(g).connect(master); n.start(wind.from); n.stop(wind.to + 0.05); lfo.start(wind.from); lfo.stop(wind.to + 0.05);
    }
  } finally { [actx, master, noiseBuf] = keep; }
}
