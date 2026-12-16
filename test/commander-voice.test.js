// The voice commander's shared parts (src/client/commander/voice/): the headline trimmer and pump, the details tool,
// the PCM helpers, the voice prompt, the command gate, the speech policy, and the voice layer over the mock brain end
// to end on a game (claude/commander-voice/runner.mjs).
// The game parts are skipped without the WASM build, like the engine tests.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createTrimmer, HeadlinePump, formatBatch, pulseLine } from '../src/client/commander/voice/headlines.js';
import { details, placeOf } from '../src/client/commander/voice/details.js';
import { base64ToPcm, frames, pcmToBase64, resample } from '../src/client/commander/voice/pcm.js';
import { voicePrompt } from '../src/client/commander/voice/prompt.js';
import { TOOLS } from '../src/client/commander/voice/tools.js';
import { joinSpeech, VoiceSession } from '../src/client/commander/voice/session.js';
import { CommandGate } from '../src/client/commander/voice/gate.js';
import { SpeechPolicy, warningOf, isEcho } from '../src/client/commander/voice/policy.js';
import { vocabulary } from '../src/client/commander/adapter.js';

// Every run a test starts, closed after it whether it passed or failed: a run's game loop re-arms a timer every few
// milliseconds, so one left running keeps the file from ever ending.
const runs = [];
afterEach(() => { for (const r of runs.splice(0)) { try { r.close(); } catch { /* closed */ } } });

const pkg = new URL('../src/engine/pkg/', import.meta.url);
const built = existsSync(new URL('endfall_sim_bg.wasm', pkg));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';

const L = (line, tick = 0) => ({ tick, rank: /^\S+ (!!|!|\.) /.exec(line)[1], line });

test('the trimmer keeps fights, failures and finished buildings as short sentences and drops the noise', () => {
  const trim = createTrimmer({ buildingNames: new Set(['Sentry mast', 'Data center', 'Castle']) });
  const t = (line) => trim(L(line))?.text ?? null;
  assert.equal(t('7:49 !! lost: 1 Guard 1 Archer at the enemy\'s expansion; killed: 5 Bots 8 Sellswords 1 Sentry mast at the enemy\'s expansion'),
    'Lost 1 Guard and 1 Archer at the enemy\'s expansion. Killed 5 Bots, 8 Sellswords and 1 Sentry mast at the enemy\'s expansion.');
  assert.equal(t('3:42 !! lost: 3 Guards at your main base; attacked: ~25 tiles SE of your main base by 6 Knights; your main base by 2 Drones 1 Buggy'),
    'Lost 3 Guards at your main base. Under attack at ~25 tiles southeast of your main base by 6 Knights and your main base by 2 Drones and 1 Buggy.');
  assert.equal(t('2:47 ! done: Barracks 10,36 at your main base'), 'Barracks finished at your main base.');
  assert.equal(t('2:48 ! done: #102 build Barracks 10,36'), null);
  assert.equal(t('1:13 ! done: #100 train 6 Villagers'), null);
  assert.equal(t('2:10 ! done: #200 scout 2 places'), 'Done: item 200, scout 2 places.');
  assert.equal(t('5:10 ! done: research Weapons II'), 'Research Weapons II done.');
  assert.equal(t('5:00 ! idle: home 5 Guards 3 Archers at your main base'), null);
  assert.equal(t('2:02 ! Castle idle: saving for #102 build Barracks 10,36'), null);
  assert.equal(t('3:00 . gold 120 places 10/20 workers 8 army 0 plan 2 active 1 waiting'), null);
  // a spend hold once per item
  assert.equal(t('0:52 ! spending held 51 s by #101 build Cottage 14,41 (needs 100, have 68)'),
    'Spending is held by item 101, build Cottage 14,41: it needs 100, we have 68.');
  assert.equal(t('1:52 ! spending held 111 s by #101 build Cottage 14,41 (needs 100, have 10)'), null);
  // kills alone: news only when a building fell
  assert.equal(t('8:29 ! killed: 1 Bot 3 Sellswords at the enemy\'s expansion'), null);
  assert.equal(t('9:39 ! killed: 1 Bot 1 Data center at the enemy\'s main base'), 'Killed 1 Bot and 1 Data center at the enemy\'s main base.');
  assert.equal(t('6:00 !! failed: #7 build Castle by mine 3: no spot by the mine'), 'Item 7 failed (build Castle by mine 3): no spot by the mine.');
  assert.equal(t('6:00 ! failed: #7 attack 3 units: control taken'), null);
  assert.equal(t('6:01 ! you drive'), 'The player took control; your items under way stopped.');
  assert.equal(t('6:30 !! your turn: Claude drives'), 'The player handed control back to you: replan from where things stand.');
  assert.equal(t('10:16 !! game over: you won (the enemy: every building razed)'), 'Game over: we won.');
  assert.equal(t('10:16 !! game over: you lost (every building razed)'), 'Game over: we lost (every building razed).');
  assert.equal(trim(L('7:49 !! lost: 1 Guard at your main base')).urgent, true);
  assert.equal(trim(L('2:47 ! done: Barracks 10,36 at your main base')).urgent, false);
});

