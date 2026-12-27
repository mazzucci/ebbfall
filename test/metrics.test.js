import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCounters, startFields } from '../src/metrics/counters.js';
import { context, endpoint } from '../src/metrics/context.js';
import { ageBucket, countBucket, minuteBucket, history } from '../src/metrics/history.js';
import { elementFailure, failureKind, listen } from '../src/metrics/listeners.js';
import { elementFailures, excerpt, validEvent } from '../src/metrics/schema.js';

function fixture(url = 'https://ebbfall.com/?from=manual') {
  const values = new Map(), sent = [];
  const store = { get: k => values.get(k) ?? null, set: (k, v) => values.set(k, v) };
  const w = Object.assign(new EventTarget(), { location: new URL(url), screen: { width: 1280, height: 720 },
    navigator: { sendBeacon: (path, body) => { sent.push([path, JSON.parse(body)]); return true; } },
    document: Object.assign(new EventTarget(), { referrer: '' }), matchMedia: () => ({ matches: false }) });
  w.top = w;
  return { w, store, sent, values, c: makeCounters(w, store, () => Date.UTC(2026, 11, 1)) };
}
const common = { build: 'dev', input: 'mouse', device: 'desktop', source: 'manual', age: '0', days: '1', games: '1' };
const setup = { mode: 'online', size: 128, seats: 4, teams: 2, people: 'vael', computers: '1v2h' };

test('only resolved seat settings enter a start, including multiple computers, a duel or no computers', () => {
  const world = { factions: ['vael', 'humans', 'vael', 'humans'], teams: [1, 1, 3, 3], me: 0, names: ['private'] };
  assert.deepEqual(startFields('online', world, 128, [false, false, true, true], [0, 0, 1, 2], 1), setup);
  for (const mode of ['single', 'challenge', 'tutorial']) {
    const fields = startFields(mode, { factions: ['vael', 'humans'], teams: [0, 1], me: 0 }, 96, [false, true], [], 0);
    assert.equal(fields.computers, '0h');
    assert.ok(validEvent({ event: 'start', ...common, ...fields }));
  }
  assert.equal(startFields('online', world, 128, [], [], 1).computers, '');
});

test('start, first hide, error and end have only the allowed fields; ending or quitting disarms hide', () => {
  const { c, sent } = fixture();
  let seconds = 119;
  c.start(setup, () => seconds);
  c.hide(); c.hide();
  c.error('js', 'Cannot read properties of null (reading "player typed this?name=private")');
  seconds = 610;
  c.end('conceded'); c.hide(); c.end('lost');
  assert.deepEqual(sent, [
    ['/m', { ...common, event: 'start', ...setup }],
    ['/m', { ...common, event: 'left', minutes: '<2' }],
    ['/m', { ...common, event: 'error', kind: 'js', message: 'Cannot read properties of null' }],
    ['/m', { ...common, event: 'end', result: 'conceded', minutes: '10-20', mode: 'online' }],
  ]);
  assert.ok(sent.every(([, event]) => validEvent(event)));
  c.start(setup, () => 0); c.stop(); c.hide();
  assert.equal(sent.length, 5);
  c.start({ ...setup, room: 'private' }, () => 0);
  assert.equal(sent.length, 5, 'a future caller cannot pass an extra field to the beacon');
});

test('all bucket boundaries', () => {
  assert.deepEqual([0, 119.99, 120, 299, 300, 599, 600, 1199, 1200, 2399, 2400].map(minuteBucket),
    ['<2', '<2', '2-5', '2-5', '5-10', '5-10', '10-20', '10-20', '20-40', '20-40', '40+']);
  assert.deepEqual([0, 1, 2, 7, 8, 30, 31, 360].map(ageBucket), ['0', '1', '2-7', '2-7', '8-30', '8-30', '31+', '31+']);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(countBucket), ['1', '2', '3-5', '3-5', '3-5', '6+', '6+']);
});

test('UTC midnight, repeated games, gaps and capped history; pre-game errors save no dates', () => {
  const { store, values, c } = fixture();
  c.error('load', 'Failed to fetch');
  assert.equal(values.size, 0);
  const first = Date.UTC(2026, 11, 1, 23, 59, 59), next = first + 1000;
  const at = t => history(store, t, true);
  assert.deepEqual(at(first), { age: '0', days: '1', games: '1' });
  store.set('games', '2');
  assert.deepEqual(at(first + 999), { age: '0', days: '1', games: '2' });
  assert.deepEqual(at(next), { age: '1', days: '2', games: '2' });
  for (let i = 1; i <= 4; i++) at(next + i * 86400000);
  const saved = new Map(values);
  store.set('games', '24');
  assert.deepEqual(at(next + 75 * 86400000), { age: '31+', days: '6+', games: '6+' });
  assert.equal(store.get('firstGameDay'), saved.get('firstGameDay'));
  assert.equal(store.get('playDays'), saved.get('playDays'));
  assert.equal(store.get('playDays').split('.').length, 6);
});

