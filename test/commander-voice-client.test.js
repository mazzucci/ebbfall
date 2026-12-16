// The commander's voice in the browser (src/client/commander/voice-run.js, mic.js): the run over a fake session, mic and
// game: the mic opened with echo cancellation, noise suppression and gain control; the player's speech bumping the
// gate and asking the voice to answer; each tool call carried out (dispatch_order as a spoken typed turn, the direct
// orders and stop through the gate, cancel_last taking back the relay's lines for the last order); the app's
// acknowledgment when the voice routed silently; the echo guard; the mic let go on every way out; the relay's
// refusals and the browser's errors in the player's words; in-app browsers. The data tables need the WASM build
// (skipped without it, as the adapter's tests are; CI sets ENDFALL_REQUIRE_WASM=1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { VoiceRun, voiceTrouble, MIC, ENDED, micSettingsOf } from '../src/client/commander/voice-run.js';
import { inAppBrowser, micToggle } from '../src/client/commander/mic.js';
import { VoiceSession } from '../src/client/commander/voice/session.js';
import { ackFor } from '../src/client/commander/voice/policy.js';
import { langNote } from '../src/client/commander/voice/lang.js';

const pkg = new URL('../src/engine/pkg/', import.meta.url);
const built = existsSync(new URL('data.js', pkg));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';

/** A fake voice session: what the run asked of it, and `fire` to play the provider's events. */
class FakeSession extends VoiceSession {
  constructor() { super({ provider: 'fake', inputRate: 24000, outputRate: 24000 }); this.asked = []; this.ready = false; this.pc = { connectionState: 'connected', listeners: [], addEventListener(t, f) { this.listeners.push(f); } }; }
  async connect(config) { this.config = config; this.ready = true; this.asked.push(['connect']); }
  respond(o) { this.asked.push(['respond', o]); }
  speak(text) { this.asked.push(['speak', text]); }
  sendToolResult(id, name, result) { this.asked.push(['result', name, result]); }
  sendContext(text) { this.asked.push(['context', text]); }
  sendNote(text) { this.asked.push(['note', text]); }
  interrupt() { this.asked.push(['interrupt']); }
  close() { this.closed = true; this.ready = false; }
  get responding() { return false; }
  fire(type, e = {}) { this.emit(type, e); }
}
const track = () => ({ stopped: false, stop() { this.stopped = true; } });

async function run({ fail = null, mic = null, gum = null, later = null, hang = false, fresh = undefined } = {}) {
  const { vocabulary } = await import('../src/client/commander/adapter.js');
  const data = (await import(new URL('data.js', pkg))).default;
  const vocab = vocabulary(data, 'kingdom');
  const c = await import('../src/engine/constants.js');
  const tracks = [track()];
  const applied = [], typed = [], lines = [], states = [], audio = [], present = [], shown = [];
  const session = new FakeSession();
  const header = { groups: { g1: { units: [7, 8] } }, mines: [], buildings: [], starts: [{ who: 'you', tx: 5, ty: 5 }], landmarks: [{ name: 'your main base', tx: 5, ty: 5 }] };
  const plan = { on: true, driver: 'commander', items: [], actions: { minute: 3, perMinute: 40 } };
  const loop = { edit: null, onStream: () => {}, typed: (t, o) => { typed.push([t, o]); return true; }, answersOrder: (n) => n >= 2 };
  const v = new VoiceRun({
    callUrl: '/api/commander/voice/call',
    getUserMedia: gum ?? (async (c) => { audio.push(['gum', c]); if (mic) throw mic; return { getTracks: () => tracks }; }),
    makeSession: ({ callUrl, mic: m }) => { session.callUrl = callUrl; session.mic = m; if (fail) session.connect = async () => { throw fail; }; if (hang) session.connect = () => new Promise(() => {}); return session; },
    ...(later ? { later } : {}),
    present: () => present.push(1),
    show: (text, o) => shown.push([text, o]),
    tables: () => ({ units: c.UNITS, buildings: c.BUILDINGS, upgrades: c.UPGRADES, factions: c.FACTIONS }),
    game: { header: () => header, ...(fresh ? { fresh } : {}), status: () => plan, ctx: () => ({ vocab, plan, groups: { g1: [7, 8] }, mines: [], buildings: [] }),
      apply: (w) => { applied.push(Array.from(w)); return ''; }, unitTile: (id) => (id === 7 ? [10, 10] : id === 8 ? [12, 10] : null) },
    loop, ui: { state: (s) => states.push(s), line: (t) => lines.push(t) }, audio: { duck: (on) => audio.push(['duck', on]), voiceAudio: (on) => audio.push(['voice', on]) },
    audioEl: { srcObject: null, pause() {}, play() { return Promise.resolve(); } },
    now: (() => { let t = 1000; return () => t++; })(), every: () => () => {}, // (a clock that moves: each event a ms on)
  });
  if (!gum && !hang) await v.start();
  return { v, session, tracks, applied, typed, lines, states, audio, loop, present, shown };
}