test('the pump batches news, holds it while the model speaks, and sends urgent news with a request to answer', () => {
  const sent = [];
  const pump = new HeadlinePump({ send: (text, o) => sent.push({ text, ...o }), gapMs: 8000, pulseMs: 60000,
    pulse: () => ({ tick: 0, text: 'Gold 5.' }) });
  pump.lastPulse = 0;
  pump.push([L('2:47 ! done: Barracks 10,36 at your main base', 4980)], 1000);
  assert.equal(pump.tick(1000, { busy: true }), null, 'never while the model speaks');
  const m = pump.tick(1000);
  assert.equal(m.respond, false);
  assert.equal(sent.at(-1).text, 'Game 2:46. Barracks finished at your main base.');
  pump.push([L('2:50 ! done: Cottage 6,44 at your main base', 5100)], 2000);
  assert.equal(pump.tick(2000), null, 'news waits for the gap');
  assert.match(pump.tick(9000).text, /Cottage finished/);
  pump.push([L('3:42 !! lost: 3 Guards at your main base', 6660)], 9500);
  assert.equal(pump.tick(9600, { speaking: true }), null, 'urgent news waits for the player a little');
  assert.equal(pump.tick(9700).respond, true, 'urgent goes at once, gap or not');
  assert.equal(pump.tick(70000).text, 'Game 0:00. Gold 5.', 'the pulse goes alone when due');
  assert.equal(formatBatch([{ tick: 300, text: 'A.' }], { tick: 330, text: 'B.' }), 'Game 0:11. A. B.');
  assert.equal(pulseLine({ money: 'gold', gold: 55, income: 448, places: '39/48', workers: 16, army: 21 }),
    'Gold 55 (+448 last minute), places 39/48, 16 workers, army 21.');
});

const HEADER = {
  at: '7:00', people: 'Kingdom', money: 'gold', gold: 55, income: 448, places: '39/48', workers: 16, army: 21, research: [],
  map: { w: 128, h: 128 },
  starts: [{ seat: 0, who: 'you', people: 'Kingdom', tx: 9, ty: 40 }, { seat: 1, who: 'enemy', people: 'Expedition', tx: 115, ty: 84 }],
  landmarks: [{ name: 'your main base', tx: 11, ty: 42 }, { name: "the enemy's main base", tx: 117, ty: 86 }],
  mines: [{ id: 1, role: 'your main', at: 'your main base', tx: 8, ty: 48, walk: 5, gold: 137431, workers: 13 },
    { id: 8, at: '~50 tiles NE of your main base', tx: 48, ty: 8, walk: 48, gold: null },
    { id: 29, role: 'their main', at: "the enemy's main base", tx: 118, ty: 78, walk: 134, gold: 139469 }],
  buildings: [{ id: 193, name: 'Castle', tx: 9, ty: 40, done: true, queue: 0 }, { id: 216, name: 'Barracks', tx: 10, ty: 36, done: true, queue: 1 },
    { id: 218, name: 'Barracks', tx: 14, ty: 44, done: false, progress: 0.5, queue: 0 }],
  enemy: { units: [{ id: 301, name: 'Sellsword', seat: 1, tx: 50, ty: 60 }, { id: 302, name: 'Sellsword', seat: 1, tx: 51, ty: 61 }],
    buildings: [{ id: 198, name: 'Data center', seat: 1, tx: 115, ty: 84, done: true, seen: '2:08' }],
    army: { count: 6, value: 600, units: { Sellsword: 6 }, at: '~40 tiles E of your main base', seen: '6:40' } },
  groups: { home: { units: [260], what: '1 Guard', at: 'your main base', idle: 1 },
    g1: { units: [221, 228], what: '2 Guards', at: '~15 tiles NE of your main base', idle: 0 } },
  sites: { Barracks: [{ tx: 2, ty: 38, at: 'your main base' }, { tx: 14, ty: 34, at: 'your main base' }],
    Castle: [{ tx: 39, ty: 37, at: '~30 tiles E of your main base' }] },
};
const STATUS = { on: true, driver: 'commander', paused: false, actions: { minute: 9, perMinute: 150 },
  items: [{ id: 104, kind: 'produce', what: 'produce Guard, Archer', state: 'waiting', reason: 'needs gold' }] };