test('hosting, benchmark, owner and webdriver gates silence all four events and save no dates', () => {
  const cases = ['http://localhost', 'http://127.0.0.1', 'http://[::1]', 'http://192.168.2.2', 'https://[fd00::8]',
    'http://10.0.0.1', 'http://172.20.0.3', 'https://game.local', 'http://workstation', 'https://ebbfall.com/?bench',
    'https://ebbfall.com/?from=direct', 'https://ebbfall.com/?__ebbfallTestCounters=true', 'http://localhost/?__ebbfallTestCounters=true'];
  for (const url of cases) {
    const { c, w, store, values, sent } = fixture(url);
    if (url.includes('from=direct')) store.set('dev', '1');
    if (url.includes('Counters')) w.navigator.webdriver = true;
    c.start(setup, () => 0); c.hide(); c.end('lost'); c.error('load', 'Failed to fetch');
    c.challengeShared('game'); c.challengeShared('back'); c.challengeOpened(); c.challengeLive();
    assert.deepEqual(sent, [], url);
    assert.equal(values.has('firstGameDay'), false, url);
  }
  const { w, store } = fixture('http://localhost');
  w.__ebbfallTestCounters = true;
  assert.equal(endpoint(w, store), null);
  w.navigator.webdriver = true;
  assert.equal(endpoint(w, store), '/m');
  w.location.search = '?bench';
  assert.equal(endpoint(w, store), null);
});

test('OPTIONS silences every kind at once and on reload, including when changed from another tab', () => {
  const { c, w, store, sent } = fixture();
  assert.equal(c.setting(), 'on');
  c.start(setup, () => 0);
  c.set('off');
  for (const tab of [c, makeCounters(w, store)]) {
    assert.equal(tab.setting(), 'off');
    tab.hide(); tab.end('won'); tab.start(setup, () => 0); tab.error('load', 'Failed to fetch');
  }
  assert.equal(sent.length, 1);
  c.set('on'); c.start(setup, () => 0);
  store.set('counts', 'off'); c.end('won'); c.error('desync', 'Out of sync');
  assert.equal(sent.length, 2);
  c.start(setup, () => 5);
  c.set('on'); c.end('won');
  assert.equal(sent.at(-1)[1].event, 'end', 'the current switch applies at the end card');
});

test('source and device classification expose only their coarse values', () => {
  const { w, store } = fixture('https://html-classic.itch.zone/games/secret/?utm_source=News_1-A&from=mail');
  assert.equal(context(w).source, 'News_1-A');
  assert.equal(endpoint(w, store), 'https://ebbfall.com/m');
  w.location.search = '?utm_source=https%3A%2F%2Fprivate&from=mail';
  assert.equal(context(w).source, 'mail');
  // An assistant, by its own utm_source or the page that linked here: a fixed word, never the address.
  w.location.search = '?utm_source=chatgpt.com&from=mail';
  assert.equal(context(w).source, 'chatgpt');
  w.location.search = '';
  for (const [referrer, source] of [['https://www.perplexity.ai/search/private-question', 'perplexity'], ['https://claude.ai/', 'claude'], ['https://notclaude.ai/', 'direct'], ['https://constructor/', 'direct'], ['not a url', 'direct']]) {
    w.document.referrer = referrer;
    assert.equal(context(w).source, source, referrer);
  }
  w.document.referrer = '';
  w.location.search = '?from=overlongPrivateSource';
  assert.equal(context(w).source, 'direct');
  w.document.referrer = 'https://publisher.itch.io/name?private';
  assert.equal(context(w).source, 'direct', 'top-level arrivals are not itch frames');
  w.top = {};
  assert.equal(context(w).source, 'itch');
  w.document.referrer = 'https://itch.io.example/';
  assert.equal(context(w).source, 'direct');
  w.location.ancestorOrigins = ['https://itch.io'];
  assert.equal(context(w).source, 'itch');
  w.screen = { width: 844, height: 390 };
  w.matchMedia = () => ({ matches: true });
  assert.equal(context(w).device, 'phone');
  assert.equal(context(w).input, 'touch');
  w.screen = { width: 820, height: 1180 };
  assert.equal(context(w).device, 'tablet');
});