test('voice: the mic opened with echo cancellation, noise suppression and gain control; the call on the relay', { skip }, async () => {
  const { v, session, audio, states, loop } = await run();
  assert.deepEqual(audio[0], ['gum', { audio: MIC }]);
  assert.deepEqual(MIC, { echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  assert.equal(session.callUrl, '/api/commander/voice/call');
  assert.deepEqual(session.config.tools.map(t => t.name).sort(), ['cancel_last', 'details', 'dispatch_order', 'hold', 'stop', 'train', 'your_turn']);
  assert.deepEqual(states, ['starting', 'live']); assert.equal(v.state, 'live');
  assert.ok(audio.some(a => a[0] === 'voice' && a[1] === true), 'the announcer off while the voice is on');
  assert.equal(typeof loop.edit, 'function', "the relay's lines through the gate while it is on");
});

test('voice: speech bumps the gate; its end asks the voice to answer in text; a dispatched order is a spoken typed turn, acknowledged by the app', { skip }, async () => {
  const { v, session, typed, shown } = await run();
  session.fire('speechStart'); assert.equal(v.gate.epoch, 1);
  session.fire('speechEnd');
  assert.deepEqual(session.asked.at(-1), ['respond', { audio: false }]);
  session.fire('turnStart');
  session.fire('toolCall', { id: 'c1', name: 'dispatch_order', args: { order: 'build a barracks by the east mine' } });
  assert.deepEqual(typed, [['build a barracks by the east mine', { spoken: true }]]);
  assert.deepEqual(session.asked.at(-1), ['result', 'dispatch_order', { status: 'dispatched' }]);
  session.fire('transcript', { role: 'player', text: 'Build a barracks by the east mine.' });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(ackFor('build a barracks by the east mine'), 'On it: Barracks.');
  assert.deepEqual(shown.at(-1)[0], 'On it: Barracks.', 'routed without a word: the app shows it');
  assert.equal(session.asked.some(a => a[0] === 'speak'), false, 'never sent to the model to say');
  // written by the voice itself: its words, trimmed, and no second acknowledgment
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'model', text: 'On it, sending everything at their natural right now.', full: 'On it, sending everything at their natural right now.' });
  session.fire('toolCall', { id: 'c2', name: 'dispatch_order', args: { order: 'attack their natural' } });
  const before = shown.length;
  session.fire('turnEnd', { interrupted: false });
  assert.deepEqual(shown.slice(before).map(x => x[0]), ['On it, sending everything.'], 'an acknowledgment cut to five words');
  assert.equal(v.log.at(-1).words, 4);
});

