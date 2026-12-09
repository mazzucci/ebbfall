# Balance lab

Plays fixed batches of AI-vs-AI games natively on the sim, compares two batches, and prints a formula sheet from the
game's own tables. Price and map sheets run experiments in a private native build. The bot host also supports price sheets in a staged WASM build. Lab results go to stdout
(Markdown) and `target/lab/` (JSON, CSV; gitignored).

## Commands

```sh
npm run lab -- report            # the default batch: a Markdown summary, and target/lab/report-<commit>.json
npm run lab -- report --quick    # a small batch (96x96, Medium and Hard, 3 seeds)
npm run lab -- report --seeds 30 --seed-start 101   # 30 fresh seeds (101 to 130): a confirming batch
npm run lab -- compare A.json B.json   # seed for seed when both played the same seeds (paired), else unpaired
npm run lab -- many --levels Easy,Medium --seeds 10 --threads 1   # many-seat baseline on generated terrain
npm run lab -- sheet             # the formula sheet, and target/lab/sheet-<commit>.csv
npm run lab -- plans             # 2,000 games with random AI plans: which settings win (about 100 min on 4 cores)
npm run lab -- plans --plant     # the planted control: 1,000 games with a +10% income coin, and a direct check
npm run lab -- plans --maps Standard --first-max 12:00   # first waves drawn up to 12:00: where later stops winning
npm run lab -- bets              # three plans a side (rush, defense, tech) against each other: the 3x3 by side,
                                 # and the owner's opening (expand wide and mass) against each (--no-expand: not)
npm run lab -- owner             # the owner's opening (a frozen scripted Expedition) against the Kingdom's AI at
                                 # Easy, Medium and Hard, defended and undefended (96x96, 12 seeds, both starts)
npm run lab -- tiers             # attack now or invest further: a committer per layer against a teching opponent
npm run lab -- tiers --steady    # the same against Medium itself teching (--greedy: the greedy human)
npm run lab -- turtle            # a Medium seat that never attacks against Medium on Standard (200 games)
npm run lab -- trace --size 96 --races Kingdom,Expedition --levels Medium --seed 3   # one game, traced
npm run lab -- summary --races Kingdom,Expedition --levels Medium --seed 3   # one game's summary JSON (96x96, 15 min)
npm run lab -- early --seeds 12   # the Expedition's first 8 minutes: banks, army, why its bank floats, its first wave
npm run lab -- duel --plan 1.w14.f9m.m24 --seed 7 --out s.json   # play against Claude: a plan code on Hard vs Hard
npm run lab -- duel --plan-file p --answers a --digest d.json --delay 15   # with check-ins answered from a file
npm run lab -- plan-gate --seeds 30   # plain Hard against Hard with an empty plan, seed for seed (8 cells, ~18 min)
```

### Native price sheets

Append `--prices FILE` to any lab command. The file is local JSON, with the sim's internal keys.
For example, this sheet combines three changes (the first screen below tests the two purchases separately).

```json
{"units":{"umbra":{"cost":450}},"bldgs":{"eclipse":{"cost":250,"time_x":1.3}},"upgrades":{"weapons":{"cost":[100,150,200]}}}
```

| Field | Units and buildings | Upgrades |
| --- | --- | --- |
| `cost` | Base gold, integer 0–1,000,000. Energy efficiency still discounts machines. | One gold value per active level, in order from level 1. |
| `supply` | Integer 0–1,000. Units draw it while queued and alive. Finished buildings provide it. | Unsupported. |
| `time` | Positive finite seconds to train or build. | One research duration per active level. |
| `time_x` | Multiply the original duration by this positive finite factor. | One multiplier per active level. |

Choose either `time` or `time_x` per kind. Resolved seconds must also be positive and finite.
The optional top-level `caps` object accepts `pop_max` for the Kingdom (default 200) and `grid_max`
for the Expedition (default 150). Each takes an integer from 40 through 400. Omit either key to keep its
value from the pinned sim. These limits apply to supply from all buildings and to the AI's full-supply rules.

In `prices/`, `current.json` is the empty control, `android-450.json` lowers the Android's base price to 450,
and `portal-250.json` sets the Portal to 250 gold and 78 seconds. A dash in the table means the sheet uses
the pinned sim value.

| Sheet | Kingdom cap | Expedition cap | Supply per Cottage / Castle / Substation / Data center |
| --- | ---: | ---: | --- |
| `cap-k150.json` | 150 | — | — |
| `cap-k180.json` | 180 | — | — |
| `cap-k200.json` | 200 | — | — |
| `cap-k200-e130.json` | 200 | 130 | — |
| `supply-houses.json` | — | — | 12 / 12 / 15 / 12 |
| `cap-k200-houses.json` | 200 | — | 16 / 12 / 15 / 12 |

Run the first paired screen from the workspace root.

```sh
sh crates/endfall-lab/prices/screen.sh
```

This plays seeds 1–12 on the default Standard cells at Medium and Hard (96 and 128, mirrors and both seatings,
including Hard vs Medium on 96). It writes three reports in `target/lab/price-screen-<commit>/` and runs
`compare` twice against the same control. Each sheet plays 288 games.

With `--prices`, `experiment.mjs` pins HEAD and extracts the locked Rust workspace into a temporary directory under
`target/lab/builds/`. Uncommitted gameplay or batch changes are outside that revision. A native control build
supplies the original tables. `price-sheet.mjs` validates the manifest and generates typed replacements at
the unit, building and upgrade definition lookups and the two cap constants in that copy. The runner checks the entire compiled data export
against the expected changes before caching the binary by revision, generator and canonical manifest. A source
patch mismatch stops the build. The native experiment leaves the shipped game and its WASM build inputs untouched.

