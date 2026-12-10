// The Rust sim compiled to WASM, loaded in Node through src/engine/core.js (the surface the client uses).
// Skipped when src/engine/pkg/ has not been built (run `npm run build:wasm`); CI sets ENDFALL_REQUIRE_WASM=1
// so a missing build fails instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mulberry, plural } from '../src/engine/util.js';
import { GOLDEN, NATIVE_TIDE_HASHES, playGolden } from '../src/engine/golden.js';
import * as C from '../src/engine/constants.js';

const pkg = new URL('../src/engine/pkg/', import.meta.url);
const built = existsSync(new URL('endfall_sim_bg.wasm', pkg));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';

let sim, E;
if (built) {
  sim = await import(new URL('endfall_sim.js', pkg));
  sim.initSync({ module: readFileSync(new URL('endfall_sim_bg.wasm', pkg)) });
  E = await import('../src/engine/core.js');
}
const runSeconds = (s) => { for (let i = 0; i < s * 30; i++) E.step(); };

test('the WASM RNG matches the JS mulberry stream', { skip }, () => {
  for (const seed of [0, 1, 12345, 4242, 0xffffffff]) {
    const r = mulberry(seed);
    const js = Array.from({ length: 1000 }, () => r() * 4294967296);
    assert.deepEqual(Array.from(sim.rngSequence(seed, 1000)), js, 'seed ' + seed);
  }
});

test('hypot matches V8 Math.hypot bit for bit', { skip }, () => {
  const r = mulberry(7);
  for (let i = 0; i < 20000; i++) {
    const a = (r() - 0.5) * 4096 * (i % 3 ? 1 : 1e-3), b = (r() - 0.5) * 4096 * (i % 5 ? 1 : 1e3);
    assert.equal(sim.jsHypot(a, b), Math.hypot(a, b), `hypot(${a}, ${b})`);
  }
});

test('the client reads the sim\'s tables and adds a hotkey and a description to every kind', { skip }, () => {
  const d = JSON.parse(sim.dataJson());
  assert.deepEqual(Object.keys(C.UNITS), Object.keys(d.units), 'units in the sim\'s order (the snapshot sends kind indices)');
  assert.deepEqual(Object.keys(C.BUILDINGS), Object.keys(d.buildings), 'buildings in the sim\'s order');
  assert.deepEqual(C.UNITS.knight.cost, d.units.knight.cost, 'pkg/data.js is current (rebuild with npm run build:wasm)');
  for (const [k, u] of [...Object.entries(C.UNITS), ...Object.entries(C.BUILDINGS)]) {
    assert.ok(u.name && /^[A-Z]$/.test(u.hot) && u.desc, `${k} has a name, a hotkey and a description`);
  }
  for (const [k, b] of Object.entries(C.BUILDINGS)) { // hotkeys within one card do not collide (Rally R, Cancel X)
    const keys = [...b.trains.map(t => C.UNITS[t].hot), ...(b.trains.length ? ['R', 'X'] : [])];
    assert.equal(new Set(keys).size, keys.length, `${k}: training hotkeys`);
  }
  for (const f of Object.values(C.FACTIONS)) {
    const page = (ks) => ks.map(k => C.BUILDINGS[k].hot);
    for (const ks of [f.buildBasic, f.buildAdvanced]) assert.equal(new Set(page(ks)).size, ks.length, 'Build page hotkeys');
    assert.ok(C.UNITS[f.worker].worker && C.BUILDINGS[f.hq].hq, 'the faction names its worker and headquarters');
  }
  assert.deepEqual(C.DIFF.map(x => x.name), ['Easy', 'Medium', 'Hard', 'Hard']);
  assert.match(C.upgradeDesc('weapons', C.FACTIONS.humans), /Guard \+1.*Watchtower \+2/, 'the Weapons description is built from the tables');
});

test('no unit\'s text names another unit, of either people (desc, what, its abilities\' lines): strengths and weaknesses in general terms only', { skip }, () => {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = Object.entries(C.UNITS).map(([k, d]) => [k, d.name]);
  for (const [fk, f] of Object.entries(C.FACTIONS)) {
    for (const k of [...C.kindsOf(f)].filter(k => C.UNITS[k])) {
      const d = C.UNITS[k];
      const lines = [['desc', d.desc], ['what', d.what || ''], ...(d.abilities || []).flatMap(a => [[a, C.ABILITIES[a].desc || ''], [a + ' (off)', C.ABILITIES[a].off?.desc || '']])];
      for (const [where, text] of lines) for (const [o, n] of names) {
        if (o === k) continue;
        const re = new RegExp(`\\b(${esc(n)}|${esc(plural(n))})\\b`, 'i');
        assert.ok(!re.test(text), `${fk} ${k} (${d.name}): its ${where} names the ${n}: ${text}`);
      }
    }
  }
});

