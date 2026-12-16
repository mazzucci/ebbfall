// The commander's browser client, its pure parts (src/client/commander/): the turn loop (when turns go out, a typed
// order at once, each line applied, the results after a turn's `done`, the relay's errors), the transport's framing,
// the driver chip, the sign-in's checks and where the relay is, and the camera's easing. Last, the loop with the
// in-page mock relay against the real sim (skipped when src/engine/pkg/ is not built; CI sets ENDFALL_REQUIRE_WASM=1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { TurnLoop, MINUTE, clock, gameId, contextOf, BACKOFF, FIRST_TRIES, PING_MS, HEARD_MS, QUEUE_MAX, RELAY, capResults } from '../src/client/commander/turns.js';
import { parseFrame, socketTransport, ERRORS, PROTO } from '../src/client/commander/transport.js';
import { chipState, selectionTakes, TAKE } from '../src/client/commander/driver.js';
import { signinBody, relayBase, socketUrl, available, accountApi, mockAsked, debugAsked, ownerAsked, offered } from '../src/client/commander/api.js';
import { smoothDamp, inside, plan, CameraDirector, CAMERA } from '../src/client/commander/camera.js';

// ---- the turn loop, with a fake game and a fake transport ----

/** A fake game: `lines` queued for the stream, `wakeNext` makes the next drained lines wake, edits recorded. */
function fakeGame() {
  const g = { t: 0, queued: [], woke: false, edits: [], refuse: null, headers: 0, plan: { on: true, driver: 'commander', items: [] } };
  return Object.assign(g, {
    tick: () => g.t,
    stream: () => g.queued.splice(0),
    wake: () => g.woke,
    header: () => ({ tick: g.t, n: ++g.headers, groups: { g1: { units: [7, 8] } }, mines: [], buildings: [], starts: [{ who: 'you', tx: 5, ty: 5 }], plan: g.plan }),
    status: () => g.plan,
    edit: (w) => { g.edits.push(Array.from(w)); return g.refuse ?? ''; },
    push(rank, line) { g.queued.push({ tick: g.t, rank, line }); g.woke = rank === '!!'; },
  });
}
/** A fake transport: what was sent, and `deliver` to answer as the relay. */
function fakeLink() {
  const l = { sent: [], fns: [], closed: false, made: 0 };
  // (each connect a new transport, as a socket is: the relay's frames go to the newest)
  l.make = () => { const fns = l.fns = []; l.made++; return { send: (m) => l.sent.push(JSON.parse(JSON.stringify(m))), close: () => { l.closed = true; }, listen: (fn) => fns.push(fn) }; };
  l.deliver = (m) => l.fns.forEach(fn => fn(m));
  l.turns = () => l.sent.filter(m => m.t === 'turn');
  return l;
}
/** A loop over fakes, opened and ready: its start turn sent. */
function ready(opts = {}) {
  const game = fakeGame(), link = fakeLink(), said = [], errors = [], later = [], beats = [], statuses = [], clock = { t: 0 };
  const adapt = opts.adapt ?? ((line) => (line.say ? { say: line.say } : line.bad ? { error: 'bad line' } : { wire: Float64Array.from([2, 255, line.id, 0]) }));
  const loop = new TurnLoop({ game, connect: link.make, id: 'abcdef0123456789', vocab: {}, adapt,
    hello: { build: 'b1', people: 'kingdom', level: 'easy', map: 8, size: 128 },
    onSay: (t) => said.push(t), onError: (c, m, started) => errors.push([c, m, started]),
    later: (fn, ms) => { const e = [fn, ms]; later.push(e); return () => { e.cancelled = true; }; },
    every: (fn, ms) => { const e = [fn, ms]; beats.push(e); return () => { e.stopped = true; }; }, now: () => clock.t,
    onStatus: (st) => statuses.push(st) });
  loop.open();
  link.deliver({ t: 'open' });
  if (opts.ready !== false) link.deliver({ t: 'ready', mock: true, today: { games: 1, limit: 5 } });
  return { game, link, loop, said, errors, later, beats, statuses, clock };
}

test('turn loop: hello on open, then the start turn with the lines so far and the header', () => {
  const { link, game } = ready({ ready: false });
  assert.deepEqual(link.sent[0], { t: 'hello', proto: PROTO, game: 'abcdef0123456789', build: 'b1', people: 'kingdom', level: 'easy', map: 8, size: 128 });
  game.push('.', '0:00 . gold 50');
  link.deliver({ t: 'ready', mock: false, today: null });
  const [turn] = link.turns();
  assert.equal(turn.n, 1); assert.equal(turn.why, 'start'); assert.equal(turn.at, '0:00');
  assert.deepEqual(turn.lines.map(l => l.line), ['0:00 . gold 50']);
  assert.equal(turn.header.tick, 0);
  assert.equal('typed' in turn, false);
});

test('turn loop: a turn on each !! wake, none for quieter lines, one a game-minute without one', () => {
  const { game, link, loop } = ready();
  game.t = 300; game.push('!', '0:10 ! Barracks done'); loop.frame();
  assert.equal(link.turns().length, 1, 'a ! line waits for the next turn');
  game.t = 400; game.push('!!', '0:13 !! attacked: 3 Guards'); loop.frame();
  assert.equal(link.turns().length, 2);
  const wake = link.turns()[1];
  assert.equal(wake.why, 'wake');
  assert.deepEqual(wake.lines.map(l => l.rank), ['!', '!!'], 'every line since the last turn');
  loop.frame(); assert.equal(link.turns().length, 2, 'the wake is answered once');
  game.t = 400 + MINUTE - 1; loop.frame(); assert.equal(link.turns().length, 2);
  game.t = 400 + MINUTE; loop.frame();
  assert.equal(link.turns().at(-1).why, 'minute'); assert.equal(link.turns().at(-1).at, clock(400 + MINUTE));
  game.t += MINUTE - 30; game.push('!!', 'x'); loop.frame();
  assert.equal(link.turns().at(-1).why, 'wake', 'a wake resets the minute');
  game.t += 60; loop.frame(); assert.equal(link.turns().at(-1).why, 'wake');
});