test('details answers each topic briefly from the header alone', () => {
  const a = (args) => details(args, HEADER, STATUS);
  assert.equal(a({ topic: 'workers' }).answer, '16 workers. Mining: 13 at mine 1 (your main). 3 building, walking or idle.');
  assert.equal(a({ topic: 'army' }).answer,
    'Army 21. Groups: home: 1 Guard at your main base, idle; g1: 2 Guards at ~15 tiles NE of your main base, busy.');
  assert.match(a({ topic: 'enemy' }).answer, /largest army lately: 6 \(6 Sellswords\).*In sight: 2 Sellswords near 50,60 \(ids 301, 302\).*Data center 198 at 115,84 seen 2:08/);
  assert.match(a({ topic: 'enemy', near: 'their main' }).answer, /No enemy units in sight near their main\./);
  assert.equal(a({ topic: 'sites', kind: 'barracks', near: '0,40' }).answer,
    'Barracks sites nearest 0,40: 2,38 (your main base); 14,34 (your main base).');
  assert.equal(a({ topic: 'sites' }).answer, 'Free sites, one per kind, nearest your main base: Barracks 14,34; Castle 39,37.');
  assert.equal(a({ topic: 'buildings' }).answer,
    'Our buildings: Castle 193 at 9,40; Barracks 216 at 10,36, 1 queued; Barracks 218 at 14,44, building 50%.');
  assert.equal(a({ topic: 'income' }).answer, '55 gold, 448 mined in the last minute. Places 39/48. 16 workers, army 21.');
  assert.equal(a({ topic: 'plan' }).answer, 'You drive. 1 items: 104 produce Guard, Archer: waiting, needs gold. Hands 9 of 150 this minute.');
  assert.match(a({ topic: 'mines' }).answer, /^Mines: 1 \(your main\) at 8,48, your main base, walk 5, 137431 gold, 13 workers; 8 at 48,8.*not seen yet/);
  assert.match(a({ topic: 'nope' }).error, /topic: one of/);
  assert.match(a({ topic: 'enemy', near: 'the moon' }).error, /not a place I know/);
  assert.deepEqual(placeOf(HEADER, 'their main'), { tx: 118, ty: 78, name: 'their main' });
});

test('the model\'s words join cleanly: streamed pieces as they come, whole lines with a space, none before punctuation', () => {
  const join = (pieces, streamed = true) => pieces.reduce((a, p) => joinSpeech(a, p, streamed), '');
  assert.equal(join(['Car', 'rying', ' on', '.']), 'Carrying on.');
  assert.equal(join(['On it', ' .']), 'On it.');
  assert.equal(join([' Knights', ' coming', '!']), 'Knights coming!');
  assert.equal(join(['On it.', 'Knights coming.'], false), 'On it. Knights coming.');
  assert.equal(join(['On it', '.', 'Stopping', '.'], false), 'On it. Stopping.');
  assert.equal(join(['Under  attack', ' at', '  your main base', ' .']), 'Under attack at your main base.');
  // a session emits each piece with the turn's clean text so far, fresh each turn
  const s = new VoiceSession({ provider: 't', inputRate: 1, outputRate: 1 }), got = [];
  s.on('transcript', e => got.push(e.full));
  s.modelOutput(); s.modelSaid('On'); s.modelSaid(' it'); s.modelSaid(' .'); s.turnEnded();
  s.modelOutput(); s.modelSaid('Stopping.');
  assert.deepEqual(got, ['On', 'On it', 'On it.', 'Stopping.']);
});

test('an order handed to the brain is acknowledged at once, by its gist', async () => {
  const { ackFor } = await import('../claude/commander-voice/runner.mjs');
  // (2 to 5 words: the gist cut before its first place word, at most three words; terse.js ACK_MAX)
  assert.equal(ackFor('Build a barracks by the east mine.'), 'On it: Barracks.');
  assert.equal(ackFor('Attack their natural.'), 'On it: Attack their natural.');
  assert.equal(ackFor('Send everything to 40, 52 and burn the whole base right now please'), 'On it: Send everything.');
  assert.equal(ackFor(''), 'On it.');
  assert.equal(ackFor('Build a Barracks near the east mine.', 'ro'), 'Am înțeles: Barracks.');
  for (const o of ['Build two wind turbines by the north mine and then attack', 'Expand to our natural right away please'])
    assert.ok(ackFor(o).split(' ').length <= 5, ackFor(o));
});