Each treated batch JSON has a `prices` object with the full revision, manifest and resolved old/new values
(`time` in seconds, cap overrides under `prices.resolved.caps`). Default treatment outputs go to `target/lab/prices/<manifest-hash>/`. Use `--out` to choose another
path. The empty sheet preserves the ordinary report layout and default output path.

```sh
npm run lab -- portal-check --prices crates/endfall-lab/prices/portal-250.json
node --test crates/endfall-lab/*.test.mjs
```

The opening check follows a Medium Expedition AI playing its Portal opening against an idle Kingdom seat on
96 Standard, seeds 1–3. The idle HQ has extra health so even a Rover-led first wave leaves time to observe the
next purchase. The check watches each tick for a finished Portal and an Android in its queue, for up to 25 game
minutes. The integration test runs the same seeds with both the control and Portal sheets, checks the empty
sheet's tiny report byte for byte against an ordinary run, and verifies a treatment's recorded prices.

### Bot league price sheets

Use the same sheet with pipe bots through `league.mjs` or `run.mjs`. This example uses one entrant folder for each faction.

```sh
nice -n 15 node claude/bots/league.mjs --kingdom bots/k1 --expedition bots/e1 \
  --games 20 --seed-start 1001 --prices crates/endfall-lab/prices/portal-250.json --out target/leagues/portal-250
```

