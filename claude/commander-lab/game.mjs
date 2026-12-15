// A commander lab game: the setup, the log of plan edits by turn, the deterministic rebuild and the advance to the next
// wake. The game file (game.json) holds everything needed to rebuild the game exactly: the setup and, per turn, the tick
// it was told at and the wire edits applied then. A rebuild repeats every call that touches the stream's state (drain,
// header) at the same ticks, and checks each turn's state hash.
import { readFileSync } from 'node:fs';
import { createGame, loadEngine, peoples } from '../bots/game.mjs';
import { duelStarts } from '../bots/options.mjs';
import { MAPS, mapById, onlineMap } from '../../src/client/maps.js';
import data from '../../src/engine/pkg/data.js';
import { vocabulary, TICK_RATE } from '../../src/client/commander/adapter.js';

export const CAP = { turns: 40, gap: 60 * TICK_RATE, ticks: 30 * 60 * TICK_RATE };
export const LEVELS = ['easy', 'medium', 'hard'];

/** A new game file: the player's seat 0 (the commander's) against one computer seat on a 128 map. */
export function newFile({ seed, map, size = 128, people = 'kingdom', vs = 'easy' }) {
  const def = map === undefined ? MAPS.find(m => m.random && m.size === size) : mapById(map);
  if (!def) throw Error(`No map ${map ?? 'random ' + size}`);
  const race = ['kingdom', 'expedition'].indexOf(people);
  if (race < 0) throw Error('--people kingdom|expedition');
  const level = LEVELS.indexOf(vs);
  if (level < 0) throw Error('--vs easy|medium|hard');
  const { seed: map_seed, ...m } = onlineMap({ seed }, def);
  const { side } = duelStarts(m.size, seed);
  const setup = { map: { ...m, side }, map_seed, game_seed: seed, seat: 0, factions: [peoples[race], peoples[1 - race]],
    levels: [0, level], ai: [0, 1] };
  return { version: 1, settings: { seed, map: def.id, mapName: m.name, size: m.size, people, vs }, cap: CAP, setup,
    turns: [] };
}

export const readFile = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** A live lab game: the engine's Game with the commander on, at some turn. */
export class LabGame {
  constructor(file) {
    this.file = file;
    const { Game } = loadEngine();
    this.g = createGame(file.setup, Game);
    this.vocab = vocabulary(data, file.settings.people);
    const on = this.g.planEdit(new Float64Array([0]));
    if (on) throw Error('The commander would not turn on: ' + on);
    this.lines = [];
    this.header = null;
  }

  get tick() { return this.g.tick(); }
  /** 'win', 'loss' or null while the game goes on (the player is seat 0, team 0). */
  get winner() { const w = this.g.botWinner(); return w < 0 ? null : w === 0 ? 'win' : 'loss'; }

  /** The stream's new lines, kept for the next turn's output; whether any wakes the model. */
  drain() {
    const got = JSON.parse(this.g.commanderStream());
    this.lines.push(...got);
    return got.some(l => l.rank === '!!');
  }

  /** The turn at this tick: its stream lines, header and plan status (the header call renames the groups, so a rebuild
   *  makes it at the same ticks). */
  tell() {
    this.drain();
    const lines = this.lines;
    this.lines = [];
    this.header = JSON.parse(this.g.commanderHeader());
    return { tick: this.tick, lines, header: this.header, status: JSON.parse(this.g.planStatus()) };
  }

  /** The adapter's context now: the vocabulary, the plan as it stands and the header's group names. */
  ctx() {
    const groups = Object.fromEntries(Object.entries(this.header?.groups ?? {}).map(([k, v]) => [k, v.units]));
    return { vocab: this.vocab, plan: JSON.parse(this.g.planStatus()), groups };
  }

  /** Apply a wire edit: "" or the sim's reason. The stream's refusal note is dropped from the next output (the patch
   *  report says it already) and wakes nobody. */
  apply(wire) {
    const why = this.g.planEdit(wire);
    const notes = JSON.parse(this.g.commanderStream());
    this.lines.push(...notes.filter(l => !/ !! refused: /.test(l.line)));
    return why;
  }

  /** Advance to the next wake: a `!!` line, `gap` ticks since the turn, the game's end or the cap. */
  advance(gap = CAP.gap, cap = CAP.ticks) {
    const from = this.tick;
    while (this.winner === null && this.tick < cap) {
      this.g.advanceBot(this.tick + 1);
      if (this.drain() || this.tick - from >= gap) break;
    }
  }

  /** Play out with the queue as it stands, to the end or the cap. */
  playOut(cap = CAP.ticks) {
    while (this.winner === null && this.tick < cap) {
      this.g.advanceBot(Math.min(cap, this.tick + 300));
      this.g.commanderStream();
    }
  }

  result() {
    const w = this.winner;
    return { result: w ?? 'loss', how: w ? 'decided' : 'timeout', tick: this.tick, at: clock(this.tick) };
  }

  /** Rebuild a game file's game up to its last turn: each turn's tick, its tell, its edits. Checks the hashes. */
  static rebuild(file) {
    const lab = new LabGame(file);
    const turns = file.turns;
    let told;
    for (const [i, t] of turns.entries()) {
      if (i > 0) {
        // (advanceBot does nothing once the game is over: a rebuild that diverged into an early end stops here)
        while (lab.tick < t.tick && lab.winner === null) {
          lab.g.advanceBot(t.tick);
          lab.g.commanderStream();
        }
      }
      if (lab.tick !== t.tick) {
        throw Error(`Rebuild diverged before turn ${i + 1}: the game ${lab.winner ? 'ended (' + lab.winner + ')' : 'stopped'}`
          + ` at tick ${lab.tick}, logged turn tick ${t.tick}`);
      }
      lab.lines = [];
      told = lab.tell();
      const hash = lab.g.stateHash();
      if (t.hash !== undefined && hash !== t.hash) throw Error(`Rebuild diverged at turn ${i + 1}: hash ${hash}, logged ${t.hash}`);
      if (i < turns.length - 1) for (const e of t.edits) lab.apply(Float64Array.from(e));
    }
    lab.lines = [];
    return { lab, told };
  }

  free() { this.g.free(); }
}

export function clock(tick) {
  const s = Math.floor(tick / TICK_RATE);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
