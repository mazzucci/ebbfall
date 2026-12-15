# Commander lab

Tunes the commander's item set and system prompt (PROMPT.md) before a real model is wired in: an agent (or the scripted
mock) plays the player's seat through plan edits against the computer, one turn per wake. The game pauses at each turn;
the player reads the turn's text and answers with JSON lines (src/client/commander/adapter.js, taught in PROMPT.md).

Needs the WASM build (`npm run build:wasm`). Long runs go under the lab lock, on disk, at low priority:

```sh
flock /tmp/claude-1000/ebbfall-lab.lock nice -n 19 node claude/commander-lab/lab.mjs ...
```

## Playing a game

```sh
node claude/commander-lab/lab.mjs new --out target/commander-lab/g1 --seed 1 [--map ID] [--size 128] \
  [--people kingdom|expedition] [--vs easy]
node claude/commander-lab/lab.mjs step target/commander-lab/g1 --patches answer.jsonl   # or --patches - (stdin)
```

`new` sets up a duel on a 128 map (a random one for the seed unless `--map` names one): seat 0 is the commander's,
seat 1 the computer at the level `--vs` names (easy, medium, hard: the menu's levels), the other people. Fixed 128 maps
for duels: 8 Iron Compass, 9 Sunken Court, 14 Stone Rings (11 is the random 128). The game seed (`--seed`) also seeds
the computer's draws, as a game link's seed does, so games on one fixed map differ by seed. Turn 1 prints an `opponent:` line
for the level and the computer's people (opponents.mjs: the sim's tuning, and medians from the balance lab's
report at 128), so PROMPT.md stays level-neutral. It turns the commander on at 0:00 and prints turn 1.

`step` rebuilds the game from game.json, applies the patch lines at the current tick (each reported ok, refused with
the sim's reason, or an adapter error), advances to the next wake (a `!!` stream line, or 60 game-seconds) and prints
the next turn: the patch report, the new stream lines (of the `.` state lines only the last), the header (starts,
your buildings, mines, enemies in sight and remembered, groups and sites, with the ids edits take) and the plan.
After turn 40 the plan plays on as it stands to a win, a loss or 30:00 (a timeout counts as a loss).

A game directory holds game.json (the setup and the wire edits applied at each turn's tick, with each turn's state
hash: a rebuild that diverges stops), turns.jsonl (each turn's text and the patches received) and result.json.

## The mock, and the report

```sh
node claude/commander-lab/lab.mjs auto target/commander-lab/m1 --mock --seed 1 [--people expedition] \
  [--turns N] [--orders "3:train 5 knights;5:attack their natural"]
node claude/commander-lab/lab.mjs report [--json] target/commander-lab/*/
```

`auto` plays a whole game with mock.mjs (the mock in site/commander/mock.js, which the relay answers from while no
model key is set; the turn text's stream, header and plan come from site/commander/render.js, as the relay's do) (workers, supply, two production buildings, a standing `produce` with supply on,
a repeating `wave` of 18 at their main, an expansion by its natural at 7:00, a `raze` of the enemy buildings it knows),
keeping the game live between turns. `--orders` types a
player's order at a turn; the mock's phrase matcher (`mockOrder`) knows "barracks by the east mine", "train 5 knights",
"keep making knights", "attack their natural", "burn their base", "stop" and "your turn".

`report` also measures how the game was played (measures.mjs): accepted edits by kind and items by type; the runner's
announced actions per minute (and the busiest minute), and the share from standing items (produce, wave, defend, hold,
rules); `!!` wakes and the share whose reply changed the plan; per place, game seconds from the first attack on it to
the first accepted change after; plan changes per minute and the longest run of turns with none.

`samples [--n 5] <dir>...` prints a few turns per game, each with its wake lines, its plan and the reply as sent with how
each line went: the first turn, the turn after the first enemy attack, the turn after the first lost fight (losses
outside our bases, or 5 or more at once), one mid-game and the last.

`report` gives per game the result, the game time, turns used, patches accepted and refused (reasons tallied) and the
bytes of turn text (median, max, total; tokens are about bytes / 4), and the sim's share of order to action: per turn
with new items, game seconds from its patches applied to the first announcement of one of its items (the runner's
`commander` event), and from there to the action carried out (`LEAD`, 12 ticks); median and p90.

## Tests

`npm test` runs test/commander-adapter.test.js and test/commander-lab.test.js (a few mock turns twice, and the rebuilt
step path against the live auto path, on seed 11).