test('voice: a question answered from the header by the details tool, never sent to the commander', { skip }, async () => {
  const now = { money: 'gold', gold: 420, income: 90, places: 2, workers: 9, army: 4 };
  const { session, typed, applied, present, shown } = await run({ fresh: () => now });
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  assert.equal(present.length, 1, 'talking is being there (the idle guard)');
  session.fire('toolCall', { id: 'd0', name: 'details', args: { topic: 'income' } });
  assert.match(session.asked.at(-2)[2].answer, /^420 gold, 90 mined/, 'the game now, not the header last sent');
  assert.deepEqual(session.asked.at(-1), ['respond', { audio: false }], 'then asked to write the answer');
  session.fire('toolCall', { id: 'd1', name: 'details', args: { topic: 'plan' } });
  const [kind, name, result] = session.asked.at(-2);
  assert.equal(kind, 'result'); assert.equal(name, 'details');
  assert.match(result.answer, /You drive\. The plan is empty\. Hands 3 of 40/);
  // (a header it cannot read: an error the voice reads, never a call left unanswered)
  session.fire('toolCall', { id: 'd2', name: 'details', args: { topic: 'income', near: 'nowhere' } });
  assert.ok(session.asked.at(-2)[2].error, JSON.stringify(session.asked.at(-2)));
  // a rules question: from the page's tables, ours by the money, never dispatched
  session.fire('toolCall', { id: 'd4', name: 'details', args: { topic: 'rules', about: 'markets' } });
  assert.match(session.asked.at(-2)[2].answer, /^Market: \d+ gold, .*at most 1 per finished Castle/, JSON.stringify(session.asked.at(-2)));
  assert.deepEqual(session.asked.at(-1), ['respond', { audio: false }]);
  assert.deepEqual(typed, []); assert.deepEqual(applied, []);
  session.fire('turnEnd', { interrupted: false });
  // a question and an order in one response: the order still acknowledged
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('toolCall', { id: 'd3', name: 'details', args: { topic: 'plan' } });
  session.fire('toolCall', { id: 'o3', name: 'dispatch_order', args: { order: 'attack their natural' } });
  session.fire('transcript', { role: 'player', text: 'Attack their natural.' });
  session.fire('turnEnd', { interrupted: false });
  assert.ok(shown.some(a => a[0] === ackFor('attack their natural')), JSON.stringify(shown.slice(-4)));
});

test("voice: its own orders and stop through the gate; cancel that takes back the relay's lines for the last order", { skip }, async () => {
  const { session, applied, loop } = await run();
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('toolCall', { id: 't1', name: 'train', args: { unit: 'Guard', n: 2 } });
  assert.equal(applied[0][0], 2, 'an insert'); assert.equal(session.asked.at(-1)[2].status, 'ok');
  session.fire('toolCall', { id: 't2', name: 'stop', args: {} });
  assert.deepEqual(applied.at(-1), [7], 'paused');
  // the relay's answer to a spoken order (turn 2), then "cancel that"
  assert.equal(loop.edit(2, Float64Array.from([2, 255, 301, 0, 1, 3, 2, 0])), '');
  session.fire('toolCall', { id: 't3', name: 'cancel_last', args: {} });
  assert.deepEqual(applied.at(-1), [4, 301], "the relay's insert cancelled");
});

test("voice: the game's announcer heard back is never an order (the echo guard); the bubble's lines are read, never heard: answering one is an order", { skip }, async () => {
  const { v, session, typed } = await run();
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'Base under attack' });
  session.fire('toolCall', { id: 'e1', name: 'dispatch_order', args: { order: 'base under attack' } });
  assert.deepEqual(typed, []);
  assert.equal(session.asked.at(-1)[2].status, 'ignored');
  session.fire('turnEnd', { interrupted: false });
  // the bubble asked which mine: "East." is the player's answer, not an echo
  v.say('Which mine, east or west?');
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'East.' });
  session.fire('toolCall', { id: 'e2', name: 'dispatch_order', args: { order: 'East.' } });
  assert.deepEqual(typed, [['East.', { spoken: true }]]);
});

test("voice: an order's acknowledgment waits for its words' transcript (their language), and says what really happened", { skip }, async () => {
  const later = [];
  const { session, shown } = await run({ later: (fn, ms) => { later.push([fn, ms]); return () => { later.length = 0; }; } });
  // Romanian heard only after the turn ended: the acknowledgment waits, then speaks Romanian
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('toolCall', { id: 'a1', name: 'train', args: { unit: 'Guard', n: 5 } });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(shown.length, 0, 'held for the transcript');
  session.fire('transcript', { role: 'player', text: 'Antrenează cinci gardieni.' });
  assert.deepEqual(shown.map(x => x[0]), ['Antrenez 5 Guards.']);
  // no transcript at all: shown after the wait, in the last language
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('toolCall', { id: 'a2', name: 'cancel_last', args: {} });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(later.at(-1)?.[1], 1500);
  later.at(-1)[0]();
  assert.equal(shown.at(-1)[0], 'Anulat.');
  // nothing to cancel: said so, never "Cancelled."
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'Cancel that, never mind.' });
  session.fire('toolCall', { id: 'a3', name: 'cancel_last', args: {} });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(shown.at(-1)[0], 'Nothing to cancel.');
  // a train the game refuses (a unit we do not have): never "Training"
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'Train five dragons.' });
  session.fire('toolCall', { id: 'a4', name: 'train', args: { unit: 'Dragon', n: 5 } });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(shown.at(-1)[0], "Can't do that.");
});