test('turn loop: a hidden tab sends no turn; what came goes with the next', () => {
  const { game, link, loop } = ready();
  game.t = 100; game.push('!!', 'lost: 2 Guards'); loop.frame(true);
  game.t = 100 + MINUTE; loop.frame(true);
  assert.equal(link.turns().length, 1);
  loop.frame(false);
  const t = link.turns()[1];
  assert.equal(t.why, 'wake'); assert.deepEqual(t.lines.map(l => l.line), ['lost: 2 Guards']);
});

test('turn loop: a typed order goes at once, cleaned and capped; before the relay is ready it waits, then goes after the start', () => {
  const { link, loop, game } = ready({ ready: false });
  assert.equal(loop.typed('train 5 knights'), 'queued', 'not ready yet: kept');
  link.deliver({ t: 'ready', mock: true });
  assert.deepEqual(link.turns().map(t => t.why), ['start', 'typed'], 'the start turn, then the order');
  game.push('.', 'state');
  assert.equal(loop.typed('  train 5\nknights  '), true);
  const t = link.turns().at(-1);
  assert.equal(t.why, 'typed'); assert.equal(t.typed, 'train 5 knights'); assert.deepEqual(t.lines.map(l => l.line), ['state']);
  assert.equal(loop.typed('   '), false, 'nothing typed: nothing sent');
  loop.typed('x'.repeat(1000));
  assert.equal(link.turns().at(-1).typed.length, 300);
});

test('turn loop: a hand-back is the drive edit then a handback turn', () => {
  const { game, link, loop } = ready();
  game.push('!!', 'your turn: the commander drives');
  assert.equal(loop.handback(), '');
  assert.deepEqual(game.edits.at(-1), [10, 1]);
  const t = link.turns().at(-1);
  assert.equal(t.why, 'handback'); assert.deepEqual(t.lines.map(l => l.line), ['your turn: the commander drives']);
  loop.frame(); assert.equal(link.turns().length, 2, 'its !! is not a second turn');
  game.refuse = 'The commander is off';
  assert.equal(loop.handback(), 'The commander is off'); assert.equal(link.turns().length, 2, 'refused: no turn');
});

test("turn loop: each line applied at once, says shown, results after the turn's done", () => {
  const { game, link, said } = ready();
  link.deliver({ t: 'line', n: 1, line: { say: 'Opening.' } });
  link.deliver({ t: 'line', n: 1, line: { id: 3, train: 'Guard' } });
  assert.deepEqual(said, ['Opening.']);
  assert.deepEqual(game.edits, [[2, 255, 3, 0]], 'applied as it came');
  link.deliver({ t: 'line', n: 1, line: { bad: true } });
  game.refuse = 'No such building';
  link.deliver({ t: 'line', n: 1, line: { id: 4, build: 'Farm' } });
  assert.equal(link.sent.filter(m => m.t === 'results').length, 0, 'nothing before done');
  link.deliver({ t: 'done', n: 1, usage: { input: 1, cached: 0, output: 1 } });
  const r = link.sent.find(m => m.t === 'results');
  assert.equal(r.n, 1);
  assert.deepEqual(r.results, [
    { line: { say: 'Opening.' }, ok: true }, { line: { id: 3, train: 'Guard' }, ok: true },
    { line: { bad: true }, ok: false, reason: 'bad line' }, { line: { id: 4, build: 'Farm' }, ok: false, reason: 'No such building' },
  ]);
  link.deliver({ t: 'done', n: 2 });
  assert.deepEqual(link.sent.at(-1), { t: 'results', n: 2, results: [] });
});

test("turn loop: the adapter's context is the answered turn's header and the plan now", () => {
  const seen = [];
  const { game, link, loop } = ready({ adapt: (line, ctx) => { seen.push(ctx); return { say: 'ok' }; } });
  game.t = 500; game.push('!!', 'x'); loop.frame(); // turn 2, a newer header
  link.deliver({ t: 'line', n: 1, line: { say: 'a' } });
  link.deliver({ t: 'line', n: 2, line: { say: 'b' } });
  assert.equal(seen[0].plan, game.plan);
  assert.deepEqual(seen[0].groups, { g1: [7, 8] });
  assert.deepEqual(seen.map(c => c.home), [{ who: 'you', tx: 5, ty: 5 }, { who: 'you', tx: 5, ty: 5 }]);
  assert.deepEqual(contextOf({}, null, null).groups, {}, 'no header: empty context');
});