test('no description a side reads on its card names the other race\'s units or buildings', { skip }, () => {
  for (const [fk, f] of Object.entries(C.FACTIONS)) {
    const own = C.kindsOf(f), defs = (k) => C.UNITS[k] || C.BUILDINGS[k];
    const theirs = [...Object.entries(C.UNITS), ...Object.entries(C.BUILDINGS)].filter(([k]) => !own.has(k)).map(([, d]) => d.name);
    const techs = [...own].flatMap(k => C.BUILDINGS[k]?.researches || []);
    const texts = [...[...own].map(k => [k, defs(k).desc]), ...[...own].flatMap(k => C.UNITS[k]?.abilities || []).flatMap(a => [[a, C.ABILITIES[a].desc], [a + ' (off)', C.ABILITIES[a].off?.desc || '']]), // (a toggle's other face too)
      ...techs.map(t => [t, C.upgradeDesc(t, f)])];
    const names = techs.map(t => C.UPGRADES[t].name); // (a tech's own name may hold a word that is a building's: Overcharge Core)
    for (const [k, text] of texts) {
      const bare = names.reduce((s, n) => s.replaceAll(n, ''), text);
      for (const n of theirs) assert.ok(!new RegExp(`\\b${n}s?\\b`).test(bare), `${fk}: ${k}'s text names ${n}: ${text}`);
    }
  }
});

test('a fresh game has two cores, eight harvesters and resource nodes', { skip }, () => {
  E.resetGame(12345, 1);
  assert.equal(E.G.bldgs.length, 2);
  assert.equal(E.G.units.length, 8);
  assert.ok(E.map.nodes.length >= 6); // (a gold mine per field)
  assert.deepEqual(E.G.sup[E.PLAYER], [4, 12]); // (the Castle holds 12 population)
  assert.ok(E.G.units.every(u => u.task.t === 'gather' && u.task.node && u.task.node.kind === 'node'));
});

test('harvesters bring gold home and entity objects keep their identity', { skip }, () => {
  E.resetGame(777, 1);
  const first = E.G.units[0];
  runSeconds(60);
  assert.ok(E.G.res[E.PLAYER][0] > 50, 'income after a minute: ' + E.G.res[E.PLAYER][0]);
  assert.equal(E.G.units[0], first);
  assert.equal(first.dead, false);
});

test('the same seed and orders produce the same state hash', { skip }, () => {
  const play = () => {
    E.resetGame(4242, 2);
    for (let i = 0; i < 30 * 90; i++) {
      E.step();
      if (i === 30 * 20) { const core = E.G.bldgs.find(b => b.team === E.PLAYER); E.queueUnit(core, 'harvester'); }
      if (i === 30 * 40) { const u = E.G.units.find(x => x.team === E.PLAYER); const e = E.G.bldgs.find(b => b.team === E.ENEMY); E.attackMove(u, e.x, e.y); }
    }
    return E.stateHash();
  };
  assert.equal(play(), play());
});

test('placing a depot costs 100 gold and a harvester builds it', { skip }, () => {
  E.resetGame(99, 0);
  E.setResources(E.PLAYER, 500, 0);
  const core = E.G.bldgs.find(b => b.team === E.PLAYER);
  const h = E.G.units.find(u => u.team === E.PLAYER);
  let placed = null;
  for (let r = 3; r < 9 && !placed; r++) for (let a = 0; a < 12 && !placed; a++) {
    const tx = Math.round(core.tx + 2 + Math.cos(a / 12 * 6.28) * r - 1), ty = Math.round(core.ty + 2 + Math.sin(a / 12 * 6.28) * r - 1);
    if (E.canPlace('depot', tx, ty, E.PLAYER)) { assert.equal(E.placeBuilding(E.PLAYER, 'depot', tx, ty, h), null); placed = { tx, ty }; }
  }
  assert.ok(placed);
  assert.equal(E.G.res[E.PLAYER][0], 400);
  assert.equal(h.task.t, 'build');
  runSeconds(45);
  const depot = E.G.bldgs.find(b => b.type === 'depot' && b.team === E.PLAYER);
  assert.ok(depot && depot.done, 'depot finished');
  assert.equal(E.G.sup[E.PLAYER][1], 24);
});

test('orders report errors and a rally point shows up on the building', { skip }, () => {
  E.resetGame(5, 1);
  const core = E.G.bldgs.find(b => b.team === E.PLAYER);
  assert.match(E.placeBuilding(E.PLAYER, 'forge', core.tx, core.ty, null), /Blocked by a building/);
  E.setResources(E.PLAYER, 0, 0);
  assert.match(E.queueUnit(core, 'harvester'), /Not enough gold/);
  E.setRally(core, 100, 200, E.map.nodes[0]);
  assert.deepEqual(core.rally, { x: 100, y: 200, node: E.map.nodes[0] });
});