test('browser listeners classify failures, never echo variable text, and combine visibility and pagehide', () => {
  const { w, c, sent } = fixture();
  listen(w, c);
  const dispatch = (type, data) => w.dispatchEvent(Object.assign(new Event(type), data));
  dispatch('unhandledrejection', { reason: new Error('private chat ' + 'x'.repeat(400)) });
  dispatch('error', { error: new WebAssembly.RuntimeError('unreachable at /home/private/file.js?token') });
  dispatch('webglcontextlost', {});
  c.error('load', 'Failed to fetch dynamically imported module: https://private/?key=a');
  c.error('desync', 'Out of sync: at C:\\Users\\name');
  assert.deepEqual(sent, [], 'held until a person touches the page');
  dispatch('keydown', {});
  assert.deepEqual(sent, [], "a script's own keydown is no person's (isTrusted false)");
  c.touch(); // (as a real key or press does: listeners.js)
  assert.deepEqual(sent.map(([, e]) => [e.kind, e.message]), [['js', ''], ['wasm', 'unreachable'],
    ['webgl', 'WebGL context lost'], ['load', 'Failed to fetch dynamically imported module'], ['desync', 'Out of sync']]);
  c.start(setup, () => 190);
  w.document.hidden = true;
  w.document.dispatchEvent(new Event('visibilitychange'));
  dispatch('pagehide', {});
  assert.deepEqual(sent.slice(5).map(([, e]) => e.event), ['start', 'left']);
});

test('a missing WebAssembly runtime can still report a failed load', () => {
  const wasm = globalThis.WebAssembly;
  try {
    globalThis.WebAssembly = undefined;
    assert.equal(failureKind(new Error('WebAssembly unavailable'), 'load'), 'load');
  } finally { globalThis.WebAssembly = wasm; }
});

test("a friend's challenges: shared (after a game, or sent now), sent back, opened, a room from one; no link, code or name; an end with its mode, or without (an older copy)", () => {
  const { c, sent, values } = fixture();
  c.touch(); // (a link opened by a person: the page touched)
  c.challengeShared('game'); c.challengeShared('now'); c.challengeShared('back'); c.challengeOpened(); c.challengeLive();
  assert.deepEqual(sent.map(([, e]) => e), [
    { ...common, event: 'challenge_shared', via: 'game' }, { ...common, event: 'challenge_shared', via: 'now' },
    { ...common, event: 'challenge_back' }, { ...common, event: 'challenge_opened' }, { ...common, event: 'challenge_live' },
  ]);
  assert.ok(sent.every(([, e]) => validEvent(e)));
  assert.equal(values.has('firstGameDay'), false, 'not a game: no play day saved');
  for (const bad of [
    { event: 'challenge_shared', via: 'back' }, { event: 'challenge_shared' }, { event: 'challenge_shared', via: 'now', code: '2.4.1.n.v00h12' },
    { event: 'challenge_opened', name: 'Ana' }, { event: 'challenge_back', via: 'game' }, { event: 'challenge_live', room: 'BCDFGH' },
    { event: 'end', result: 'won', minutes: '2-5', mode: 'watch' }, { event: 'end', result: 'won', minutes: '2-5', mode: 'challenge', by: 'Ana' },
    { event: 'start', mode: 'challenge_live', size: 96, seats: 2, teams: 2, people: 'vael', computers: '0h' },
  ]) assert.equal(validEvent({ ...common, ...bad }), false, JSON.stringify(bad));
  assert.ok(validEvent({ ...common, event: 'end', result: 'won', minutes: '2-5', mode: 'challenge' }));
  assert.ok(validEvent({ ...common, event: 'end', result: 'won', minutes: '2-5' }), 'an older copy of the game: an end without its mode');
  c.start({ mode: 'challenge', size: 96, seats: 2, teams: 2, people: 'vael', computers: '2h' }, () => 754); c.end('won');
  assert.deepEqual(sent.at(-1)[1], { ...common, event: 'end', result: 'won', minutes: '10-20', mode: 'challenge' });
});

