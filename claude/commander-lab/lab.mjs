#!/usr/bin/env node
// The commander's offline lab: a model (or the mock) plays the player's seat through plan edits against the computer,
// a turn at a time (README.md). Usage:
//   lab.mjs new --out <dir> --seed N [--map ID] [--size 128] [--people kingdom|expedition] [--vs easy]
//   lab.mjs step <dir> [--patches <file>|-]
//   lab.mjs auto <dir> --mock [--turns N] [--orders "turn:text;..."] [new's options when <dir> is new]
//   lab.mjs report [--json] <dir>...
//   lab.mjs samples [--n 5] <dir>...
//   lab.mjs play <dir> --model openai:<id> [--effort E | --effort-urgent E --effort-background E] [--no-trace] [--turns N]
//     [new's options when <dir> is new]; E: none, low, medium, high (unset: the model's default)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adapt } from '../../src/client/commander/adapter.js';
import { CAP, LabGame, newFile, readFile } from './game.mjs';
import { renderEnd, renderResult, renderTurn } from './render.mjs';
import { mockOrder, mockTurn } from './mock.mjs';
import { report, samples } from './report.mjs';
import { opponentLine } from './opponents.mjs';

const paths = (dir) => ({ game: join(dir, 'game.json'), turns: join(dir, 'turns.jsonl'), result: join(dir, 'result.json') });
const save = (dir, file) => writeFileSync(paths(dir).game, JSON.stringify(file) + '\n');
const log = (dir, row) => appendFileSync(paths(dir).turns, JSON.stringify(row) + '\n');

/** Start a game in `dir`: the commander on at 0:00, the first turn told. Returns the turn's text and live state. */
export function create(dir, opts) {
  if (existsSync(paths(dir).game)) throw Error(`${dir} holds a game already`);
  mkdirSync(dir, { recursive: true });
  const file = newFile(opts);
  const lab = new LabGame(file);
  const told = lab.tell();
  file.turns.push({ tick: told.tick, hash: lab.g.stateHash(), edits: [] });
  const opponent = opponentLine(file.settings, file.setup.factions[1]);
  const output = renderTurn({ turn: 1, cap: file.cap.turns, told, first: true, dir, opponent });
  save(dir, file);
  log(dir, { turn: 1, tick: told.tick, patches: [], output });
  return { output, live: { lab, told }, file };
}

/** A patch's short name for the report: "#3", "cancel #3", "clear". */
function label(line) {
  let o;
  try { o = JSON.parse(line); } catch { return undefined; }
  if (o === null || typeof o !== 'object') return undefined;
  const op = o.op ?? 'insert';
  if (op === 'insert' || op === 'replace') return o.id !== undefined ? (op === 'replace' ? 'replace ' : '') + '#' + o.id : undefined;
  return o.id !== undefined ? `${op} #${o.id}` : String(op);
}