test('voice: every way out lets the mic go and closes the call; a hang-up and a lost link each say so', { skip }, async () => {
  let r = await run();
  r.v.stop();
  assert.ok(r.tracks.every(t => t.stopped) && r.session.closed);
  assert.ok(r.audio.some(a => a[0] === 'voice' && a[1] === false));
  assert.equal(r.loop.edit, null); assert.equal(r.states.at(-1), 'off');
  r = await run();
  r.session.fire('close', { code: 1000 });
  assert.equal(r.lines.at(-1), ENDED.hangup); assert.ok(r.tracks.every(t => t.stopped));
  r = await run();
  r.session.pc.connectionState = 'failed'; r.session.pc.listeners.forEach(f => f());
  assert.equal(r.lines.at(-1), ENDED.lost); assert.ok(r.tracks.every(t => t.stopped));
});

test('voice: a refused call (busy, a cap, off) and a blocked mic are told, and the mic let go', { skip }, async () => {
  const busy = Object.assign(Error('refused'), { status: 409, code: 'busy' });
  let r = await run({ fail: busy });
  assert.match(r.lines.at(-1), /already starting/); assert.ok(r.tracks.every(t => t.stopped)); assert.equal(r.v.state, 'off');
  r = await run({ fail: Object.assign(Error('x'), { status: 429, code: 'limit', relayMessage: "Today's voice time is used up. More tomorrow." }) });
  assert.equal(r.lines.at(-1), "Today's voice time is used up. More tomorrow.");
  r = await run({ mic: Object.assign(Error('no'), { name: 'NotAllowedError' }) });
  assert.match(r.lines.at(-1), /microphone is blocked/);
});

test("voice: the player's words for each trouble, never a model's name", () => {
  const cases = [
    [{ status: 409, code: 'busy' }, /already starting/], [{ status: 409, code: 'nogame' }, /still connecting/], [{ name: 'TimeoutError' }, /could not connect/], [{ name: 'NotSupportedError' }, /isn't supported/],
    [{ status: 429, code: 'limit' }, /used up/], [{ status: 429, code: 'busy', relayMessage: 'Too many calls: try again in a minute.' }, /Too many calls/],
    [{ status: 401 }, /Sign in again/], [{ status: 403 }, /isn't open yet/], [{ status: 503 }, /isn't available/],
    [{ status: 500 }, /could not start/], [new TypeError('fetch failed'), /connection/],
    [{ name: 'NotAllowedError' }, /blocked/], [{ name: 'NotFoundError' }, /No microphone/],
  ];
  for (const [e, re] of cases) { const t = voiceTrouble(e); assert.match(t, re, JSON.stringify(e)); assert.doesNotMatch(t, /Claude|OpenAI|GPT/i); }
  for (const t of Object.values(ENDED)) assert.doesNotMatch(t, /Claude|OpenAI/i);
});

test('in-app browsers: Instagram, Facebook, LinkedIn, TikTok and Android web views; never Safari, Chrome or Firefox', () => {
  for (const ua of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0.0.0',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LinkedInApp',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 musical_ly_2023',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36',
  ]) assert.equal(inAppBrowser(ua), true, ua);
  for (const ua of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0',
  ]) assert.equal(inAppBrowser(ua), false, ua);
});

test("voice: the words checked against echo are this utterance's, never the last one's", { skip }, async () => {
  const { v, session } = await run();
  // "stop" heard, the app said "Stopping."; then "cancel that" whose transcript has not come when the call does
  session.fire('speechStart'); session.fire('transcript', { role: 'player', text: 'stop' }); session.fire('speechEnd');
  v.say('Stopping.');
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('toolCall', { id: 'x', name: 'cancel_last', args: {} });
  assert.notEqual(session.asked.at(-1)[2]?.status, 'ignored', 'not taken for the game speaking');
});