test('a page nobody touches sends nothing it counted by itself: held until a press or key, a few at most, or a game start', () => {
  const { w, c, sent } = fixture();
  listen(w, c);
  for (let i = 0; i < 12; i++) c.error('load', 'Failed to load script');
  c.challengeOpened();
  assert.deepEqual(sent, [], 'a crawler, a prerender or a visit closed while loading');
  const trusted = new Event('pointerdown');
  Object.defineProperty(trusted, 'isTrusted', { value: true }); // (the browser's own input; a script's dispatch is not)
  w.dispatchEvent(trusted);
  assert.deepEqual(sent.map(([, e]) => e.event), Array(8).fill('error'), 'the first eight, at the first touch');
  assert.ok(sent.every(([, e]) => validEvent(e) && e.age === '0' && e.games === '1'));
  c.challengeOpened(); c.error('js', 'Script error.');
  assert.deepEqual(sent.slice(8).map(([, e]) => e.event), ['challenge_opened', 'error'], 'touched: at once');

  const b = fixture();
  b.c.error('load', 'Load failed');
  b.c.start(setup, () => 0);
  assert.deepEqual(b.sent.map(([, e]) => e.event), ['error', 'start'], 'a game started: held ones first, before the game');
  b.c.error('wasm', 'unreachable');
  assert.equal(b.sent.at(-1)[1].kind, 'wasm');
  const off = fixture();
  off.c.error('load', 'Load failed'); off.c.set('off'); off.c.touch();
  assert.deepEqual(off.sent, [], 'OPTIONS off when the page is touched: nothing held goes');
});

test("each engine's load failure keeps its known words and never its address", () => {
  const cases = [
    ['TypeError: x', ''],
    ['Failed to fetch dynamically imported module: https://ebbfall.com/assets/main-abc.js', 'Failed to fetch dynamically imported module'],
    ['error loading dynamically imported module: https://ebbfall.com/assets/main-abc.js', 'error loading dynamically imported module'],
    ['Importing a module script failed.', 'Importing a module script failed'],
    ["failed to fetch Wasm: 404 Not Found fetching 'https://ebbfall.com/assets/sim.wasm'", 'failed to fetch Wasm'],
    ["Failed to execute 'compile' on 'WebAssembly': HTTP status code is not ok", "Failed to execute 'compile' on 'WebAssembly'"],
    ["WebAssembly: Response has unsupported MIME type '' expected 'application/wasm'", 'WebAssembly: Response has unsupported MIME type'],
    ["Unexpected response MIME type. Expected 'application/wasm'", 'Unexpected response MIME type'],
    ['NetworkError when attempting to fetch resource.', 'NetworkError when attempting to fetch resource'],
    ['Failed to fetch', 'Failed to fetch'], ['Load failed', 'Load failed'],
    ['Unable to preload CSS for /assets/main-abc.css', 'Unable to preload CSS'],
    ...elementFailures.map(m => [m, m]),
  ];
  for (const [message, kept] of cases) {
    assert.equal(excerpt('load', message), kept, message);
    assert.ok(validEvent({ ...common, event: 'error', kind: 'load', message: kept }), message);
  }
  assert.equal(excerpt('js', 'Failed to load script'), '', 'a kind keeps its own words only');
});

test("a file of the page that failed: fixed words by its kind; another site's file (the analytics beacon) is not the game's", () => {
  const at = 'https://ebbfall.com';
  const el = (tagName, props = {}) => ({ tagName, ...props });
  assert.equal(elementFailure(el('SCRIPT', { src: 'https://static.cloudflareinsights.com/beacon.min.js' }), at), null);
  assert.equal(elementFailure(el('SCRIPT', { src: 'https://accounts.google.com/gsi/client' }), at), null);
  assert.equal(elementFailure(el('SCRIPT', { src: 'https://ebbfall.com/assets/index-abc.js' }), at), 'Failed to load script');
  assert.equal(elementFailure(el('LINK', { rel: 'modulepreload', href: '/assets/main-abc.js' }), at), 'Failed to load module preload');
  assert.equal(elementFailure(el('LINK', { rel: 'stylesheet', href: 'https://ebbfall.com/assets/main-abc.css' }), at), 'Failed to load stylesheet');
  assert.equal(elementFailure(el('LINK', { rel: 'icon', href: 'https://ebbfall.com/x.png' }), at), 'Failed to load element');
  assert.equal(elementFailure(el('IMG', { src: 'https://ebbfall.com/menu/trailer.jpg', currentSrc: 'https://ebbfall.com/menu/trailer.jpg' }), at), 'Failed to load image');
  assert.equal(elementFailure(el('VIDEO', { src: '', currentSrc: '' }), at), 'Failed to load media');
  assert.equal(elementFailure(el('IMG', { src: 'https://other.example/a.png' }), at), null);

  const { w, c, sent } = fixture();
  listen(w, c); c.touch();
  const failed = target => { const e = new Event('error'); Object.defineProperty(e, 'target', { value: target }); w.dispatchEvent(e); };
  failed(el('SCRIPT', { src: 'https://static.cloudflareinsights.com/beacon.min.js' }));
  failed(el('LINK', { rel: 'modulepreload', href: 'https://ebbfall.com/assets/main-abc.js?private' }));
  assert.deepEqual(sent.map(([, e]) => [e.kind, e.message]), [['load', 'Failed to load module preload']]);
});
