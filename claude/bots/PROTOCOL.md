# Pipe bot API v1

For a run with ordinary prices, build the WASM game with `npm run build:wasm`. From the game checkout run

```sh
node claude/bots/run.mjs --bot "node ../ebbfall-sparring/bots/example-kingdom/bot.js" --map "Dust Quarter" --seed 42
node claude/bots/run.mjs --bot "node ../ebbfall-sparring/bots/example-kingdom/bot.js" --map "Iron Compass" --seed 42
node claude/bots/run.mjs --bot "node ../ebbfall-sparring/bots/example-kingdom/bot.js" --vs medium --maps "Dust Quarter,Iron Compass" --seeds 42,43,44,45 --parallel 4
node claude/bots/run.mjs --bot "node bots/kingdom/bot.js" --opponent "python3 bots/expedition/bot.py" --as kingdom --profile master --opponent-profile hard
node claude/bots/league.mjs --kingdom bots/k1,bots/k2 --expedition bots/e1,bots/e2 --maps "Dust Quarter,Iron Compass" --games 20 --seed-start 1001 --parallel 4 --profile master --computer hard --out /tmp/ebbfall-league
node claude/bots/replay.mjs /path/to/match.jsonl
```

Run `node --test claude/bots/test/` to check the host, protocol and replay.

The host resolves the entry file from the calling directory. Its containing folder becomes the bot's read-only working directory. Package regular files totaling at most 32 MiB. The snapshot excludes Git metadata and rejects symlinks. Supply `node script.js`, `python3 script.py`, or a self-contained executable. A JSON argv array supports spaces in arguments. The host starts the program directly. `--games N --seed S` runs consecutive uint32 seeds starting at S. An explicit seed list sets the batch length. Defaults are Kingdom vs Easy, seed 42, one game, four workers, the master bot profile, 200 ms per reply (`--deadline`), and 54,000 ticks (`--ticks`).

Use `--map <name>` or a permanent ID such as `--map id:10` (Gray Warrens) to play one map (default `Dust Quarter`). Use `--maps "a,b,c"` to cycle through maps in seed-list order. With the batch above, seeds 42 and 44 play Dust Quarter, and seeds 43 and 45 play Iron Compass, at any parallelism.

| Size | Fixed maps | Random map |
| --- | --- | --- |
| 96×96 | Dust Quarter, Gold Crown, Long Steppe | `Random` or `Random 96` |
| 128×128 | Iron Compass, Sunken Court, [the DeepFields layout](../../crates/endfall-sim/menu-maps.json) (`id:14`, terrain seed 784) | `Random 128` |

The host rejects 64×64 maps. Fixed maps use their catalog terrain seed. Random maps use the game seed to generate their layout, kind and name. `--as kingdom|expedition` sets seat 0. Use `--vs easy|medium|hard` for the built-in computer, or `--opponent "<command>"` for a second pipe bot. Seat 1 takes the other faction. Add `--mirror` to give both seats the first bot’s faction. Each process runs in its own sandbox with its own read-only source, private temp, state, view, seed, receipts and reply deadline. The game seed determines the starting side, and the simulation places the two seats on opposite starts, leaving the other starts free. The match header records the resolved map name, kind, size, side and map seed for replay.

## Price sheets

Both `league.mjs` and `run.mjs` take `--prices FILE`. Use the native lab's JSON format and run from the game checkout. For example, to test a Portal costing 250 gold with a 78-second build time, supply your entrant folders in the two roster flags.

```sh
nice -n 15 node claude/bots/league.mjs --kingdom bots/k1,bots/k2 --expedition bots/e1,bots/e2 \
  --maps "Dust Quarter,Iron Compass" --games 20 --seed-start 1001 --parallel 4 \
  --prices crates/endfall-lab/prices/portal-250.json --out target/leagues/portal-250
```

The lab pins HEAD, validates the sheet against that revision's definitions and builds the patched WASM under `target/lab/builds/`. Every match worker uses that package, including for the definitions sent to both bots at init. Repeating a run with the same revision, generator and canonical sheet reuses the build. An empty sheet (`{}`) uses the staged control and reproduces ordinary gameplay for the same revision, seeds and bot decisions. See the [lab README](../../crates/endfall-lab/README.md#native-price-sheets) for fields and examples.

