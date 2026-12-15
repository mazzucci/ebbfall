// A scripted mock of the commander's model: for each turn it answers with patch lines in the adapter's JSON. A fixed
// opener (workers, supply, production buildings, a steady army), supply ahead of the cap, and attacks once the army is
// big enough. `mockOrder` matches a few typed orders ("barracks by the east mine", "train 5 knights", "attack their
// natural", "stop", "your turn"), so the relay can reuse it before a model is wired in. Stateless: everything it knows
// comes from the turn's view ({turn, tick, lines, header, status, people, size}).
import data from '../../src/engine/pkg/data.js';
import { vocabulary } from '../../src/client/commander/adapter.js';

/** What the mock builds and trains, per people. */
const BOOK = {
  kingdom: { worker: 'harvester', supply: 'depot', prod: 'barracks', army: ['trooper', 'lancer'], workers: 16 },
  expedition: { worker: 'lumen', supply: 'substation', prod: 'siphon', army: ['prism'], workers: 14 },
};
const FIRST_ATTACK = 20, LATER_ATTACK = 16, PRODS = 2;

const line = (o) => JSON.stringify(o);
const open = (status, pred) => (status.items ?? []).some(it => (it.state === 'waiting' || it.state === 'active') && pred(it));
const nameOf = (key) => (data.units[key] ?? data.buildings[key])?.name ?? key;

/** The seat's counts from the stream's last state line (the header has places only). */
function counts(view) {
  const s = view.lines.findLast(l => l.rank === '.' && / workers \d+ army \d+/.test(l.line));
  const m = s && / workers (\d+) army (\d+)/.exec(s.line);
  const [used, cap] = view.header.places.split('/').map(Number);
  return { workers: m ? Number(m[1]) : null, army: m ? Number(m[2]) : null, used, cap };
}

/** The plan's army as the header groups it: idle units at home, and all. */
function army(view) {
  const gs = Object.values(view.header.groups);
  return { idle: gs.filter(g => g.state === 'idle').reduce((n, g) => n + g.units.length, 0),
    all: gs.reduce((n, g) => n + g.units.length, 0) };
}

const mainBase = (h) => h.landmarks.find(l => l.name === 'your main base') ?? h.landmarks[0];

/** Where the enemy is: a landmark of theirs it has seen (`want` in its name first), else its main base guessed as
 *  ours mirrored through the map's center (duel starts face each other). */
function enemyAt(view, want = 'main') {
  const theirs = view.header.landmarks.filter(l => !l.name.startsWith('your'));
  const pick = theirs.find(l => l.name.includes(want)) ?? theirs.find(l => l.name.includes('main')) ?? theirs[0];
  if (pick) return [pick.tx, pick.ty];
  const m = mainBase(view.header);
  return [view.size - 1 - m.tx, view.size - 1 - m.ty];
}

/** A site for `key` from the header's candidates, the nearest to `near` if given; `skip` sites are taken already. */
function site(view, key, near, skip = 0) {
  const list = view.header.sites[key] ?? [];
  if (!near) return list[skip] ? [list[skip].tx, list[skip].ty] : null;
  const d = (s) => (s.tx - near[0]) ** 2 + (s.ty - near[1]) ** 2;
  const s = [...list].sort((a, b) => d(a) - d(b))[skip];
  return s ? [s.tx, s.ty] : null;
}