test('the AI ends the game against an idle player, and events reach the client', { skip }, () => {
  E.resetGame(31337, 2);
  assert.equal(E.summary(), null, 'no summary unless recorded');
  E.recordSummary(true);
  let booms = 0, shots = 0;
  for (let i = 0; i < 30 * 900 && !E.G.over; i++) {
    E.step();
    for (const e of E.G.events) { if (e.t === 'burst' && e.n >= 24) booms++; if (e.t === 'fire' && typeof e.x === 'number' && e.w) shots++; }
    E.G.events.length = 0;
  }
  assert.ok(E.G.bldgs.filter(b => b.team === E.ENEMY).length > 3, 'AI built structures');
  assert.ok(E.G.over, 'game ended within 15 minutes');
  assert.equal(E.G.winner, E.ENEMY);
  assert.ok(booms >= 1, 'buildings blew up');
  assert.ok(shots >= 10, 'shots reach the client with a position and a weapon, for the sound');
  assert.ok(E.G.units.every(u => !u.dead));
  // the game summary, read once it is over: the winner and how, each seat's record; reading it moves no hash
  const hash = E.stateHash(), sum = E.summary();
  assert.equal(E.stateHash(), hash, 'reading the summary changes nothing');
  assert.deepEqual(sum.result.winning_seats, [E.ENEMY]);
  assert.ok(['destroyed', 'helpless'].includes(sum.result.how), sum.result.how);
  assert.equal(sum.seats.length, 2);
  assert.ok(sum.seats[E.ENEMY].attacks.length >= 1, 'the AI\'s waves');
  assert.ok(Object.values(sum.seats[E.ENEMY].units_trained).some(n => n > 0));
  assert.deepEqual(E.summary(), sum, 'the same summary read twice');
});

test('out-of-range teams are rejected without poisoning the game', { skip }, () => {
  E.resetGame(3, 1);
  assert.equal(E.canAfford(2, [0, 0]), false);
  assert.equal(E.canPlace('depot', 10, 10, 9), false);
  assert.match(E.placeBuilding(5, 'depot', 10, 10, null), /team/);
  E.step(); E.resetGame(4, 1);
  assert.equal(E.G.units.length, 8);
});

test('a game on a larger map mirrors its size, and the next game its own', { skip }, () => {
  // The client's grids follow the current game.
  const sized = (seed, size) => {
    E.resetGame(seed, 1, 0, 0, 'humans', 'humans', size);
    assert.deepEqual([E.MW, E.MH, E.WW, E.WH], [size, size, size * E.TILE, size * E.TILE], `${size}: the map's size`);
    for (const grid of [E.map.rock, E.map.shade, E.map.occ, E.G.vis, E.G.explored]) assert.equal(grid.length, size * size);
    assert.deepEqual(E.map.rock, Uint8Array.from(E.liveGame().rock()), `${size}: the rock as the sim has it`);
    for (const b of E.G.bldgs) assert.ok(E.inMap(b.tx + 3, b.ty + 3) && E.G.vis[E.idx(b.tx + 1, b.ty + 1)] === +(b.team === E.G.me), `${size}: a base on the map, ours in sight`);
    return E.G.bldgs.some(b => b.tx > 64 || b.ty > 64);
  };
  sized(4242, 96);
  assert.ok(sized(4242, 128), 'a base past the 64x64 corner');
  E.step(); assert.equal(E.G.vis.length, 128 * 128);
  assert.ok(sized(77, 96));
  sized(4242, 96); sized(4242, 96); // (back, twice: nothing kept from the larger games)
  E.resetGame(4242, 1);
  assert.equal(E.MW, 96, 'the default size');
  for (const n of [64, 256, 97, 100]) assert.throws(() => E.resetGame(1, 1, 0, 0, 'humans', 'humans', n), /96 or 128/, `size ${n}`);
});

test('a Market, built in the base once the Barracks stands, earns gold by itself; one per Castle', { skip }, () => {
  E.resetGame(11, 1);
  E.setResources(E.PLAYER, 1000, 0);
  const core = E.G.bldgs.find(b => b.team === E.PLAYER && b.type === 'core');
  const hs = E.G.units.filter(u => u.team === E.PLAYER);
  const spot = (type) => {
    for (let r = 4; r < 12; r++) for (let a = 0; a < 16; a++) {
      const tx = Math.round(core.tx + 1 + Math.cos(a / 16 * 6.28) * r), ty = Math.round(core.ty + 1 + Math.sin(a / 16 * 6.28) * r);
      if (E.canPlace(type, tx, ty, E.PLAYER)) return { tx, ty };
    }
    return null;
  };
  const r = spot('barracks');
  assert.equal(E.placeBuilding(E.PLAYER, 'barracks', r.tx, r.ty, hs[1]), null);
  const m = spot('extractor');
  assert.notEqual(E.placeBuilding(E.PLAYER, 'extractor', m.tx, m.ty, hs[0]), null, 'refused before the Barracks stands');
  runSeconds(60);
  assert.equal(E.placeBuilding(E.PLAYER, 'extractor', m.tx, m.ty, hs[0]), null);
  const m2 = spot('extractor');
  assert.match(E.placeBuilding(E.PLAYER, 'extractor', m2.tx, m2.ty, hs[2]), /One Market per Castle/);
  runSeconds(40); // (25 s of construction)
  const ext = E.G.bldgs.find(b => b.type === 'extractor');
  assert.ok(ext.done, 'the Market built');
  for (const h of hs) E.stopUnit(h);
  E.setResources(E.PLAYER, 0, 0);
  runSeconds(20);
  // (4.8: four or five, by where the Market's fraction of a gold stood when the bank was emptied)
  assert.ok([4, 5].includes(E.G.res[E.PLAYER][0]), `four or five gold in 20 s (0.24 a second), nobody mining: ${E.G.res[E.PLAYER][0]}`);
});

test('the WASM sim agrees with the native one: every golden game, to 5 min (src/engine/golden.js)', { skip }, async () => {
  // Browsers on any machine must compute the same game; CI also runs these in Firefox and WebKit, phones at selftest.html.
  for (const g of GOLDEN) assert.deepEqual(await playGolden(sim, g), g.want, g.name);
});

