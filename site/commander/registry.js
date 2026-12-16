// The commander's account registry: one D1 table (the COMMANDER_ACCOUNTS binding, database `commander-accounts`) with a
// row per signed-in account, so the owner can read the accounts in one place (the D1 console or the Cloudflare API:
// ARCHITECTURE.md). The player's own Durable Object (players.js) stays the record the commander runs on; this is its
// mirror, written only, never read by the Worker: no HTTP route reads it (a test holds every statement to the writes
// below).
//
//   key (the player key: HMAC of the Google id, as the player's object is named), name, email, first_signup,
//   last_signin (ISO times), updates (0/1), terms_version, terms_at; and status, requested_at, approved_at, reserved
//   for access by request (a waitlist once the commander is listed): set once at the row's first insert ('approved',
//   both times the first sign-up), never changed by an upsert, read or enforced by nothing yet; and last_seen (ISO): the
//   player's last use, at most once a UTC day (touch: /me and a game's start; last_signin stays for real sign-ins), its
//   column added to a table made before it (ALTER TABLE, once an isolate; a column already there is fine)
//
// Written at sign-in (last_signin every time) and at a terms acceptance, best effort (D1 down never refuses a sign-in or
// locks anyone out after new terms), and put right on the next /me (an upsert, once an isolate); at a change of the
// updates choice, or a sign-in whose write missed with updates off, the request fails instead (an opt-out is never
// lost). Deleted with DELETE MY DATA in the same request, before the player's object and again after it (a /me or a
// sign-in elsewhere in between cannot bring the row back); either delete failing fails the request. The table is made on the first write (CREATE TABLE IF NOT EXISTS, in the same batch). Nothing is
// logged.

export const TABLE = 'accounts';
export const SCHEMA = `CREATE TABLE IF NOT EXISTS ${TABLE} (key TEXT PRIMARY KEY, name TEXT, email TEXT, first_signup TEXT,
  last_signin TEXT, updates INTEGER NOT NULL DEFAULT 0, terms_version TEXT, terms_at TEXT, status TEXT, requested_at TEXT,
  approved_at TEXT, last_seen TEXT)`;
// (a table made before last_seen: the column added; on one that has it, SQLite says so and nothing changes)
const ADD_SEEN = `ALTER TABLE ${TABLE} ADD COLUMN last_seen TEXT`;
// (the day's first use only: a row already seen this UTC day is left as it is)
const TOUCH = `UPDATE ${TABLE} SET last_seen = ?2 WHERE key = ?1 AND (last_seen IS NULL OR substr(last_seen, 1, 10) < substr(?2, 1, 10))`;

// (the access columns only on a first insert: 'approved', requested and approved at the first sign-up)
const COLUMNS = 'key, name, email, first_signup, last_signin, updates, terms_version, terms_at, status, requested_at, approved_at';
const VALUES = "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'approved', ?4, ?4)";
const UPSERT = `INSERT INTO ${TABLE} (${COLUMNS}) ${VALUES}
  ON CONFLICT(key) DO UPDATE SET name = excluded.name, email = excluded.email,
    last_signin = COALESCE(excluded.last_signin, ${TABLE}.last_signin), updates = excluded.updates,
    terms_version = excluded.terms_version, terms_at = excluded.terms_at`;
// (/me's: a new row as it stands, an old one put right except the updates choice, which only a sign-in, a change of it or
// a terms acceptance writes: a /me reading a stale row never says yes over a fresh no)
const ENSURE = `INSERT INTO ${TABLE} (${COLUMNS}) ${VALUES}
  ON CONFLICT(key) DO UPDATE SET name = excluded.name, email = excluded.email,
    last_signin = COALESCE(excluded.last_signin, ${TABLE}.last_signin),
    terms_version = excluded.terms_version, terms_at = excluded.terms_at`;
const DELETE = `DELETE FROM ${TABLE} WHERE key = ?1`;

/** The values of a player's row (players.js), in the table's order. */
const values = (key, row) => [key, row.name ?? '', row.email ?? '', row.signup ?? null, row.lastSignin ?? null,
  row.updates ? 1 : 0, row.terms?.version ?? null, row.terms?.at ?? null];

/** The registry over a D1 binding, or a registry that does nothing without one (the Node server, tests without it). */
/** The registry of this isolate over binding `db` (one per isolate: its caches shared by the routes and the game
 *  objects). */
let shared = null;
export function accounts(db) {
  if (!shared || shared.db !== db) shared = { db, reg: registry(db ?? null) };
  return shared.reg;
}

export function registry(db) {
  const run = async (sql, args) => { await db.batch([db.prepare(SCHEMA), db.prepare(sql).bind(...args)]); };
  const seen = new Set(); // (keys whose row this isolate made sure of: /me inserts once per isolate, not every call)
  const days = new Map(); // (key -> the UTC day this isolate last wrote its last_seen: one write a day, most requests none)
  let column = false;
  const addColumn = async () => {
    if (column) return;
    await db.batch([db.prepare(SCHEMA)]);
    try { await db.batch([db.prepare(ADD_SEEN)]); } catch (e) { if (!/duplicate column/i.test(String(e?.message))) throw e; }
    column = true;
  };
  return {
    on: !!db,
    /** The player seen now (/me, a game's start): last_seen written once a UTC day, the day kept for this isolate so
     *  most calls touch nothing. Throws when D1 fails (callers: best effort). */
    async touch(key, now = new Date()) {
      if (!db) return false;
      const at = now.toISOString(), day = at.slice(0, 10);
      if (days.get(key) === day) return false;
      await addColumn();
      await run(TOUCH, [key, at]);
      days.set(key, day);
      return true;
    },
    /** The player's row as it now stands (a sign-in, a change of updates or terms). Throws when D1 fails. */
    async put(key, row) {
      if (!db) return;
      // (a write that missed: this isolate's next /me puts the row right)
      try { await run(UPSERT, values(key, row)); } catch (e) { seen.delete(key); throw e; }
      seen.add(key);
    },
    /** The row brought up to date once an isolate (/me): made if missing (an account from before the registry), or put
     *  right after a sign-in or terms write that D1 missed (those are best effort). */
    async ensure(key, row) {
      if (!db || seen.has(key)) return;
      await run(ENSURE, values(key, row));
      seen.add(key);
    },
    /** The row deleted. Throws when D1 fails: the deletion is not done. */
    async remove(key) {
      if (!db) return;
      await run(DELETE, [key]);
      seen.delete(key);
      days.delete(key);
    },
  };
}