The host uses the same pinned source, definition patch and validation as the native lab. It builds the JS bindings
and WASM inside the staged copy, verifies the compiled tables for a treatment, and caches the package under
`target/lab/builds/` by revision, generator and canonical manifest hash. All league workers share that build.
An empty sheet exercises the staged control. Each match header records the sheet name, manifest and resolved
changes, and the league report names the sheet at the top. See the
[bot protocol](../../claude/bots/PROTOCOL.md#price-sheets) for replay and roster details.

### `many`

```sh
npm run lab -- many --formats ffa8,teams4v4,teams2v2,idle --levels Easy,Medium --seeds 10 --threads 1
```

By default each game seed generates Standard, DeepFields and OpenPlains terrain at 96×96, or Labyrinth,
Standard and OpenPlains at 128×128. Use `--maps` to hold the menu layout fixed across game seeds.
Each selected map gets the full range of game seeds.

| Format size | Fixed menu maps (terrain seed, map kind) |
| --- | --- |
| 96×96, four seats | Dust Quarter (1291, Standard), Gold Crown (2940, DeepFields), Long Steppe (1582, OpenPlains) |
| 128×128, eight seats | Iron Compass (5, Standard), Sunken Court (9, OpenPlains), [ID 14](../endfall-sim/menu-maps.json) (784, DeepFields) |

| Flag | Behavior |
| --- | --- |
| `--formats` | Comma-separated selection. Defaults to all formats compatible with the chosen maps and mode. `ffa8` gives each seat its own team. `teams4v4` and `teams2v2` group consecutive seats. `idle` plays two matched 4v4 games per seed and assignment. |
| `--maps 'Dust Quarter,Iron Compass'` | Comma-separated menu names, terrain seeds or permanent IDs such as `id:14`. Historical layouts can be requested by ID. Each format plays the selected maps of its size. |
| `--levels Easy,Medium,Hard` | Default levels. Each selected level gets a cell with every computer at that level. Add `--mixed` to play one cell per map cycling through the supplied levels in seat order. |
| `--team-peoples mixed` | Default. Deal `--peoples` round-robin. The list defaults to Kingdom,Expedition and accepts names or faction keys. |
| `--team-peoples split` | On team formats, give team 0 Kingdom and team 1 Expedition. Replay every seed with the two peoples swapped, keeping the starts, teams and levels fixed. |
| `--team-peoples ffa-split` | On `ffa8`, alternate Kingdom and Expedition around the ring, starting with Kingdom in seat 0. Replay every seed with the assignment shifted one seat. |
| `--seeds N`, `--seed-start S` | Number of game seeds per cell (10) and first seed (1). Both members of an idle pair use the same game seed, map, side, teams, peoples and levels. |
| `--cap MIN`, `--response-seconds N` | Stop after 45 game minutes by default. Allow 30 seconds for reinforcement by default (30 ticks per second). |
| `--threads N` | Defaults to available parallelism. Use one thread for timing comparisons. |
| `--out FILE` | Defaults to `target/lab/many-<commit>.json`. The timing file takes the same stem and the suffix `.timings.json`. |

In an idle pair the focal seat keeps its normal headquarters, workers and starting tasks. One game leaves it
without a controller, the other gives it its usual AI. Seeds 1–8 take seats 0–7 as the focal seat. Each further
circuit also turns the teams by one start around the map. The baseline above plays 300 games, including 60 idle/control pairs.

To screen all six fixed maps on Medium, run these two commands from the workspace root. The separate output
paths keep both reports and their timings. Each format plays 36 games (three maps × six seeds × two assignments).

```sh
nice -n 15 npm run lab -- many --formats teams2v2,teams4v4 --team-peoples split \
  --maps 'Dust Quarter,Gold Crown,Long Steppe,Iron Compass,Sunken Court,784' \
  --levels Medium --seeds 6 --threads 1 --out target/lab/many-teams-split.json
nice -n 15 npm run lab -- many --formats ffa8 --team-peoples ffa-split \
  --maps 'Iron Compass,Sunken Court,784' \
  --levels Medium --seeds 6 --threads 1 --out target/lab/many-ffa-split.json
```

Budget about 3¼ hours for the 108 games plus build time. Earlier one-thread Medium runs took about
85 seconds per 2v2, 109 per 4v4 and 134 per FFA game. Match length and machine load affect this estimate.

The split report pools both assignments and the selected levels for each format and terrain layout.
`kingdom_by_map` in the JSON and the Markdown table give Kingdom wins divided by games with a winner,
with a descriptive 95% Wilson interval. In FFA each game contributes one winning seat, with a fair Kingdom
share of 50% (four of eight seats). Draws and timeouts count as undecided. With zero decisions the rate and
interval are null. The game record points to the cell with its actual seat assignment. A null cell `map_seed`
means the game's `seed` generated the terrain.

The main JSON records each game's cell, seed, side, completion flag, winning team, final tick and timeout.
The format totals pool all maps, selected levels and, for `idle`, both members of each pair.
The Markdown summary on stdout and the main JSON repeat byte for byte. Measured durations vary between runs.
The timing JSON gives the slowest individual `World::step` in nanoseconds with its cell, seed, tick and idle flag.
The p99 is the nearest-rank percentile of **all ticks** in the format, measured in whole microseconds.
Only timings taken with `--threads 1` are comparable.

- **Reinforcement.** Each building `Event::Attacked` with another living ally opens an episode. The sim throttles
  alerts within 480 pixels over 12 seconds. An answer requires the same armed unit of another living allied seat
  to cross from outside to within 12 tiles of the alert after it fires, up to and including tick 30×N.
  The denominator counts episodes answered or observed through the deadline. Unanswered episodes cut short by
  game end or cap are reported as censored. Latencies and their pooled median are in ticks. An episode is
  **answerable** when, as the alert fires, three or more armed enemies stand within 12 tiles of it and a living ally
  has none within 12 tiles of its own buildings: the table under the totals gives the answerable episodes answered,
  with a 95% Wilson interval, and the idle format the answerable episodes on its focal seat, the idle and computer arms
  apart (`focus_answers` in the JSON).
- **Convergence.** Each AI wave counts once. Two waves from different allied seats overlap if both have arrived
  at the same `target_seat` while both are still out, including a wave's final observed tick. The lab checks
  the sim summary at wave ends and at the cap. A wave with no arrival by game end or cap counts as never arrived.
- **Idle targeting.** For each enemy seat, the first launched wave supplies one target if it arrives. Later waves
  never replace it. The table compares the share of arrived first waves hitting the focal seat in each arm,
  with numerator, denominator and descriptive 95% Wilson intervals. JSON also counts all enemy seats in the
  stratum and records each first launch and target. Strata use initial squared base distance in tiles, whether
  the focal seat is nearest or tied nearest, its partner status (`attacker ^ 1`), and whether `foe_of` picks it.
  Partners are allies in consecutive 4v4 teams, so the partner stratum is empty for these games.

### Native map sheets

Append `--map-sheet FILE` to a lab run. Combine it with `--prices FILE` to change both the map and the economy.
The launcher reads both paths relative to the caller. For example, this sheet requests the same starting gold in
every mine, a protected natural and a contested center.

```json
{"gold_per_mine":6000,"natural_distance":[26,32],"natural_pocket":true,"rock_threshold":0.7,"chokes":1,"center_field":"on","duel_starts":"adjacent"}
```

| Field | Meaning |
| --- | --- |
| `gold_per_mine` | Absolute integer gold, 0 through 2,147,483,647. Sets both remaining and initial gold on every final mine after kind modifiers. |
| `natural_distance` | Inclusive nonnegative `[min,max]` in tiles, measured from the starting HQ center to the nearest expansion clearing center. Each other site must be beyond the upper bound. |
| `natural_pocket` | `true` encloses the natural mine and HQ room with rock and one three-tile pass toward the main. `false` leaves the natural open to ordinary terrain generation. |
| `rock_threshold` | Absolute noise cutoff in [0,1]. Higher values leave more open ground. The cutoff stays fixed when requested. Omit it to use the map kind's cutoff and ordinary connectivity retries. |
| `chokes` | Nonnegative integer number of extra three-tile passes **per start**, placed in symmetric sets on unreserved ground. One set on an eight-start map has eight passages. Counts cover these added passes, independently of pocket mouths and incidental gaps in noise rock. |
| `center_field` | `"on"` reserves the center mine ring, including on EtherStorm, where it takes the center shaft's place. `"off"` omits the field. Omission keeps the 55% draw on eligible kinds. |
| `duel_starts` | `"adjacent"` or `"across"` on a four- or eight-start map with two seats. Seat 0 takes the ring index given by `side`. Seat 1 is one step or half a turn away. |

The staged map binary is reusable across map sheets with the same price treatment. An empty map sheet uses the
original generator, RNG order and report format. A gold-only or seating-only treatment also preserves the terrain draw.

Before games begin, the runner surveys each distinct map, size, seed and side. It checks starting footprints,
a legal HQ site at each occupied start's natural, walkable access to every start and mine, pocket walls and mouths,
and the realized choke passages. The HQ-to-HQ path is the shortest four-neighbor walk in tiles between two
walkable HQ edges with both buildings and all mines in place. Infeasible maps are listed with the reason and
skipped in every matching cell. A skip contributes neither a game nor a timeout.

Treated batch JSON includes `map_sheet.manifest`, the pinned revision, `realized` values and `skipped` seeds.
Each realized entry gives natural distances in seat order followed by unused starts, choke count per start and in
total, final threshold, center-field presence, pocket exits per natural, active HQ top-left tiles, gold per mine in node ID order, and
`hq_path_tiles`. The Markdown shows the measurements and skips. Default output goes under
`target/lab/maps/<hash-of-both-sheets>/`. For the paired rush-distance check, run from the workspace root.

```sh
for starts in adjacent across; do
  nice -n 15 npm run lab -- report --map-sheet "crates/endfall-lab/maps/$starts.json" \
    --sizes 128 --levels Medium --no-mirrors --no-cross --seeds 1 --cap 0 --threads 1
done
```

On Standard 128, seed 1, side 0, the HQ-to-HQ walk measured **133 tiles adjacent** and **200 tiles across**.

### `report`

The default batch (Stelian, Nov 13: the main rows), on two-player 96x96 and 128x128 Standard maps:

- Easy and Medium each against itself, in four matchups: Kingdom vs Expedition, Expedition vs Kingdom, and the two
  mirrors;
- each level against each higher one on 96x96, the menus' Hard included (`Kind::Cross`: Medium against Easy, Hard
  against Easy and against Medium: the ladder's steps), every pairing of the peoples, the higher level in either seat.
  Hard is the menus' Hard, the sim's level 2 since Nov 13; the sim's level 3 is "Hard3" ("Brutal" reads as it).

That is 40 cells, 10 seeds each (seeds 1 to 10), with a 30 game-minute cap: 400 games, about 25 minutes on 3 threads.
A game still running at the cap is a timeout: it is reported, not counted as a win.

**Screen, then confirm on fresh seeds.** Each game is seeded by its cell and seed, so the same cell and seed is the same
game in two builds, and `compare` matches them seed for seed. Screen a change on 10–12 seeds against the same seeds of
the baseline (`--seeds 12` on both), then confirm what moved on 30 fresh ones (`--seeds 30 --seed-start 101` on both):
a screen's flag picked from many matchups is a lead, and seeds it was not picked on say whether it holds. A 10-seed
screen also compares with a 30-seed baseline from seed 1, on the seeds both played.

| Flag | What it does |
| --- | --- |
| `--quick` | a small batch (96x96, Medium and Hard and the ladder between them, 3 seeds) |
| `--seeds N` | N seeds in every cell (1 to N) |
| `--seed-start S` | the first seed (1): `--seeds 30 --seed-start 101` plays seeds 101 to 130, fresh for a confirming batch; the JSON's batch says it (`seed_start`) only when not 1 |
| `--cap MIN` | the timeout, in game minutes |
| `--sizes 96,128` | map sizes (96 or 128) |
| `--maps OpenPlains,Labyrinth` | other map kinds, added to Standard |
| `--levels Easy,Medium,Hard,Hard3` | the levels played ("Brutal" reads as Hard3) |
| `--ladder` | each level against the one below it too, each race a mirror, the higher level in either seat |
| `--no-cross` | without the cross cells between the levels |
| `--cross-every-size` | the cross cells on every size of the batch, not 96x96 alone: `--sizes 128 --cross-every-size --no-mirrors` is the ladder's steps on 128x128 |
| `--no-mirrors` | each level's Kingdom against the Expedition alone, without the two mirrors: half the games, and the same games in those cells |
| `--threads N` | parallel games (default: every core); the JSON is the same whatever N |
| `--length-band 10-15` | Medium's aimed median length, in minutes (reported, not gated) |
| `--out FILE` | where the JSON goes |

The same commit and flags give a byte-identical JSON file: games are seeded, results are sorted by cell and seed
before anything is written, and the wall-clock time appears only in the stdout header.

### Reading a report

Every win rate comes with its 95% Wilson interval: 55% (33–75%) from 20 games means the truth could be anywhere in
that range, 50% included. A cell's rate is the Kingdom's in Kingdom vs Expedition, the first seat's in a mirror, and
the higher level's on the ladder.

The target checks print PASS or WARN. They are signals for a person, not gates (the command always exits 0):

- **Kingdom vs Expedition** at each level above Easy and each size (both seat orders pooled) PASSes within 35–65% (the
  guardrail; 40–60% aimed). Easy is reported in the tables, not gated.
- **Hard beats Easy decisively on 96**: Hard wins 90% or more of all its games against Easy, and the median length
  (timeouts counted at the cap) is 15:00 or less. **Hard against Medium ends on 96**: 5% timeouts or less. **Medium to Hard, a step not a wall**: Hard wins about
  75–90% of its games against Medium (the PM, Nov 13).
- **The Kingdom ahead in short games, the Expedition in long ones** (below), at each level above Easy.
- **A mirror** WARNs when its interval leaves out 50%: the seat or start position matters.
- **The ladder** (with `--ladder`) WARNs when a level beats the one below it less than 70% of the time.
- **Timeouts** WARN when more than 5% of any cell's games hit the cap; Easy against Easy is counted apart, reported
  and not gated.

**Game length** (a table after the checks): each level against itself per size, the median of the finished games and
the timeouts beside it. Reported, not gated. **Between the levels**: each cross pair's higher-level wins and median
length, pooled and by the peoples (the ladder's steps: a step near 100% while the one below is gentle is a cliff).

With 10 seeds a cell, a single cell's interval is about ±30 points: per-cell figures rarely mean much alone. The
pooled checks (about 20 games per level and size for Kingdom vs Expedition, 80 per Hard cross check) carry the signal.
And with many checks, some WARN by chance: a 95% interval misses the truth one time in twenty, so among the default
batch's 8 mirror checks a stray WARN can come. A WARN that repeats with `--seeds 30` is worth a look.

The key figures block is the Balance reports database's fields (Notion), one per line, ready to copy. "More
Markets/turbines at 5:00 won" is the snowball check: of the decided games (all maps) whose seats held
different numbers of finished buildings that pay by themselves at 5:00 (the Kingdom's Markets, the Expedition's Wind
turbines: `World::payers`), the share the seat with more won. Each cell's table gives their mean per seat at 5:00 too.

What a game records: units trained (not the starting workers) and lost, and buildings finished (not the starting
headquarters) and destroyed, both by kind (a construction site the AI cancels is counted apart, not as lost); gold
mined and spent (the sim's `ledger`), and the bank and gold mined at 2, 3, 5, 8, 10 and 15 minutes; peak supply; the
sim's own stats; the paying buildings each seat held at 5:00; the first attack and the mines that ran dry; and each AI
seat's hands (`hands`: actions charged, the most in a minute and a second, orders refused when due or forgotten, and its
first order at an enemy, `first_hostile_tick`).

### The AI styles

Each AI seat draws a style at its first turn (PRD: AI styles and the level ladder; `endfall_sim::data::style`):
Pressure, Timing or Boom, weighted per level (Easy never Pressure), with a leaning unit and, on Easy, its army cap and
the time it climbs to the mid tier. Each seat's style and leaning unit are in its record (`style`, `focus`). "The AI
styles" gives, per level, opponent level and style, the seats' wins of the decided games pooled, by size and by people,
with their games and timeouts. **Style parity** (a target check per level and opponent) PASSes when every style with 10
decided games or more holds 50% in its interval against its own level, and the pooled rate of that level's seats across
the levels (not where that rate is under 3% or over 97%). A seat with a lab plan (`plans`, `bets`, `tiers`, the turtle)
plays its plan, no style.

### A human's opening

The AIs spend every coin at once, so the gold checks never show what a person feels. `report` also plays a plain
scripted player alone (no AI, no foe moving), three map seeds a people and size: workers to its crew, supply when
short, a production building from 1:00, a second once the first stands, then units from each, one at a time, saving
for the first thing it cannot pay for (human.rs). Over 2:00-6:00 it gives the bank (median, most), the share of the
time it waits for gold and the share of its production buildings' time busy, then its bank each minute to 8:00. The
target (the PM, Nov 13): one production building kept busy or a second one built, not both, and no bank piling up.

### The Kingdom by game length, and the top tier

**By game length:** the Kingdom's win rate against the Expedition (both seat orders, all maps, timeouts
left out) in three bins of the game's length: under 10 minutes, 10 to 15, over 15; per level and size, and per level
pooled over the sizes, each with its 95% interval and its games. The design target is the Kingdom ahead in short games
(about 55–65%) and the Expedition in long ones. Two target checks per level follow it: "the Kingdom ahead in games under
10 min" PASSes on a rate over 50%, "the Expedition ahead in games over 15 min" on one under 50% (point estimates: with
few games in a bin, read the interval).