test('the golden table the browsers check is golden.rs\'s', () => {
  const rs = readFileSync(new URL('../crates/endfall-sim/tests/golden.rs', import.meta.url), 'utf8');
  assert.ok(rs.includes(`[${NATIVE_TIDE_HASHES.join(', ')}]`), 'the native tide game');
  for (const g of GOLDEN) assert.ok(rs.includes(`[${g.want.join(', ')}]`), `${g.name}: ${g.want} is not in golden.rs`);
  for (const name of GOLDEN.map(g => g.name).filter(n => !n.startsWith('vael'))) assert.ok(rs.includes(`"${name}"`), `golden.rs has no game ${name}`);
});

test('the client mirror reads every snapshot field the sim declares (crates/endfall-sim/src/snapshot.rs)', () => {
  const src = readFileSync(new URL('../src/engine/core.js', import.meta.url), 'utf8');
  const by = { unit: 'fu', bldg: 'fb', proj: 'fp', node: 'fn', info: 'fi' };
  for (const [rec, v] of Object.entries(by)) {
    for (const f of C.SCHEMA[rec]) {
      if (/^q[1-9]$/.test(f)) continue; // queue slots: read as q0 + k
      assert.ok(src.includes(`${v}.${f}`), `core.js does not read ${rec}.${f}`);
    }
  }
  for (const f of C.SCHEMA.seat) assert.ok(src.includes(`at('${f}')`), `core.js does not read seat.${f}`); // (per seat, by name)
});

test('the upgrade levels follow the seat records, every seat\'s, in the schema\'s order', { skip }, () => {
  E.resetGame(3, 1);
  const n = C.SCHEMA.upgrades.length;
  assert.deepEqual(Object.keys(C.UPGRADES), C.SCHEMA.upgrades);
  for (const k of C.SCHEMA.upgrades) assert.ok(['weapons', 'armor', 'shields', 'unlock', 'speed', 'build', 'mine', 'trade', 'energy'].includes(C.UPGRADES[k].effect), k + ' has an effect the client knows');
  // A tech names what it unlocks or speeds up (a construction tech, its side's building), has one level and words of
  // its own; each ability's tech is found. Shields (shields, data since the re-theme: no building researches it) keeps
  // only its place.
  const researched = (k) => Object.values(C.BUILDINGS).some(b => (b.researches || []).includes(k));
  assert.ok(researched('entrenching') && !researched('shields'));
  for (const [k, u] of Object.entries(C.UPGRADES).filter(([k, u]) => u.levels === 1 && researched(k))) {
    if (u.effect === 'build') assert.ok(C.TECH_BUILD > 1 && /faster/.test(u.desc), `${k} says how much faster`);
    else assert.ok(u.effect === 'unlock' ? C.ABILITIES[u.of] : u.of.split(',').every(k => C.UNITS[k]), `${k} names a real ${u.effect === 'unlock' ? 'ability' : 'unit'}`);
    assert.ok(u.desc && u.hot, `${k} has words and a key`);
  }
  // The Guard's Brace waits for Shield Wall; the Cannon's Deploy is how it fires at all: no tech. (The re-theme removed
  // the others: the boosts, the hop, the cloaks.)
  assert.deepEqual(Object.keys(C.ABILITIES).map(a => [a, C.unlockOf(a)]), [['entrench', 'entrenching'], ['deploy', null]]);
  assert.deepEqual(E.G.upgrades, [0, 1].map(() => Object.fromEntries(C.SCHEMA.upgrades.map(k => [k, 0]))));
  assert.equal(C.effectLevel({ weapons: 2, armor: 1 }, 'weapons'), 2);
  assert.ok(n >= 2);
});

test('the grid reads as population: halved numbers, units only, Energy efficiency cuts what machines cost', () => {
  // (Stelian, Nov 14: every grid number halved, so the grid reads as the Kingdom's population; buildings draw none)
  assert.deepEqual([C.GRID_MAX, C.BUILDINGS.conflux.supply, C.BUILDINGS.substation.supply], [150, 12, 15]);
  assert.deepEqual(['lumen', 'scythe', 'shrike', 'prism', 'bruiser', 'umbra', 'monolith'].map(C.takes), [1, 1, 1, 1, 2, 5, 6]);
  for (const [k, d] of Object.entries(C.BUILDINGS)) assert.ok(!d.uses && !/draws? .*grid/i.test(d.desc), `${k} draws no grid`);
  // The sim's `World::unit_cost`: 10% less a level for a machine, rounded; a mercenary pays in full.
  const lv = (n) => ({ energyEfficiency: n });
  assert.deepEqual([0, 1, 2].map(n => C.unitCost(lv(n), 'shrike')[0]), [65, 59, 52]);
  assert.deepEqual([0, 1, 2].map(n => C.unitCost(lv(n), 'monolith')[0]), [550, 495, 440]);
  assert.deepEqual([0, 1, 2].map(n => C.unitCost(lv(n), 'prism')[0]), [100, 100, 100]);
  assert.equal(C.UPGRADES.energyEfficiency.desc, 'Machines cost 10% less energy per level.');
  assert.equal(C.BUILDINGS.siphon.desc, "Locals sign on here for the Expedition's pay. Hires Sellswords, and Bruisers once a Lab stands.");
  assert.equal(C.BUILDINGS.spire.desc.split(' Needs')[0], "Generates energy over time, with no workers. Each Data center's computers run up to 5.");
  // (How to play's Market rate, from the data, is the docs' now: test/docs.test.js)
});

