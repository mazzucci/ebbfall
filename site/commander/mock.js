// A scripted mock of the commander's model, shared by the offline lab (claude/commander-lab/mock.mjs) and the relay
// (site/commander/session.js, while no model key is set): for each turn it answers with patch lines in the adapter's
// JSON. A fixed opener (workers, supply, production buildings, a steady army), supply ahead of the cap, and attacks once
// the army is big enough. `mockOrder` matches a few typed orders ("barracks by the east mine", "train 5 knights",
// "attack their natural", "stop", "your turn"). Stateless and pure (no engine, no data tables, no I/O): everything it
// knows comes from the turn's view ({turn, tick, header, status, people, size}; `status` is the plan's status, which the
// header also carries as `plan`).

const norm = (s) => String(s).toLowerCase().replace(/[^a-z]/g, '');

/** A building's player-facing name from a typed word, by the names the header knows (its sites, the seat's buildings
 *  and the book's): "barracks" -> "Barracks", "data centers" -> "Data center". The lab passes the data tables' lookup. */
export function headerBuilding(word, view) {
  const h = view.header ?? {}, book = BOOK[view.people] ?? {};
  const names = [...Object.keys(h.sites ?? {}), ...(h.buildings ?? []).map(b => b.name), book.hq, book.supply, book.prod].filter(Boolean);
  const w = norm(word);
  return names.find(n => norm(n) === w) ?? names.find(n => norm(n) + 's' === w) ?? null;
}

/** What the mock builds and trains, per people, by the player-facing names the stream and header use. */
const BOOK = {
  kingdom: { hq: 'Castle', worker: 'Villager', supply: 'Cottage', prod: 'Barracks', mix: { Guard: 2, Archer: 1 }, workers: 16 },
  expedition: { hq: 'Data center', worker: 'Bot', supply: 'Substation', prod: 'Recruiting post', mix: { Sellsword: 1 }, workers: 14 },
};
/** Waves of this many idle units, two production buildings, the expansion from 10:00 with an army of 15, a raze only
 *  with 10 idle units to send (a raze with none fails at once). */
const WAVE = 20, PRODS = 2, EXPAND_AT = 10 * 60 * 30, EXPAND_ARMY = 15, RAZE_IDLE = 10;

const line = (o) => JSON.stringify(o);
const open = (status, pred) => (status.items ?? []).some(it => (it.state === 'waiting' || it.state === 'active') && pred(it));

const mainBase = (h) => h.landmarks.find(l => l.name === 'your main base') ?? h.starts.find(s => s.who === 'you');
const d2 = (a, b) => (a.tx - b.tx) ** 2 + (a.ty - b.ty) ** 2;

/** Where to raze: the enemy building it remembers nearest to us, else the enemy's start. */
function enemyAt(view) {
  const h = view.header, foe = h.starts.find(s => s.who === 'enemy');
  const me = mainBase(h);
  const b = [...h.enemy.buildings].sort((x, y) => d2(x, me) - d2(y, me))[0];
  if (b) return [b.tx, b.ty];
  return foe ? [foe.tx, foe.ty] : [view.size - 1 - me.tx, view.size - 1 - me.ty];
}

/** A site for building `key` (its name) from the header's candidates, the nearest to `near` if given; `skip` sites are taken already. */
function site(view, key, near, skip = 0) {
  const list = view.header.sites[key] ?? [];
  if (!near) return list[skip] ? [list[skip].tx, list[skip].ty] : null;
  const d = (s) => (s.tx - near[0]) ** 2 + (s.ty - near[1]) ** 2;
  const s = [...list].sort((a, b) => d(a) - d(b))[skip];
  return s ? [s.tx, s.ty] : null;
}

/** One turn's patch lines: the opener sets standing production and repeating waves; later turns add workers, an
 *  expansion and a raze of what is known of the enemy. */
