// How a game was played, from its turns (turns.jsonl rows: row i is turn i + 1's text; row i + 1's patches are the reply
// to it, applied at row i's tick; each row's `actions` are the runner's announced actions as [tick, item type]). Pure:
// `report` and `samples` read it, and test/commander-lab.test.js checks it on hand-made rows and a mock game.
import { TICK_RATE } from '../../src/client/commander/adapter.js';

export const PATCH_KINDS = ['insert', 'replace', 'cancel', 'reorder', 'clear', 'pause', 'resume', 'drive', 'on', 'off'];
export const ITEM_TYPES = ['build', 'build-by-mine', 'train', 'research', 'move', 'attack', 'gather', 'hold', 'defend', 'rules',
  'produce', 'wave', 'raze', 'scout'];
/** Items that stand until cancelled; the others end. */
export const STANDING = ['produce', 'wave', 'defend', 'hold', 'rules'];
const ITEM_KEYS = ITEM_TYPES.filter(t => t !== 'build-by-mine');
/** Our losses in one line from this many units up count as a lost fight wherever they fell. */
export const BIG_LOSS = 5;
const MINUTE = 60 * TICK_RATE;

const parse = (line) => { try { const o = JSON.parse(line); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; } };
/** A patch the sim took that changed the plan (not a `say`, not refused, not malformed). */
export const accepted = (p) => !p.error && !p.refused && p.say === undefined;
/** A patch line's edit kind and its item's type (null when it carries no item). */
export function patchOf(p) {
  const o = parse(p.line);
  if (!o || 'say' in o) return { kind: null, type: null };
  const key = ITEM_KEYS.find(k => k in o);
  const kind = o.op ?? (key ? 'insert' : null);
  const type = key && (kind === 'insert' || kind === 'replace') ? (key === 'build' && o.mine !== undefined ? 'build-by-mine' : key) : null;
  return { kind, type };
}

/** A turn's stream lines from its text: {sec, rank, text}. */
export function streamOf(row) {
  const out = [];
  for (const l of row.output.split('\n')) {
    const m = /^ {2}(\d+):(\d\d) (!!|!|\.) (.*)$/.exec(l);
    if (m) out.push({ sec: Number(m[1]) * 60 + Number(m[2]), rank: m[3], text: m[4], line: l.trim() });
  }
  return out;
}

/** The places an `attacked:` clause names ("attacked: your main base by 3 Drones; your expansion by 1 Sellsword"). */
export function attackedPlaces(text) {
  const i = text.indexOf('attacked: ');
  if (i < 0) return [];
  return text.slice(i + 10).replace(/ \[enemy ids [^\]]*\]$/, '').split('; ').map(p => p.split(' by ')[0].trim()).filter(Boolean);
}

/** Our losses a `lost:` clause names: [{n, place}] ("lost: 4 Archers at the enemy's main base, 4 Guards at your expansion"). */
export function lossesOf(text) {
  const i = text.indexOf('lost: ');
  if (i < 0) return [];
  const clause = text.slice(i + 6).split('; ')[0];
  const out = [];
  for (const m of clause.matchAll(/((?:\d+ [A-Z][\w ]*?)(?: \d+ [A-Z][\w ]*?)*) at ([^,]+)/g)) {
    const n = [...m[1].matchAll(/(\d+) [A-Z]/g)].reduce((a, x) => a + Number(x[1]), 0);
    out.push({ n, place: m[2].trim() });
  }
  return out;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round1 = (x) => x === null ? null : Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;

/** The turn indices the samples show, with why: the first turn, the turn after the first enemy attack, the turn after
 *  the first lost fight (our losses outside our bases, or `BIG_LOSS` at once), one mid-game, the last with a reply. */
export function sampleTurns(rows, n = 5) {
  const replied = rows.length - (rows.at(-1)?.output.includes('== game over') ? 1 : 0);
  const last = Math.max(0, replied - 1);
  const wakeWith = (pred) => rows.findIndex(r => streamOf(r).some(l => l.rank === '!!' && pred(l.text)));
  const picks = [
    [0, 'the first turn'],
    [wakeWith(t => attackedPlaces(t).length > 0), 'after the first enemy attack'],
    [wakeWith(t => lossesOf(t).some(x => !x.place.startsWith('your ')) || lossesOf(t).reduce((a, x) => a + x.n, 0) >= BIG_LOSS),
      'after the first lost fight'],
    [Math.floor(last / 2), 'mid-game'],
    [last, 'the last turn'],
  ];
  const seen = new Set(), out = [];
  for (const [i, why] of picks) {
    if (i < 0 || i >= rows.length || seen.has(i)) continue;
    seen.add(i);
    out.push({ i, why });
  }
  return out.slice(0, n).sort((a, b) => a.i - b.i);
}

/** The play measures of one game's rows (`end`: its last tick). */
export function measures(rows, end = rows.at(-1)?.tick ?? 0) {
  const minutes = Math.max(end, 1) / MINUTE;
  const patchKinds = Object.fromEntries(PATCH_KINDS.map(k => [k, 0]));
  const itemTypes = Object.fromEntries(ITEM_TYPES.map(k => [k, 0]));
  let changes = 0;
  for (const p of rows.flatMap(r => r.patches)) {
    if (!accepted(p)) continue;
    const { kind, type } = patchOf(p);
    changes++;
    if (kind in patchKinds) patchKinds[kind]++;
    if (type) itemTypes[type]++;
  }
  // the runner's actions: from standing items or one-off ones; per minute, and the busiest minute
  const actions = rows.flatMap(r => r.actions ?? []);
  const standing = actions.filter(a => STANDING.includes(a[1])).length;
  const byMinute = new Map();
  for (const [t] of actions) byMinute.set(Math.floor(t / MINUTE), (byMinute.get(Math.floor(t / MINUTE)) ?? 0) + 1);
  // wakes: a turn with a `!!` line, and whether its reply (the next row's patches) changed the plan
  const changed = (i) => (rows[i + 1]?.patches ?? []).some(accepted);
  let wakes = 0, answered = 0;
  for (let i = 0; i + 1 < rows.length; i++) {
    if (!streamOf(rows[i]).some(l => l.rank === '!!')) continue;
    wakes++;
    if (changed(i)) answered++;
  }
  // the first attack on each of our places, and the first accepted change after it (a reply applied at a turn's tick)
  const attacks = [];
  for (const [i, r] of rows.entries()) {
    for (const l of streamOf(r).filter(l => l.rank === '!!')) {
      for (const place of attackedPlaces(l.text)) {
        if (attacks.some(a => a.place === place)) continue;
        let j = i;
        while (j + 1 < rows.length && !changed(j)) j++;
        const response = j + 1 < rows.length ? rows[j].tick / TICK_RATE - l.sec : null;
        attacks.push({ place, at: l.sec, response: round1(response) });
      }
    }
  }
  // the longest run of replies with no accepted change
  let run = 0, longest = 0;
  for (const r of rows.slice(1)) {
    run = r.patches.some(accepted) ? 0 : run + 1;
    longest = Math.max(longest, run);
  }
  return {
    patchKinds, itemTypes,
    actions: { total: actions.length, standing, oneOff: actions.length - standing,
      standingShare: actions.length ? round2(standing / actions.length) : null,
      perMinute: round1(actions.length / minutes), peakMinute: Math.max(0, ...byMinute.values()) },
    wakes: { total: wakes, changed: answered, share: wakes ? round2(answered / wakes) : null },
    attacks, attackResponse: round1(median(attacks.map(a => a.response).filter(x => x !== null))),
    changesPerMinute: round1(changes / minutes), longestQuiet: longest,
  };
}
