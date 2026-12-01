// The golden games (crates/endfall-sim/tests/golden.rs): whole games the AI plays, pinned to state hashes at 10 s,
// 1.5 min and 5 min. Lockstep needs every engine on every device to compute exactly these, so they run natively
// (cargo test), in Node (test/engine.test.js), in Chromium, Firefox and WebKit in CI, and on a real phone at
// selftest.html. A rule change updates golden.rs and this table together (test/engine.test.js checks they agree).

export const CHECKS = [300, 2700, 9000];
// The tide switch is native-only. golden.rs runs this companion to vael-ai-vs-human-ai
// with the tide enabled, re-pinned on Dust Quarter on Nov 29.
export const NATIVE_TIDE_HASHES = [338165424, 3967179477, 2268016554];

/** Each: golden.rs's label, the setup (map: index into MapKind::ALL; factions: index into FACTIONS; ai: the seats
 *  the scripted opponent plays; teams and size, when not a duel's) and the hashes at CHECKS. */
// Nov 29: all retired-map fixtures now play Dust Quarter (1291, Standard, 96 tiles).
export const GOLDEN = [
  { name: 'dust-easy', seed: 1291, diff: 0, map: 0, side: 0, factions: [0, 0], ai: [0, 1], want: [228875092, 3618237097, 1970303037] },
  { name: 'dust-medium-rotated', seed: 1291, diff: 1, map: 0, side: 1, factions: [0, 0], ai: [0, 1], want: [3527949186, 1515560126, 3935180031] },
  { name: 'dust-hard', seed: 1291, diff: 2, map: 0, side: 0, factions: [0, 0], ai: [0, 1], want: [3460586233, 3481631699, 343413446] },
  { name: 'dust-medium', seed: 1291, diff: 1, map: 0, side: 0, factions: [0, 0], ai: [0, 1], want: [228875092, 2427349387, 3355816174] },
  { name: 'dust-hard-scripted', seed: 1291, diff: 2, map: 0, side: 1, factions: [0, 0], ai: [0, 1], scripted: true, want: [3889296445, 3148347837, 2532714995] },
  { name: 'dust-easy-scripted', seed: 1291, diff: 0, map: 0, side: 0, factions: [0, 0], ai: [0, 1], scripted: true, want: [2893236796, 2060451759, 2289766997] },
  { name: 'dust-brutal-scripted', seed: 1291, diff: 3, map: 0, side: 0, factions: [0, 0], ai: [0, 1], scripted: true, want: [4119708168, 3502360379, 3609810003] },
  { name: 'vael-player', seed: 1291, diff: 1, map: 0, side: 0, factions: [1, 0], ai: [0, 1], want: [209819783, 2915181352, 4067743114] },
  { name: 'vael-ai-vs-human-ai', seed: 1291, diff: 1, map: 0, side: 0, factions: [1, 0], ai: [1, 1], want: [1551445057, 2648773962, 553950717] },
  { name: 'teams-2v2-ai', seed: 31, diff: 1, map: 0, side: 0, factions: [0, 1, 0, 1], teams: [0, 0, 1, 1], ai: [1, 1, 1, 1], size: 96, want: [1387331421, 3903805656, 451609593] }, // (re-pinned Nov 18)
  { name: 'builder-steps-off', seed: 1291, diff: 0, map: 0, side: 0, factions: [0, 0], ai: [0, 0], build: ['depot', 84, 13, 110], want: [2494479886, 1865040041, 430314886] },
];

/** Play golden game `g` on `sim` (the WASM module's exports) and return its hashes at CHECKS. `slice(ticks)` is
 *  awaited every 300 ticks (a page uses it to show progress and stay responsive); without it the game runs at once. */
export async function playGolden(sim, g, slice) {
  const game = sim.Game.withSeats(g.seed, g.diff, g.map, g.side, Uint32Array.from(g.factions), Uint8Array.from(g.teams || []), Uint8Array.from(g.ai), 0, g.size);
  const got = [];
  try {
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