test('pcm helpers round-trip and resample', () => {
  const pcm = Int16Array.from([0, 1, -1, 32767, -32768, 1234]);
  assert.deepEqual(base64ToPcm(pcmToBase64(pcm)), pcm);
  assert.equal(resample(new Int16Array(22050), 22050, 16000).length, 16000);
  const f = frames(new Int16Array(500), 16000, 20);
  assert.deepEqual(f.map(x => x.length), [320, 320]);
});

test('the voice prompt keeps the rules, swaps the turn reading for the session and drops the lab section', () => {
  const rules = readFileSync(new URL('../claude/commander-lab/PROMPT.md', import.meta.url), 'utf8');
  const p = voicePrompt(rules);
  assert.match(p, /## How this session works/);
  assert.match(p, /## What you write/);
  assert.doesNotMatch(p, /## What you read each turn|## Lab play/);
  assert.deepEqual(TOOLS.map(t => t.name), ['plan_edit', 'details']);
});

/** A fake game handle for the gate: inserts and cancels against a list, refusals on demand. */
function fakeGame(refuse = () => '') {
  const items = [], bodies = new Map();
  return {
    items, bodies,
    ctx: () => ({ vocab: VOCAB, plan: { items: items.map(id => ({ id })) } }),
    apply(w) {
      const why = refuse(w);
      if (why) return why;
      if (w[0] === 2) { if (items.includes(w[2])) return `Item #${w[2]} is in the plan already`; items.push(w[2]); bodies.set(w[2], Array.from(w.slice(2))); }
      if (w[0] === 3) {
        const i = items.indexOf(w[1]);
        if (i < 0) return `No item #${w[1]}`;
        items[i] = w[2]; bodies.delete(w[1]); bodies.set(w[2], Array.from(w.slice(2)));
      }
      if (w[0] === 4) { const i = items.indexOf(w[1]); if (i < 0) return `No item #${w[1]}`; items.splice(i, 1); bodies.delete(w[1]); }
      return '';
    },
  };
}
const VOCAB = built ? vocabulary((await import('../src/engine/pkg/data.js')).default, 'kingdom') : null;
const line = (o) => JSON.stringify(o);

test('the gate: older work is superseded, a key applies once, a stale version is refused', { skip }, () => {
  const g = fakeGame(), gate = new CommandGate(g);
  const e0 = gate.epoch;
  let r = gate.editQueue({ lines: [line({ id: 1, train: 'Guard', n: 2 })], epoch: e0, key: 'b1', order: true });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.items, [1]);
  r = gate.editQueue({ lines: [line({ id: 1, train: 'Guard', n: 2 })], epoch: e0, key: 'b1' });
  assert.match(r.results[0], /duplicate/);
  assert.equal(gate.stats.duplicates, 1);
  gate.bump('speech');
  r = gate.editQueue({ lines: [line({ id: 2, train: 'Archer' })], epoch: e0, key: 'b2' });
  assert.equal(r.status, 'superseded');
  assert.deepEqual(g.items, [1]);
  r = gate.editQueue({ lines: [line({ id: 2, train: 'Archer' })], epoch: gate.epoch, key: 'b3', version: 0 });
  assert.equal(r.status, 'stale');
  r = gate.editQueue({ lines: [line({ id: 2, train: 'Archer' })], epoch: gate.epoch, key: 'b4', version: gate.version });
  assert.equal(r.status, 'ok');
});

test('the gate: all-or-nothing takes its inserts back out; cancel_last and stop', { skip }, () => {
  const g = fakeGame((w) => w[0] === 2 && w[2] === 12 ? 'Not enough room' : ''), gate = new CommandGate(g);
  let r = gate.editQueue({ lines: [line({ id: 11, train: 'Guard' }), line({ id: 12, train: 'Guard' })], epoch: 0, key: 'a', mode: 'all' });
  assert.equal(r.status, 'refused');
  assert.deepEqual(g.items, [], 'the first insert was rolled back');
  r = gate.editQueue({ lines: [line({ id: 13, train: 'Guard' }), 'not json'], epoch: 0, key: 'b', mode: 'all' });
  assert.equal(r.status, 'error');
  assert.deepEqual(g.items, [], 'a malformed line applies nothing');
  gate.editQueue({ lines: [line({ id: 21, train: 'Guard' }), line({ id: 22, train: 'Archer' })], epoch: 0, key: 'c', order: true });
  assert.deepEqual(g.items, [21, 22]);
  r = gate.cancelLast(5);
  assert.deepEqual(r.results, ['#22 cancelled', '#21 cancelled'], 'undone last first');
  assert.deepEqual(g.items, []);
  assert.equal(gate.epoch, 1);
  assert.equal(gate.cancelLast().status, 'refused');
  assert.equal(gate.stop().status, 'ok');
  assert.equal(gate.epoch, 3);
});

test('the echo guard: the commander\'s own recent words and the announcer\'s are not the player', () => {
  const spoken = [{ text: 'On it.', at: 1000 }, { text: 'Under attack at your main base.', at: 2000 }];
  assert.equal(isEcho('On it', spoken, 3000), true);
  assert.equal(isEcho('on it.', spoken, 3000), true);
  assert.equal(isEcho('under attack at your main', spoken, 3000), true);
  assert.equal(isEcho('Base under attack!', [], 3000), true, 'the announcer');
  assert.equal(isEcho('On it', spoken, 20000), false, 'old words are fair game');
  assert.equal(isEcho('Train two villagers', spoken, 3000), false);
  assert.equal(isEcho('Attack their main base now', spoken, 3000), false);
  assert.equal(isEcho('', spoken, 3000), false);
});

test('the gate: "cancel that" after a correction restores the item as it was, not deletes it', { skip }, () => {
  const g = fakeGame(), gate = new CommandGate(g);
  gate.editQueue({ lines: [line({ id: 5, train: 'Guard', n: 5 })], epoch: 0, key: 'b1' });
  const five = g.bodies.get(5);
  gate.editQueue({ lines: [line({ op: 'replace', id: 5, train: 'Guard', n: 10 })], epoch: 0, key: 'b2', order: true });
  assert.notDeepEqual(g.bodies.get(5), five);
  const r = gate.cancelLast();
  assert.deepEqual(r.results, ['#5 restored']);
  assert.deepEqual(g.items, [5], 'still there');
  assert.deepEqual(g.bodies.get(5), five, 'back to train 5');
});

test('the gate: a rolled-back "all" batch can be retried; an order that changed no items is undone as nothing', { skip }, () => {
  let block = true;
  const g = fakeGame((w) => block && w[0] === 2 && w[2] === 32 ? 'Not enough room' : ''), gate = new CommandGate(g);
  const batch = { lines: [line({ id: 31, train: 'Guard' }), line({ id: 32, train: 'Guard' })], epoch: 0, key: 'retry-me', mode: 'all' };
  assert.equal(gate.editQueue(batch).status, 'refused');
  assert.deepEqual(g.items, []);
  block = false;
  const again = gate.editQueue(batch);
  assert.equal(again.status, 'ok', 'the same key applies once the first try was rolled back');
  assert.deepEqual(g.items, [31, 32]);
  // an order with items, then one without (a hand-back): "cancel that" says so, and the next one undoes the first
  gate.editQueue({ lines: [line({ id: 40, train: 'Archer' })], epoch: gate.epoch, key: 'o1', order: true, what: 'train' });
  gate.editQueue({ lines: [line({ op: 'resume' })], epoch: gate.epoch, key: 'o2', order: true, what: 'your_turn' });
  assert.deepEqual(gate.cancelLast().results, ['nothing to undo: the last order (your_turn) changed no items']);
  assert.ok(g.items.includes(40), 'the train before it stays');
  gate.stop();
  assert.match(gate.cancelLast().results[0], /nothing to undo: the last order \(stop\)/);
  assert.deepEqual(gate.cancelLast().results, ['#40 cancelled']);
});

test('logged errors are scrubbed of keys', { skip }, async () => {
  const { VoiceRun } = await import('../claude/commander-voice/runner.mjs');
  const run = new VoiceRun({ seed: 11, vs: 'easy', provider: 'mock', speed: 0, secrets: ['the-secret-value'] });
  runs.push(run);
  await run.start();
  run.log('error', { message: 'Bearer the-secret-value refused; also sk-abcdefghijklmnop' });
  const e = run.events.find(x => x.type === 'error');
  assert.equal(e.message, 'Bearer [redacted] refused; also [redacted]');
  run.close();
});

test('the speech policy: one acknowledgment per batch, none for autonomous work, warnings once per place', () => {
  const ducks = [];
  const p = new SpeechPolicy({ cooldownMs: 30000, duck: (d) => ducks.push(d) });
  assert.equal(p.afterBatch({ key: 'b1', fromOrder: false, status: 'ok', results: [], summary: 'Opening.' }, 0), null);
  p.ackedBy('b2');
  assert.equal(p.afterBatch({ key: 'b2', fromOrder: true, status: 'ok', results: [], summary: 'Training.' }, 0), null);
  assert.equal(p.afterBatch({ key: 'b3', fromOrder: true, status: 'ok', results: [], summary: 'Knights coming.' }, 0).text, 'Knights coming.');
  assert.equal(p.afterBatch({ key: 'b3', fromOrder: true, status: 'ok', results: [], summary: 'Knights coming.' }, 0), null);
  assert.equal(p.afterBatch({ key: 'b4', fromOrder: true, status: 'refused', results: ['line 1 refused: Needs a Stables (which needs a Blacksmith)'] }, 0).text,
    "Can't: needs a stables.");
  const w = (text) => warningOf(text);
  assert.equal(p.warn([w('Under attack at your main base by 6 Knights.')], 0).text, 'Under attack at your main base.');
  assert.equal(p.warn([w('Lost 3 Guards at your main base.')], 10000), null, 'same place within the cooldown');
  assert.equal(p.warn([w('Under attack at your natural by 2 Drones.'), w('Under attack at your expansion by 1 Buggy.')], 11000).text,
    'Attacks at your natural and at your expansion.');
  assert.equal(w('Lost 1 Guard at the enemy\'s main base.'), null, 'our own attack is no warning');
  assert.equal(p.warn([w('Lost 1 Guard at ~115 tiles southeast of your main base.')], 12000).text, 'Under attack near your main base.');
  assert.equal(p.warn([w('Under attack at your main base by 1 Knight.')], 40000).text, 'Under attack at your main base.');
  // (the voice writes: the game ducks while the player talks to it, never for the model's turns)
  p.talking({ model: true });
  assert.deepEqual(ducks, [], "the model's turn ducks nothing");
  p.talking({ player: true });
  p.talking({ model: false });
  p.talking({ player: false });
  assert.deepEqual(ducks, [true, false]);
  // warnings in the player's language (Romanian), the places too
  const ro = new SpeechPolicy({ cooldownMs: 30000 });
  assert.equal(ro.warn([w('Under attack at your main base by 6 Knights.')], 0, 'ro').text, 'Atac la baza noastră principală.');
  assert.equal(ro.warn([w('Lost 1 Guard at ~20 tiles east of your natural.')], 1, 'ro').text, 'Atac lângă expansiunea noastră.');
});

test('the voice layer routes, the brain plans: an order lands; a stop during a slow brain commits nothing after it', { skip }, async () => {
  const { VoiceRun } = await import('../claude/commander-voice/runner.mjs');
  const run = new VoiceRun({ seed: 11, vs: 'easy', provider: 'mock', speed: 0, brainMs: 0, direct: false });
  runs.push(run);
  await run.start();
  await run.settle();
  run.stepTicks(30 * 30);
  const speak = async (id, text) => {
    run.session.sendAudio(new Int16Array(320), { utteranceStart: true });
    run.markSpeechStart({ id, text });
    run.session.sendAudio(new Int16Array(320), { utteranceEnd: true, transcript: text });
    run.markSpeechEnd({ id, text, ms: 1000 });
    await run.settle(60);
  };
  await speak('u1', 'Train 2 villagers.');
  run.stepTicks(30 * 60);
  const u1 = run.utterances.get('u1');
  assert.equal(u1.firstTool, 'dispatch');
  assert.ok(u1.acceptedAt !== null && u1.items.length, 'the brain\'s edit was accepted');
  assert.ok(u1.announcedAt !== null, 'and announced');
  // a slow brain: the order is in flight when the player says stop
  run.brain.latencyMs = 300;
  await speak('u2', 'Keep making guards.');
  assert.ok(run.inFlight, 'the brain is thinking');
  await speak('u3', 'Stop!');
  await new Promise(r => setTimeout(r, 400));
  const m = run.measures();
  assert.equal(run.utterances.get('u3').firstTool, 'stop');
  assert.equal(m.bakeoff.committedAfterCancel, 0);
  assert.equal(run.status().paused, true);
  assert.equal(m.bakeoff.duplicates, 0);
  assert.equal(m.bakeoff.validFirstToolShare, 1);
  assert.ok(m.brain.aborted >= 1);
  run.close();
});

test('direct orders: the four kinds become plan lines; the rest is not theirs', async () => {
  const { directLines, readDirect } = await import('../src/client/commander/voice/direct.js');
  const { route } = await import('../src/client/commander/voice/mock.js');
  let id = 60000;
  const ctx = { header: { groups: { home: { units: [1, 2] }, g1: { units: [3] } } }, unitTile: (u) => ({ 1: [10, 10], 2: [12, 10], 3: [40, 41] })[u], nextId: () => ++id };
  assert.deepEqual(readDirect('train', { unit: 'Guard', n: 'five' }), { kind: 'train', unit: 'Guard', n: 5 });
  assert.match(readDirect('train', { unit: 'Guard', n: 99 }).error, /1 to 50/);
  assert.equal(readDirect('dispatch_order', {}), null);
  assert.deepEqual(directLines({ kind: 'train', unit: 'Guard', n: 5 }, ctx).lines, ['{"id":60001,"train":"Guard","n":5}'], 'appended last, no pos');
  assert.equal(directLines({ kind: 'train', unit: 'Guard', n: 21 }, ctx).toBrain, true, 'more than 20: the brain');
  assert.equal(directLines({ kind: 'train', unit: 'Guard', n: 5 }, { ...ctx, nextId: () => 1 }).words, 'Training 5 Guards.');
  assert.deepEqual(directLines({ kind: 'hold' }, ctx).lines, ['{"id":60002,"hold":"g1","to":[40,41],"r":3}'], 'the army out, not home');
  assert.deepEqual(directLines({ kind: 'your_turn' }, ctx).lines, ['{"op":"drive","commander":1}', '{"op":"resume"}']);
  assert.match(directLines({ kind: 'hold' }, { ...ctx, header: { groups: { home: { units: [1] } } } }).error, /no army out/);
  assert.equal(route('Hold on.', { direct: true })[0].name, 'stop', '"hold on" is a stop');
  assert.equal(route('Train 30 guards.', { direct: true })[0].name, 'dispatch_order', 'more than 20: the brain');
  assert.deepEqual(route('Train 3 villagers.', { direct: true })[0], { name: 'train', args: { unit: 'villagers', n: 3 } });
  assert.equal(route('Hold.', { direct: true })[0].name, 'hold');
  assert.equal(route('Your turn.', { direct: true })[0].name, 'your_turn');
  assert.equal(route('Train 5 knights and attack.', { direct: true })[0].name, 'dispatch_order');
  assert.equal(route('Train 3 villagers.')[0].name, 'dispatch_order', 'without direct orders, the brain');
});

test('a direct order lands through the gate without the brain, and "undo that" takes it back', { skip }, async () => {
  const { VoiceRun } = await import('../claude/commander-voice/runner.mjs');
  const run = new VoiceRun({ seed: 11, vs: 'easy', provider: 'mock', speed: 0, brainMs: 5000, direct: true });
  runs.push(run);
  await run.start();
  run.stepTicks(30 * 20);
  const speak = async (id, text) => {
    run.session.sendAudio(new Int16Array(320), { utteranceStart: true });
    run.markSpeechStart({ id, text });
    run.session.sendAudio(new Int16Array(320), { utteranceEnd: true, transcript: text });
    run.markSpeechEnd({ id, text, ms: 900 });
    await run.settle(60);
  };
  await speak('u1', 'Train 2 villagers.');
  const u1 = run.utterances.get('u1');
  assert.equal(u1.firstTool, 'train');
  assert.ok(u1.acceptedAt !== null, 'accepted with the brain still thinking 5 s');
  assert.ok(run.status().items.some(i => i.id === 60001));
  const audit = run.events.find(e => e.type === 'directOrder');
  assert.deepEqual([audit.tool, audit.said, audit.status], ['train', 'Train 2 villagers.', 'ok']);
  await speak('u2', 'Undo that.');
  assert.ok(!run.status().items.some(i => i.id === 60001), 'undone');
  assert.equal(run.measures().voice.byKind.four.n, 1);
  run.close();
});

test('the browser entry imports none of the server side, Gemini, the mock or the one-model tools', () => {
  const dir = new URL('../src/client/commander/voice/', import.meta.url);
  const seen = new Set(), todo = ['client.js'];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/from '\.\/([\w-]+\.js)'/g)) todo.push(m[1]);
  }
  // (details.js is in: the voice answers questions from it)
  for (const bad of ['server.js', 'gemini-live.js', 'mock.js', 'tools.js', 'brain.js', 'index.js']) assert.ok(!seen.has(bad), bad);
  assert.ok(seen.has('details.js') && seen.has('sides.js'));
  assert.ok(seen.has('openai-realtime.js') && seen.has('gate.js') && seen.has('policy.js'));
});