/** One turn's patch lines. */
export function mockTurn(view) {
  const book = BOOK[view.people], st = view.status, out = [];
  let k = 0;
  const id = () => view.turn * 100 + k++;
  const c = counts(view), a = army(view);
  if (view.turn === 1) {
    out.push(line({ say: 'Opening: workers, supply, two barracks, then a steady army.' }));
    out.push(line({ id: id(), train: book.worker, n: 6 }));
    // candidate lists of different kinds share spots: never two buildings on one
    const depot = site(view, book.supply);
    if (depot) out.push(line({ id: id(), build: book.supply, at: depot }));
    const prods = (view.header.sites[book.prod] ?? []).map(s => [s.tx, s.ty])
      .filter(p => !depot || Math.abs(p[0] - depot[0]) > 2 || Math.abs(p[1] - depot[1]) > 2);
    for (const at of prods.slice(0, PRODS)) out.push(line({ id: id(), build: book.prod, at }));
    const m = mainBase(view.header);
    out.push(line({ id: id(), defend: [m.tx, m.ty], r: 14 }));
    return out;
  }
  if (st.paused) return out; // the player said stop: wait for "your turn"
  // supply ahead of the cap, first in the queue so the army's spending never starves it
  if (c.cap - c.used < 8 && c.cap < (view.people === 'kingdom' ? 200 : 150)
    && !open(st, it => it.kind === 'build' && it.what.includes(nameOf(book.supply)))) {
    const at = site(view, book.supply);
    if (at) out.push(line({ id: id(), build: book.supply, at, pos: 0 }));
  }
  // workers up to the book's count
  if ((c.workers ?? 0) < book.workers && !open(st, it => it.kind === 'train' && it.what.includes(nameOf(book.worker)))) {
    out.push(line({ id: id(), train: book.worker, n: Math.min(4, book.workers - (c.workers ?? 0)) }));
  }
  // a steady army
  if (!open(st, it => it.kind === 'train' && book.army.some(u => it.what.includes(nameOf(u))))) {
    for (const u of book.army) out.push(line({ id: id(), train: u, n: 5 }));
  }
  // attack once the army at home is big enough, reinforcing after the first
  const attacking = open(st, it => it.kind === 'attack');
  const first = !(view.lines.some(l => / attack /.test(l.line)) || view.turn > 1 && st.items.some(it => it.kind === 'attack'));
  if (!attacking && a.idle >= (a.all >= FIRST_ATTACK && first ? FIRST_ATTACK : LATER_ATTACK)) {
    out.push(line({ say: `Attacking with ${a.idle}.` }));
    out.push(line({ id: id(), attack: { select: {} }, to: enemyAt(view) }));
  }
  return out;
}

const DIRS = { east: (m) => m.tx, west: (m) => -m.tx, south: (m) => m.ty, north: (m) => -m.ty };

/** A typed order as patch lines, or a `say` that it was not understood. */
export function mockOrder(text, view) {
  const t = text.toLowerCase().trim(), vocab = vocabulary(data, view.people), out = [];
  let k = 50;
  const id = () => view.turn * 100 + k++;
  let m;
  if (/^(stop|halt|hold on|wait)\b/.test(t)) return [line({ op: 'pause' }), line({ say: 'Stopping. Say "your turn" to carry on.' })];
  if (/^(your turn|carry on|continue|go ahead|resume)\b/.test(t)) return [line({ op: 'resume' }), line({ say: 'Carrying on.' })];
  if ((m = /^train (\d+) (.+)$/.exec(t))) {
    const word = m[2].trim();
    out.push(line({ id: id(), train: word, n: Number(m[1]), pos: 0 }));
    out.push(line({ say: `Training ${m[1]} ${word}.` }));
    return out;
  }
  if ((m = /^(?:build )?(?:an? )?(.+?) (?:by|near|at) the (?:(east|west|north|south)(?:ern)? )?mine$/.exec(t))) {
    const word = m[1], dir = m[2];
    const i = vocab.bldg.get(word.replace(/[^a-z]/g, ''));
    const key = i === undefined ? null : data.schema.bldgKinds[i];
    const mines = view.header.mines;
    if (!key) return [line({ say: `I do not know the building "${word}".` })];
    if (!mines.length) return [line({ say: 'No mine known yet.' })];
    const mine = dir ? [...mines].sort((a, b) => DIRS[dir](b) - DIRS[dir](a))[0] : mines[0];
    const at = site(view, key, [mine.tx, mine.ty]) ?? [mine.tx - 4, mine.ty - 4];
    out.push(line({ id: id(), build: key, at, pos: 0 }));
    out.push(line({ say: `${nameOf(key)} going up by the mine at ${mine.tx},${mine.ty}.` }));
    return out;
  }
  if ((m = /^attack (?:their|the enemy'?s?|enemy) (natural|main|base)/.exec(t))) {
    const to = enemyAt(view, m[1] === 'base' ? 'main' : m[1]);
    out.push(line({ id: id(), attack: { select: {} }, to, pos: 0 }));
    out.push(line({ say: `Attacking ${to[0]},${to[1]} with everything.` }));
    return out;
  }
  return [line({ say: `Sorry, I did not understand "${text}".` })];
}
