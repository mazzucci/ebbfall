// A commander player: one Durable Object each, named by the player's key (token.js: HMAC(COMMANDER_SECRET, Google's
// sub)), holding one row: name, email, Google sub, signup time, the terms version accepted and when, adult, updates,
// the sign-in generation (random at signup, so a cookie from before a delete never matches a new row; signing out moves
// it on) and the usage counters (sums, no game id either). Apart, today's games (`quota`: the UTC day and a count, never
// a game id, so nothing links a game, or a game record, to the player): deleting the player deletes the row and every
// counter but that one, which stays to the end of its day (an alarm then deletes it), so the daily limit holds across
// a deletion and a new sign-up the same day (the terms say so). The object's name is a one-way code from the Google id
// (token.js). Nothing here is logged.
import { serve } from './rpc.js';

const METHODS = ['get', 'signin', 'accept', 'setUpdates', 'signout', 'remove', 'game', 'usage', 'useNonce'];
const nextDay = (t = Date.now()) => { const d = new Date(t); d.setUTCHours(24, 0, 0, 0); return d.getTime(); };
const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const randomGen = () => crypto.getRandomValues(new Uint32Array(1))[0] % 2 ** 31;
const ZERO = { turns: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 };

export class CommanderPlayer {
  constructor(state) { this.storage = state.storage; }
  fetch(req) { return serve(this, req, METHODS); }

  async row() { return (await this.storage.get('row')) ?? null; }
  async quota() {
    const q = await this.storage.get('quota');
    return q?.day === day() && typeof q.games === 'number' ? q : { day: day(), games: 0 };
  }
  async put(row) { await this.storage.put('row', row); return row; }

  /** The row (with today's games), or null. */
  async get() {
    const row = await this.row();
    return row ? { ...row, today: await this.quota() } : null;
  }

  /** Sign in (the first time: sign up). Keeps the generation and counters; the name and email as Google says now. */
  async signin({ sub, name, email, terms, updates }) {
    const now = new Date().toISOString(), old = await this.row();
    return this.put({
      sub, name, email, signup: old?.signup ?? now, terms: { version: terms, at: old?.terms?.version === terms ? old.terms.at : now },
      adult: true, updates: !!updates, gen: old?.gen ?? randomGen(),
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

  /** Delete the player: the row and every counter but today's games, kept to the end of the day (and the sign-in
   *  nonces already used, random ids kept until they expire, so a copied sign-in cannot make the account again). */
  async remove() {
    const q = await this.quota(), nonces = await this.storage.get('nonces');
    await this.storage.deleteAll();
    if (q.games > 0) await this.storage.put('quota', q);
    if (nonces) await this.storage.put('nonces', nonces);
    if (q.games > 0 || nonces) await this.storage.setAlarm(nextDay());
    return true;
  }

  /** The end of a quota's day: a deleted player's last trace goes. */
  async alarm() {
    if (!(await this.row())) await this.storage.deleteAll();
  }

  /** A sign-in's nonce (routes.js), consumed once: true the first time, false after. Kept until it expires. */
  async useNonce({ id, exp }) {
    const now = Date.now() / 1000, used = Object.fromEntries(Object.entries((await this.storage.get('nonces')) ?? {}).filter(([, e]) => e > now));
    if (used[id]) return false;
    used[id] = exp;
    await this.storage.put('nonces', used);
    return true;
  }

  /** A game's hello: a game resumed (a reconnect to one its game object still holds: counted when it started) counts
   *  nothing; any other counts one, refused past `limit`. The game id never reaches this object. */
  async game({ limit, resume = false }) {
    if (!(await this.row())) return { ok: false, code: 'auth' };
    const today = await this.quota();
    if (resume) return { ok: true, today: { games: today.games, limit } };
    if (today.games >= limit) return { ok: false, code: 'limit', today: { games: today.games, limit } };
    await this.storage.put('quota', { day: today.day, games: today.games + 1 });
    return { ok: true, today: { games: today.games + 1, limit } };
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
  return { games: row?.today?.day === day() ? row.today.games : 0, limit };
}

/** The player as the client sees them (never the sub, the key or the counters' details). */
export function playerView(row, s) {
  return { name: row.name, email: row.email, updates: row.updates, termsVersion: row.terms.version,
    termsCurrent: row.terms.version === s.termsVersion, today: todayOf(row, s.daily) };
}
