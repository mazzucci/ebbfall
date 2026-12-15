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
seat 1 the computer at the level `--vs` names, the other people. It turns the commander on at 0:00 and prints turn 1.

`step` rebuilds the game from game.json, applies the patch lines at the current tick (each reported ok, refused with
the sim's reason, or an adapter error), advances to the next wake (a `!!` stream line, or 60 game-seconds) and prints
the next turn: the patch report, the new stream lines (of the `.` state lines only the last), the header, the plan.
After turn 40 the plan plays on as it stands to a win, a loss or 30:00 (a timeout counts as a loss).

A game directory holds game.json (the setup and the wire edits applied at each turn's tick, with each turn's state
hash: a rebuild that diverges stops), turns.jsonl (each turn's text and the patches received) and result.json.

## The mock, and the report

```sh
node claude/commander-lab/lab.mjs auto target/commander-lab/m1 --mock --seed 1 [--people expedition] \
  [--turns N] [--orders "3:train 5 knights;5:attack their natural"]
node claude/commander-lab/lab.mjs report [--json] target/commander-lab/*/
```

`auto` plays a whole game with mock.mjs (a fixed opener, supply ahead of the cap, a steady army from two production
buildings, an attack at 20 idle units, then waves of 16), keeping the game live between turns. `--orders` types a
player's order at a turn; the mock's phrase matcher (`mockOrder`) knows "barracks by the east mine", "train 5 knights",
"attack their natural", "stop" and "your turn". The mock beat Easy in all 9 games of its first batch (seeds 1-8, both
peoples, 8:51 to 21:13).

`report` gives per game the result, the game time, turns used, patches accepted and refused (reasons tallied) and the
bytes of turn text (median, max, total; tokens are about bytes / 4).

## Tests

`npm test` runs test/commander-adapter.test.js and test/commander-lab.test.js (a few mock turns twice, and the rebuilt
step path against the live auto path, on seed 11).