**The top tier:** per people, level and size (each level against itself), the median time of the seat's first
top-tier unit (the Kingdom's first Knight or Cannon, the Expedition's first Android or Rover) and of its first of each
tech building finished (the Blacksmith, the Stables and the Workshop; the Lab, the Uplink and the Portal), over the
seats that got there, how many of all beside it. The target is the first top-tier unit at about 8–10 min. Each seat's
record holds the tick of its first unit trained of each kind (`first_unit_tick`) and its first building finished of
each kind (`first_bldg_tick`).

### `compare`

```sh
git checkout main && npm run lab -- report --seeds 12        # target/lab/report-65e24be.json
git checkout my-change && npm run lab -- report --seeds 12   # target/lab/report-1a2b3c4.json
npm run lab -- compare target/lab/report-65e24be.json target/lab/report-1a2b3c4.json
```

**Paired (the default when both reports played some of the same seeds).** Every report keeps each game's seed and
winner (`records`), so `compare` matches the two builds' games seed for seed. A **unit** is a matchup's seed with both
seatings pooled (Kingdom vs Expedition and Expedition vs Kingdom on seed 3 are one unit of two games; a mirror at one
level is its own matchup, a game a unit). Per matchup it prints:

- **Changes, A→B**: the outcome transitions of its paired games for the side the rate counts (win→loss 6, loss→win 1,
  win→timeout 1, ..., and how many stayed the same);
