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

## A model as the commander

```sh
node claude/commander-lab/lab.mjs play target/commander-lab/luna-k51 --model openai:gpt-6-luna [--effort none|low|medium] \
  [--no-trace] [--turns N] --seed 51 --map 8 --vs hard --people kingdom
```

`--effort` sets the reasoning effort for every turn (default `none`: terra at `none` won both Easy games of the bake-off
with a first line at about 1.1 s); `--effort-urgent` and `--effort-background` split it: a turn with a
`!!` line (attacks, losses, failures, the hand-back) is urgent, the heartbeat and `!`-only turns background, and each
call records its `why` and effort (the report gives latency per urgency). The model sits behind a provider-neutral brain
(brain.mjs: `estimate`, `reply`), so a Claude brain can come back.

`play` (play.mjs) plays a whole game with an OpenAI text model in place of an agent: PROMPT.md is the system prompt
(`instructions`), each turn's text the next user message (without the CLI's `rules:` and `answer:` lines), the
conversation append-only so OpenAI's prompt cache holds; one streamed Responses API call a turn (openai.mjs, plain
`fetch`), its JSON lines applied through `step`. Each call goes into `calls.jsonl` in the game directory: latency to the
first and the last line, tokens (input, cached, cache writes, output, reasoning), cost and the reply. A failed call goes
into `calls.failed.jsonl`; play stops on a quota error or three failures in a row, and the game resumes where it
stopped. `report` adds the model's cost, latency per turn and tokens.

- Keys (keys.mjs): `OPENAI_API_KEY` only from `~/.config/ebbfall/openai.env` and `BRAINTRUST_API_KEY` only from
  `~/.config/ebbfall/braintrust.env` (`NAME=value`), never the environment; handed to their one client, never printed,
  logged or written, and redacted from any error text.
- Prices (openai.mjs `PRICES`, USD per 1M tokens, standard tier, short context): gpt-6-luna input 0.10, cached 0.01,
  output 0.50; gpt-6.1-terra input 1.00, cached 0.05, output 5.00 (the GPT-5.6 pair too). Cache writes bill at 1.25x
  input (30-minute lifetime, the default). Sources: https://developers.openai.com/api/docs/pricing and
  https://developers.openai.com/api/docs/guides/prompt-caching (read 2026-12-16). A model with no price does not play.
- Spend (spend.mjs): one ledger shared with the voice agent, outside any worktree:
  `~/.local/state/ebbfall/commander-spend.jsonl`, a JSON line per charge `{at, who: "lab"|"voice", run, usd, model}`
  appended in one write (atomic on Linux, no lock), summed on read. Before each call play checks the call's upper bound
  (the request's size at the input price plus 16,000 output tokens at the output price) against $45 in all, and stops
  if it would pass, or if the ledger is missing, unreadable or has a malformed line (never counted as $0). A call that
  went out but reported no usage (a timeout, a broken stream, a failed response) is charged that estimate; an HTTP
  error response costs nothing. The guard checks before each call and charges after it, so several processes at once
  can overshoot the limit by about one call each.
- Tracing (trace.mjs): Braintrust's HTTP API, project "ebbfall-commander" (made on first use). One span per game (a
  random game id, mode `lab`, the settings) and a child `llm` span per call: the turn, the reply, each line's result
  (refusals included), latency, tokens, cost and the model. Fire and forget with a 4 s timeout; a failure never stops a
  game. `--no-trace` turns it off.

The bake-off (luna and terra, two games each against Hard on map 8, seeds 51 and 52, one Kingdom and one Expedition):

```sh
for m in gpt-6-luna gpt-6.1-terra; do
  node claude/commander-lab/lab.mjs play target/commander-lab/bake-$m-k51 --model openai:$m --seed 51 --map 8 --vs hard --people kingdom
  node claude/commander-lab/lab.mjs play target/commander-lab/bake-$m-e52 --model openai:$m --seed 52 --map 8 --vs hard --people expedition
done
node claude/commander-lab/lab.mjs report target/commander-lab/bake-*/
```

## Tests

After a balance change, run `npm run build:wasm` then `npm run prompt:peoples` to refresh the marked roster in
PROMPT.md. Edit tactical advice in peoples-notes.json using the sim's stable kind keys. The commander-peoples test
checks the generated text, roster coverage and note keys on every `npm test`.

`npm test` runs test/commander-adapter.test.js, test/commander-lab.test.js and test/commander-play.test.js (model play
against a recorded stream and a fake model: no live calls) (a few mock turns twice, and the rebuilt
step path against the live auto path, on seed 11).
