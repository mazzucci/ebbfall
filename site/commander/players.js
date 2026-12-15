// A commander player: one Durable Object each, named by the player's key (token.js: HMAC(COMMANDER_SECRET, Google's
// sub)), holding one row: name, email, Google sub, signup time, the terms version accepted and when, adult, updates,
// the sign-in generation (random at signup, so a cookie from before a delete never matches a new row; signing out moves
// it on), today's games (UTC day, the per-game random ids counted: one entry per game started) and the usage counters. Deleting the player deletes the row and every counter. Nothing here is logged.
import { serve } from './rpc.js';

const METHODS = ['get', 'signin', 'accept', 'setUpdates', 'signout', 'remove', 'game', 'usage'];
const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const randomGen = () => crypto.getRandomValues(new Uint32Array(1))[0] % 2 ** 31;
const ZERO = { turns: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 };

export class CommanderPlayer {
  constructor(state) { this.storage = state.storage; }
  fetch(req) { return serve(this, req, METHODS); }

  async row() { return (await this.storage.get('row')) ?? null; }
  async put(row) { await this.storage.put('row', row); return row; }

  /** The row, or null. */
  async get() { return this.row(); }

  /** Sign in (the first time: sign up). Keeps the generation and counters; the name and email as Google says now. */
  async signin({ sub, name, email, terms, updates }) {
    const now = new Date().toISOString(), old = await this.row();
    return this.put({
      sub, name, email, signup: old?.signup ?? now, terms: { version: terms, at: old?.terms?.version === terms ? old.terms.at : now },
      adult: true, updates: !!updates, gen: old?.gen ?? randomGen(), today: old?.today ?? { day: day(), games: [] },
      usage: old?.usage ?? { ...ZERO }, todayUsage: old?.todayUsage ?? { day: day(), ...ZERO },
    });
  }

  /** Accept terms `terms` again (after a version bump). */
  async accept({ terms }) {
    const row = await this.row();
    if (!row) return null;
    return this.put({ ...row, adult: true, terms: { version: terms, at: new Date().toISOString() } });
  }

  async setUpdates({ updates }) {
    const row = await this.row();
    return row ? this.put({ ...row, updates: !!updates }) : null;
  }

  /** Sign out: every cookie made before no longer signs in. */
  async signout() {
    const row = await this.row();
    return row ? this.put({ ...row, gen: (row.gen + 1) % 2 ** 31 }) : null;
  }

  /** Delete the player: the row and every counter. */
  async remove() { await this.storage.deleteAll(); return true; }

  /** A game's hello: a game resumed (a reconnect to one still held) counts nothing if it counted today; any other
   *  counts once, refused past `limit`. */
  async game({ game, limit, resume = false }) {
    const row = await this.row();
    if (!row) return { ok: false, code: 'auth' };
    const today = row.today?.day === day() ? row.today : { day: day(), games: [] };
    if (resume && today.games.includes(game)) return { ok: true, today: { games: today.games.length, limit } };
    if (today.games.length >= limit) return { ok: false, code: 'limit', today: { games: today.games.length, limit } };
    today.games = [...today.games, game];
    await this.put({ ...row, today });
    return { ok: true, today: { games: today.games.length, limit } };
  }

  /** A model reply's usage, added to the player's totals and today's. */
  async usage({ input = 0, cacheRead = 0, cacheWrite = 0, output = 0, usd = 0 }) {
    const row = await this.row();
    if (!row) return null;
    const add = (u) => ({ ...u, turns: u.turns + 1, input: u.input + input, cacheRead: u.cacheRead + cacheRead,
      cacheWrite: u.cacheWrite + cacheWrite, output: u.output + output, usd: u.usd + usd });
    const todayUsage = row.todayUsage?.day === day() ? row.todayUsage : { day: day(), ...ZERO };
    return this.put({ ...row, usage: add(row.usage ?? { ...ZERO }), todayUsage: add(todayUsage) });
  }
}

/** Today's games as the client sees them. */
export function todayOf(row, limit) {
  return { games: row?.today?.day === day() ? row.today.games.length : 0, limit };
}

/** The player as the client sees them (never the sub, the key or the counters' details). */
export function playerView(row, s) {
  return { name: row.name, email: row.email, updates: row.updates, termsVersion: row.terms.version,
    termsCurrent: row.terms.version === s.termsVersion, today: todayOf(row, s.daily) };
}