test('voice: text out: narration dropped, answers cut, nothing unprompted; warnings bold at once; the player\'s language followed', { skip }, async () => {
  const { v, session, shown } = await run();
  // an answer after a lookup: its narration taken out
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'How many wind turbines can I build?' });
  session.fire('transcript', { role: 'model', text: 'Let me check the rules.', full: 'Let me check the rules.' });
  session.fire('toolCall', { id: 'r1', name: 'details', args: { topic: 'rules', about: 'Wind turbine' } });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(shown.length, 0, 'only narration: nothing shown');
  session.fire('turnStart');
  session.fire('transcript', { role: 'model', text: 'One moment. Five per finished Data center.', full: 'One moment. Five per finished Data center.' });
  session.fire('turnEnd', { interrupted: false });
  assert.deepEqual(shown.map(x => x[0]), ['Five per finished Data center.']);
  // a turn nobody asked for: dropped, logged as such
  session.fire('turnStart');
  session.fire('transcript', { role: 'model', text: 'Their army is moving.', full: 'Their army is moving.' });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(shown.length, 1);
  assert.deepEqual([v.log.at(-1).cause, v.log.at(-1).shown], ['none', null]);
  // a warning: at once, bold, while the player talks too
  session.fire('speechStart');
  v.news([{ tick: 900, rank: '!!', line: '0:30 !! under attack: your main base by 3 Knights' }]);
  v.say('Under attack at your main base.', { warning: true, place: 'your main base' });
  assert.deepEqual(shown.at(-1), ['Under attack at your main base.', { warning: true, place: 'your main base', tile: [5, 5] }]);
  session.fire('speechEnd'); session.fire('turnStart'); session.fire('turnEnd', { interrupted: false });
  // Romanian heard: the app's own lines in Romanian, the game's names in English
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'Antrenează cinci cavaleri.' });
  assert.equal(v.lang, 'ro');
  session.fire('toolCall', { id: 'r2', name: 'train', args: { unit: 'cavaleri', n: 5 } });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(shown.at(-1)[0], 'Antrenez 5 Knights.');
  // "stop" is a word of both: the last language stays
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'Stop.' });
  session.fire('toolCall', { id: 'r3', name: 'stop', args: {} });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(shown.at(-1)[0], 'Opresc.');
  // and back to English
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'Cancel that.' });
  session.fire('toolCall', { id: 'r4', name: 'cancel_last', args: {} });
  session.fire('turnEnd', { interrupted: false });
  assert.equal(v.lang, 'en');
  assert.equal(shown.at(-1)[0], 'Cancelled.');
});

test('voice: a mic that comes after its start was replaced is let go; a start that never connects gives up', { skip }, async () => {
  const slow = track(), fast = track();
  let first;
  const gum = () => new Promise(res => { if (!first) first = res; else res({ getTracks: () => [fast] }); });
  const r = await run({ gum });
  const a = r.v.start();
  r.v.stop(); // (tapped off while the first asks for the mic)
  const b = r.v.start();
  await b;
  first({ getTracks: () => [slow] });
  await a;
  assert.equal(slow.stopped, true, "the replaced start's mic let go");
  assert.equal(fast.stopped, false, "the newer start's mic kept");
  assert.equal(r.v.state, 'live');
  // never connecting: the timeout ends it
  let fire;
  const h = await run({ hang: true, later: (fn) => { fire = fn; return () => {}; } });
  const started = h.v.start();
  await new Promise(res => setTimeout(res, 0));
  fire();
  await started;
  assert.match(h.lines.at(-1), /could not connect/); assert.ok(h.tracks.every(t => t.stopped)); assert.equal(h.v.state, 'off');
});

test("voice: the game's sound at the battle setting while the mic is open, nothing lower: the voice writes", { skip }, async () => {
  const { v, session, audio } = await run();
  assert.deepEqual(audio.filter(a => a[0] === 'voice'), [['voice', true]], 'the mic open: the battle setting (voiceAudio)');
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart'); session.fire('turnEnd', { interrupted: false });
  assert.equal(audio.some(a => a[0] === 'duck'), false, 'neither the player talking nor a reply ducks it');
  v.stop();
  assert.deepEqual(audio.filter(a => a[0] === 'voice').at(-1), ['voice', false]);
});