/** The lines of a model's answer that may be patches: not blank, not a comment or a code fence. */
export const patchLines = (text) => text.split('\n').map(l => l.trim()).filter(l => l && !/^(\/\/|#|```)/.test(l));

/** Apply `text`'s patches at the current turn, advance to the next wake and tell it (or the result). `live` is the game
 *  kept in memory by `auto` (else the game is rebuilt from its file). Returns the turn's text and live state. */
export function step(dir, text = '', live = null) {
  const p = paths(dir);
  if (existsSync(p.result)) {
    const r = JSON.parse(readFileSync(p.result, 'utf8'));
    return { output: renderResult(r, r.turns), done: r };
  }
  const file = readFile(p.game);
  live ??= LabGame.rebuild(file);
  const { lab } = live;
  const turn = file.turns.at(-1);
  const patches = [];
  for (const line of patchLines(text)) {
    const r = adapt(line, lab.ctx());
    const row = { line, label: label(line) };
    if (r.say !== undefined) row.say = r.say;
    else if (r.error) row.error = r.error;
    else {
      const why = lab.apply(r.wire, file.turns.length);
      turn.edits.push(Array.from(r.wire));
      if (why) row.refused = why;
    }
    patches.push(row);
  }
  const n = file.turns.length;
  const timed = lab.timing.length, acted = lab.actions.length;
  if (n >= file.cap.turns) lab.playOut(file.cap.ticks);
  else lab.advance(file.cap.gap, file.cap.ticks);
  let output, done = null;
  if (lab.winner !== null || lab.tick >= file.cap.ticks) {
    done = { ...lab.result(), turns: n, settings: file.settings };
    output = renderEnd({ patches, told: lab.tell(), result: done, turns: n, playedOut: n >= file.cap.turns });
    writeFileSync(p.result, JSON.stringify(done) + '\n');
  } else {
    live.told = lab.tell();
    file.turns.push({ tick: live.told.tick, hash: lab.g.stateHash(), edits: [] });
    output = renderTurn({ turn: n + 1, cap: file.cap.turns, told: live.told, patches });
  }
  save(dir, file);
  log(dir, { turn: n + 1, tick: lab.tick, patches, output, timing: lab.timing.slice(timed), actions: lab.actions.slice(acted) });
  return { output, live, done, file, patches };
}

/** "3:train 5 knights;6:attack their natural" as {3: 'train 5 knights', 6: ...}. */
const ordersOf = (s) => Object.fromEntries((s ?? '').split(';').filter(Boolean).map(x => {
  const i = x.indexOf(':');
  return [Number(x.slice(0, i)), x.slice(i + 1).trim()];
}));

/** Play `dir` with the mock to the end (or `turns` turns): every turn's text to `out`. */
export function auto(dir, { turns = Infinity, orders = {}, out = (s) => process.stdout.write(s), ...opts } = {}) {
  let r = existsSync(paths(dir).game) ? null : create(dir, opts);
  let live = r?.live ?? null, file = r?.file ?? readFile(paths(dir).game);
  if (r) out(r.output);
  if (!live) live = LabGame.rebuild(file);
  for (let t = file.turns.length; t < turns; t++) {
    const view = { turn: file.turns.length, ...live.told, people: file.settings.people, size: file.settings.size };
    const lines = [...(orders[view.turn] ? mockOrder(orders[view.turn], view) : []), ...mockTurn(view)];
    r = step(dir, lines.join('\n'), live);
    out(r.output);
    if (r.done) break;
    file = r.file;
  }
  live.lab.free();
  return r;
}

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { o._.push(a); continue; }
    const k = a.slice(2);
    if (['mock', 'json', 'no-trace'].includes(k)) o[k] = true;
    else o[k] = argv[++i];
  }
  return o;
}

const newOpts = (o) => ({ seed: Number(o.seed ?? 1), map: o.map === undefined ? undefined : Number(o.map),
  size: Number(o.size ?? 128), people: o.people ?? 'kingdom', vs: o.vs ?? 'easy' });

const USAGE = `usage:
  lab.mjs new --out <dir> --seed N [--map ID] [--size 128] [--people kingdom|expedition] [--vs easy]
  lab.mjs step <dir> [--patches <file>|-]
  lab.mjs auto <dir> --mock [--turns N] [--orders "turn:text;..."] [--seed N ...]
  lab.mjs report [--json] <dir>...
  lab.mjs samples [--n 5] <dir>...
  lab.mjs play <dir> --model openai:<id> [--effort E | --effort-urgent E --effort-background E] [--no-trace] [--turns N] [--seed N ...]
`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = args(rest);
  if (cmd === 'new') {
    if (!o.out || o.seed === undefined) throw Error('new needs --out <dir> and --seed N');
    process.stdout.write(create(o.out, newOpts(o)).output);
  } else if (cmd === 'step') {
    const dir = o._[0];
    if (!dir) throw Error('step needs <dir>');
    const text = o.patches === undefined ? '' : readFileSync(o.patches === '-' ? 0 : o.patches, 'utf8');
    const r = step(dir, text);
    process.stdout.write(r.output);
    r.live?.lab.free();
  } else if (cmd === 'auto') {
    if (!o.mock) throw Error('auto plays the mock only: pass --mock');
    auto(o._[0], { turns: o.turns === undefined ? Infinity : Number(o.turns), orders: ordersOf(o.orders), ...newOpts(o) });
  } else if (cmd === 'report') {
    process.stdout.write(report(o._, { json: o.json }));
  } else if (cmd === 'play') {
    const dir = o._[0];
    if (!dir || !o.model) throw Error('play needs <dir> and --model openai:<id>');
    for (const k of ['effort', 'effort-urgent', 'effort-background']) {
      if (o[k] !== undefined && !['none', 'low', 'medium', 'high'].includes(o[k])) throw Error(`--${k} none|low|medium|high`);
    }
    const { play } = await import('./play.mjs');
    const r = await play(dir, { model: o.model, effort: o.effort, effortUrgent: o['effort-urgent'],
      effortBackground: o['effort-background'], trace: !o['no-trace'],
      turns: o.turns === undefined ? undefined : Number(o.turns), ...newOpts(o) });
    if (r.stopped) process.exitCode = 2;
  } else if (cmd === 'samples') {
    process.stdout.write(samples(o._, o.n === undefined ? 5 : Number(o.n)));
  } else {
    process.stdout.write(USAGE);
    process.exitCode = cmd ? 1 : 0;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error('lab: ' + e.message); process.exit(1); });
}

export { CAP };
