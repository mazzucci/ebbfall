# Pipe bot API v1

Build the WASM game with `npm run build:wasm`. From the game checkout run

```sh
node claude/bots/run.mjs --bot "node ../ebbfall-sparring/bots/example-kingdom/bot.js" --map "Dust Quarter" --seed 42
node claude/bots/run.mjs --bot "node ../ebbfall-sparring/bots/example-kingdom/bot.js" --map "Iron Compass" --seed 42
node claude/bots/run.mjs --bot "node ../ebbfall-sparring/bots/example-kingdom/bot.js" --vs medium --maps "Dust Quarter,Iron Compass" --seeds 42,43,44,45 --parallel 4
node claude/bots/replay.mjs /path/to/match.jsonl
```

Run `node --test claude/bots/test/host.test.mjs` to check the host, protocol and replay.

The host resolves the entry file from the calling directory. Its containing folder becomes the bot's read-only working directory. Package regular files totaling at most 32 MiB. The snapshot excludes Git metadata and rejects symlinks. Supply `node script.js`, `python3 script.py`, or a self-contained executable. A JSON argv array supports spaces in arguments. The host starts the program directly. `--games N --seed S` runs consecutive uint32 seeds starting at S. An explicit seed list sets the batch length. Defaults are Kingdom vs Easy, seed 42, one game, four workers, four attempts per 30 ticks (`--cap`), 200 ms per reply (`--deadline`), and 54,000 ticks (`--ticks`).

Use `--map <name>` to play one map (default `Dust Quarter`). Use `--maps "a,b,c"` to cycle through maps in seed-list order. With the batch above, seeds 42 and 44 play Dust Quarter, and seeds 43 and 45 play Iron Compass, at any parallelism.

| Size | Fixed maps | Random map |
| --- | --- | --- |
| 96×96 | Dust Quarter, Gold Crown, Long Steppe | `Random` or `Random 96` |
| 128×128 | Iron Compass, Sunken Court, Gray Warrens | `Random 128` |

The host rejects 64×64 maps. Fixed maps use their catalog terrain seed. Random maps use the game seed to generate their layout, kind and name. The bot plays seat 0 against the other faction's built-in AI. The game seed determines the starting side, and the simulation places the two seats on opposite starts, leaving the other starts free. The match header records the resolved map name, kind, size, side and map seed for replay.

## Exchange

Each message is one UTF-8 JSON object followed by LF. Reserve stdout for replies. Flush after every line. Stderr is for diagnostics. The clock advances only between decisions.

| Sender | Message |
| --- | --- |
| Host on start | `{type:"init", api:1, seat, faction, staticMap, seed, state}` |
| Host at completed ticks 16, 32, … while playing | `{type:"turn", tick, obs, state, receipts}` |
| Bot after either message | `{orders:[], state:{}, notes?:"text"}` |

An empty array passes. The host applies orders in array order before the next step. The next turn carries a receipt per order with `tick`, decision `round`, zero-based `index`, and `ok`. A refusal includes `reason`. A cap drop also includes `dropped:true`. At tick T, charged attempts with ticks greater than T−30 still occupy slots. Refusals consume a slot and a whole selection consumes one. Excess attempts are logged individually.

Store persistent memory in `state` (initially `{}`, at most 65,536 bytes of compact UTF-8 JSON). A complete reply including LF fits in 131,072 bytes. Use only the supplied seed for randomness and put the PRNG position in state. The seed is the first four SHA-256 bytes, interpreted as a little-endian uint32, of the UTF-8 string `ebbfall-bot-v1/<decimal game seed>/<decimal seat>`. Use simulation ticks for time. Programs can access OS time and entropy, so reproducible decisions depend on following this contract.

A missed deadline contributes zero orders and retains the last accepted state. The host kills that process and initializes a fresh copy at the next turn boundary. A resumed init receives the saved state and seed. Make init safe to repeat. The next turn message delivers pending receipts. Launching the isolation machinery has a separate 10-second timeout. Process exit, invalid framing, malformed replies and oversized state end the match as a fault.

## Seat information

`staticMap` contains API version, seat, faction, width, height, tile size, row-major `terrainHeight` and `rock` arrays, public mine footprints, and the game's public `definitions` tables. Positions `x,y` use world pixels. Tile coordinates `tx,ty` address a footprint's top left. A tile index is `ty * width + tx`. Entity IDs on the pipe are stable seat-local handles assigned on sight. Public mines receive handles at setup.

`obs` includes tick, water, row-major `visibility` and `exploration` strings of 0/1 characters, `resources` (gold or energy in slot 0), `supply` ([used, cap]), and upgrade levels by key. Own `units` include kind, condition, position, task, cargo and cooldowns. Own `buildings` include footprint, construction progress, queue, queue progress, research and rally. Direct target references require current sight. `visibleUnits` and `visibleBuildings` give observed enemy condition. `rememberedBuildings` retain that condition and `lastSeenTick` until the footprint is seen empty. `mines` reports remaining amounts only under sight.

## Orders

Each record has an `op` from the table and the listed fields. Use kind, upgrade and ability keys from the public definitions. An optional handle can be omitted or null.

| op | Fields |
| --- | --- |
| move, attackMove | unit, x, y |
| attack | unit, target (currently visible enemy the unit can hit) |
| stop, hold | unit |
| gather | unit, node (visible mine) |
| build, repair | unit, bldg |
| place | kind, tx, ty, builder (optional) |
| queue | bldg, kind |
| cancelQueue | bldg, index (zero-based) |
| research | bldg, up |
| cancelConstruction, cancelResearch | bldg |
| rally | bldg, x, y, node (optional visible mine) |
| formation, groupAttackMove | units, x, y |
| cast | units, ability |
| setRetreat | on (boolean) |
| concede | no fields |

Use owned units and buildings, finite in-map points, and selections of 1–255 distinct units. Placement requires sight over every footprint tile and any public mine whose depletion could affect clearance. Gathering and mine rallies require sight because immediate retargeting would disclose depletion. Ordinary game checks apply, including cost, prerequisites, placement and supply.

## Isolation and traces

The Linux host requires unprivileged user, mount, PID, IPC and network namespaces, util-linux, Python 3 and system libseccomp. The launcher builds a read-only tmpfs root, mounts the frozen bot source at `/bot`, and provides a private 16 MiB writable `/tmp`. Node or Python and their loader and runtime libraries are readable. Python also gets its standard library. The jail has no host home, checkout, procfs or device tree. The bot inherits its three streams and a minimal environment. A separate network namespace and seccomp block socket creation. The launcher locks root privilege handling, sets no-new-privileges, allows threads, blocks spawning processes, and limits address space to 4 GiB and open descriptors to 64. Node runs JIT-less with a 64 MiB old-space limit. Isolation setup must succeed before execution. This shares the host kernel and provides no cgroup CPU or aggregate memory quota. Thread scheduling and wall-clock deadlines can vary with load.

`--out` selects the log directory (default `/home/mazzucci/projects/ebbfall-sparring/runs`). Each atomic JSONL starts with an `ebbfall.match` span containing setup, seeds, limits, runtime and WASM version, bot versions and start ticks, recorded commands, result, terminal tick and hash. Child `ebbfall.decision` spans carry attempts, receipts, notes and misses. The source SHA-256 identifies the archived tree in `sources/<hash>.json`. The commit identifies the enclosing Git HEAD when available. Replay verifies the WASM digest, rebuilds the original game, and applies the recorded wire commands at their ticks, including commands at the terminal tick. The batch prints match paths and an aggregate JSON summary.