The match header and `league.json` record `prices.name`, the revision, the generator cache key, the canonical manifest and the resolved old/new values (times in seconds). `league.md` names the sheet above the map summary. Keep the cached package to replay these logs. Replay locates it from the header and verifies its WASM digest, so the original sheet file can move.

## Exchange

Each message is one UTF-8 JSON object followed by LF. Reserve stdout for replies. Flush after every line. Stderr is for diagnostics. The clock advances only between decisions.

| Sender | Message |
| --- | --- |
| Host on start | `{type:"init", api:1, seat, faction, staticMap, seed, state, profile}` |
| Host at completed ticks 16, 32, … while playing | `{type:"turn", tick, obs, state, receipts}` |
| Bot after either message | `{orders:[], state:{}, notes?:"text"}` |

An empty array passes. Each receipt identifies the issue tick (`tick`), decision `round`, the order's zero-based `index` in its reply's `orders` array, and its `op` (null when the op is not one of the table's). It includes `ok` and, for a refusal, `reason`. A profile drop also includes `dropped:true`. A scheduled order includes `applyTick`. A rally the building already has resolves at once with `ok:true, unchanged:true` (see Orders). A turn delivers all resolved receipts since the last successful turn exchange, sorted by round and index. Orders still waiting for their execution tick can report in a later turn.

API 1 grows only by additions: new message fields, receipt fields and refusal reasons can appear, and no field is renamed or removed. Ignore fields you do not know.

### Human-like profiles

`--profile easy|medium|hard|master` sets the profile for every pipe bot. `--opponent-profile` overrides seat 1 in a bot duel. Every init carries the full profile object, including after a missed deadline.

| `name` | `apm` per 60 s | `burst` per 1 s | `delayTicks` | `areas` per 3 s |
| --- | ---: | ---: | ---: | ---: |
| easy | 40 | 1 | 75 | 1 |
| medium | 80 | 1 | 45 | 1 |
| hard | 120 | 2 | 24 | 2 |
| master | 150 | 3 | 15 | 3 |

All windows use simulation time at 30 ticks per second. At tick T, previous entries strictly newer than T minus the window length count. The host processes a reply in array order, checking the minute cap and then the burst cap. An attempt that passes both checks consumes one slot in each, including malformed, refused or attention-dropped orders. A group order costs one slot. An unchanged rally costs no slot and no attention.

Attention counts distinct 24×16-tile screens over a rolling three seconds. An order focuses on at most one screen at issue time. `move`, `attackMove`, `formation`, `groupAttackMove` and `rally` use the destination point. `attack` uses the target’s center, `gather` the node’s top-left tile, `build` and `repair` the building’s center, and `place` the placement tile. `stop` and `hold` use the acting unit’s center, and `cast` uses the first selected unit’s center. `queue`, `cancelQueue`, `research`, `cancelResearch`, `cancelConstruction`, `setRetreat` and `concede` use no screen. Screen coordinates are `(floor(tx/24), floor(ty/16))`. Exceeding the screen limit drops the order and leaves the attention window unchanged.

After checking seat-local handles and sight, the host schedules an admitted order at exactly `tick + delayTicks`, even between decision boundaries. At that tick the host rechecks the order against current sight, ownership and game rules. Simultaneous orders execute in seat order, then issue order. Commands due on the tick cutoff can execute. A game that ends sooner records outstanding orders as unexecuted. Restarting a process preserves its queues and profile windows.

Store persistent memory in `state` (initially `{}`, at most 65,536 bytes of compact UTF-8 JSON). A complete reply including LF fits in 131,072 bytes. Use only the supplied seed for randomness and put the PRNG position in state. The seed is the first four SHA-256 bytes, interpreted as a little-endian uint32, of the UTF-8 string `ebbfall-bot-v1/<decimal game seed>/<decimal seat>`. Use simulation ticks for time. Programs can access OS time and entropy, so reproducible decisions depend on following this contract.

A process's init, and its first turn after each init, get at least 2,000 ms (`limits.firstDeadlineMs`), whatever `--deadline` says: a JIT-less runtime on a loaded machine can take longer to start. A group order whose members partly died before it is checked keeps its living members; it is refused only if none is left. Each seat's stats list its missed replies (`missedAt`: tick, kind and the deadline it had), and a faulted match's summary line carries `failure` and `faultSeat`; faults are their own outcome, never counted as losses. A missed deadline contributes zero orders and retains the last accepted state. The host kills that process and initializes a fresh copy at the next turn boundary. A resumed init receives the saved state and seed. Make init safe to repeat. The next turn message delivers pending receipts. Launching the isolation machinery has a separate 10-second timeout. Process exit, invalid framing, malformed replies and oversized state end the match as a fault.

## Seat information

`staticMap` contains API version, seat, faction, width, height, tile size, row-major `terrainHeight` and `rock` arrays, public mine footprints, `starts`, and the game's public `definitions` tables. `starts` lists every seat's start in seat order as `{seat, tx, ty, x, y}`: the top-left tile and the center of that seat's starting headquarters, as the game's map data and the computer player know them. A map can have more starts than seats (four on 96×96, eight on 128×128); the list holds only the occupied ones, so read the enemy's start from it rather than mirroring your own through the map center. Positions `x,y` use world pixels. Tile coordinates `tx,ty` address a footprint's top left. A tile index is `ty * width + tx`. Entity IDs on the pipe are stable seat-local handles assigned on sight. Public mines receive handles at setup.

`obs` includes tick, water, row-major `visibility` and `exploration` strings of 0/1 characters, `resources` (gold or energy in slot 0), `supply` ([used, cap]), and upgrade levels by key. Own `units` include kind, condition, position, task, cargo and cooldowns. Own `buildings` include footprint, construction progress, queue, queue progress, research and rally. Direct target references require current sight. `visibleUnits` and `visibleBuildings` give observed enemy condition. `rememberedBuildings` retain that condition and `lastSeenTick` until the footprint is seen empty. `mines` reports remaining amounts only under sight.

## Orders

Each record has an `op` from the table and the listed fields. Use kind, upgrade and ability keys from the public definitions. An optional handle can be omitted or null.

| op | Fields |
| --- | --- |
| move, attackMove | unit, x, y |
| attack | unit, target (currently visible enemy the unit can hit) |
| stop, hold | unit |
| gather | unit, node (visible mine) |
| build | unit, bldg |
| repair | unit, bldg (the target handle, either an owned building or a nearby parked friendly machine) |
| place | kind, tx, ty, builder (a worker; required) |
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

`place` without a `builder` is refused with `Builder required`, as a player's placement always sends the nearest selected worker. Earlier hosts accepted it and made a paid site that nobody built. To add workers to a site, send them `build`.

Workers follow the game's own rules after a job. A worker trained at a building with a rally on a mine starts mining there; every headquarters starts with its rally on its nearest mine with gold. A builder waits idle where it finished its site, and so does a worker after `move`. A repairer returns to its last mine with gold, or the nearest one within 500 px, when the repair is done or gold runs short. Send a finished builder `gather` yourself.

The game stores a rally point clamped 16 px inside the map (`16 ≤ x ≤ width × tileSize − 16`, the same for y). A point on the building's own footprint without `node` clears the rally to null. `obs` reports the stored rally, so a point set at the map's edge reads back moved. A checked `rally` that would store exactly the building's current rally, with no rally for that building still scheduled, is already carried out: it is not scheduled or logged, and its receipt carries `unchanged:true`.

Attack-move does not make workers fight. As for a player who attack-moves a mixed selection, workers walk to the point without picking targets and do not return fire; armed non-workers stop to fight. Give each worker its own `attack` to make it hit something.

## Isolation and traces

The Linux host requires unprivileged user, mount, PID, IPC and network namespaces, util-linux, Python 3 and system libseccomp. The launcher builds a read-only tmpfs root, mounts the frozen bot source at `/bot`, and provides a private 16 MiB writable `/tmp`. Node or Python and their loader and runtime libraries are readable. Python also gets its standard library. The jail has no host home, checkout, procfs or device tree. The bot inherits its three streams and a minimal environment. A separate network namespace and seccomp block socket creation. The launcher locks root privilege handling, sets no-new-privileges, allows threads, blocks spawning processes, and limits address space to 4 GiB and open descriptors to 64. Node runs JIT-less with a 64 MiB old-space limit. Isolation setup must succeed before execution. This shares the host kernel and provides no cgroup CPU or aggregate memory quota. Thread scheduling and wall-clock deadlines can vary with load.

`EBBFALL_SPARRING` sets the private sparring folder (default `/home/mazzucci/projects/ebbfall-sparring`). Runs default to its `runs/` directory and leagues to `runs/league/`. Use `--out` to select another log directory. Each atomic JSONL starts with an `ebbfall.match` span containing setup, seeds, limits, runtime and WASM version, bot versions and start ticks, recorded commands, result, terminal tick and hash. Each bot version carries its seat, entry path, enclosing Git commit (when available) and frozen source hash. Per-seat statistics (`seats`) include the profile name, profile drops by reason, delayed (scheduled) orders, successfully applied orders, missed replies and effective APM. Effective APM is successful orders divided by elapsed simulation minutes. The batch summary weights APM by total simulated time for each seat. Child `ebbfall.decision` spans carry seat, attempts, receipts, notes and misses. Every match header also carries `stderr_tail`, one `{seat, lines, droppedLines}` per pipe bot: the last 50 lines it wrote to stderr across its process restarts, each cut to 500 characters (a cut line ends in `…`), and how many earlier lines were dropped. A crash message still repeats the last 1 KiB of stderr. Written after play, `openings` names each seat's built-in computer opening as drawn at its first turn (null for a pipe bot), never sent to a bot; replay forces it.

The host writes `sources/<sourceHash>.json` only when the output and archive directories both resolve inside the sparring folder. Otherwise it warns once for the output folder and records `sourceArchived: false` alongside the same `sourceHash`. The host removes its temporary source snapshots when the batch finishes, fails, or receives SIGINT or SIGTERM.

Replay reports when the archive was skipped, verifies the WASM digest, rebuilds the original game, and applies the recorded wire commands at their ticks, including commands at the terminal tick. The batch prints match paths and an aggregate JSON summary.

## Leagues

The league runs every Kingdom entrant against every Expedition entrant on every selected map. Each pairing/map uses the same consecutive uint32 seeds starting at `--seed-start`. Optional `--computer easy|medium|hard` adds each entrant against the opposite faction's built-in computer. The pipe bot always occupies seat 0 in a computer game. `--parallel` bounds concurrent matches across the whole league.

Add `--mirror kingdom|expedition|both` to include every unordered pairing of the selected people, including self-play. For a mirror-only league, supply just the selected people’s roster. With this flag, every pairing plays the same seeds twice. The return game trades the two occupied map starts and keeps the game seed, terrain, factions and bot seats fixed. Thus `--games 4` gives four games per pairing per map side, eight per pairing per map. Without the flag each seed plays once at its usual drawn start. On Linux, `--nice` runs the league, match workers and bot children at nice 19.

Both bot CLIs accept lab maps as `kind:<name>:<size>:<seed>`. The names are Standard, DeepFields, Heartland (the sim's EtherStorm), OpenPlains, Labyrinth and Barren. Size is 96 or 128, and the terrain seed is a decimal uint32. For example, `kind:Barren:96:1291` uses the same terrain in every game regardless of the game seed. Lab maps use the game's generator and are available only in the host.

Supply a comma-separated roster of folders or commands to each faction flag. A folder can contain one entry named `bot.js`, `bot.mjs`, `bot.cjs`, `bot.py` or `bot`. For other entry names use an explicit command. A roster may also be a JSON array of command strings for entries containing commas.

The output directory contains complete match logs alongside `league.json` and `league.md`. League source archives follow the same sparring-folder rule as individual runs. The bot actions table totals drops, scheduled and applied orders, and time-weighted effective APM for each entrant. Reports show counts and both factions' win rates per pairing, map, pairing/map and length bucket. Under 10 minutes is below 18,000 ticks. The middle bucket includes both 18,000 and 32,400 ticks. Capped games count in the denominator, faults are reported separately and excluded. A pairing is flagged above 70% for either side, a length bucket above 75%. Empty buckets have null rates in JSON.

The map summary opens the Markdown report. Cross win rates have 95% Wilson score intervals. Median game length and the fraction reaching the tick cutoff include cross and mirror games. Plan diversity counts entrants of each people whose wins across all bot opponents on that map reach 40% of their played seat appearances. Optional computer benchmarks contribute to overall rates and lengths. Only roster games count toward diversity.

Each mirror grid shows the row bot's win rate against each column bot and overall on that map. Both appearances in a self-match count, one win in two appearances for a decided game. Mirror start fairness pools the selected peoples by physical start (zero-based ring index), with a 95% Wilson interval for each start's win rate. A cap counts as a game without a win, a fault contributes no appearances, and an unsampled start or pairing shows a dash.