test('the client names no seat: it plays G.me, whichever team that is', () => {
  for (const f of ['main.js', 'client/hud.js', 'client/card.js', 'client/ui.js', 'client/input.js', 'client/tools.js', 'client/gl/render.js', 'client/menu.js', 'client/audio.js', 'client/fx.js', 'client/icons.js', 'client/online.js', 'net/net.js']) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\b(PLAYER|ENEMY)\b|team [!=]== [01]\b|team = [01]\b|1 - G\.me/, `${f} names a fixed team`);
  }
});

test('the client reads its seat, and each seat\'s stats, from the game', { skip }, () => {
  E.resetGame(4, 0);
  assert.equal(E.G.me, 0);
  assert.equal(E.G.stats.length, 2);
  assert.ok(E.visibleEnt(E.G.bldgs.find(b => b.team === E.G.me)), 'its own buildings are always visible');
  const far = E.G.bldgs.find(b => b.team !== E.G.me);
  assert.equal(E.visibleEnt(far), false, 'the enemy\'s headquarters, across the map: not seen');
  E.revealAll(true); // (the trailer's staged shots: every seat drawn)
  try { assert.deepEqual([E.visibleEnt(far), E.allRevealed()], [true, true]); } finally { E.revealAll(false); }
  assert.equal(E.visibleEnt(far), false, 'off again (as in play): not seen');
  // Each seat its own team: the enemies are the other seat; the winner is a team.
  assert.deepEqual([E.G.teams, E.G.out, E.foes(), E.enemies(0, 1), E.enemies(1, 1)], [[0, 1], [false, false], [1], true, false]);
});

test('an online game refuses the staged-shot knobs: `revealAll` reveals nothing (a console map hack otherwise), and works again offline', { skip }, () => {
  E.resetGameForSeat(4242, 0, 0, ['humans', 'vael'], 0);
  assert.equal(E.inLockstep(), true);
  const far = E.G.bldgs.find(b => b.team !== E.G.me);
  assert.equal(E.revealAll(true), false, 'refused');
  assert.deepEqual([E.allRevealed(), E.visibleEnt(far)], [false, false], 'the enemy\'s headquarters, across the map: still not seen');
  E.resetGame(4, 0);
  assert.equal(E.inLockstep(), false);
  try { assert.equal(E.revealAll(true), true, 'single player: taken'); assert.equal(E.allRevealed(), true); } finally { E.revealAll(false); }
});

test('a room\'s RANDOM seat is drawn from its seed and seat: the same on every client, either race', { skip }, () => {
  const keys = Object.keys(C.FACTIONS), seen = [new Set(), new Set()];
  for (let seed = 1; seed <= 200; seed++) {
    const r = E.seatRaces(['random', 'random'], seed, keys);
    assert.deepEqual(E.seatRaces(['random', 'random'], seed, keys), r, 'the same draw every time');
    r.forEach((k, i) => { assert.ok(keys.includes(k), k); seen[i].add(k); });
  }
  assert.deepEqual(seen.map(s => s.size), [keys.length, keys.length], 'each seat draws every race over many rooms');
  assert.ok([...Array(50).keys()].some(seed => { const [x, y] = E.seatRaces(['random', 'random'], seed + 1, keys); return x !== y; }), 'the seats draw apart');
  assert.deepEqual(E.seatRaces(['vael', 'humans'], 7, keys), ['vael', 'humans'], 'a chosen race stays');
  // Both seats' games: the same factions, the drawn ones (never a silent Kingdom).
  const vael = [...Array(100).keys()].map(i => i + 1).find(seed => E.seatRaces(['humans', 'random'], seed, keys)[1] === 'vael');
  const factions = [0, 1].map(me => { E.resetGameForSeat(4242, 0, 0, E.seatRaces(['humans', 'random'], vael, keys), me); return E.G.factions.slice(); });
  assert.deepEqual(factions, [['humans', 'vael'], ['humans', 'vael']]);
  assert.throws(() => E.resetGameForSeat(4242, 0, 0, ['humans', 'random'], 0), /drawn first/, 'an undrawn RANDOM is not taken for the Kingdom');
  assert.throws(() => E.resetGame(4, 0, 0, 0, 'random'), /no race random/, 'a single player\'s RANDOM is drawn by the menu, not taken for the Kingdom');
});

test('a game for any number of seats takes a setup it can play and refuses the rest', { skip }, () => {
  const seats = (f, t, ai, me) => sim.Game.withSeats(9, 1, 0, 0, Uint32Array.from(f), Uint8Array.from(t), Uint8Array.from(ai), me);
  assert.throws(() => seats([0, 1, 0, 1, 0], [], [], 0), /5 seats/, 'more seats than the map has starts');
  assert.throws(() => seats([0, 1], [0, 0], [], 0), /Teams/, 'one team');
  assert.throws(() => seats([0, 1], [], [], 2), /seat/, 'no such seat');
  const a = seats([0, 1], [0, 1], [0, 1], 0), b = sim.Game.withSetup(9, 1, 0, 0, 0, 1);
  for (let i = 0; i < 300; i++) { a.step(); b.step(); }
  assert.equal(a.stateHash(), b.stateHash(), 'two seats: the same game as before');
  a.free(); b.free();
});