test('turn loop: a final error stops it (toast once, no more turns); a model error does not', () => {
  const { game, link, loop, errors } = ready();
  link.deliver({ t: 'error', code: 'model', message: 'overloaded' });
  game.t = MINUTE; loop.frame();
  assert.equal(link.turns().length, 2, 'still going after a model error');
  link.deliver({ t: 'error', code: 'limit', message: 'daily' });
  assert.deepEqual(errors, [['model', 'overloaded', true], ['limit', 'daily', true]]);
  assert.ok(link.closed);
  game.t = 3 * MINUTE; loop.frame();
  assert.equal(loop.typed('hi'), false);
  assert.equal(link.turns().length, 2);
  for (const code of ['auth', 'limit', 'cap', 'off', 'busy', 'proto', 'model', 'closed']) assert.ok(ERRORS[code], code);
  assert.match(ERRORS.limit, /daily limit/i);
});

test('turn loop: a dropped socket reconnects (hello again, the same game id) for as long as the game lasts, backing off', () => {
  const { link, loop, later, errors, statuses } = ready();
  link.deliver({ t: 'closed', clean: false });
  assert.equal(loop.ready, false);
  assert.equal(later.length, 1);
  later[0][0](); // (the reconnect: a new transport)
  assert.equal(link.made, 2);
  link.deliver({ t: 'open' });
  const hellos = link.sent.filter(m => m.t === 'hello');
  assert.equal(hellos.length, 2); assert.equal(hellos[1].game, hellos[0].game);
  link.deliver({ t: 'ready', mock: true });
  assert.equal(link.turns().length, 1, 'after a reconnect: nothing at once (the tab may be hidden)');
  loop.frame(true); assert.equal(link.turns().length, 1, 'hidden: still nothing');
  loop.frame(false);
  assert.equal(link.turns().at(-1).why, 'wake', 'then a wake, not a second start');
  const waits = [];
  for (let i = 0; i < 9; i++) { link.deliver({ t: 'closed', clean: false }); waits.push(later.at(-1)[1]); later.at(-1)[0](); }
  assert.deepEqual(waits, [...BACKOFF, 10000, 10000, 10000], 'backing off to 10 s, never giving up');
  assert.equal(errors.length, 0, 'no "lost" error mid-game: it keeps trying');
  assert.equal(statuses.at(-1).state, 'reconnecting');
});

test('turn loop: the start that never answers hands the seat back after a few tries', () => {
  const { link, loop, later, errors } = ready({ ready: false });
  for (let i = 0; i <= FIRST_TRIES; i++) { link.deliver({ t: 'closed', clean: false }); if (!loop.stopped) later.at(-1)[0](); }
  assert.equal(loop.stopped, true); assert.deepEqual(errors.at(-1), ['closed', '', false]);
});

test('turn loop: across a reconnect every line lands once: the hello says what it had, a repeat is skipped, unanswered turns go again', () => {
  const { game, link, loop, later } = ready();
  link.deliver({ t: 'line', n: 1, s: 1, line: { id: 3, train: 'Guard' } });
  link.deliver({ t: 'done', n: 1, s: 2 });
  game.t = 400; loop.typed('build a barracks'); // turn 2, never answered: the link drops
  link.deliver({ t: 'closed', clean: false }); later.at(-1)[0](); link.deliver({ t: 'open' });
  assert.equal(link.sent.filter(m => m.t === 'hello').at(-1).seen, 2, 'the last numbered frame it had');
  link.deliver({ t: 'ready', turn: 1 }); // the relay never took turn 2
  const again = link.turns().filter(t => t.n === 2);
  assert.equal(again.length, 2, 'turn 2 sent again, the same message'); assert.equal(again[1].typed, 'build a barracks');
  // the relay sends again what came after 2: one already had is skipped
  link.deliver({ t: 'line', n: 1, s: 1, line: { id: 3, train: 'Guard' } });
  link.deliver({ t: 'line', n: 2, s: 3, line: { id: 4, build: 'Barracks', at: [3, 3] } });
  link.deliver({ t: 'line', n: 2, s: 3, line: { id: 4, build: 'Barracks', at: [3, 3] } });
  assert.equal(game.edits.length, 2, 'each line applied once');
  // with the turn already taken by the relay (ready.turn 2), nothing goes again
  link.deliver({ t: 'closed', clean: false }); later.at(-1)[0](); link.deliver({ t: 'open' });
  const before = link.turns().length;
  link.deliver({ t: 'ready', turn: 2 });
  assert.equal(link.turns().length, before);
});

test('turn loop: orders typed while the link is down wait, and go once, in order, when it is back', () => {
  const { link, loop, later, statuses } = ready();
  link.deliver({ t: 'closed', clean: false });
  assert.equal(loop.typed('train 5 archers'), 'queued');
  assert.equal(loop.typed('attack their natural'), 'queued');
  assert.deepEqual(statuses.at(-1), { state: 'reconnecting', queued: 2 });
  for (let i = 0; i < QUEUE_MAX + 3; i++) loop.typed(`order ${i}`);
  assert.equal(loop.queued.length, QUEUE_MAX, 'the oldest dropped past the cap');
  loop.queued = [{ t: 'train 5 archers' }, { t: 'attack their natural' }];
  later.at(-1)[0](); link.deliver({ t: 'open' }); link.deliver({ t: 'ready', turn: 1 });
  assert.deepEqual(link.turns().filter(t => t.typed).map(t => t.typed), ['train 5 archers', 'attack their natural']);
  assert.deepEqual(loop.queued, []);
  link.deliver({ t: 'closed', clean: false }); later.at(-1)[0](); link.deliver({ t: 'open' }); link.deliver({ t: 'ready', turn: 99 });
  assert.equal(link.turns().filter(t => t.typed).length, 2, 'never twice');
  assert.equal(statuses.at(-1).state, 'live');
});