- **A** and **B**: that side's wins of the paired decided games;
- **the paired change** with its 95% interval: each unit's change is its games' mean change in score (a win 1, a timeout
  1/2, a loss 0), and the interval is a **paired bootstrap** over the units (10,000 resamples of the units, from the
  lab's own seeded RNG, so the same reports give the same interval);
- **p**: the exact **sign-flip test** over the units (with no effect, each unit's change is as likely flipped; the
  p-value counts all 2^n sign patterns exactly; with one game a unit and no timeouts it is McNemar's exact test);
- **beyond noise** when the interval excludes 0 *and* the exact test agrees (p < 0.05). The bootstrap alone is too
  sure with a few changed seeds (two seeds of two that both flipped give an interval of a single point); the test is
  exact at any size, and the interval says how big the change is.

Then each seating's cell as before (rates of all its games, median length, timeouts), for reading, not testing. Seeds
only one report played are left out and counted at the top (a 10-seed screen against a 30-seed baseline: paired on
seeds 1 to 10). A matchup with no seed in common says so. Different batches (seeds, cap, maps) are called out at the top, and only the
cells both reports have are compared; cells in only one are listed.

**Unpaired (the fallback, labeled).** When the reports share no seeds, or one has no per-game records, each cell's two
rates are compared by their own 95% intervals: **bigger than noise** when they do not overlap. That ignores what the
same seeds would show: before the paired test, Hard on 128 went from 7 Kingdom losses of 23 to none on the same seeds
and the unpaired check called each seating within noise (paired: +29 points, +17 to +42, p 0.008).

A worked example, the AI's Uplink-first rework (`before-4250d6a.json` against `after-0ca866e.json`, 12 seeds):

```
| 128 Standard: Kingdom Hard vs Expedition Hard, both seatings (Kingdom wins) | 12 | 70% of 23 | 100% of 23 | timeout→win 1, loss→win 6, loss→timeout 1 (16 same) | +29 pts (+17 to +42) | 0.008 | **beyond noise** |
| 96 Standard: Kingdom Hard vs Expedition Hard, both seatings (Kingdom wins) | 12 | 77% of 22 | 96% of 23 | win→loss 1, timeout→win 1, loss→win 5 (17 same) | +19 pts (+6 to +33) | 0.062 | within noise |
```

The 128 matchup moved: seven seeds one way, none the other. The 96 one is a lead (its interval excludes 0, the exact
test does not quite agree): confirm both on 30 fresh seeds (`--seeds 30 --seed-start 101` on both builds). Then look at
what changed: the unit mix in each report's tables says why.

### `sheet`

One row per unit of both races, base stats with no upgrades: cost (gold), supply, build time, hull, shields, armor,
speed, range, cooldown, damage against ground and air, splash, and the derived figures:

- **DPS**: damage over the time between shots *as the sim fires them*. A cooldown counts down by whole 30 Hz ticks,
  so 0.8 s fires every 25 ticks (0.833 s).
- **Effective HP**: hull plus shields. Armor then comes off each hit on the hull, at least 1 still landing.
- **DPS / cost** and **DPS / supply**: the better of its two DPS for the money and for the supply.
- **Lanchester efficiency**: DPS x effective HP over the cost squared. For the same money, an army's strength in a
  straight fight grows with the square of its numbers.

The time-to-kill matrix runs shots one on one through the sim's own `absorb` and `hull_loss` (shields first, then
armor off each hit, at least 1). A test checks it against real fights in the sim.

The sheet is a heuristic. Range, speed, splash, healing, overkill and pathing change real fights, which is what
the duel matrix (`crates/endfall-sim/tests/gameplay/balance.rs`) and the report measure.

### `plans`

Games where each AI seat follows a plan drawn at random (PRD: the balance lab: plans). A plan is Medium's tuning with
three settings drawn uniformly: the workers it aims for (`harv`, 8 to 20), its first wave's time (`first`, 2:00 to
7:00) and when it expands (`expand_at`, 3:00 to 12:00, or never in one draw in five). It also carries two coins: a
**placebo**, which changes nothing, and a **planted** coin, which raises the seat's income 10% only in the control run.
The plans come from the lab's own seeded RNG (`--seed`), never the world's, and reach the AI through
`World::set_ai_plans` (the sim reads every AI number through `World::tuning`). The menus' AI is untouched.