test('a game of four seats on a four-start map mirrors every seat\'s record', { skip }, () => {
  const races = ['humans', 'vael', 'humans', 'vael'];
  assert.throws(() => E.resetGameSeats(31, 1, 0, 0, [...races, 'humans'], [], [], 0, 96), /5 seats: a 96x96 map has 4 starts/);
  E.resetGameSeats(31, 1, 0, 0, races, [0, 0, 1, 1], [false, true, true, true], 0, 96);
  assert.deepEqual([E.MW, E.MH, E.G.me], [96, 96, 0]);
  assert.deepEqual([E.G.factions, E.G.teams, E.G.out], [races, [0, 0, 1, 1], [false, false, false, false]]);
  for (const k of ['res', 'sup', 'stats', 'upgrades']) assert.equal(E.G[k].length, 4, k + ' per seat');
  assert.deepEqual(E.foes(), [2, 3], 'the other team');
  for (let t = 0; t < 4; t++) {
    const hq = E.G.bldgs.filter(b => b.team === t && b.d.hq);
    assert.equal(hq.length, 1, `seat ${t}'s headquarters`);
    assert.equal(hq[0].type, C.FACTIONS[races[t]].hq);
    assert.equal(E.G.units.filter(u => u.team === t).length, 4, `seat ${t}'s workers`);
  }
  const cores = [0, 1, 2, 3].map(t => E.G.bldgs.find(b => b.team === t).tx).sort((a, b) => a - b);
  assert.ok(new Set(cores).size >= 2, 'four starts, not one');
  runSeconds(30);
  assert.ok(E.G.res[0][0] > 50 && E.G.stats.slice(1).every(s => s.built > 0), 'the person mines, the AIs train');
  E.resetGame(4, 0); // (back to a duel's map for the tests after)
  assert.deepEqual([E.MW, E.G.teams.length], [96, 2]);
});

/** The client's view of the world as plain data: every mirrored field of every entity (references by id). */
function view() {
  const { G, map } = E, id = (e) => e ? e.id : null;
  return JSON.stringify({
    tick: G.tick, time: G.time, over: G.over, winner: G.winner, out: G.out, res: G.res, sup: G.sup, stats: G.stats, upgrades: G.upgrades,
    vis: Array.from(G.vis), explored: Array.from(G.explored), occ: Array.from(map.occ),
    units: G.units.map(u => ({ id: u.id, type: u.type, team: u.team, x: u.x, y: u.y, hp: u.hp, maxhp: u.maxhp, sh: u.sh, maxsh: u.maxsh, r: u.r, face: u.face, flash: u.flash, carry: u.carry, cd: u.cd, abCd: u.abCd, mode: u.mode, swap: u.swap, task: { t: u.task.t, phase: u.task.phase, node: id(u.task.node), b: id(u.task.b), target: id(u.task.target) }, dead: u.dead })),
    bldgs: G.bldgs.map(b => ({ id: b.id, type: b.type, team: b.team, hp: b.hp, sh: b.sh, progress: b.progress, done: b.done, prog: b.prog, flash: b.flash, aim: b.aim, rally: b.rally && { x: b.rally.x, y: b.rally.y, node: id(b.rally.node) }, queue: b.queue, research: b.research, dead: b.dead })),
    nodes: map.nodes.map(n => ({ id: n.id, amount: n.amount, miners: n.miners })),
    projs: G.projs,
  });
}

test('advance() then one read of G is the same as step() after step(): the same world, every tick\'s events, the dead let go', { skip }, () => {
  const setup = () => E.resetGameSeats(77, 2, 0, 0, ['humans', 'vael', 'vael', 'humans'], [], [true, true, true, true], 0, 96);
  // (8 minutes: since step 3b Hard's Kingdom seats play their drawn openings, and none of their fights came by 6:00)
  const runs = [], TICKS = 30 * 480, chunk = (k) => 1 + (k * 5) % 7; // (1 to 7 ticks between reads)
  // Eagerly mirrored: a step, its events; the world and the events since the last read at each read of the other run.
  setup();
  let events = [];
  for (let t = 0, k = 0, next = chunk(0); t < TICKS; t++) {
    E.step(); events.push(...E.G.events); E.G.events.length = 0;
    if (t + 1 === next || t + 1 === TICKS) { runs.push({ hash: E.stateHash(), view: view(), events: JSON.stringify(events) }); events = []; next += chunk(++k); }
  }
  // Lazily: several ticks, then one read.
  setup();
  const held = new Map(); let i = 0, fights = 0;
  for (let t = 0, k = 0; t < TICKS; k++) {
    const n = Math.min(chunk(k), TICKS - t);
    for (let j = 0; j < n; j++) assert.ok(E.advance());
    t += n;
    const r = runs[i++], v = view();
    assert.equal(E.stateHash(), r.hash, `tick ${t}: the same game`);
    assert.equal(JSON.stringify(E.G.events), r.events, `tick ${t}: every tick's events, in order`);
    fights += E.G.events.filter(e => e.t === 'burst' || e.t === 'hit').length; E.G.events.length = 0;
    assert.ok(v === r.view, `tick ${t}: the same mirror`);
    for (const u of E.G.units) held.set(u.id, u);
    for (const [id, u] of held) if (!E.G.units.includes(u)) { assert.ok(u.dead, `unit ${id} gone: marked dead`); held.delete(id); }
  }
  assert.equal(i, runs.length);
  assert.ok(fights > 0, 'fights in the game (events of every kind compared)');
  E.resetGame(4, 0); // (back to a duel's map for the tests after)
});