test('side awareness: both sides and their units named to the voice, ours only; an enemy unit refused by name, not guessed', { skip }, async () => {
  const data = (await import('../src/engine/pkg/data.js')).default;
  const { sideCheck, sidesFor } = await import('../src/client/commander/voice/sides.js');
  const { voiceConfig } = await import('../src/client/commander/voice/voice-tools.js');
  const { voiceSessionConfig } = await import('../src/client/commander/voice/server.js');
  const { directLines } = await import('../src/client/commander/voice/direct.js');
  const sides = sidesFor(data, 'Expedition', 'Kingdom');
  assert.deepEqual([sides.me, sides.them], ['Expedition', 'Kingdom']);
  assert.ok(sides.mine.includes('Drone') && sides.theirs.includes('Knight') && !sides.mine.includes('Knight'));
  assert.equal(sideCheck('drones', sides), null);
  assert.equal(sideCheck('Knights', sides).say, 'Knights are theirs, not ours.');
  assert.equal(sideCheck('dragons', sides).say, 'We have no dragons.');
  const cfg = voiceConfig({ sides });
  assert.match(cfg.instructions, /You command the Expedition; the enemy is the Kingdom\./);
  assert.match(cfg.instructions, /Your units \(yours\): Bot \(your workers\), Sellsword/);
  assert.match(cfg.instructions, /Their units \(theirs\): Villager \(their workers\), Guard/);
  assert.match(cfg.instructions, /call nothing and say so in a few words: "Knights are theirs, not ours\."/);
  assert.match(voiceSessionConfig({ sides }).instructions, /You command the Expedition; the enemy is the Kingdom/, 'the shipped session config');
  const d = directLines({ kind: 'train', unit: 'Knight', n: 3 }, { header: { groups: {} }, nextId: () => 1, sides });
  assert.deepEqual([d.error, d.say], ['unit: Knight is the enemy\'s, not ours', 'Knights are theirs, not ours.']);
  assert.ok(!directLines({ kind: 'train', unit: 'Drone', n: 3 }, { header: { groups: {} }, nextId: () => 1, sides }).error);
});