test('turn loop: a heartbeat while up; a link that says nothing back for long is dropped and opened again', () => {
  const { link, loop, beats, clock, later } = ready();
  const beat = beats.at(-1);
  assert.equal(beat[1], PING_MS);
  clock.t = PING_MS; beat[0]();
  assert.deepEqual(link.sent.at(-1), { t: 'ping' });
  link.deliver({ t: 'pong' }); // heard
  const limit = Math.max(HEARD_MS, PING_MS * 2.5);
  clock.t += limit - 1; beat[0](); assert.equal(loop.ready, true);
  clock.t += 2; beat[0]();
  assert.equal(loop.ready, false, 'dead: closed'); assert.ok(link.closed); assert.equal(later.length, 1, 'and opened again');
  assert.equal(beat.stopped, true);
});

test('turn loop: the page back in view or online tries a waiting reconnect at once', () => {
  const { link, loop, later } = ready();
  link.deliver({ t: 'closed', clean: false });
  const made = link.made;
  loop.reconnectNow();
  assert.equal(link.made, made + 1); assert.equal(later.at(-1).cancelled, true, 'the timer let go');
  loop.reconnectNow(); assert.equal(link.made, made + 1, 'one at a time');
});

test("turn loop: a refusal at hello (before the relay was ever ready) is final: no reconnect, no turn", () => {
  const { link, loop, errors, later } = ready({ ready: false });
  link.deliver({ t: 'error', code: 'busy', message: 'The commander is playing in another tab.' });
  assert.deepEqual(errors, [['busy', 'The commander is playing in another tab.', false]]);
  assert.ok(link.closed); assert.equal(loop.stopped, true);
  link.deliver({ t: 'closed', clean: true });
  assert.equal(later.length, 0, 'no reconnect'); assert.equal(link.turns().length, 0);
});

test("turn loop: the relay's own close (4000-4099) is final; a busy without a close is survived", () => {
  const { link, loop, later, errors } = ready();
  link.deliver({ t: 'error', code: 'busy', message: 'try again soon' });
  assert.equal(loop.stopped, false, 'a busy turn: survived');
  link.deliver({ t: 'error', code: 'busy', message: 'The commander is playing in another tab.' });
  link.deliver({ t: 'closed', clean: true, code: 4005 });
  assert.equal(loop.stopped, true); assert.equal(later.length, 0, 'no reconnect to take the game back');
  assert.deepEqual(errors.at(-1), ['busy', 'The commander is playing in another tab.', true], 'the close names it final, with its words');
  assert.equal(errors.length, 3);
});

test('transport: a numbered line and done keep their `s`, a ready its turn, seq and resumed; a pong is read', () => {
  const made = [];
  class WS { constructor() { this.readyState = 0; made.push(this); } send() {} close() {} }
  const got = [], t = socketTransport('ws://x', WS);
  t.listen((m) => got.push(m));
  const ws = made[0]; ws.readyState = 1; ws.onopen();
  for (const f of [{ t: 'ready', mock: true, turn: 4, seq: 9, resumed: true }, { t: 'line', n: 2, s: 7, line: { id: 1 } }, { t: 'done', n: 2, s: 8 }, { t: 'pong' }]) ws.onmessage({ data: JSON.stringify(f) });
  assert.deepEqual(got.slice(1), [{ t: 'ready', mock: true, today: null, turn: 4, seq: 9, resumed: true }, { t: 'line', n: 2, line: { id: 1 }, s: 7 }, { t: 'done', n: 2, s: 8 }, { t: 'pong' }]);
});

test('turn loop: a gap the relay reports moves the numbering past it, told once, and the replay after it applies', () => {
  const gaps = [];
  const { game, link, loop, later } = ready();
  loop.onGap = (g) => gaps.push(g);
  link.deliver({ t: 'line', n: 1, s: 1, line: { id: 3, train: 'Guard' } });
  link.deliver({ t: 'closed', clean: false }); later.at(-1)[0](); link.deliver({ t: 'open' });
  link.deliver({ t: 'ready', turn: 1, seq: 80, resumed: true });
  link.deliver({ t: 'gap', from: 2, to: 15 });
  link.deliver({ t: 'line', n: 1, s: 16, line: { id: 4, train: 'Guard' } });
  assert.deepEqual(gaps, [{ t: 'gap', from: 2, to: 15 }]); assert.equal(game.edits.length, 2);
  assert.deepEqual(parseFrame('{"t":"gap","from":2,"to":15}'), { t: 'gap', from: 2, to: 15 });
  assert.equal(parseFrame('{"t":"gap","from":5,"to":2}'), null);
});

test("turn loop: a resumed link's frames before its ready wait for the replay; a game the relay began afresh starts the numbering again", () => {
  const { game, link, loop, later } = ready();
  link.deliver({ t: 'line', n: 1, s: 1, line: { id: 3, train: 'Guard' } });
  link.deliver({ t: 'closed', clean: false }); later.at(-1)[0](); link.deliver({ t: 'open' });
  link.deliver({ t: 'line', n: 1, s: 3, line: { id: 5, train: 'Guard' } }); // (a running turn's next frame, before ready)
  assert.equal(game.edits.length, 1, 'not taken before ready');
  link.deliver({ t: 'ready', turn: 1, seq: 3, resumed: true });
  link.deliver({ t: 'line', n: 1, s: 2, line: { id: 4, train: 'Guard' } });
  link.deliver({ t: 'line', n: 1, s: 3, line: { id: 5, train: 'Guard' } });
  assert.equal(game.edits.length, 3, 'the missed one and the next, each once');
  // the relay lost the game (another tab took it, its memory forgotten): a fresh start, numbered from 1 again
  link.deliver({ t: 'closed', clean: false }); later.at(-1)[0](); link.deliver({ t: 'open' });
  link.deliver({ t: 'ready', turn: 0, seq: 0, resumed: false });
  link.deliver({ t: 'line', n: 1, s: 1, line: { id: 9, train: 'Guard' } });
  assert.equal(game.edits.length, 4, 'not skipped as had');
});