test('a projectile names its shooter\'s kind (the client draws each kind\'s shot by it: the Archer\'s arrow, the Android\'s tracer)', { skip }, async () => {
  const { SHOT_LOOK } = await import('../src/client/look.js');
  E.resetGameSeats(32, 1, 0, 0, ['humans', 'vael'], [], [false, false], 0, 96);
  const x = 32 * C.TILE + 16, y = 32 * C.TILE + 16;
  const shooters = ['lancer', 'umbra', 'bastion'].map((k, i) => [k, E.debugSpawn(i === 1 ? 1 : 0, k, x + i * 120, y)]);
  for (const [k, id] of shooters) E.debugSpawn(k === 'umbra' ? 0 : 1, 'trooper', E.G.units.find(u => u.id === id).x + 60, y);
  const seen = new Set();
  for (let i = 0; i < 90 && seen.size < 3; i++) { E.step(); for (const p of E.G.projs) seen.add(p.by); }
  for (const [k] of shooters) assert.ok(seen.has(k), `a ${k}'s shot names it`);
  assert.equal(SHOT_LOOK.lancer, 'arrow'); assert.equal(SHOT_LOOK.umbra, 'tracer'); assert.equal(SHOT_LOOK.trooper, undefined);
  E.resetGame(4, 0);
});

test('allies share vision: G.vis is what this side\'s team sees, its fog-free area and the units in it', { skip }, () => {
  // Seat 1's Trooper in the middle of a 96x96 map, an enemy (seat 2) beside it; nobody else near. Seen from seat 0.
  const look = (teams) => {
    E.resetGameSeats(31, 1, 0, 0, ['humans', 'vael', 'humans', 'vael'], teams, [false, false, false, false], 0, 96);
    // (by the middle, on a tile nobody has explored yet)
    let tx = 48, ty = 48;
    for (let r = 0; r < 10 && E.G.explored[E.idx(tx, ty)]; r++) [tx, ty] = [48 + r, 48];
    const x = tx * C.TILE + 16, y = ty * C.TILE + 16, at = E.idx(tx, ty);
    assert.equal(E.G.vis[at], 0, 'the middle out of sight to begin with');
    const ally = E.debugSpawn(1, 'trooper', x, y), enemy = E.debugSpawn(2, 'trooper', x + 40, y);
    E.step();
    const [a, e] = [ally, enemy].map(id => E.G.units.find(u => u.id === id));
    return { vis: E.G.vis[at], explored: E.G.explored[at], ally: E.visibleEnt(a), enemy: E.visibleEnt(e) };
  };
  assert.deepEqual(look([0, 0, 1, 1]), { vis: 1, explored: 1, ally: true, enemy: true }, 'two against two: the ally\'s sight is ours');
  assert.deepEqual(look([]), { vis: 0, explored: 0, ally: false, enemy: false }, 'free for all: our own sight only');
  E.resetGame(4, 0);
});

test('the menus\' maps: a preview of any size with every start, and an online room\'s game with its AI seats', { skip }, async () => {
  const { MAPS, onlineMap } = await import('../src/client/maps.js');
  for (const m of MAPS.filter(x => !x.random)) {
    const p = E.mapPreview(m.seed, m.kind, m.size);
    assert.equal(p.length, m.size * m.size, `${m.name}: a byte per tile`);
    // (a start is a 4x4 square of 4s; count the squares' top-left corners)
    const starts = [...p.keys()].filter(i => p[i] === 4 && p[i - 1] !== 4 && p[i - m.size] !== 4).length;
    assert.equal(starts, { 96: 4, 128: 8 }[m.size], `${m.name}: every start`);
  }
  assert.deepEqual(E.mapPreview(4242, 0), E.mapPreview(4242, 0, 96), 'a duel\'s 96x96 by default');
  // An online room of four: two people, two AIs against them; seat 1's game.
  const setup = { seed: 77, map: 5, side: 3, races: ['humans', 'vael', 'random', 'vael'], names: ['Ann', 'Bo', '', ''], teams: [0, 0, 1, 1], ai: [0, 0, 1, 1], diff: 2 };
  const m = onlineMap(setup);
  assert.deepEqual([m.name, m.size], ['Gold Crown', 96]);
  E.resetGameForSeat(m.seed, m.kind, setup.side, E.seatRaces(setup.races, setup.seed, Object.keys(C.FACTIONS)), 1, { teams: setup.teams, ai: setup.ai, diff: setup.diff, size: m.size });
  assert.deepEqual([E.MW, E.G.me, E.G.teams, E.G.diff], [96, 1, [0, 0, 1, 1], 2]);
  assert.deepEqual(E.foes(), [2, 3]);
  // A map that does not seat the room (the host's pick before the count changed): the first that does.
  assert.equal(onlineMap({ ...setup, map: 0 }).size, 96);
  assert.equal(onlineMap({ ...setup, map: 5, races: ['humans', 'humans'] }).size, 96, 'two on a four-start map: its own size');
  // Two seats on an eight-start map: the map played is the one previewed (all its starts), the two far apart.
  const iron = MAPS.find(x => x.name === 'Iron Compass').id, im = onlineMap({ ...setup, map: iron, races: ['humans', 'vael'], teams: [], ai: [0, 1] });
  E.resetGameForSeat(im.seed, im.kind, 5, ['humans', 'vael'], 0, { ai: [0, 1], size: im.size });
  const preview = E.mapPreview(im.seed, im.kind, im.size), rock = [...preview].map(v => (v === 1 ? 1 : 0));
  assert.equal(E.MW, 128);
  assert.deepEqual([...E.map.rock].map(v => (v ? 1 : 0)), rock, 'the rock as previewed');
  const cores = E.G.bldgs.filter(b => b.d.hq), gap = Math.hypot(cores[0].x - cores[1].x, cores[0].y - cores[1].y);
  assert.equal(cores.length, 2); assert.ok(gap > 64 * 32, `the two cores far apart (${Math.round(gap / 32)} tiles)`);
  E.resetGame(4, 0); // (back to a duel's map for the tests after)
});

