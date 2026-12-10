// The golden games (crates/endfall-sim/tests/golden.rs): whole games the AI plays, pinned to state hashes at 10 s,
// 1.5 min and 5 min. Lockstep needs every engine on every device to compute exactly these, so they run natively
// (cargo test), in Node (test/engine.test.js), in Chromium, Firefox and WebKit in CI, and on a real phone at
// selftest.html. A rule change updates golden.rs and this table together (test/engine.test.js checks they agree).

export const CHECKS = [300, 2700, 9000];
// The tide switch is native-only. golden.rs runs this companion to vael-ai-vs-human-ai
// with the tide enabled, re-pinned on Dust Quarter on Nov 29.
export const NATIVE_TIDE_HASHES = [3875738746, 4241193768, 2363668299]; // (re-pinned Dec 3: the Expedition's first eight minutes; Dec 9 at 10:00, the medium pass)

/** Each: golden.rs's label, the setup (map: index into MapKind::ALL; factions: index into FACTIONS; ai: the seats
 *  the scripted opponent plays; teams and size, when not a duel's) and the hashes at CHECKS. */
// Dec 6, 2026: re-pinned with golden.rs for the new supply rules, including the Cottage trim to 12. Dec 8: the Hard and
// Brutal games at 5:00 with golden.rs, how the AI spends early (producers added when kept busy, not by the clock).
export const GOLDEN = [
  { name: 'dust-easy', seed: 1291, diff: 0, map: 0, side: 0, factions: [0, 0], ai: [0, 1], want: [3881580690, 1038505278, 2889328159] },
  { name: 'dust-medium-rotated', seed: 1291, diff: 1, map: 0, side: 1, factions: [0, 0], ai: [0, 1], want: [2095078656, 332138947, 2463531407] }, // (Dec 9 at 10:00, the medium pass)
  { name: 'dust-hard', seed: 1291, diff: 2, map: 0, side: 0, factions: [0, 0], ai: [0, 1], want: [3881580690, 2399302245, 4138713562] }, // (re-pinned Dec 2: Hard's buildings clear of its own crowds; step 3b, Hard's Kingdom openings; the honest income bonus; Dec 9, phase 4: Hard plays fair)
  { name: 'dust-medium', seed: 1291, diff: 1, map: 0, side: 0, factions: [0, 0], ai: [0, 1], want: [3881580690, 2925607799, 3313082142] }, // (Dec 9 at 10:00, the medium pass)
  { name: 'dust-hard-scripted', seed: 1291, diff: 2, map: 0, side: 1, factions: [0, 0], ai: [0, 1], scripted: true, want: [7866312, 1261157319, 4121288316] }, // (re-pinned in step 3b: Hard's Kingdom openings; Dec 2, the honest income bonus; Dec 9, phase 4: Hard plays fair)
  { name: 'dust-easy-scripted', seed: 1291, diff: 0, map: 0, side: 0, factions: [0, 0], ai: [0, 1], scripted: true, want: [1956502378, 1853677021, 4052905055] },
  { name: 'dust-brutal-scripted', seed: 1291, diff: 3, map: 0, side: 0, factions: [0, 0], ai: [0, 1], scripted: true, want: [1956502378, 1575364179, 3450035471] }, // (re-pinned Dec 2: the honest income bonus)
  { name: 'vael-player', seed: 1291, diff: 1, map: 0, side: 0, factions: [1, 0], ai: [0, 1], want: [1643579267, 3076965778, 1843061964] }, // (Dec 9 at 10:00, the medium pass)
  { name: 'vael-ai-vs-human-ai', seed: 1291, diff: 1, map: 0, side: 0, factions: [1, 0], ai: [1, 1], want: [3382366955, 1978086004, 810997499] }, // (re-pinned Dec 3: the Expedition's first eight minutes, Medium's motor pool; Dec 9 at 10:00, the medium pass)
  { name: 'teams-2v2-ai', seed: 31, diff: 1, map: 0, side: 0, factions: [0, 1, 0, 1], teams: [0, 0, 1, 1], ai: [1, 1, 1, 1], size: 96, want: [2249821957, 760254457, 4166317610] }, // (re-pinned Dec 3: play beside allies, ai/team.rs; the Expedition's first eight minutes; Dec 9 at 10:00, the medium pass)
  { name: 'field-repairs', seed: 4242, diff: 1, map: 0, side: 0, factions: [0, 0], ai: [0, 0], size: 96, repair: true, want: [3038989642, 3145840171, 3067613386] },
  { name: 'builder-steps-off', seed: 1291, diff: 0, map: 0, side: 0, factions: [0, 0], ai: [0, 0], build: ['depot', 84, 13, 110], want: [51135086, 3350837637, 1279218474] },
];

/** Play golden game `g` on `sim` (the WASM module's exports) and return its hashes at CHECKS. `slice(ticks)` is
 *  awaited every 300 ticks (a page uses it to show progress and stay responsive); without it the game runs at once. */
export async function playGolden(sim, g, slice) {
  const game = sim.Game.withSeats(g.seed, g.diff, g.map, g.side, Uint32Array.from(g.factions), Uint8Array.from(g.teams || []), Uint8Array.from(g.ai), 0, g.size);
  const got = [];
  try {
    if (g.repair) {
      const worker = game.debugSpawn(0, 'harvester', 900, 1200);
      const machine = game.debugSpawn(0, 'observer', 929, 1200);
      const guard = game.debugSpawn(0, 'trooper', 990, 1200);
      game.setResources(0, 100, 0);
      game.debugSetHp(machine, 5); game.debugSetHp(guard, 5);
      game.repair(worker, machine);
    }
    if (g.build) {
      game.setResources(0, 100, 0);
      const error = game.placeBuilding(0, ...g.build);
      if (error) throw new Error(error);
    }
    for (let t = 1; t <= CHECKS.at(-1); t++) {
      if (g.scripted) {
        // Orders issued by golden.rs's scripted player on these two fixed starts through tick 9000.
        if (t === 30) game.queueUnit(109, 'harvester');
        if (t === 900) game.placeBuilding(0, 'depot', 89, g.side ? 86 : 10, 110);
        if (t === 1500) game.placeBuilding(0, 'barracks', 89, g.side ? 86 : 10, 111);
      }
      game.step();
      if (CHECKS.includes(t)) got.push(game.stateHash() >>> 0);
      if (slice && t % 300 === 0) await slice(t);
    }
  } finally { game.free(); }
  return got;
}