The batch plays 96x96 Standard and OpenPlains (`--maps`), each in four seatings: the Kingdom against the Expedition both
ways, and both mirrors. Game *i* takes the map *i* mod the maps, then the seating, then a map seed, and two fresh
plans. Flags:
`--games N` (2,000; 1,000 with `--plant`), `--maps`, `--seed S` (1), `--plant`, `--check N` (200: the direct check's
setups), `--first-max M:SS` (7:00: the latest first wave drawn; the bins stay 1:15 wide, so 12:00 makes eight, and
the other settings draw the same values as with the default), `--cap MIN` (30), `--threads N`, `--out FILE`. The JSON is the same bytes for the same commit and flags, on
any platform (the model's `exp` and `log` are libm's).

**The model** is a logistic regression of "the first seat wins" (timeouts left out and counted) on each setting's
difference between the seats: workers and the two times in standard deviations of a seat's draw, "never expands" and
the coins as 0/±1. The seating and the map are controls. A seat that never expands takes the expanders' mean
expansion time, so "never expands" carries that difference alone. Reading it:
- **A coefficient** is the change in the log-odds of the first seat winning per unit of the difference. A positive
  coefficient means more of the setting than the opponent helps. "Beyond zero" means its 95% interval excludes zero.
- **Importance** is the log-likelihood lost when a setting's columns are dropped and the model refitted. It ranks the
  settings by how much they explain.
- **The correlation matrix** of the settings' columns should be near zero: the draws are independent by design. A
  large value means something is wrong with the drawing.
- **Win rate by setting** bins a seat's own setting against whether it won (each finished game counts both seats),
  overall and in short and long games (split at the median finished length). An effect may not be a straight line:
  too few workers and too many can both lose. The bins show the shape the coefficient averages away.