test('questions: the details tool is the voice\'s by default; a question is answered from it, never sent to the brain', { skip }, async () => {
  const { voiceConfig } = await import('../src/client/commander/voice/voice-tools.js');
  assert.ok(voiceConfig().tools.some(t => t.name === 'details'));
  assert.match(voiceConfig().instructions, /Never dispatch a question/);
  assert.ok(!voiceConfig({ answers: false }).tools.some(t => t.name === 'details'));
  const { VoiceRun } = await import('../claude/commander-voice/runner.mjs');
  const run = new VoiceRun({ seed: 11, vs: 'easy', people: 'expedition', provider: 'mock', speed: 0, brainMs: 5000 });
  runs.push(run);
  await run.start();
  run.stepTicks(30 * 20);
  const speak = async (id, text) => {
    run.session.sendAudio(new Int16Array(320), { utteranceStart: true });
    run.markSpeechStart({ id, text });
    run.session.sendAudio(new Int16Array(320), { utteranceEnd: true, transcript: text });
    run.markSpeechEnd({ id, text, ms: 900 });
    await run.settle(60);
  };
  await speak('u1', 'How many bots do we have?');
  const a = run.events.find(e => e.type === 'answer');
  assert.deepEqual([a.topic, a.said], ['workers', 'How many bots do we have?']);
  assert.match(a.answer, new RegExp(`^${a.snapshot.workers} workers`), 'from the game\'s state');
  assert.equal(run.events.filter(e => e.type === 'brainRequest' && e.why === 'order').length, 0, 'never the brain');
  await speak('u2', 'Train 3 knights.');
  const d = run.events.find(e => e.type === 'directOrder' && e.said === 'Train 3 knights.');
  assert.deepEqual([d.status, d.refused], ['error', 'unit: Knight is the enemy\'s, not ours']);
  assert.ok(!run.status().items.some(i => /Knight/.test(i.what)));
});

test('details on the enemy reads the header as it is now: no army yet, its age, the largest seen, their army buildings', () => {
  const none = { ...HEADER, enemy: { ...HEADER.enemy, units: [], army: { count: 0, value: 0, units: {}, seen: null, age: null, production: { Barracks: 1 } } } };
  assert.match(details({ topic: 'enemy' }, none, STATUS).answer, /^No enemy army seen yet\. .*Their army buildings we know: 1 Barracks\./);
  const seen = { ...HEADER, enemy: { ...HEADER.enemy, army: { count: 5, value: 500, units: { Sellsword: 5 }, at: '~95 tiles SE of your main base', seen: '6:40', age: 31,
    peak: { count: 9 }, production: {} } } };
  assert.match(details({ topic: 'enemy' }, seen, STATUS).answer, /^Their largest army lately: 5 \(5 Sellswords\) at ~95 tiles SE of your main base, seen 31 s ago, worth 500 gold\. The largest seen: 9\./);
  assert.equal(details({ topic: 'enemy', near: 'their main base' }, seen, STATUS).error, undefined, '"their main base" is their main');
});