test('turn loop: the model may not turn the plan on or off, nor take control back unless asked in a typed order', () => {
  const adapt = (line) => ({ wire: Float64Array.from(line.w) });
  const { game, link, loop } = ready({ adapt });
  link.deliver({ t: 'line', n: 1, line: { w: [1] } });
  link.deliver({ t: 'line', n: 1, line: { w: [0] } });
  link.deliver({ t: 'line', n: 1, line: { w: [10, 1] } });
  link.deliver({ t: 'line', n: 1, line: { w: [10, 0] } });
  link.deliver({ t: 'line', n: 1, line: { w: [7] } });
  assert.deepEqual(game.edits, [[10, 0], [7]], 'only the drive to the player and a pause reached the sim');
  link.deliver({ t: 'done', n: 1 });
  assert.deepEqual(link.sent.at(-1).results.map(r => r.ok), [false, false, false, true, true]);
  loop.typed('your turn');
  const n = link.turns().at(-1).n;
  link.deliver({ t: 'line', n, line: { w: [10, 1] } });
  assert.deepEqual(game.edits.at(-1), [10, 1], 'answering the typed order');
  link.deliver({ t: 'done', n });
  game.t = MINUTE; loop.frame();
  link.deliver({ t: 'line', n: n + 1, line: { w: [10, 1] } });
  assert.deepEqual(game.edits.at(-1), [10, 1], 'nothing new reached the sim');
  assert.equal(game.edits.length, 3);
});

test("turn loop: within the relay's limits: 400 stream lines a turn (the newest), 1000 characters a line, 64 results", () => {
  const { game, link, loop } = ready();
  for (let i = 0; i < RELAY.lines + 50; i++) game.push('.', `line ${i}`);
  game.push('!', 'x'.repeat(5000));
  loop.frame();
  game.t = MINUTE; loop.frame();
  const t = link.turns().at(-1);
  assert.equal(t.lines.length, RELAY.lines); assert.equal(t.lines.at(-1).line.length, RELAY.lineChars);
  assert.equal(t.lines[0].line, `line ${50 + 1}`, 'the oldest dropped');
  const many = Array.from({ length: 100 }, (_, i) => ({ line: { id: i }, ok: i % 10 !== 3, ...(i % 10 === 3 ? { reason: 'no' } : {}) }));
  const kept = capResults(many);
  assert.equal(kept.length, RELAY.results);
  assert.equal(kept.filter(r => !r.ok).length, 10, 'every refusal kept');
  assert.deepEqual(kept.map(r => r.line.id), [...kept.map(r => r.line.id)].sort((a, b) => a - b), 'in their order');
  assert.equal(capResults(many.slice(0, 5)).length, 5);
});

test('turn loop: the end is told to the relay and closes the link', () => {
  const { game, link, loop } = ready();
  game.t = 30 * 75;
  loop.end('won');
  assert.deepEqual(link.sent.at(-1), { t: 'end', result: 'won', at: '1:15' });
  assert.ok(link.closed);
  loop.end('won'); assert.equal(link.sent.filter(m => m.t === 'end').length, 1);
});

test('clock and game ids', () => {
  assert.equal(clock(0), '0:00'); assert.equal(clock(30 * 61), '1:01'); assert.equal(clock(30 * 3600), '60:00');
  assert.match(gameId(), /^[0-9a-f]{16}$/);
  assert.equal(gameId((a) => a.fill(255)), 'ffffffffffffffff');
});

// ---- the transport's framing ----

test("transport: relay frames parsed strictly; anything else dropped", () => {
  assert.deepEqual(parseFrame('{"t":"ready","mock":true,"today":{"games":1,"limit":5}}'), { t: 'ready', mock: true, today: { games: 1, limit: 5 } });
  assert.deepEqual(parseFrame('{"t":"ready"}'), { t: 'ready', mock: false, today: null });
  assert.deepEqual(parseFrame('{"t":"line","n":2,"line":{"say":"hi"}}'), { t: 'line', n: 2, line: { say: 'hi' } });
  assert.deepEqual(parseFrame('{"t":"done","n":2,"usage":{"input":5}}'), { t: 'done', n: 2, usage: { input: 5 } });
  assert.deepEqual(parseFrame('{"t":"error","code":"limit"}'), { t: 'error', code: 'limit', message: '' });
  for (const bad of ['', 'nope', '[]', 'null', '{"t":"line","n":-1,"line":{}}', '{"t":"line","n":1}', '{"t":"done"}', '{"t":"error","code":4}', '{"t":"hello"}', '{"t":"turn","n":1}']) {
    assert.equal(parseFrame(bad), null, bad);
  }
});