/** The toggle over fake DOM: a button, a line, a wake lock recording its reasons, a run whose stop draws off. */
function toggle({ refuse = () => '' } = {}) {
  const classes = new Set(), attrs = {}, span = { textContent: '' };
  let click = null;
  const button = { hidden: true, title: '', classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    setAttribute: (k, v) => { attrs[k] = v; }, querySelector: () => span, addEventListener: (_, f) => { click = f; } };
  const line = { textContent: '', hidden: true };
  const held = [], stops = [];
  const wake = { set: (reason, on) => held.push([reason, on]) };
  globalThis.Audio ??= class { constructor() { this.autoplay = false; } setAttribute() {} play() { return Promise.resolve(); } pause() {} removeAttribute() {} load() {} };
  let ui = null;
  class VoiceRun {
    constructor(d) { ui = d.ui; }
    async start() { ui.state('starting'); ui.state('live'); }
    stop(why = '') { stops.push(why); ui.state('off'); if (why) ui.line(why); }
  }
  const m = micToggle({ button, line, unlock: () => {}, load: async () => ({ VoiceRun }), runDeps: () => ({}), refuse, wake, userAgent: 'Mozilla/5.0 Chrome/130' });
  return { m, tap: () => click(), held, stops, line, attrs, voiceHeld: () => { const l = held.filter(h => h[0] === 'voice').at(-1); return !!l?.[1]; } };
}

test("the mic toggle: the screen kept awake while it is on, let go on every way off; a hang-up only when on; a tap refused while it can't start", async () => {
  const t = toggle();
  t.m.show(true, true);
  assert.equal(t.voiceHeld(), false, 'off: the screen may sleep');
  await t.tap();
  assert.equal(t.m.shown().state, 'live'); assert.equal(t.voiceHeld(), true, 'live: held');
  await t.tap();
  assert.equal(t.m.shown().state, 'off'); assert.equal(t.voiceHeld(), false, 'tapped off: let go');
  // the hang-ups: each with its line, the lock let go; off already, nothing said
  for (const [stop, line] of [[() => t.m.hangUp('Voice off while paused: tap the mic to talk again.'), /paused/], [() => t.m.stop(), null],
    [() => t.m.show(false, false), null], [() => t.m.reset(), null]]) {
    await t.tap(); assert.equal(t.voiceHeld(), true);
    stop();
    assert.equal(t.m.shown().state, 'off'); assert.equal(t.voiceHeld(), false);
    if (line) assert.match(t.m.shown().line, line);
    t.m.show(true, true);
  }
  const before = t.stops.length;
  t.m.hangUp('Voice off: the link to the commander dropped. Tap the mic once it is back.');
  assert.equal(t.stops.length, before, 'off: no hang-up'); assert.equal(t.m.shown().line, '', 'and no line');
  // a tap while it cannot start: told why, nothing started, nothing held
  let why = 'Resume the game to talk to the commander.';
  const r = toggle({ refuse: () => why });
  r.m.show(true, true);
  await r.tap();
  assert.equal(r.m.shown().state, 'off'); assert.equal(r.m.shown().line, why); assert.equal(r.voiceHeld(), false);
  why = ''; await r.tap();
  assert.equal(r.m.shown().state, 'live');
});

test("the mic's applied settings: echo cancellation and the rest, what it can do, never which device", () => {
  const track = { getSettings: () => ({ deviceId: 'abc', groupId: 'g', echoCancellation: true, noiseSuppression: true, autoGainControl: false, sampleRate: 48000, channelCount: 1 }),
    getCapabilities: () => ({ deviceId: 'abc', echoCancellation: [true, false] }) };
  assert.deepEqual(micSettingsOf({ getAudioTracks: () => [track] }),
    { echoCancellation: true, noiseSuppression: true, autoGainControl: false, sampleRate: 48000, channelCount: 1, canCancelEcho: [true, false] });
  assert.equal(micSettingsOf({ getAudioTracks: () => [] }), null);
  assert.deepEqual(micSettingsOf({ getAudioTracks: () => [{}] }), {}, 'a browser that says nothing');
  assert.equal(micSettingsOf({ getAudioTracks: () => { throw Error('x'); } }), null);
});