test('the client names no unit or building kind outside its data tables and look table', () => {
  // Kind-specific behavior lives in the sim's flags (worker, hq, onVent, researches...) and src/client/look.js.
  for (const f of ['client/hud.js', 'client/card.js', 'client/ui.js', 'client/input.js', 'client/tools.js', 'client/gl/render.js', 'client/audio.js', 'client/online.js', 'net/net.js']) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    for (const k of [...Object.keys(C.UNITS), ...Object.keys(C.BUILDINGS)]) assert.ok(!src.includes(`=== '${k}'`) && !src.includes(`!== '${k}'`), `${f} tests for '${k}'`);
  }
});

test('every unit and building name has a proper plural (Buggies, Barracks; never a doubled s or a -ys)', () => {
  assert.equal(plural('Buggy'), 'Buggies');
  assert.equal(plural('Factory'), 'Factories');
  assert.equal(plural('Barracks'), 'Barracks');
  assert.equal(plural('Guard'), 'Guards');
  assert.equal(plural('Data center'), 'Data centers');
  for (const d of [...Object.values(C.UNITS), ...Object.values(C.BUILDINGS)]) {
    assert.doesNotMatch(plural(d.name), /(ss|[^aeiou]ys)$/, d.name);
  }
});

test('standing orders round-trip through the client binding for the local people', { skip }, () => {
  for (const race of ['humans', 'vael']) {
    E.resetGame(17, 1, 0, 0, race);
    const { version, economy, production } = E.dutyPreset('Steady');
    assert.equal(version, 1);
    assert.equal(economy.workers, 14);
    assert.equal(E.dutyPreset('Greedy').economy.expand, true);
    assert.equal(E.setDuty('economy', { ...economy, reserve: 9999 }, 45), null);
    assert.equal(E.setDuty('production', production), null);
    const order = E.dutyStatus('production');
    assert.deepEqual(order.params, production);
    assert.equal(order.owner, E.G.me);
    assert.equal(order.setBy, 'player');
    assert.equal(order.kind, 'production');
    assert.equal(E.pauseDuty('production'), null);
    assert.equal(E.dutyStatus('production').paused, true);
    assert.equal(E.pauseDuty('production', false), null);
    assert.ok(E.setDuty('production', { units: { nonsense: 2 } }));
    assert.equal(E.dutyStatus('economy').params.reserve, 2000);
    for (let i = 0; i < 15; i++) E.step();
    assert.deepEqual(E.dutyStatus('economy').status, { state: 'waiting', reason: 'needsGold' });
    for (let i = 0; i < 30; i++) E.step();
    assert.equal(E.dutyStatus('economy'), null);
    assert.equal(E.clearDuty('production'), null);
    assert.equal(E.dutyStatus('production'), null);
  }
});

test('the mirror resolves a machine repair target, its sparks and a resting unit’s status', { skip }, () => {
  E.resetGame(4242, 1);
  E.disableAi();
  const spawn = (kind, x) => {
    const id = E.debugSpawn(0, kind, x, 1200);
    return E.G.units.find(u => u.id === id);
  };
  const worker = spawn('harvester', 900), balloon = spawn('observer', 929), guard = spawn('trooper', 990);
  E.setResources(0, 100, 0);
  E.debugSetHp(balloon, 5); E.debugSetHp(guard, 5);
  assert.ok(E.canRepair(worker, balloon));
  E.repair(worker, balloon);
  assert.equal(worker.task.b, balloon);
  runSeconds(2);
  assert.ok(balloon.hp > 5 && E.G.res[0][0] < 100);
  assert.ok(E.G.events.some(e => e.t === 'hit' && e.kind < 0 && e.air === 'observer'));
  assert.equal(guard.recovering, false);
  runSeconds(7);
  assert.ok(guard.recovering && guard.hp > 5);
});