test('transport: a socket sends JSON text, holds frames until open, parses what comes, tells its close once', () => {
  const made = [];
  class WS { constructor(url) { this.url = url; this.readyState = 0; this.out = []; made.push(this); } send(t) { this.out.push(t); } close() { this.readyState = 3; } }
  const got = [], t = socketTransport('ws://x/api/commander/ws', WS);
  t.listen((m) => got.push(m));
  t.send({ t: 'hello', proto: 1 });
  const ws = made[0];
  assert.equal(ws.url, 'ws://x/api/commander/ws'); assert.deepEqual(ws.out, []);
  ws.readyState = 1; ws.onopen();
  assert.deepEqual(ws.out, ['{"t":"hello","proto":1}']);
  assert.deepEqual(got, [{ t: 'open' }]);
  t.send({ t: 'turn', n: 1 }); assert.equal(ws.out[1], '{"t":"turn","n":1}');
  ws.onmessage({ data: '{"t":"done","n":1}' }); ws.onmessage({ data: 'garbage' }); ws.onmessage({ data: new ArrayBuffer(2) });
  assert.deepEqual(got.at(-1), { t: 'done', n: 1 }); assert.equal(got.length, 2);
  ws.onclose({ wasClean: false }); ws.onclose({ wasClean: false });
  assert.deepEqual(got.at(-1), { t: 'closed', clean: false, code: 0 }); assert.equal(got.length, 3);
  t.send({ t: 'turn', n: 2 }); assert.equal(ws.out.length, 2, 'nothing after the close');
});

// ---- the driver chip ----

test('driver chip: who drives, what a tap does; a selection of our own units takes control', () => {
  assert.equal(chipState({ on: false }), null); assert.equal(chipState(null), null);
  const claude = chipState({ on: true, driver: 'commander', paused: false });
  assert.equal(claude.text, 'Commander drives'); assert.equal(claude.drives, 'commander'); assert.deepEqual(Array.from(claude.tap), [10, 0]);
  const you = chipState({ on: true, driver: 'player' });
  assert.equal(you.text, 'You drive'); assert.deepEqual(Array.from(you.tap), [10, 1]); assert.match(you.label, /hand control back/);
  assert.match(chipState({ on: true, driver: 'commander', paused: true }).label, /your turn/);
  const me = 0, unit = { kind: 'unit', team: 0 }, foe = { kind: 'unit', team: 1 }, bldg = { kind: 'bldg', team: 0 }, mine = { kind: 'node' };
  const on = { on: true, driver: 'commander' };
  assert.equal(selectionTakes(on, [unit], me), true);
  assert.equal(selectionTakes(on, [foe], me), false, 'looking at an enemy');
  assert.equal(selectionTakes(on, [mine], me), false, 'a mine');
  assert.equal(selectionTakes(on, [bldg], me), false, 'a building of ours: its orders take control in the sim');
  assert.equal(selectionTakes(on, [{ ...unit, dead: true }], me), false);
  assert.equal(selectionTakes({ on: true, driver: 'player' }, [unit], me), false, 'already ours');
  assert.equal(selectionTakes({ on: false }, [unit], me), false);
  assert.deepEqual(Array.from(TAKE), [10, 0]);
});

// ---- sign-in and the relay's address ----

test('sign-in: the 18-and-terms box is required, updates stay off unless ticked', () => {
  assert.match(signinBody({ credential: 'jwt', adult: false, terms: 3 }).error, /18 or older/);
  assert.match(signinBody({ credential: 'jwt', terms: 3 }).error, /18 or older/, 'unticked');
  assert.match(signinBody({ credential: 'jwt', adult: 'yes', terms: 3 }).error, /18 or older/, 'only a real tick');
  assert.match(signinBody({ credential: '', adult: true, terms: 3 }).error, /did not finish/);
  assert.match(signinBody({ adult: true, terms: 3 }).error, /did not finish/);
  assert.ok(signinBody({ credential: 'jwt', adult: true }).error, 'no terms version');
  assert.deepEqual(signinBody({ credential: 'jwt', adult: true, terms: '2026-12' }).body, { credential: 'jwt', adult: true, terms: '2026-12', updates: false });
  assert.equal(signinBody({ credential: 'jwt', adult: true, terms: 1, updates: true }).body.updates, true);
  assert.equal(signinBody({ credential: 'jwt', adult: true, terms: 1, updates: 'on' }).body.updates, false);
});

test("the relay: this page's origin; ?commanderRelay= only from loopback to loopback", () => {
  const at = (href) => { const u = new URL(href); return { origin: u.origin, hostname: u.hostname, search: u.search }; };
  assert.equal(relayBase(at('https://ebbfall.com/?commanderRelay=http://127.0.0.1:9000')), 'https://ebbfall.com');
  assert.equal(relayBase(at('http://localhost:5173/?commanderRelay=http://127.0.0.1:9000/x')), 'http://127.0.0.1:9000');
  assert.equal(relayBase(at('http://127.0.0.1:4173/?commanderRelay=https://evil.example')), 'http://127.0.0.1:4173');
  assert.equal(relayBase(at('http://127.0.0.1:4173/?commanderRelay=javascript:alert(1)')), 'http://127.0.0.1:4173');
  assert.equal(socketUrl('https://ebbfall.com'), 'wss://ebbfall.com/api/commander/ws');
  assert.equal(socketUrl('http://127.0.0.1:9000'), 'ws://127.0.0.1:9000/api/commander/ws');
  assert.equal(mockAsked(at('http://x/?commanderMock=1')), true); assert.equal(mockAsked(at('http://x/?commanderMock=0')), false);
  assert.equal(debugAsked(at('http://x/?commander=debug')), true);
  assert.equal(available({ enabled: true, clientId: 'id.apps' }), true);
  assert.equal(available({ enabled: false, clientId: 'id.apps' }), false, 'the kill switch');
  assert.equal(available({ enabled: true, clientId: '' }), false, 'no client id');
  assert.equal(available(null), false);
});