**The controls** show the method works:
- **The placebo** should hold zero in the main batch. A sound method puts it outside zero about one run in twenty (the
  model's tests check that on null data at 400 and 2,000 rows), so rerun with another `--seed` before doubting the
  method. Outside zero again would mean the method finds noise.
- **The planted coin** (`--plant`) must be found: an interval above zero, and more important than the placebo. The
  report gives the model's average effect of the bonus on the first seat's chance, in points.
- **The direct check** plays the first `--check` setups twice, seat 0 planted and seat 1 not, with the bonus on and
  then off. Seat 0's win-rate difference, with its 95% interval (paired), is the effect measured directly. The model's
  estimate should fall within it. A pair counts only when both its games finished, and the model averages over the
  batch's finished games, so the two figures cover slightly different games.

**The first wave** (a table after the bins; `first_wave` per seat in each game's JSON): each seat's first attack
wave by its plan's first-wave bin: how many seats launched one, when (median), its army value as it launched
(median, in gold), and its result while out, the value it destroyed
over the value it lost, pooled. A wave is out from the tick its AI sends it (`World::ai_wave_of`) to the tick it has
none; what it destroyed is the enemy's units and buildings standing at its launch and gone by then (the enemy's
losses elsewhere in that time count too: early in a game there are few). It answers why later first waves win:
bigger at launch, better trades, or both.

**`--tide`** enables the simulation's tide cycle in `plans` and `report`. All playable maps are dry.
The water and tide gameplay tests exercise flooding, movement and retreat on hand-built wet terrain.

**Predictions first.** Before a run, write down which way each setting should move the win rate, and in short or long
games (the PRD's section 7). Copy the report's results next to them: matched, missed, or unclear (interval too wide).
A miss is a finding. Several big misses mean the framework needs checking before its results are believed.

### The waves (in `report` and `turtle`)

Every AI attack wave is recorded (`waves.rs`; PRD: the AI breaks a defense, R1): its value as it launched; when it
arrived (the first tick one of its units came within 8 tiles of an enemy building's edge), its value then, in all and
within 8 tiles of that unit, against the defense there (the enemy's armed units, workers left out, and armed buildings
that work, finished and powered, within 8 tiles of that unit; the table's ratio is the near value over it); its result
while out (the value of the enemy's units and buildings that fell within 8 tiles of one of its units, whenever made,
against the value of its own units lost; losses after it, survivors caught going home, are not its); and where its
units fell: on the way (before it arrived), to towers (the seat's losses to buildings grew that tick,
`World::lost_to`) or to units (or to anything without a killer, the tide's sweep). With a split wave (Hard and up) the
arrival is the first prong's. Value: gold. `report` sums them per map,
level (each against itself) and attacking people in "The waves"; `turtle` sums the plain Medium seat's waves against
the turtle by map and people. "Arrived (to no defense)" counts arrivals with nothing armed within 8 tiles: the defense
was elsewhere; the ratio's quartiles are over the defended ones. Each game's JSON lists its waves.

### `bets`

The game's core decision (Stelian, Nov 12): a player bets on an army and defenses for a short game, or on the tech
path for strong late units, and a wrong bet should lose. Three plans a side, each Medium's tuning with a few settings
moved (`bets.rs`, set per seat through `World::set_ai_plans`, lab only):

- **rush** (army first): three barracks and its first wave at 2:30, no tech building (so no top tier, no siege, no Lab
  units), no towers, no research, its expansion at 10:00;
- **defense** (towers first, then an army): six towers by 5:30 (`Diff::towers`), its first wave at 8:00;
- **tech** (straight to the top tier): its tech building at 1:00 (`Diff::tech_at`), its side's techs
  at once (`Diff::tech_from`), its vehicle bay and air factory early, the top tier mixed in early and thick (a Knight per
  two Guards, a Cannon per three, an Android per Sellsword), one barracks to start, its first wave at 9:00.

Every ordered pair of two different plans in each people's mirror (six) and every pair across the peoples in either
seating (eighteen), map seeds 1 to `--seeds` (20) on `--size` (96) Standard maps, a `--cap` (30 min) after which a game
is a timeout. The report gives, per people's mirror and across the peoples, the 3x3 of the row plan's wins against the
column plan (both seatings pooled, timeouts apart, with 95% intervals), the same in games over 15 minutes, the median
lengths, and the target checks: in each mirror, rush beats tech, defense beats rush and tech beats defense in games
over 15 minutes, each at 55–70%. `--level Hard` builds the three plans from Hard's tuning in place of Medium's (its
income, factories and waves; the plans' own settings over them): the top level's bets, as `--level Hard --size 96`.

**Expand wide and mass** (the AI rework, step 1): the owner's opening (`owner`, below: the frozen scripted
Expedition) against each of the three plans of either people, **defended** (its army gathers at the expansion, two
Sentry masts there) and **undefended** (its army at the main, an attack on the expansion left to it), both starts of
each seed: 24 more games a seed (`--no-expand` leaves them out). The report gives, per opponent people, the owner's
wins of the decided games against each plan in each variant, the defended variant's gain seed for seed (paired, as
`compare`: both starts of a seed one unit), and in how many games the foe hit the expansion within two minutes of its
finishing and in how many it fell. Three target checks: **the undefended expansion is punished** (it wins under 50%
against rush, either people's), **the defended one pays off** (over 50% against every plan), and **defending it pays,
seed for seed** (the paired gain beyond noise and above 0). Reported, not tuned for: until the AI learns to punish an
open expansion (the rework's next step) the first may well WARN. The JSON's `expand` lists each game's record.

### `owner`

The owner's opening as a frozen lab opponent (`owner.rs`, `owner-v1`; the AI rework, step 1). Stelian beats Hard as the
Expedition by expanding early and wide, adding Wind turbines, massing and attacking. The script plays that seat only
through the orders a person gives (place, queue, gather, move, attack-move), reads nothing of any AI, and keeps its plan
fixed: later AI work is measured against the same opponent, even once the AI beats it. A change to the plan is a new
version beside this one (`owner-v2`), never an edit; every record names its version (`script`).

**The plan**, a look every half second, its wants in order, saving for the first it cannot pay for:

1. a Bot from each idle finished Data center, 11 a base with a mine (at most 33);
2. a Substation when fewer than 3 grid are free and 2 more a finished Recruiting post (one rising, two with three
   Recruiting posts);
3. its first Recruiting post from 0:40, recruiting whenever it stands idle, while it saves for its expansion too;
4. its second Data center from 2:15 at the nearest free mine (the AI's rule: over 12 tiles from its main, over 22 from
   the foe's start; its builder leaves at 1:40, as a person's would, since a person builds only on explored ground); a
   third once the second stands, from 8:00 or once a base's mine runs low; a Data center lost is placed again;
5. five Wind turbines round each finished Data center;
6. a second Recruiting post once the expansion is placed, a third once it stands;
7. defended only: two Sentry masts at the expansion, on its side toward the foe, once it stands;
8. a Lab once the expansion stands and three Recruiting posts are placed;
9. from the other idle Recruiting posts a Sellsword, a Bruiser once the Lab stands while it has under one per four
   Sellswords.

Its idle Bots mine at the finished base's mine with the fewest; five move over when the expansion stands. Its army
gathers 6 tiles from a base toward the foe (defended: the expansion once it stands; undefended: the main), answers an
armed foe within 10 tiles of a building it guards (defended: all; undefended: those nearer its main than an
expansion), and **pushes** at 20 fighters at home (or at 12:00 with 10) on the foe's nearest building, then sends each
12 more. The script knows where the foe's buildings are.

`npm run lab -- owner` plays it against the Kingdom's AI at each level (`--levels`, Easy, Medium and Hard), defended
and undefended, map seeds 1 to `--seeds` (12) from both starts (the other start: the report's other seating), on
`--size` (96) Standard maps, a `--cap` (30 min) after which a game is a timeout. The report gives per level and
variant the script's wins of the decided games with their interval, timeouts and median length; the defended variant's
gain seed for seed (paired, both starts of a seed one unit); and the expansion and the push: when the expansion
finished, whether and how soon after the Kingdom first hit something of the script's within 12 tiles of it (and how
often within two minutes), whether it fell, the Bots lost there, the Kingdom's first hit anywhere, and when the script
pushed with how many fighters and their worth. **The third base** (the AI rework's bar, Dec 1: Hard contests an
undefended third within two minutes of its finishing in 60% of the games or more): of the games the script placed its
third Data center in, those where the Kingdom hit something of the script's within 12 tiles of it by two minutes after
it finished (or would have, its 80 s build after its placing, had it fallen while going up), with its interval; when
it finished, how soon it was hit, how often it fell. The script's plan is unchanged: the third is measured, not
played differently. Hard often wins before the third goes up (placed in about a quarter of the games), so run
`--seeds 60` for that row. Each game's record is in the JSON (`games`): the expansion's placing, finishing, fall,
first sighting of an armed foe and first hit, the push, Bots and turbines at 8:00, and the third's placing, finishing,
fall and first hit.

### `tiers`

Attack now or invest further (Stelian, Nov 13). Each people's tech has three layers: **basic** (the Barracks; the
Recruiting post and the Factory), **mid** (the Blacksmith and the Workshop's Cannon; the Lab, the Uplink and the Drone)
and **top** (the Stables and the Knight; the Portal, the Rover and the Android). A committer (tiers.rs `commit`, from
Medium's tuning) stops teching at its layer and goes for the foe: basic its barracks alone, its first wave at 4:00; mid
its tech building and what it opens, no Stables or Portal, its first wave at 7:00; top straight up on Medium's two
barracks, an elite queued per line unit (the Expedition's Androids and Rovers in turn), no expansion or towers, its
first wave at 10:00; **basic late** and **mid late** as basic and mid, their first wave at 10:30, past the opponent's top tier. Its opponent keeps teching: by
default the bets' tech plan (one barracks, its first wave at 9:00: a weak benchmark), with `--greedy` the greedy human
(the tech plan on Medium's barracks, two towers by 5:00, a reserve at home, its first move at 10:00), with `--steady`
the steady teching player (Medium itself, its first move at 10:00: the realistic one). Every pairing of the peoples,
the committer in either seat, map seeds 1 to `--seeds` (10) on `--size` (96). The report gives the committer's wins of
the decided games by layer and pairing, timeouts, lengths and first waves, and two checks per people on the three
layers: no dominant layer (over 65%) and no dead one (under 20%).

`trace --plans top,greedy` plays one such game traced (a plan per seat: `rush`, `defense`, `tech`, `basic`, `mid`,
`top`, `greedy`, or `-` for the level's own).

### `turtle`

A Medium AI seat that never attacks (Medium's tuning with `first` = never, so no wave launches, and no raids, since
Medium's flyers otherwise hunt the enemy's workers whatever the waves; it still builds, defends and expands) against
plain Medium, with a target loss rate above 70%. Every pairing of the peoples, the turtle in either seat, map seeds 1 to `--seeds` in every cell: 8 cells a
map. A timeout counts as not lost. The report gives the turtle's loss rate with its 95% interval per pairing and seat,
per pairing, per map and in all, with its wins, the timeouts and the median length of a game it lost. Flags:
`--seeds N` (25), `--maps` (Standard), `--size 96|128`, `--raids` (the
turtle keeps Medium's raids: `first` = never alone, the PRD's letter), `--weak` (the weak turtle: Easy's economy on one
base, the newcomer), `--attacker-level` (the attacker's level, played in the style it draws; Medium by default),
`--attacker-style Timing` (the attacker made to play that style: the newcomer check per Easy style), `--cap MIN` (30),
`--threads N`, `--out FILE`. "The
first hit" gives, of each game, when the attacker's first wave arrived, how many games were hit before 8:00, and that
wave's units (median, most): with `--weak --attacker-level Easy --maps Standard` (and `--size 96`) it is when, and with
how many, a passive newcomer first meets Easy (since Nov 13: no sooner than 7:45, and four units at most).

### `trace`

One game, a line per seat every `--every` seconds (30): its gold, gold mined, workers, finished buildings, army worth
and units by kind, its AI's wave state (`World::ai_trace`: the wave's count, whether one is out and how much of it
stands, its last wave, since when the next is ready, the enemy army it expects and when it saw it, its reserve, guards
and raiders, the enemy siege it saw) and its buildings by kind, then how it ended and each seat's style and leaning unit. For telling a stall (armies idle at
home, a wave stuck, an AI that stops building or attacking) from a grind (waves trading, both rebuilding). Flags:
`--size` (96), `--map` (Standard), `--races` (one per seat, by name or key: four for four seats), `--levels` (one, or
one per seat), `--teams 0,0,1,1`, `--seed`, `--side` (the seats' turn on the map, 0), `--cap` (30 min), `--every`.

### `early`

```sh
npm run lab -- early --levels Medium,Hard --sizes 96,128 --seeds 12 --seed-start 1 --threads 3
```

The Expedition's first eight minutes in the report's Kingdom-against-Expedition games (the same cells and seeds, both
seat orders), played to 8:00. Per level, size and Expedition opening (and all of them): each side's bank, workers, army
worth, buildings (by price, its headquarters left out) and gold mined at 2:00, 4:00, 6:00 and 8:00; the Expedition's
mean bank over each two-minute window, put down to what its AI's last turn did with its gold (`AiNotes::spend`, read by
no rule): saving (for research or its natural, its factories stopped), a price held back for a building or for its
gate's elite, short of places, every factory busy, nothing to train, no factory yet, its orders still in its hands, or
other (short of a unit's own price: gold trickling in); and its first wave by 8:00: when, its worth, the Kingdom's army
then, and why it went (`LaunchWhy`, `WaveWhy`; none when its window's end sent it). For telling where a bank floats:
slow hands, a hold for something that never comes, a worker pause, a supply block or too few factories.