export function mockTurn(view) {
  const book = BOOK[view.people], st = view.status ?? {}, h = view.header, out = [];
  let k = 0;
  const id = () => view.turn * 100 + k++;
  if (view.turn === 1) {
    out.push(line({ say: `Opening: workers, supply, two ${book.prod} buildings, then a steady army in waves of ${WAVE}.` }));
    out.push(line({ id: id(), train: book.worker, n: 6 }));
    const depot = site(view, book.supply);
    if (depot) out.push(line({ id: id(), build: book.supply, at: depot }));
    for (let i = 0; i < PRODS; i++) {
      const at = site(view, book.prod, null, i);
      if (at) out.push(line({ id: id(), build: book.prod, at }));
    }
    out.push(line({ id: id(), produce: { from: book.prod, mix: book.mix, supply: true } }));
    // (no strength check: the mock looks at their main once, and a check refuses an estimate over a minute old)
    out.push(line({ id: id(), wave: { n: WAVE, to: 'their main', repeat: true } }));
    out.push(line({ id: id(), defend: 'your main', r: 14 }));
    return out;
  }
  if (st.paused) return out; // the player said stop: wait for "your turn"
  // a look at their main and natural once, early (by default the fastest idle unit, else a worker)
  if (view.turn === 2) out.push(line({ id: id(), scout: { places: ['their natural', 'their main'] } }));
  // a wave held by an old estimate ("scout first", only with `vs`): a fresh look at their main
  if (open(st, it => it.kind === 'wave' && it.what.includes('scout first')) && !open(st, it => it.kind === 'scout')) {
    out.push(line({ id: id(), scout: { places: ['their main'] } }));
  }
  // workers up to the book's count (more once a second base stands)
  const bases = h.buildings.filter(b => b.name === book.hq).length;
  const want = book.workers + (bases > 1 ? 8 : 0);
  if (h.workers < want && !open(st, it => it.kind === 'train' && it.what.includes(book.worker))) {
    out.push(line({ id: id(), train: book.worker, n: Math.min(4, want - h.workers) }));
  }
  // an expansion by our natural, once the army flows
  if (view.tick >= EXPAND_AT && h.army >= EXPAND_ARMY && bases < 2 && !open(st, it => it.kind === 'build' && it.what.includes(book.hq))) {
    out.push(line({ say: 'Expanding to our natural.' }));
    out.push(line({ id: id(), build: book.hq, mine: 'your natural' }));
  }
  // burn what we know of them once we have seen it
  // (a raze takes its group once and waits for enough units after losing it: one standing raze is enough)
  const idle = Object.values(h.groups).reduce((n, g) => n + g.idle, 0);
  if (h.enemy.buildings.length && idle >= RAZE_IDLE && !open(st, it => it.kind === 'raze')) {
    const at = enemyAt(view);
    out.push(line({ say: `Razing their buildings round ${at[0]},${at[1]}.` }));
    out.push(line({ id: id(), raze: { at, r: 20 } }));
  }
  return out;
}

const DIRS = { east: (m) => m.tx, west: (m) => -m.tx, south: (m) => m.ty, north: (m) => -m.ty };

/** A typed order as patch lines, or a `say` that it was not understood. */
export function mockOrder(text, view, { bldgName = headerBuilding } = {}) {
  const t = text.toLowerCase().trim(), out = [];
  let k = 50;
  const id = () => view.turn * 100 + k++;
  let m;
  if (/^(stop|halt|hold on|wait)\b/.test(t)) return [line({ op: 'pause' }), line({ say: 'Stopping. Say "your turn" to carry on.' })];
  if (/^(your turn|carry on|continue|go ahead|resume)\b/.test(t)) {
    return [line({ op: 'drive', commander: 1 }), line({ op: 'resume' }), line({ say: 'Carrying on.' })];
  }
  if ((m = /^train (\d+) (.+)$/.exec(t))) {
    const word = m[2].trim();
    out.push(line({ id: id(), train: word, n: Number(m[1]), pos: 0 }));
    out.push(line({ say: `Training ${m[1]} ${word}.` }));
    return out;
  }
  if ((m = /^(?:build )?(?:an? )?(.+?) (?:by|near|at) the (?:(east|west|north|south)(?:ern)? )?mine$/.exec(t))) {
    const word = m[1], dir = m[2];
    const key = bldgName(word, view);
    // every mine is on the header's list: "the east mine" is one near our main base
    const me = mainBase(view.header);
    const near = view.header.mines.filter(m => d2(m, me) <= 40 * 40);
    const mines = near.length ? near : view.header.mines;
    if (!key) return [line({ say: `I do not know the building "${word}".` })];
    if (!mines.length) return [line({ say: 'No mine known yet.' })];
    const mine = dir ? [...mines].sort((a, b) => DIRS[dir](b) - DIRS[dir](a))[0] : mines[0];
    const at = site(view, key, [mine.tx, mine.ty]) ?? [mine.tx - 4, mine.ty - 4];
    out.push(line({ id: id(), build: key, at, pos: 0 }));
    out.push(line({ say: `${key} going up by the mine at ${mine.tx},${mine.ty}.` }));
    return out;
  }
  if ((m = /^keep (?:making|training) (.+?)s?$/.exec(t))) {
    const word = m[1].trim();
    out.push(line({ id: id(), produce: { mix: { [word]: 1 } }, pos: 0 }));
    out.push(line({ say: `Keeping ${word}s coming.` }));
    return out;
  }
  if ((m = /^(?:burn|raze) (?:their|the enemy'?s?) (natural|main|base)/.exec(t))) {
    const role = m[1] === 'natural' ? 'their natural' : 'their main';
    out.push(line({ id: id(), raze: { at: role, r: 16 }, pos: 0 }));
    out.push(line({ say: `Burning ${role}.` }));
    return out;
  }
  if ((m = /^attack (?:their|the enemy'?s?|enemy) (natural|main|base)/.exec(t))) {
    const to = m[1] === 'natural' ? 'their natural' : 'their main';
    out.push(line({ id: id(), attack: { select: {} }, to, pos: 0 }));
    out.push(line({ say: `Attacking ${to} with everything.` }));
    return out;
  }
  return [line({ say: `Sorry, I did not understand "${text}".` })];
}