test('the owner stage: the toggle only on a ?commander=1 page (kept for the session) while the relay allows the owner', () => {
  const at = (href) => { const u = new URL(href); return { search: u.search }; };
  const session = new Map(), store = { setItem: (k, v) => session.set(k, v), getItem: (k) => session.get(k) ?? null };
  assert.equal(ownerAsked(at('http://x/'), store), false);
  assert.equal(ownerAsked(at('http://x/?commander=1'), store), true);
  assert.equal(ownerAsked(at('http://x/?seed=4'), store), true, 'remembered for the session');
  assert.equal(ownerAsked(at('http://x/?commander=1'), { setItem() { throw new Error('private'); }, getItem() { throw new Error('private'); } }), true);
  assert.equal(offered(null), false, 'the config not read yet: hidden');
  assert.equal(offered({ allow: 'owner' }), false);
  assert.equal(offered({ allow: 'owner' }, { owner: true }), true);
  assert.equal(offered({ allow: 'owner' }, { on: true }), true, 'on: always, so it can be turned off');
  assert.equal(offered({ allow: 'all' }), true);
  assert.equal(offered({ allow: 'all', listed: true }), true);
  assert.equal(offered({ allow: 'all', listed: false }), false, 'open to all but not listed: only on a ?commander=1 page');
  assert.equal(offered({ allow: 'all', listed: false }, { owner: true }), true);
  assert.equal(offered({ enabled: false }), true, 'a relay before the owner stage: shown, to say it is not available');
  assert.equal(offered(null, { mock: true }), true);
});

test("turn loop: 'notopen' is final and told kindly", () => {
  const { link, loop, errors } = ready();
  link.deliver({ t: 'error', code: 'notopen', message: 'x' });
  assert.equal(loop.stopped, true); assert.deepEqual(errors, [['notopen', 'x', true]]);
  assert.equal(ERRORS.notopen, "The commander isn't open yet.");
});

test('account calls: same-origin JSON with the cookie; a failed request is status 0', async () => {
  const calls = [];
  const f = async (url, init) => { calls.push([url, init]); return { status: 200, ok: true, json: async () => ({ player: { name: 'A' } }) }; };
  const api = accountApi('https://ebbfall.com', f);
  assert.deepEqual(await api.me(), { status: 200, ok: true, data: { player: { name: 'A' } } });
  await api.signin({ credential: 'c', adult: true, terms: 1, updates: false });
  await api.terms(2); await api.updates(1); await api.signout(); await api.remove(); await api.config(); await api.nonce();
  assert.deepEqual(calls.map(([u, i]) => `${i.method ?? 'GET'} ${u.replace('https://ebbfall.com', '')} ${i.body ?? ''}`), [
    'GET /api/commander/me ', 'POST /api/commander/signin {"credential":"c","adult":true,"terms":1,"updates":false}',
    'POST /api/commander/terms {"terms":2,"adult":true}', 'POST /api/commander/updates {"updates":true}',
    'POST /api/commander/signout {}', 'POST /api/commander/delete {}', 'GET /api/commander/config ', 'GET /api/commander/nonce ',
  ]);
  assert.ok(calls.every(([, i]) => i.credentials === 'include'));
  const down = accountApi('https://ebbfall.com', async () => { throw new TypeError('offline'); });
  assert.deepEqual(await down.config(), { status: 0, ok: false, data: null });
});

// ---- the camera ----