test("voice: the model told the player's language when it changes (a note before the reply is asked for), once per change", { skip }, async () => {
  const { session } = await run();
  const notes = () => session.asked.filter(a => a[0] === 'note').map(a => a[1]);
  // English heard: the session's own language, no note
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'How many villagers do we have?' });
  session.fire('turnEnd', { interrupted: false });
  assert.deepEqual(notes(), []);
  // Romanian heard: one note, before the answer is asked for
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'Câți săteni avem?' });
  assert.deepEqual(notes(), [langNote('ro')]);
  session.fire('toolCall', { id: 'l1', name: 'details', args: { topic: 'workers' } });
  assert.equal(session.asked.at(-2)[2].reply_in, 'Romanian', 'the language in the tool result too, nearest the answer');
  const at = session.asked.findIndex(a => a[0] === 'note');
  assert.ok(at >= 0 && at < session.asked.length - 1 && session.asked.at(-1)[0] === 'respond', 'the note goes before the answer is asked for');
  session.fire('turnEnd', { interrupted: false });
  // the next Romanian utterance: the note told already, never again; and before its reply is asked for, it is known
  session.fire('speechStart'); session.fire('speechEnd');
  assert.deepEqual(notes(), [langNote('ro')]);
  session.fire('turnStart'); session.fire('transcript', { role: 'player', text: 'Cât costă un cavaler?' }); session.fire('turnEnd', { interrupted: false });
  assert.deepEqual(notes(), [langNote('ro')]);
  // back to English: told so
  session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
  session.fire('transcript', { role: 'player', text: 'What does a Knight cost?' });
  assert.deepEqual(notes(), [langNote('ro'), langNote('en')]);
  assert.match(langNote('ro'), /^Reply in Romanian/); assert.match(langNote('en'), /^Reply in English/);
});

test("voice: its own orders (stop, cancel, train, hold, your turn) show the app's acknowledgment in the player's language, never the model's words", { skip }, async () => {
  const { session, shown, v } = await run();
  const turn = (heard, name, args, said) => {
    session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
    session.fire('transcript', { role: 'player', text: heard });
    session.fire('transcript', { role: 'model', text: said, full: said });
    session.fire('toolCall', { id: `o${shown.length}`, name, args });
    session.fire('turnEnd', { interrupted: false });
    return shown.at(-1)[0];
  };
  assert.equal(turn('Your turn.', 'your_turn', {}, 'Okay, back to you.'), 'Carrying on.', 'never "back to you": the commander takes over');
  assert.equal(v.log.at(-2).shown, null, "the model's words dropped, logged");
  assert.equal(turn('E rândul tău.', 'your_turn', {}, 'Bine, înapoi la tine.'), 'Continui.');
  assert.equal(turn('Antrenează cinci gardieni.', 'train', { unit: 'Guard', n: 5 }, 'Sure, five more guards coming right up.'), 'Antrenez 5 Guards.');
  assert.equal(turn('Please stop the army now.', 'stop', {}, 'Halting all operations.'), 'Stopping.');
  // a dispatched order keeps the voice's own words (trimmed): only its own orders are the app's
  assert.equal(turn('Build a barracks by the east mine.', 'dispatch_order', { order: 'build a barracks by the east mine' }, 'Barracks going up.'), 'Barracks going up.');
});

test('voice: a reply never shows ids, tiles or JSON: places in words from the game now, or the sentence dropped', { skip }, async () => {
  const { session, shown } = await run();
  const answer = (said) => {
    session.fire('speechStart'); session.fire('speechEnd'); session.fire('turnStart');
    session.fire('transcript', { role: 'player', text: 'Where are our workers?' });
    session.fire('transcript', { role: 'model', text: said, full: said });
    session.fire('turnEnd', { interrupted: false });
    return shown.at(-1)?.[0] ?? null;
  };
  assert.equal(answer('Six at mine 43 (your main).'), 'Six at your main mine.');
  assert.equal(answer('Your army is at 6,5.'), 'Your army is near your main base.');
  const before = shown.length;
  answer('{"group":"g1","at":[5,5]}');
  assert.equal(shown.length, before, 'JSON: nothing shown');
});
