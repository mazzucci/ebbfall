# Ebbfall: notes for coding agents

A browser real-time strategy game in the classic base-building mold (one resource: gold, which the Expedition calls
energy; a population cap, the Expedition's grid; two peoples). The simulation is deterministic Rust compiled to WASM
(`crates/endfall-sim`), so lockstep multiplayer works; the client is plain JavaScript ES modules, Vite and PixiJS 8 over
code-generated sprite sheets. No framework, no engine.

Where things are:
- **ARCHITECTURE.md**: the map of the code (every file, module and test), every command and tool, the rules in detail,
  CI and the deploy.
- **GAMEPLAY.md**: how the game plays (seats, teams, maps, spawning, water and the tide).
- **Notion**: "Ebbfall: planning" (roadmap, decisions, one subpage per work item naming its branch) and "Ebbfall:
  developer docs" (multiplayer design, the art pipeline). Plans, handoffs and decisions go there, never to local files.
- Player-facing docs: the /docs/ microsite (tools/docs) and the in-game help, with no plans or developer notes.

The game was called Endfall until 2026-10-26. Player-facing text says Ebbfall; internal names (`endfall-sim`,
`window.endfall`, `ENDFALL_*`, storage keys) keep the old word.

Subagents run at high effort (Stelian, 2026-11-06: "keep at high to avoid introducing slop by trying to save tokens").

## Setup and the main commands

Node 22 (`.nvmrc`) and npm; Rust via rustup (`rust-toolchain.toml` pins the toolchain and the WASM target). Run
`npm install` once.

```sh
npm run dev        # dev server with hot reload, http://localhost:5173 (builds the WASM first)
npm run build      # production build into dist/
npm test           # headless sim and client tests (node --test)
cargo test         # Rust sim unit and gameplay tests, golden hashes
npm run test:e2e   # the real UI in headless Chromium (needs npm run build first)
npm run lab -- report   # the balance lab: AI-vs-AI batches with win rates (crates/endfall-lab/README.md)
```

Everything else (lab subcommands, e2e engines and shards, the art, icon, docs and link-preview regenerators, the device
smoke): ARCHITECTURE.md, "Commands and tools".

CI runs on every pull request. `build`, `rust` and `e2e: all` are required; the cross-engine and ARM Mac jobs are read
by hand. Merging to `main` deploys https://ebbfall.com/ (ARCHITECTURE.md, "CI and the deploy").

## Rules that keep the sim multiplayer-ready

- The sim never touches the DOM, the clock or an unseeded RNG. Randomness comes from the world's seeded RNG, and the
  order of draws is part of the rules.
- Rules use f64 with JS semantics through the `jsmath` helpers (round, sign, to_i32, hypot), never their Rust
  lookalikes: WASM floats are deterministic everywhere, so every player agrees.
- The sim advances only through `step()` at the fixed 30 Hz tick. Never pass a variable dt.
- What the player should see or hear that is not world state (sounds, toasts, effects) is an event the client drains
  each frame.
- Player intent enters only as a `Command` applied for a seat by `World::apply` (logged and replayable), taking ids and
  plain values: these are the network commands. Validate every id and team that comes from JS: a panic poisons the game.
- Iteration order is part of determinism: iterate arrays, never hash maps or sets; sort with total orderings (tie-break
  on `id`).
- The world is a value (`World`): several games per page, snapshots and rollback stay possible.

## Conventions

The specifics behind each: ARCHITECTURE.md, "Rules in detail".

- **Seats:** every per-seat thing is indexed by seat, and rules never single out a seat: `is_ai(team)` is the only
  difference a seat's player makes. Who fights is `enemies(a, b)` / `allies`, never "the other seat".
- **Maps:** a map's size is its own (`Map::w`, `h`); never assume a constant width, and size per-tile things when a game
  starts. Every walkability check takes the unit's `Foot`; the player and the AI place through the same `can_place`.
- **AI:** every AI number comes through `World::tuning`. Plans from outside (a game link, an embedding page) are
  single-player only, validated and clamped in Rust, and never sent over the network.
- **Goldens:** habits the two-start goldens pin stay on two-start maps; anything new for more starts is gated to those
  maps.
- **Units:** positions in world pixels (`TILE = 32`); tile coordinates `tx, ty`; ranges and sight in tiles. Costs are
  `[gold, 0]`.
- **Code:** small, single-purpose files; dense one-liners only in hot loops. `wasm-bindgen` stays pinned with `=`.
- **Commits:** imperative, one line, what and why. Never commit `dist/`, `node_modules/`, `target/`, `.tools/` or
  `src/engine/pkg/`.

## Tests that guard gameplay

- A change to the simulation keeps `cargo test` and `npm test` green, the determinism tests above all (same seed and
  commands, same `stateHash()`).
- The goldens (`crates/endfall-sim/tests/golden.rs`) pin whole games to state hashes: refactors leave them unchanged; a
  rule change updates them on purpose.
- Every rule added or changed gets a scenario in `crates/endfall-sim/tests/gameplay/`; random play there checks the
  world's invariants under nonsense orders.
- Every new UI flow gets an end-to-end scenario in `test/e2e/`. The actions under test go through the real UI; the debug
  handle only reads state, fast-forwards, grants resources and sets up a scene.

## Testing by hand

`npm run dev`, open the URL, play a Medium game. `window.endfall` in the console exposes the game state, the UI and
`status()` for poking at a running game. On a phone on the same network, open the LAN URL Vite prints.