test('camera: the ease settles on the target, never overshoots, never above its top speed', () => {
  let p = { x: 0, y: 0 }, v = { x: 0, y: 0 };
  const t = { x: 3000, y: -1200 }, max = 1500, d0 = Math.hypot(t.x, t.y);
  let last = d0, steps = 0;
  while (Math.hypot(t.x - p.x, t.y - p.y) > 0.5 && steps < 2000) {
    [p, v] = smoothDamp(p, t, v, 0.5, max, 1 / 60); steps++;
    const d = Math.hypot(t.x - p.x, t.y - p.y);
    assert.ok(d <= last + 1e-9, 'always nearer'); last = d;
    assert.ok(Math.hypot(v.x, v.y) <= max + 1e-6, 'within the top speed');
  }
  assert.ok(steps < 2000, 'settles'); assert.ok(steps / 60 >= d0 / max * 0.9, 'a long way takes its time: no whip');
  // a straight line: the direction holds
  const [q] = smoothDamp({ x: 0, y: 0 }, t, { x: 0, y: 0 }, 0.5, max, 0.1);
  assert.ok(Math.abs(q.y / q.x - t.y / t.x) < 1e-9);
  // a big step never jumps past
  const [r] = smoothDamp({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, 0.5, max, 5);
  assert.ok(r.x <= 10);
  assert.deepEqual(smoothDamp({ x: 1, y: 2 }, t, { x: 0, y: 0 }, 0.5, max, 0)[0], { x: 1, y: 2 });
});

test('camera: stay, pan, or ping first; the player who moved it is left alone', () => {
  const box = { x: 0, y: 0, w: 1000, h: 600 }, s = { now: 10000, userAt: -Infinity, settledAt: -Infinity, panning: false };
  assert.equal(plan({ x: 500, y: 300 }, box, false, s), 'stay', 'in the middle');
  assert.equal(plan({ x: 950, y: 300 }, box, false, s), 'pan', 'near the edge');
  assert.equal(plan({ x: 3000, y: 300 }, box, false, s), 'pan', 'off screen');
  assert.equal(plan({ x: 3000, y: 300 }, box, true, s), 'pingPan', 'urgent, off screen: ping first');
  assert.equal(plan({ x: 950, y: 300 }, box, false, { ...s, settledAt: 9000 }), 'stay', 'lingers after a pan');
  assert.equal(plan({ x: 3000, y: 300 }, box, false, { ...s, settledAt: 9000 }), 'pan', 'unless off screen');
  assert.equal(plan({ x: 3000, y: 300 }, box, false, { ...s, userAt: 8000 }), 'stay', 'the player panned lately');
  assert.equal(plan({ x: 3000, y: 300 }, box, true, { ...s, userAt: 8000 }), 'ping', 'urgent: the minimap only');
  assert.equal(plan({ x: 3000, y: 300 }, box, false, { ...s, userAt: 10000 - CAMERA.respectMs }), 'pan', 'after a while');
  assert.equal(inside({ x: 100, y: 100 }, box, 0.18), false); assert.equal(inside({ x: 100, y: 100 }, box, 0), true);
});

test('camera director: eases to an action, notices the player, pings', () => {
  const cam = { x: 0, y: 0, zoom: 1 }, view = { w: 1000, h: 600 }, pings = [];
  const d = new CameraDirector({ cam, view, ping: (x, y) => pings.push([x, y]) });
  d.watch(0);
  assert.equal(d.aim(4000, 300, false, 0), 'pan');
  let now = 0;
  for (let i = 0; i < 600 && d.target; i++) { now += 1000 / 60; d.watch(now); d.update(1 / 60, now); }
  assert.ok(Math.abs(cam.x + 500 - 4000) < 2 && Math.abs(cam.y + 300 - 300) < 2, `centred: ${JSON.stringify(cam)}`);
  assert.ok(now > 1500, 'took its time');
  cam.x += 40; d.watch(now + 16); // the player drags
  assert.equal(d.aim(9000, 300, false, now + 100), 'stay');
  assert.equal(d.aim(9000, 300, true, now + 100), 'ping'); assert.deepEqual(pings, [[9000, 300]]);
  assert.equal(d.aim(9000, 300, true, now + 100 + CAMERA.respectMs), 'pingPan');
  const x = cam.x; d.update(1 / 60, now + 100 + CAMERA.respectMs + 10); assert.equal(cam.x, x, 'the ping comes first');
  d.watch(now + 5000, true); assert.equal(d.target, null, 'a finger down on the map: hands off');
});

// ---- the loop with the in-page mock relay, against the real sim ----

const pkg = new URL('../src/engine/pkg/', import.meta.url);
const built = existsSync(new URL('endfall_sim_bg.wasm', pkg));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');

test('the mock relay plays the opening through the loop: items in the plan, a say, results back', { skip: !built && 'WASM not built' }, async () => {
  const sim = await import(new URL('endfall_sim.js', pkg));
  sim.initSync({ module: readFileSync(new URL('endfall_sim_bg.wasm', pkg)) });
  const data = (await import(new URL('data.js', pkg))).default;
  const { vocabulary } = await import('../src/client/commander/adapter.js');
  const { mockTransport } = await import('../src/client/commander/mock.js');
  const g = sim.Game.withSize(4242, 0, 0, 0, 0, 0, 96);
  assert.equal(g.planEdit(new Float64Array([0])), '');
  const game = { tick: () => g.tick(), stream: () => JSON.parse(g.commanderStream()), wake: () => g.commanderWake(),
    header: () => JSON.parse(g.commanderHeader()), status: () => JSON.parse(g.planStatus()), edit: (w) => g.planEdit(w) };
  const said = [], sent = [];
  const link = mockTransport({ gap: 0 });
  const spy = { send: (m) => { sent.push(m); link.send(m); }, close: () => link.close(), listen: (fn) => link.listen(fn) };
  const loop = new TurnLoop({ game, connect: () => spy, hello: { build: 'test', people: 'kingdom', level: 'easy', map: null, size: 96 },
    vocab: vocabulary(data, 'humans'), onSay: (t) => said.push(t) });
  loop.open();
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise(r => setTimeout(r, 0)); };
  await settle();
  assert.equal(loop.ready, true);
  const status = JSON.parse(g.planStatus());
  assert.ok(status.items.length >= 5, `the opener's items: ${status.items.map(i => i.what).join('; ')}`);
  assert.match(said[0], /^Opening/);
  const results = sent.find(m => m.t === 'results');
  assert.equal(results.n, 1); assert.ok(results.results.every(r => r.ok), JSON.stringify(results.results.filter(r => !r.ok)));
  for (let i = 0; i < 600; i++) g.step();
  loop.frame();
  assert.ok(loop.typed('train 3 archers'));
  await settle();
  assert.ok(said.some(s => /Training 3 archers/.test(s)), said.join(' | '));
  assert.ok(JSON.parse(g.planStatus()).items.some(i => /Archer/.test(i.what)), 'the typed order in the plan');
  loop.typed('stop'); await settle();
  assert.equal(JSON.parse(g.planStatus()).paused, true, '"stop" pauses');
  g.planEdit(new Float64Array([10, 0]));
  loop.handback(); await settle();
  const after = JSON.parse(g.planStatus());
  assert.equal(after.driver, 'commander'); assert.equal(sent.filter(m => m.t === 'turn').at(-1).why, 'handback');
  loop.end('left');
  assert.deepEqual(sent.at(-1), { t: 'end', result: 'left', at: clock(g.tick()) });
});
