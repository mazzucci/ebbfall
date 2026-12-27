# Ebbfall: architecture

The map of the code for coding agents: how the game is built: what each file, module and test is for, and CI and the
deploy in full. How the game plays (seats, teams, maps, spawning, water and the tide) is in GAMEPLAY.md.
CLAUDE.md holds the rules and the main commands; read it first. Keep this file true when you add, move or remove a file.

## Commands and tools

Every command, from the repo root (CLAUDE.md lists the main ones). `npm run build:wasm` compiles
`crates/endfall-sim` to WASM and JS bindings in `src/engine/pkg/` (dev and build run it first); the matching `wasm-bindgen`
CLI is downloaded into `.tools/` on first use. `npm run preview` serves `dist/` on http://localhost:4173.

```sh
npm run build:wasm # compile crates/endfall-sim to WASM + JS bindings in src/engine/pkg/ (dev and build run it first)
npm run dev        # Vite dev server with hot reload, http://localhost:5173 (also on the LAN for phone testing)
npm run build      # production build into dist/ (static files, deploy anywhere)
npm run preview    # serve dist/ on http://localhost:4173
npm test           # headless sim tests (node --test), no browser needed; each test times out at 2 min and the run
                   # exits once they are done, whatever they leave open (a hang fails, never stalls CI)
npm run sim        # scripted 10-minute game per difficulty on the Rust sim, prints economy/army snapshots
npm run lab -- report   # the balance lab (crates/endfall-lab/README.md): a fixed batch of AI-vs-AI games natively,
                        # win rates with 95% intervals, target checks (PASS/WARN), key figures; JSON in target/lab/
npm run lab -- many --levels Easy,Medium --seeds 10 --threads 1   # many-seat completion, tick timing, reinforcement
                        # (all alerts and the answerable ones, and on the idle seat), allied wave overlap and paired
                        # idle-seat targeting on the named maps
npm run lab -- compare A.json B.json   # two reports cell by cell, paired seed for seed when they share seeds (a
                        # bootstrap interval and an exact sign-flip test): what moved, and whether more than the noise
npm run lab -- report --seeds 30 --seed-start 101 --cross-every-size   # the confirming batch: 30 fresh seeds, the
                        # ladder's cross cells on 128x128 too; screen on seeds 1-12, decide on this
npm run lab -- owner    # the owner's opening (a frozen scripted Expedition, owner-v1) against the Kingdom's AI
npm run lab -- report --map-sheet map.json --prices sheet.json   # combine native terrain and price experiments
npm run lab -- report --prices sheet.json   # a native build of HEAD with a local price sheet, cached under target/lab/builds/
sh crates/endfall-lab/prices/screen.sh      # current, Android 450 and Portal 250/78s on 12 paired seeds at Medium and Hard
npm run lab -- sheet    # the formula sheet: every unit's numbers, DPS, cost-weighted efficiency, time to kill
npm run lab -- plans    # games with random AI plans (workers, first wave, expansion; a placebo and a planted coin):
                        # a logistic model of what wins, win rates by setting; --plant runs the planted control;
                        # --first-max 12:00 draws first waves up to 12:00; each first wave's value and result by bin;
                        # --tide (report too): the same batch with the tide on
npm run lab -- turtle   # a Medium seat that never attacks (no waves, no raids; --raids keeps its raids) against
                        # Medium (the tide's turtle row, its baseline)
cargo test         # Rust sim unit + gameplay tests (crates/endfall-sim/tests/gameplay/) + golden hashes, native, no WASM needed
cargo test --release --test gameplay   # the same gameplay suite with 4x more random-play seeds
npm run test:e2e   # end-to-end gameplay through the real UI in headless Chromium (needs npm run build first and
                   # a browser: npx playwright-core install chromium); ENDFALL_ENGINE=webkit or firefox runs the
                   # cross-engine subset there (`engines: true`; WebKit skips the
                   # menu's focus test); ENDFALL_ALL=1 runs all but the Chromium-only ones. Firefox has WebGL on Linux
                   # only with a display: it runs headed whenever DISPLAY is set (so on a desktop it takes your screen,
                   # full screen too); use xvfb-run -a npm run test:e2e, as CI does. ENDFALL_SHARD=i/n runs the i-th
                   # of n shards balanced by measured time (test/e2e/times.json: longest first into the least-loaded
                   # shard, a test not in it weighs the median; a file run alone runs its tests of that shard; CI splits
                   # Chromium over ten jobs); `d.skipUntil` fast-forwards
                   # in the page until a condition holds (prefer it to `until` for a plain wait)
node tools/stats.mjs [--help] # last seven days of anonymous game counters; CF_ACCOUNT_ID and CF_API_TOKEN (Account Analytics Read)
node tools/training-games.mjs --help # manage device approvals and read private owner recordings
npm run commander-server # the commander's relay and sign-in on this machine (port 8790, fake Google sign-in, the mock;
                         # tools/commander-server.mjs also takes --port, --daily N, --monthly-usd N, --off, and
                         # --real-model: calls on with OPENAI_API_KEY or ANTHROPIC_API_KEY from the environment);
                         # npm run dev proxies /api/commander to it
node tools/staging-signin.mjs [--sub S] # an agent's commander sign-in on https://staging.ebbfall.com/ (Access's service
                         # token from ~/.config/ebbfall/staging.env): a Playwright storage state file ("Staging")
node site/bundle-check.mjs # the fake sign-in in the staging Worker's bundle only, never the site's (CI's build job)
node tools/e2e-times.mjs <run id>... # refresh test/e2e/times.json from green ci.yml runs' e2e logs (each test's median); plan [n]: the shards
node tools/devices/smoke.mjs # the device smoke (tools/devices/README.md): local Playwright, the iOS Simulator, an
                             # Android emulator or BrowserStack's real devices
node tools/newart/unit/build.mjs --webp q90  # repack the unit art in public/art/new/ from source pictures
                                             # in the local folder set by EBBFALL_PICTURES (output is committed)
node tools/newart/bldg/build.mjs             # build buildings, heads, and rubble (requires Chromium)
node tools/newart/land/build.mjs             # build the land art (requires Chromium)
                                             # also writes src/client/gl/newland-pieces.js
node tools/icons.mjs         # regenerate public/icon-*.png (the app icons) after changing public/icon.svg (a Chromium too)
node tools/docs/crops.mjs    # regenerate the docs' sprite crops (public/docs/img/sprites/) after the art changes (a Chromium;
                             # output is committed; test/docs.test.js fails while they are stale)
node tools/docs/shots.mjs    # regenerate the docs' screenshots and gameplay clip from the built game (npm run build first; a
                             # Chromium, slow: minutes; output is committed); names run some: battles heroes controls clip
node tools/og.mjs            # regenerate public/og.png (the link preview's image) after changing the icon, the art or its
                             # wording (a Chromium too; output is committed, kept under 300 KB)
```

### Anonymous game counters

The site worker accepts beacons at POST /m (site/metrics.js), checks the exact site or itch frame origin and the
METRICS_LIMIT binding (60 per address per minute, before the 2 KB streaming read), checks the field allowlists and
writes to METRICS (ebbfall_games). Every path through the endpoint answers 204. Only the rate limiter uses the address.
The event kind is index1. The fixed blob columns are listed in site/metrics.js. Doubles 1 through 3 are map size,
seat count and team count. A computer seat takes two characters: difficulty 0–2 and h (Kingdom) or v (Expedition).

src/metrics/schema.js defines the shared vocabulary and known error prefixes (dynamic exception text can contain player
input). Play a friend's events: challenge_shared (`via`: game, after a game; now, SEND NOW), challenge_back (CHALLENGE
THEM BACK), challenge_opened (the game, on a good code: never the Worker, whose card addresses crawlers fetch too) and
challenge_live (a room from PLAY THEM LIVE); a challenge accepted is a start of mode challenge, and `end` carries its
game's mode (optional: an older copy's end has none). Never a link, a code or a name. context.js checks hosting, source, screen and input; the source is itch's frame, an AI
assistant's fixed word (schema.js `assistant`: the link's utm_source or the referring site; an assistant that sends
neither, or a visit by way of the docs, counts as direct), a source tag, or direct. counters.js sends starts and end cards per playing client,
one hide per game, and errors. AI-only spectator matches have no playing client. listeners.js handles browser failures and page lifecycle. history.js keeps the first UTC
day and the first six distinct UTC play days in base 36. It reuses endfall.games, already advanced by groupHintGame.
An error before the first start uses the bottom buckets and saves no dates.
Set `localStorage.setItem('endfall.dev', '1')` in the console to silence this device. Remove the key to count again.
OPTIONS remembers the player's switch as endfall.counts. Local/LAN builds, benchmarks and WebDriver send nothing.
What a page counts by itself (its errors, an opened challenge) is held until a person presses or types on it (the
browser's own input, isTrusted), or a game
starts (counters.js `touch`, listeners.js), then sent; at most eight are held. A crawler or link preview that runs the
page, a prerender and a visit closed while the game loads never touch it, and are never counted (December 2026: the
load errors were mostly these). A file of the page that fails is counted by its kind in fixed words (listeners.js
`elementFailure`: script, module preload, stylesheet, image, media, element), never its address; another site's file
(Cloudflare's analytics beacon, which blockers stop, or the sign-in's script) is not the game's and is not counted. The
known load messages are each engine's own words for a module or WASM that failed (schema.js).
Only WebDriver on loopback honors the test's injected window.__ebbfallTestCounters boolean.

tools/stats.mjs weights event totals by Analytics Engine's sample interval. Ends / starts compares events in the window.
A device's second start is countable once. The report shows how many second starts fell on a later day, and all later-day
starts. The buckets cannot distinguish repeated starts on a returning device for a unique count of all returning devices.
test/metrics.test.js covers the client, test/site-metrics.test.js the worker, test/game-stats.test.js the report, and
test/e2e/metrics.e2e.mjs exercises the OPTIONS switch and real beacons under Playwright.

### Private training recordings

Open `https://ebbfall.com/?training=setup` on the owner's phone. src/training/setup.js and key.js generate 32 random
bytes locally and keep their hex encoding in `endfall.training.key`. Enrollment sends the SHA-256 of the bytes.
The PM runs `pending` and compares the card's fingerprint with the first 16 hex characters after `pending:`.
Pass the matching **full 64-character hash** to `approve`. The CLI writes `allow:<hash>` in TRAINING through the
Cloudflare API. The Worker allows uploads whenever that key exists, including when its value is empty. Use `revoke`
to delete the key. Both changes take effect as KV propagates. Choosing Turn off on the phone removes the bearer and
retry queue from that browser.

At a solo end card or a concession on leaving or restarting, main.js calls src/training/recorder.js. record.js takes
the replay inputs directly from the live WASM Game (crates/endfall-sim/src/replay_inputs.rs and bot_game.rs).
`setup` holds the menu map ID, kind, size, side, map seed, optional game seed, global difficulty, computer-seat flags, peoples,
team numbers, per-seat levels and starting plans. `commands` contains the sim's ordered tick, issuing seat and numeric
wire command. Apply commands with `replayBotCommand` and plan deltas with `planDelta` before stepping their tick,
including any orders on the terminal tick. Length is in ticks at 30 Hz. The record adds the result, shipped commit,
touch or mouse and device class. The tutorial, online games, watched games, benchmarks and WebDriver are excluded.
Only WebDriver on loopback honors the injected boolean `window.__ebbfallTestTraining`.

queue.js journals up to five gzipped games in localStorage and retries on the next load. A large retry uses an ordinary
foreground fetch above the browser's 64 KiB keepalive limit. site/training.js handles the two POST endpoints.
Enrollment is limited to four requests per address per minute. The TrainingBudget Durable Object in training-budget.js
reserves up to 20 pending slots globally and 60 uploads per approved device per UTC day across Worker locations.
Pending KV keys expire in seven days. Games arrive as gzip (2 MiB compressed limit, 25 MiB expanded for KV), pass
the field allowlists in training-schema.js and are stored as JSON in TRAINING under `game:<ISO time>:<six hex>` for 90 days. Metadata contains
the eight-character device hash prefix, build, result and rounded minutes.

Set `CF_ACCOUNT_ID` and `CF_API_TOKEN` in the CLI environment. Workers KV Storage Read permits listing and
downloading. Approving and revoking devices require Workers KV Storage Write on the same token.

```sh
node tools/training-games.mjs pending
node tools/training-games.mjs approve "$hash"
node tools/training-games.mjs list
node tools/training-games.mjs get "$game_key" > game.json
node tools/training-games.mjs revoke "$hash"
```

list follows KV cursors and prints one key with metadata per line. Set `game_key` to the complete key from a list row.
test/training.test.js checks replay state hashes, gzip and retries. test/site-training.test.js covers worker storage,
limits and privacy. test/training-games.test.js exercises the CLI against a fake API. test/e2e/training.e2e.mjs
covers setup, a solo victory and Turn off. The two-player scenario in test/e2e/online.e2e.mjs checks both devices
after one leaves and the other wins.

## Rules in detail

CLAUDE.md keeps the rules short; these are the specifics behind them.

### The multiplayer rules in detail

- The sim never touches the DOM, the clock or an unseeded RNG. Randomness comes from the world's seeded
  `Mulberry32`. Order of RNG draws is part of the rules.
- Game rules use f64 with JS semantics, not fixed-point: WASM float arithmetic is deterministic on every browser
  and CPU, and libm is the same code natively and in WASM, so every player running the same .wasm agrees. Use
  `jsmath` helpers (round, sign, to_i32, hypot) rather than their Rust lookalikes, which differ at the edges.
- The sim advances only through `step()` at the fixed 30 Hz tick. Never pass a variable dt.
- Anything the player should see or hear that is not world state (sounds, toasts, explosions) is an event:
  `emit({t:'sfx'|'toast'|'burst'|'hit'|'fire', ...})`. The client drains `G.events` each frame in `main.js`.
- Player intent enters the sim only through the orders on `Game` (move, attack, gather, build, place, queue,
  cancel, rally, formation), each a `Command` applied for a seat by `World::apply` (logged and replayable). They take ids and plain numbers/strings: these are the future network commands.
  The client calls them through src/engine/core.js, which accepts entity objects and passes their ids.
- Iteration order matters for determinism: iterate arrays, not `Set`/`Map` built from object identity, and sort
  with total orderings (tie-break on `id`).
- In Rust the world is a value (`World`), so several games per page, snapshots and rollback are possible. The
  client still sees one game through the `G` mirror in src/engine/core.js.

### Conventions in detail

The gameplay these rules protect (how seats sit round a map, teams, the AI seats and their styles, map sizes and
starts, spawning, builders, water) is described in GAMEPLAY.md. The rules:

- Seats: a World has N seats (`World::seats()`), and every per-seat thing is a `Vec` indexed by seat (`factions`,
  `res`, `vis`, `stats`, `upgrades`, ...; `team` on an entity is its seat). Rules never single out a seat: fog,
  alerts, toasts, sounds and stats are per seat, events carry the seat they are for, and `is_ai(team)` is the only
  difference a seat's player makes. `PLAYER = 0`, `ENEMY = 1` are only the menu's defaults.
- Teams: `enemies(a, b)` / `allies` decide who fights, never "the other seat" (`1 - team`). A seat that is out gives
  no orders (`World::apply` refuses them). Teams enter the state hash only when not each seat its own.
- AI numbers: every AI decision reads its numbers through `World::tuning`, and every AI order goes through
  `World::ai_order`, charged to the level's profile. An AI seat's plan may come from the game
  link, and deltas and intents to it from an embedding page over postMessage (claude/PROTOCOL.md: allowed origins
  only, every message validated), in single-player games only (`Game::setPlan`, `Game::planDelta`): validated and
  clamped in Rust, refused in lockstep, never sent over the network, and recorded in replays with their ticks.
  `World::set_ai_styles` and the lab's own plan inputs (`World::set_ai_plans`) stay lab-only and are not hashed.
- Two-start habits the goldens pin stay on two-start maps only; anything new for maps of more starts is gated on
  `map.bases.len() > 2`, and AI rules for several enemies on more than one enemy still in.
- Multi-seat AI rules gate on seats and allies, never on the map (Dec 3): the team rules (ai/team.rs) play only while
  the seat has an ally still in (`World::has_ally`), and free-for-all rules (ai/ffa.rs) only in a free-for-all
  (`World::free_for_all`: more than two seats and no seat allied with another, fixed for the game, so a team game whose
  seat has lost its allies stays a team game). Every two-seat game reads neither, whatever its map's starts: a menu duel and the goldens' games are on 96x96 maps
  with four starts, where a `map.bases.len() > 2` gate would change them. This keeps the two-start goldens' intent: a
  duel plays as before, and only the 2v2 golden (`EXPECTED_TEAMS_AI`, golden.js "teams-2v2-ai") moves with a team rule.
- Positions are in world pixels (`TILE = 32`); `tx, ty` are tile coordinates; ranges and sight are in tiles.
- Walkability: every walkability check for a unit takes its `Foot` (`World::foot(kind)`, `Map::passable`,
  `nearest_passable`, `astar`, `los`); `blocked` and `nearest_free` stay class-free. Placement for the player and the
  AI goes through the same `can_place`. The tide enters the hash only when on, and on a map without water all of it
  is inert (the goldens pin that).
- Map size: the map's size is the map's (`Map::w`, `h`): index grids with `map.idx(x, y)` and `map.in_map`, never a
  constant width. The client's `MW`/`MH`/`WW`/`WH` (src/engine/core.js) are the current game's: read them where they
  are used, and size anything per-tile when a game starts (`renderTerrain`), never at module load.
- Costs are `[gold, 0]`: one resource; the second slot, once a second resource, is always 0.
- Keep files small and single-purpose; dense one-liners are acceptable in hot loops but not in rules code.
- Commit messages: imperative, one line, what and why. Do not commit `dist/`, `node_modules/`, `target/`, `.tools/`
  or `src/engine/pkg/`.
- Rust sim: f64 rules through `jsmath` helpers, no `HashMap`/`HashSet` iteration, validate ids/teams coming from JS
  (a panic poisons the `Game`), `wasm-bindgen` stays pinned with `=`.

### Player standing orders

Each local human seat can have an economy duty and a production duty. The HUD uses the bindings exported by
`src/engine/core.js`. All mutations use the local Game's player command path and return null on success or an error
string on refusal. The getters return plain objects.

| JS method | Contract |
| --- | --- |
| `dutyPreset(name)` | Returns `{version, economy, production}` for the local people. Names are `Steady` and `Greedy`. In the Lieutenant panel a preset fills both drafts. Each Assign or Update applies its own card. |
| `setDuty(kind, params, expires = null, version = 1)` | Sets or replaces one order, preserving its pause. Expiry must be a future absolute unsigned tick. |
| `pauseDuty(kind, paused = true)` | Pauses at once. Pass false to resume at the next evaluation. |
| `clearDuty(kind)` | Removes the order immediately. Existing construction and queues continue. |
| `dutyStatus(kind)` | Returns null or `{version, owner, kind, params, paused, setBy, expires, status}`. |

Kinds are `economy` and `production`. Economy takes `{workers, buffer, reserve, expand}` with a seat-wide worker target
of 4–80, 0–16 spare places, a 0–2000 reserve shared by both duties and a boolean two-base expansion switch.
Production takes `{buildings, units}`, objects keyed by the people's stable data keys, such as
`{buildings: {barracks: 2}, units: {trooper: 2, lancer: 1}}`. Counts clamp to 0–8, one Market or five Wind turbines per finished headquarters as applicable. Weights clamp to 0–10.
Omitted and zero entries give a target of zero. Setters in this version record `setBy: "player"`.

Status carries `{state: "active"}`, `{state: "paused"}`, or `{state: "waiting", reason}`. Reasons are
`needsGold`, `atSupplyCap`, `needsPrerequisite`, `noBuilderFree`, `noSpaceToBuild` and `producersBusy`. A known prerequisite carries its stable building key in `status.building`. The runtime refreshes
waiting reasons every 15 ticks. Pausing and clearing take effect on the issuing tick. Expiry clears on its exact tick.
A duty can report a blocked goal while carrying out other work. Player worker orders have a 20-second grace period.
Duty placement searches connected ground from a free builder. A duty site cut off before construction can proceed
uses the ordinary cancellation refund. Player queues take priority. The replay viewer includes terminal duty edits
at its last frame and preserves ordinary commands' original pre-step timing.

The WASM `Game.setDuty(kind, version, values, expires)` accepts a Float64Array and uses -1 for no expiry.
Economy values are workers, buffer, reserve and 0/1 expansion. Production values are a building-pair count,
that many building-index/count pairs, a unit-pair count and that many unit-index/weight pairs, indexed by snapshot
schema kind order. `Game.pauseDuty(kind, paused)` and `Game.clearDuty(kind)` use the same arguments as their JS
wrappers. WASM mutations return an empty string on success. `Game.dutyStatus(kind)` and `Game.dutyPreset(name)`
return JSON text. Wire command 20 carries owner and edit. Local replay records each edit. Lockstep refuses outgoing
duties, discards incoming ones and clears any configured before joining.

### Commander

Experimental, off by default, single player only (the sim and its bindings, and the browser client below; the relay
and sign-in are the site Worker's, `/api/commander/*`, below; no model key yet). A player talks to a model like a general; the model
answers with a queue of typed plan items for the player's own seat and edits it with small patches; a runner in the
rules turns items into ordinary orders. The player never sees the plan (the debug view reads `planStatus`). Code:
crates/endfall-sim/src/world/commander/, summary/stream.rs, stream_header.rs, groups.rs, sight.rs, commander_game.rs;
the client in src/client/commander/.

The client (src/client/commander/; Notion: "PRD: the commander", "How it should feel" and "Sign-in"):

- OPTIONS: "Commander (experimental)" beside the Lieutenant's toggle (account.js). Opening OPTIONS reads
  `GET /api/commander/config` (once a page) to know whether to offer the toggle: only where it is open to all (`allow`
  `"all"`, or none) and listed (`listed` not false); never by a link, and never kept for a device that had it on (a
  config that does not offer it turns it off, read at the page's load where it was on). Turning it on is the only way to the sign-in (a device that signed in before also asks who it is
  when OPTIONS opens, for its account rows); off (`enabled` false) or no client id, the row then says it isn't
  available yet and stays off; else `GET me`, and the sheet (signin.js) in the card in place of its list when
  nobody is signed in: Google Identity Services' button (the script loaded only then; dark, large, a pill, as wide as
  its fixed-size slot, kept hidden there until Google's frame has loaded, so it never flashes larger; the ID-token callback with the
  config's client id), locked until the required
  box ("I'm 18 or older, I agree to the Terms, and I've read the Privacy notice.": the config's `termsUrl` and the
  About page's #privacy) is ticked, an optional unticked "Send me occasional updates about Ebbfall by email.", the
  approved small print (Notion: the commander's terms and privacy wording); Google's `initialize` takes a single-use
  nonce from `GET nonce`, fetched as the sheet opens, again a minute before it expires and after a failed sign-in (the
  local server's fake credential carries it too); then `POST signin`
  (`signinBody` checks the box again; against the local server's `fakeGoogle`, on loopback only, a plain button gives
  its made-up credential and Google's script is never loaded); a player whose terms are not current ticks the box
  again and `POST terms`. Who is signed in is asked anew each time (OPTIONS opening, ON); a lapsed sign-in, changed
  terms or the relay's `auth` turn the commander off with a line saying so, and ON asks again. The relay's `notopen`
  (not open to this player yet) is final: "The commander isn't open yet.", and the commander off. The Privacy link is
  the config's `privacyUrl`.
  Signed in, OPTIONS shows UPDATES (`POST updates`), SIGN OUT and DELETE MY DATA (asked twice). The Lieutenant hides
  while the commander is on. `?commanderMock=1`: an in-page mock relay (mock.js runs claude/commander-lab/mock.mjs, the
  shared mock model), no sign-in. The CSP allows exactly Google's script (`https://accounts.google.com/gsi/client`) and
  its /gsi/ frames, styles and calls (site/cache.js `GIS`); the service worker leaves /api/ to the browser.
- In a game (solo against the computer: not online, the guided game, a watched or planned game, or the device test;
  commander.js): the plan turned on for the seat, a chip with who drives ("Commander drives" / "You drive"; no model or provider named anywhere the player sees but the terms and the sign-in's small print) and ORDER, a
  small box at the top right (Enter sends; Enter opens it from a keyboard; it closes after sending) with the other
  tools; the model's `say` lines are toasts in italics; relay errors are told kindly (transport.js `ERRORS`: the
  daily limit, not available right now, sign in again) and, before the relay ever answered, give the seat back. A
  selection with one of the player's own units sends the drive edit `[10, 0]` (ui.js `playerSelected`, from input.js,
  tools.js and hud.js); the player's orders take control in the sim; camera moves never do. A tap on "You drive" hands
  back (`[10, 1]` and a handback turn); on "Commander drives" it takes control.
- The turn loop (turns.js, pure): the stream drained each frame; a `turn` (the lines since the last as
  `commanderStream` gives them, `{tick, rank, line, groups?}`, with `commanderHeader`) at the start, on each `!!` wake,
  every 60 game-seconds without one, at once on a typed order (`typed`), and on a hand-back; none while the tab is
  hidden (kept for the next). Each relay `line` is applied as it comes (adapter.js with the header of the turn it
  answers and the plan now, then `planEdit`); after a turn's `done` its `results` (`{line, ok, reason?}` per line).
  The link: a socket that drops (a phone in the background, a blip, a deploy, an idle link cut on the way) is opened
  again for as long as the game lasts, the same game id resumed (never counted again), backing off 0.5, 1, 2, 4, 8, then
  10 s, and at once when the page is back in view or online (a start that never answers hands the seat back after 3
  tries); a ping every `pingS` (the config's, 20 s; the game object answers it without waking), and nothing heard for
  2.5 of them drops the link to open it again. Every edit lands once: the relay numbers its lines and dones (`s`) and,
  on a hello that says the last it had (`seen`), sends again what came after; this side skips any it had; `ready.turn`
  (the relay's last turn) says which unanswered turns go again (the relay answers a repeated number `done`). Orders
  typed while the link is being made or made again wait (at most 5) and go once, in order. `auth`, `limit`, `cap`,
  `off`, `notopen`, `terms` and `maxtime`, any refusal at hello and a socket the relay closed with its own code
  (4000-4099: another tab took the game over) stop it; `abandoned` (4100) reconnects; a `busy` turn or a later `proto`
  is survived. The dot on the chip (net.js): green when connected, amber "Connecting…", "Reconnecting…" or "Paused",
  red with each refusal's own reason ("Daily limit reached", "Commander unavailable", "Signed out", "New terms to
  accept", "Not open yet", "In another tab", "Game time is up"), never "not connected"; a tap shows the state, the
  relay's words, the last connected time and RETRY or PLAY HERE where they help. An abandoned game stops costing
  (guard.js, the config's `hiddenS`, `idleS`, `idleGraceS`): a tab hidden that long, or no tap, click, key or word for
  `idleS` while the commander drives (then "Still there?" for `idleGraceS`), pauses the game and sets the link aside
  (closed as "parked", nothing sent) until the game runs again, the same game. Leaving the page (`pagehide`, never
  unload) closes the link as "leaving" and sends a bye (`POST /api/commander/bye {game}`, a beacon); back from the
  back-forward cache it resumes; a refresh's hello carries `prev` (this tab's last live game) so the relay counts it as
  the same play. (The relay's half of `terms`, `maxtime`, `abandoned`, `prev`, the bye and the config's timings comes
  with the relay's own change; until then the client sends them and reads them when they come, and uses its defaults.) Turns stay within the relay's
  limits (400 lines, 1000 characters a line, 64 results with every refusal kept). The model may not turn the plan on
  or off, nor take control back (`drive {1}`) but in answer to a typed order ("your turn"): refused in its results.
- Voice (mic.js, voice-run.js; the voice layer in commander/voice/, the relay's call in site/commander/voice.js):
  a mic toggle beside the chip, offered only when the config says `voice: true` (and never in an in-app browser:
  Instagram, Facebook, LinkedIn, TikTok and Android web views get "Voice needs your browser: open this page in Safari
  or Chrome." instead). An open mic: tapped on and off, off at each game's start. Its first tap opens the game's audio
  and primes the voice's <audio> inside the gesture (iOS), then loads voice-run.js (about 12 KB gzipped, its own
  chunk). On: getUserMedia with echo cancellation, noise suppression and gain control; the WebRTC offer to `POST
  /api/commander/voice/call` (the relay makes and meters the call); the announcer off and the page's audio session
  play-and-record (iOS) meanwhile; the game's sound at OPTIONS' "battle sound while talking" while the mic is open
  (audio.js `battle`, 15% by default, remembered: echo cancellation leaves enough of a loud battle on laptop speakers
  for the voice to take it for words), nothing lower (the voice writes), all back when it closes; the mic's applied
  settings logged once (`micSettingsOf`, never the device). Speech in, text out (Stelian, Dec 16): the session writes
  text, never audio (the relay hangs up a session or a response priced as audio), and each reply is one line in a
  bubble beside the commander's head (bubble.js, bubble.css: it fades after 5 s, a warning after 8 s; a tap on the head
  shows the last five lines). Terse, enforced (voice/terse.js): an acknowledgment 2 to 5
  words, an answer one short sentence, narration of checking taken out, the model's text shown only for a turn the
  player started; a warning ("Under attack at your main base.") bold, with a minimap ping at its place and a short
  synthesized cue (audio.js `cue`). In the language the player last spoke (voice/lang.js: English or Romanian, the
  game's names in English), the app's own lines too: the model is told when it changes (a system note, `langNote`,
  and `reply_in` in a details result: the session's instructions alone were not enough live), the transcription
  hinted with both languages and the game's words (never a fixed language); the voice's own orders (stop, cancel,
  train, hold, your turn) always show the app's acknowledgment, never the model's words. As the prototype's runner: the player's speech bumps the gate's
  epoch, its end asks the voice to answer; `stop`, `cancel_last` and the direct orders
  (train, hold, your turn) go through the gate; `dispatch_order` is a typed turn with `spoken: true` on the game's
  socket, whose answer lines go through the gate too (one batch per order, so "cancel that" takes them back); a call
  the voice made without a word gets the app's acknowledgment (`ackFor`); the stream's headlines go to it as silent
  news, our losses and attacks shown as warnings; the echo guard drops calls made by the game's own words. Refusals
  (409 busy, 429 a cap, 503 off, auth, not open) and the call's own end (a hang-up: the data channel closing; a lost
  link: the connection failing) each get a line under the bar. The mic is let go (its tracks stopped, the call
  closed) when tapped off, at the game's end, on sign-out or the commander turned off, and when the page is hidden.
- The commander's character (Stelian, Dec 17; characters.js, the manifest: the only place the art is named): the
  player's side picks it, the Kingdom's Strategist (a wizard; his light the gold crystal) or the Expedition's Cube (its
  light the cyan lens). A small frameless head (public/commander/<name>-<56|84>[@2x].webp: 56 px under a finger, 84 px
  on a desktop, a `srcset` for the pixel ratio; one soft drop shadow) at the battlefield's bottom right, just above the
  HUD (over the command card where the HUD floats; over the map's corner above a narrow window's band), so it never
  covers the command card, the minimap or the order box; the bubble to its left (above it in a narrow window, clear of
  SELECT, HOME and ARMY), the history above; on a short screen the head steps aside while the order box or "Still
  there?" is up. Its states are
  drawn in code at its glow point (measured on the art, as shares of the side, the lit shape's box: the glow may spill
  past the image): idle, dim, a twinkle or a blink now and then; listening (the mic live), brighter, breathing, the head
  leaning toward the bubble; speaking (a line shown), pulsing; a warning, one bright flash. A gentle pop-in at each
  game's start; the first game with voice on a device (`endfall.commanderGreeted`): "Tap the mic and give me your
  orders" (Romanian where the browser's first language is), never in the history, and the mic pulses once. The cursor
  (cursor-art.js) is drawn in code in the same light, on a canvas at the pixel ratio with a thin dark outline (grass and
  sand): the Kingdom's gold spark with a trail and magic sparks, floating above its hot spot; the Expedition's cyan
  ring, pulsing 18 to 24 px while it moves, a core dot at the hot spot, a ripple on a click; each click on the map also
  leaves a ground ring in that light.
- Visible play (play.js, choreo.js): each `commander` event, while the commander drives, is made as a player makes it,
  through the real HUD, its steps sharing the action's lead (the sim's `lead`: the last click as it lands). A drawn
  cursor (plain DOM on a layer of its own over the page, never the real mouse; a caption on a desktop, "Train Guard")
  selects for real: a selection box round the units, or a click on the building (`setSelection`: the rings, the panel
  and the command card show them); then it presses the command card's button (Attack, Hold, the unit to train, the
  research; for a build, Build, the second page if needed, the building's button) with the press shown on the card;
  then it clicks the target: the game's own order ripple (fx.js `marker`, the player's colors), or for a build the
  renderer's ghost carried to its tile (`commanderGhost`); a move, gather or repair is a right click. A repeat (the same
  building or units already selected: standing production) is the button alone. Never over a selection the player
  made in the last 4 s, nor over an order or a placement the player armed; the commander's selection is lent (ui.js
  `lent`, `orderSel`): a tap or a click on the map selects what it hits, as with nothing selected, and its card's letter
  keys order nothing, while a tap on its card's buttons is the player's order. An action replaced before its last click
  (the next one announced that tick) is finished at once (its ripple, its press, a build page closed). The commander's
  selection and build page are let go when it stops or the chip takes control, and one the player used for an order
  (taking control) stays theirs. The
  camera (camera.js) eases toward each action outside the view's comfortable middle (a critically damped ease with a
  top speed: no whip-pans), lingers after a pan, pings the minimap first for an urgent one off screen (an attack, or a
  `!!` in the last 15 s), and keeps its hands off for 4 s after the player moves the camera (any pan or zoom, or a
  finger or button down on the map). `?commander=debug`: the plan's queue in a small panel.

- Edits only enter the log, as wire command 21 (`Command::Plan {owner, edit}`), like the duties' 20. The runner gives
  its orders through the ordinary checked `execute` path, never `apply`. Nothing runs, draws randomness or enters the
  state hash unless a seat has the commander on (`hash_commander` hashes only those): the goldens are untouched.
- On and off: an edit turns it on or off for the issuing seat, a seat no AI plays, never during a replay or online.
  Turning it on clears the seat's duties; duties are refused while it is on. Lockstep refuses outgoing plan edits, drops
  incoming ones and clears every plan when the game goes online, all through one predicate, `Game::may_carry_plans`
  (a later step allows a referee-hosted lockstep seat there).
- One driver at a time: the commander or the player, one hashed value per commander seat. Turning it on, the commander
  drives. Any ordinary command `World::apply` takes for the seat (every one but a plan edit, a duty edit, Concede and
  the tide's retreat setting; carried out or refused) takes control for the player at once, as does the drive edit `[10,
  0]` (the client sends it when the player merely selects something; selection is client-only; camera moves never take
  control). Taking control drops the announced action and fails every item under way ("control taken"; standing rules
  and waiting items stay); units keep their orders, nothing is stopped. While the player drives the runner gives no
  orders; edits are still taken and the stream flows. The hand-back is `[10, 1]` (a "Commander drives" chip, "your
  turn"): the stream's `!!` "your turn: the commander drives" wakes the model to replan from where things stand (a
  hand-back while the commander drives already changes nothing and says nothing).
- Visible play: on its turn (every `RUN_EVERY`, 5 ticks) the items bid, each for its next action, and the runner
  announces the most pressing one: first a one-off item's first action (a build, train, research, move, attack, gather,
  build by a mine or raze that has announced none yet), the oldest edit first; then urgent standing work (a wave's
  launch, a defense going in); then routine upkeep (units walked home, produce, rally points, scouting sent again,
  holds) in queue order; a background item's last. The rest drop and bid again next turn, so a new order goes out within
  one turn of the action in flight landing. The announced action is `Event::CommanderAction {team, item, kind, key,
  units, x, y, tile, at}` (drained by `drainEvents` as `{t: "commander", ...}`: what a client needs for a cursor gliding
  there, a selection box, a right-click ripple or a building ghost), charges it to the hands (once an action, whatever
  its steps), and carries it out `lead` ticks later: `LEAD_BASE` (6) plus `LEAD_STEP` (7) a step a player takes to give
  it (a train, research, move, gather, repair or hold 2 steps: 20 ticks; an attack 3: 27; a build 4: 34, 1.13 s; a
  produce item's train is a repeat, the button pressed again: `REPEAT_LEAD`, 13), checked again then: an action whose
  item is gone or ended, whose units all fell, or that the world refuses (no gold, the spot taken) drops, changing
  nothing, and its item tries again. One action in flight per seat: with the turn's cadence one to two a second at most
  (some 45 to 80 a minute), each watchable step by step. The pending action is commander state, hashed while on (the
  commander off: nothing announced, the goldens unchanged).
- Hands: actions are charged when announced to the Master profile (`PROFILES[3]`: 150 a rolling minute, 3 a second); an
  order to a group is one action. (The AI's hands scheduler lives in an AI seat's brain with its delay, attention and
  lapses: the commander keeps only the budget.)
- Items (at most 32; each `{id 1..65535, when?, body}`): `build {kind, tx, ty, builder?}` (the nearest free worker
  without one; the same `place_refusal` as the player; done once its crew went back to mining), `train {kind, count
  1..50, at?}` (two deep at a building, never cancelling the player's entries; each unit bought as soon as its gold is
  there, done once all are queued; a batch under way keeps its wait for gold from unit to unit, so produce, which yields
  to a spend item after 20 s, yields to it at once after its first unit; its buildings full, it waits "busy" and produce
  does not yield), `research {upgrade}`, `move {group, x, y}`, `attack {group, enemy id | area, r?}` (an enemy's death
  counts only if the seat saw it, else "target lost"; units given the order later go where it was last seen; an enemy
  target last seen more than `r` tiles (default 12) from where the order was given is let go: its units attack-move back
  there, and it fails "target fled past the leash", told as `!`), `gather {group, mine}` (done once its workers got
  there; refused at a mine the seat saw empty, failed "mine empty" once one that ran out unseen is seen; at a mine not
  seen yet it waits "mine #n not seen yet", its group untaken: with a headquarters planned by it (a build by that mine,
  or a headquarters build within 12 tiles) for that base to show it, else sending a scout as a build by a mine does),
  `hold {group, x, y, r}` (an area at least `1 + sqrt(n)` tiles for n units; a unit already sent that stopped within 2
  tiles of it is in place, one never sent walks in) and `defend {x, y, r, min?}` (standing: an armed enemy seen within r
  + 2 tiles draws the free army within 40 tiles, never one at a time: it gathers 8 tiles past the area's edge toward the
  nearest base (on the nearest ground the army can stand on), out of reach and out of the units' own look, never walked
  home while it waits there, and those gathered go in with an attack-move once `min` (default 4) are there or as many as
  the enemy in the area; reinforcements the same way, in batches; a leash: its units gone in, not idle since, attacking
  past r + 6 tiles from its middle or a target past it, or attack-moving to beyond it, walk back to its gathering
  point), `rules {focus?, retreat_below %, repairers}` (standing, computed before the items run; a hurt unit in a fight
  falls back behind its own group, the seat's healthy army within 16 tiles, 4 tiles past its middle away from the
  nearest enemy it sees; to the main base only within 24 tiles of it or with no group about it; `focus` is recorded, not
  yet acted on), `build_at {kind, mine, builder?}` (a headquarters by a mine: the site scorer's spot by it at run time,
  Hard's numbers and a full mine assumed, explored ground only; "needs scouting" while a candidate spot round it, the
  scorer's rings 5 to 10 tiles out, is unexplored, a free idle army unit (in no other item, not of the home pool while a
  wave draws on it) taken as its member and sent to the unexplored candidate nearest the main base, again once it stops;
  "no spot by the mine" once they are explored and nothing fits; a spend item), `produce {at, mix, supply, cap, rally?,
  share?}` (standing: its buildings, every able one, every one of a kind, finished later too, or these ids, kept busy
  with one unit in training each, the mix kind furthest below its weight first; `supply`: a supply building raised at
  the header's sites when free places fall under the largest mix unit's places times one more than the producers
  running, one at a time; `cap`: no more once the army takes that many places (Kingdom places; the grid's scaled);
  `rally`: the buildings' gather point, set last and counted as set when it is what a rally there would leave (none on
  the building itself), so it never holds up the queue; outside the spend order, it yields only to a spend item that has
  waited 20 s, a background one 90 s (timed from the start of its wait for gold or places until it buys: a refused or
  delayed attempt does not start it again, a wait for anything else, a producer, a worker, does): for gold, spending
  nothing until it is bought; for places, queuing nothing but still raising supply; supply raised while the free places
  are fewer than 10 (Kingdom places) or twice the producers running times the mix's largest unit's, whichever is more;
  new units held at their producer, a rally on the building itself, while an enemy is seen within 8 tiles of the rally
  point; produce items wanting to buy at once (a building free, a unit to queue) take turns, "#n's turn": a unit each,
  the one that bought longest ago or never first, ties to queue order; with `share` (percent of the produce items'
  spending, 1..100; any item having one; items without one split what the shares leave, at least 1% each) the one
  furthest below its share of their spending over the last 2 minutes first; one first but short of gold holds the others
  while it could pay within 10 s at the seat's income (`Commander::mined`, the last minute); else it yields and they
  buy, leaving it a floor that rises from nothing to its unit's price over 30 s after its first 10 s, so it pays in the
  end (no floor while that income could not pay for it within 2 minutes: it never holds the others for gold that will
  not come); status "N queued so far, M in the last minute", the count and the spending kept when a produce item
  replaces a produce item), `wave {pool?, n, target, repeat, vs?, stay?}` (when n idle army units are in its pool, the
  home pool by default or a selector, and, with `vs`, the pool's value (gold) is at least `vs` percent of the enemy
  estimate (army.rs): the largest enemy army seen at once in the last 2 minutes (else the last seen) or 70% of the
  largest ever seen, whichever is more, refused while an army of theirs was last seen over 60 s ago (an empty look, one
  of their headquarters or army buildings in sight with no army about, lowers the recent army to none and never the age)
  ("waiting: estimate 1:40 old, scout first") or never ("no estimate yet, scout first"), the whole pool group
  attack-moves at the target; its units out are its members until home again; once every one of them is idle with no
  enemy seen within 12 tiles for 10 s, they walk to the nearest base and rejoin the pool (with `stay`, they are let go
  where they are); units pulled back from a wave, by the player's order or a later item, sit out every wave's pool for
  60 s (`Commander::pulled`, hashed); again for the next n while `repeat`, else done once its units are home), `scout
  {group?, places?}` (visits its places, or the mines the seat has not seen, nearest first, each kept in hand until seen
  or its scouts stop; by default one free unit, the fastest idle army unit, else a free worker, never one another item
  holds nor the home pool while a wave draws on it; done once all are seen; a headquarters by a mine scouts its ground
  the same way, its status "scouting with a Villager") and `raze {group?, x, y, r, min?}` (every enemy building the plan
  knows of within r tiles, seen now or remembered until its spot is seen empty (`Commander::known`, hashed), nearest the
  group first: an attack-move to it, an attack on it once within 10 tiles and in sight; a target it got nowhere with
  three times running (its group idle again, no damage done) skipped for 60 s, and with only such targets left it waits
  "can't reach"; the group, by default the idle army and the army within r + 8 tiles, taken once when it starts, never
  from the home pool while a wave draws on it and never a lone unit (but explicit ids); done when none is known there;
  with too few units it waits "no units": at the start fewer than 2, after its group fell fewer than 6 or half the group
  it last started with, whichever is more (a selector's count caps that), then goes again as one group; explicit units
  that all fell fail it; a group of 16 or more spreads, once all are idle, over the nearest targets in squads of at
  least 8, so a beaten enemy's last buildings fall at once; with enemy defenses known within r + 2 tiles of its area it
  never sends fewer than `min` (default 6), whatever its group: "needs 6 units, defenses there"). Points are world
  pixels, radii tiles, building spots tiles. A group is explicit ids (the seat's own; dead members dropped; unknown or
  foreign ids refuse the edit) or a selector `{kinds, x, y, r, count}`, resolved once, when the item starts; a selector
  never takes a unit another item under way holds. The newest word wins: units an item takes leave earlier items for
  good, and an item left with none fails "units taken by #n".
- `when` (optional): gold ≥ n, n of a unit kind, a building kind finished, item n done (its failing fails this one), the
  game at tick n. Items start in queue order once their condition holds; a waiting item never blocks the others, except
  that once a spend item (build, train, research) waits for gold no later spend item spends ("after #n"). There is no
  barrier item. A wait for a building names the missing producer first, and what it needs in turn ("needs a Stables,
  which needs a Blacksmith"). A spend item in the background (wire: its condition as `[6, when]`) never holds later
  spend items and buys last, with the gold the foreground leaves. Units an attack, a defense going in or a raze sent,
  idle 10 s away from every base, walk to the nearest headquarters and join the home pool (`Commander::sent`, hashed;
  forgotten when the player takes control, their clocks started again on a hand-back); units given a move or a hold stay
  where the model put them. The idle-home reflex: idle army at home in no item (not hurt below the rules' retreat)
  answers enemies seen within 6 tiles of it, or of a building of its own it stands beside (within 3 tiles), with an
  attack-move, and walks back to its spot once idle again or past 12 tiles of it (`Commander::reflex`, hashed; a defense
  does not draw those units; taking control forgets them). Waiting reasons: "acting" is an order waiting its turn (one
  action in flight at a time), not the budget; an item behind a spend item says "after #n (saving for ...)"; status
  shows a `when` as met or waiting.
- States: waiting (with a reason), active, done, failed (with a reason). An ended item stays `KEEP_ENDED` (2 s) to be
  reported, then leaves; the last 64 ended are kept for `when done` (hashed) and the last 8 for `planStatus` (`recent`,
  not hashed).
- Edits (each one logged command; a refused edit changes nothing and returns its reason, which the stream does not
  repeat): on, off, insert `{at, item}` (`at` past the end: last), replace `{id, item}`, cancel, reorder `{id, to}` (`to`
  past the end: last), clear, pause (the announced action dropped; units on the plan's items' orders stop; unit items
  give their orders again on resume), resume, drive.
- Wire (codec.rs; kinds and upgrades by the snapshot schema's index, ids whole, 0 none): `[21, owner, op, ...]`; op 0
  on, 1 off, 2 insert `[at, item]`, 3 replace `[id, item]`, 4 cancel `[id]`, 5 reorder `[id, to]`, 6 clear, 7 pause, 8
  resume, 9 reserved (refused: it was the per-unit release), 10 drive `[0 the player | 1 the commander]`; item `[id,
  when, body]`; when `[0]` none, `[1, gold]`, `[2, unit kind, n]`, `[3, building kind]`, `[4, item id]`, `[5, tick]`;
  body `[0, kind, tx, ty, builder]` build, `[1, kind, count, at]` train, `[2, upgrade]` research, `[3, group, x, y]`
  move, `[4, group, target]` attack (`[17, ..., r]` with a leash), `[5, group, mine]` gather, `[6, group, x, y, r]`
  hold, `[7, x, y, r]` defend, `[8, focus (0 none, else kind + 1), retreat %, repairers]` rules, `[9, headquarters kind,
  mine, builder]` build by a mine, `[10, producers, mix, supply 0|1, cap, rally]` produce (`[16, ..., share %]` with a
  share) (producers `[0]` every able one, `[1, building kind]`, `[2, n, ids]`; mix `[n, (unit kind, weight 0..255)...]`;
  cap 0 none; rally `[0]` none or `[1, x, y]`), `[11, pool, n, target, repeat 0|1]` wave (its defaults: no strength
  check, home after the fight), `[12, group, x, y, r]` raze (pool and group `[0]` the default or `[1, group]`; `[18,
  ..., min]` with a minimum), `[13, x, y, r, min]` defend with its group's minimum (body 7: 4), `[14, group, places]`
  scout (places `[0]` the mines not seen or `[1, n, (x, y)...]`), `[15, pool, n, target, repeat, vs %, stay 0|1]` wave
  with a strength check and a stay (0: no check); when `[6, when]` puts any item in the background (spend items only);
  group `[0, n, ids]` or `[1, n, kinds, x, y, r, count]`; target `[0, id]` or `[1, x, y]`.
- The stream (summary/stream.rs, on the Game with the summary, started by turning the commander on): one line per
  update, "3:42 !! lost: 3 Guards at your main base; attacked: ~25 tiles SE of your main base by 6 Knights", in the
  seat's own coarse place words, its player-facing names and its sight, ranked `!!` (what needs the model: a fight with
  a building lost, 3 units lost (workers too) over its 20 s window since its last wake (told or not, to attackers seen
  or not), an enemy side seen at once worth 150 or more away from its buildings or 300 or more by them (enemies told in
  the last 20 s, in a fight's line or a group's alarm, weigh nothing new), or one of its buildings attacked below half
  its health, an item failed for any reason but its units lost, a large enemy group near one of ours, production
  stalled, control handed back; a `!!` within 10 s of the last wake is held and told, as `!!`, when that window ends or
  with the next wake: never dropped, and a fight's never held behind a wake that was not a fight's; the hand-back and
  the end always wake), `!` (buildings and research done, an item done, idle army with a group label, the player taking
  control, an item failed "control taken" or its units lost (lost, taken, its builder or target lost), a smaller fight
  (a poke, stragglers picked off), production idle while a spend item saves: "Barracks idle: saving for #3 build
  Blacksmith ..."), `.` (a state line every 30 s), and a last `!!` when the game ends ("game over: you won (the enemy:
  every building razed)", lost, conceded, nothing left to fight with). A fight's first attack or loss is told at once,
  and again at once when it grows to a wake (none told in 20 s); after that its news (its losses and "killed: ..." what
  of the enemy fell in its sight, each by place, one clause a place; attacks) is gathered into one line at most every 20
  s (`FIGHT_GAP`), its attackers' ids in the line's `enemies`: ranked as above, `!` for kills alone; an attack counts
  every attacker seen near its place over the window, each once. A `!` "spending held 40 s by #27 research Weapons II
  (needs 150, have 60)" once a foreground spend item waiting for gold has held a later one 20 s, and again each minute
  it lasts. A `!` "#5 produce Knight bought nothing in 45 s (needs gold) while #3 produce Guard bought 6" once a produce
  item has wanted to buy for 45 s while another bought. A `!!` "production stalled: 260 gold banked, nothing bought for
  20 s (#1 needs places, #2 #1's turn)" once produce items have waited 20 s (for gold, places, their turn or a hand)
  with gold banked for one of their units and none bought. A `!` "their largest army seen, ~2400 (18 units) at 4:10, is
  out of sight: the last 2 min show at most 600" once the 2 minutes' largest falls under half the largest ever (once
  each largest). A `!!` "18 enemy units (2580) near g11 at the enemy's natural" when enemies seen within 12 tiles of a
  group out (away from every headquarters' home radius, not the home pool) are worth at least 150 and at least 80% of
  it, and are not already in a fight told or under way, once a group a minute. Idle army: the home pool (idle army
  within 16 tiles of any finished headquarters, `World::home_army`) under its standing label `home`, the rest by cluster
  (units within 8 tiles, groups.rs: a unit joining a group folds into its label); each group told at most every 20 s,
  one line a place, each line's `groups` naming its groups' ids.
- The header (summary/stream_header.rs), for the model's start and wakes: `{seat, at, tick, people, money, gold, places,
  income, workers, army, research: [level names], map: {w, h}, starts: [{seat, who: you|ally|enemy, people, tx, ty}],
  landmarks: [{name, tx, ty}], mines: [{id, role?, at, tx, ty, walk, gold, workers?}], buildings: [{id, name, tx, ty,
  done, progress?, queue}], enemy: {units: [{id, name, seat, tx, ty}], buildings: [{id, name, seat, tx, ty, done, seen:
  "now" | "m:ss"}], army: {count, value, units: {Name: n}, at, seen: "m:ss", now, ago, age, partial, peak: {count,
  value, seen, age} | null, production: {Name: n}} | null}, groups: {home?: ..., g1: {units, what, at, idle}}, sites:
  {Name: [{tx, ty, at}]}, plan}`. `income` is the gold mined over the last minute. Starts, peoples and mine positions
  are public (the menu, the bot adapter's static map). Mine roles are fixed (mines.rs): each start's main its nearest
  mine and its natural the second, by a worker's walk over the terrain alone (rock, deep water, mines' tiles; never
  buildings, which the seat may not have seen; straight-line where it cannot walk), ties to the lower id: "your main",
  "your natural", "their main", "their natural" ("seat 2's" with several enemies); `walk` is each mine's walk in tiles
  from your start, from the first turn; `workers` your workers gathering there. A mine's gold is as the seat last saw it
  (null: not seen since the stream began; one seen empty left out); enemy units are those in sight now, enemy buildings
  those remembered until their spot is seen empty. Groups cluster the army by distance and keep their labels while they
  live, new groups numbered on. `enemy.army` is the largest enemy army seen at once over the last 2 minutes (else the
  last seen; `age` the seconds since an army of theirs was last seen), `now` whether the army shown is in sight now
  (sampled this second), `ago` the seconds since it was, `partial` whether part of their base is known but none of their
  army buildings (a low-confidence estimate), `peak` the largest ever seen (a floor: an army seen does not vanish), and
  `production` the enemy buildings it knows of that train an army, by kind (with none seen yet, a count of 0 and seen
  and age null; never their income, which the seat cannot see), from the plan's own memory (army.rs: sight only, hashed
  while on; a wave's strength check reads it). Sites: up to 3 per building kind it can raise now (a kind limited per
  headquarters, the Wind turbine, as many as its cap still allows, up to 5; those kinds and the supply building listed
  first), from the AI's own placement (headquarters by its site scorer with Hard's numbers and the gold as last seen;
  only on explored ground, where a person's seat may build), apart from each other and from the builds planned.

- The voice (a prototype, claude/commander-voice/README.md): a live speech session as the voice layer, with only
  `stop`, `cancel_last` and `dispatch_order`, over the text commander as the brain, which makes every plan edit. Both
  go through one gate (src/client/commander/voice/gate.js): an epoch bumped when the player starts speaking (older
  work refused "superseded"), idempotency keys and a plan version. The app's speech policy decides what is said. The
  providers sit behind one session interface (OpenAI Realtime first, Gemini Live second, a mock). Nothing in the
  sim changes: the voice ends in `planEdit` like the text commander.

- The voice (a prototype, claude/commander-voice/README.md): a live speech session as the voice layer, with only
  `stop`, `cancel_last` and `dispatch_order`, over the text commander as the brain, which makes every plan edit. Both
  go through one gate (src/client/commander/voice/gate.js): an epoch bumped when the player starts speaking (older
  work refused "superseded"), idempotency keys and a plan version. The app's speech policy decides what is said. The
  providers sit behind one session interface (OpenAI Realtime first, Gemini Live second, a mock). Nothing in the
  sim changes: the voice ends in `planEdit` like the text commander.

| WASM method | Contract |
| --- | --- |
| `planEdit(edit)` | `edit` is a Float64Array of the edit's numbers without code and owner (`[op, ...]`). Returns "" or why not. |
| `planStatus()` | `{on, driver: commander|player, paused, items: [{id, kind, what, state, reason?, members, given, site, count}], pending: {item, at, orders} or null, recent: [{id, what, state, reason?}], actions: {minute, second, perMinute}, focus}` or `{on: false}`. |
| `commanderStream()` | The lines since the last call: `[{tick, rank, line, groups?}]`. |
| `commanderWake()` | Whether the lines last drained held a `!!`. |
| `commanderHeader()` | The header above; null while never on. |

#### The relay and sign-in (site/commander/)

The model runs behind the site's Worker, on the game's own origin (`https://ebbfall.com/api/commander/...`; never
relay.ebbfall.com): the model key never reaches the browser. Each turn the client sends the stream's new lines and the
header; the relay asks the model (or the mock, `mock: true`, while model calls are off: below) and streams its JSON
lines back as they come; the client adapts each (src/client/commander/adapter.js) into a plan edit at once. Local dev and
the e2e tests run the same session and routes in a Node server, `tools/commander-server.mjs` (`npm run
commander-server`: port 8790, loopback only, its objects in memory), which Vite's dev server proxies `/api/commander` to.

HTTP (JSON, same origin, the cookie `ebc`: HttpOnly; Secure; SameSite=Lax; Path=/api/commander; 30 days; every POST
must carry this origin's Origin):

| Endpoint | Answer |
| --- | --- |
| `GET config` | `{clientId, termsVersion, termsUrl, privacyUrl, mock, enabled, allow, voice}` (`voice`: a voice call may start, every voice guard open and on the site's Worker; the player's own checks come at the call) (`allow`: `owner` or `all`, the mode only, never who the owner is) (`privacyUrl`: About's privacy section, `/docs/about/#privacy`, the privacy notice) (`enabled` false under the kill switch or with no `COMMANDER_SECRET`; the Node server adds `fakeGoogle: true` under `--fake-google`). |
| `GET nonce` | `{nonce, expiresIn: 600}` and the cookie `ebn` (HttpOnly; Secure; SameSite=Strict; Path=/api/commander; ten minutes): for Google's sign-in, passed as its `nonce` option (`google.accounts.id.initialize({client_id, nonce, callback})`); the ID token carries it back. Signed here; its id is the SHA-256 of the cookie's random value, so it works only in the browser that asked, for ten minutes, once. Rate-limited with the sign-ins. |
| `POST signin {credential, adult: true, terms, updates}` | 200 `{player}` and the cookie; 400 without `adult` or with another terms version; 401 when Google's ID token fails, its email is not verified, or its `nonce` is missing, not made here, not this browser's (its `ebn` cookie), expired or used already (a copied credential signs in nobody again); every answer clears `ebn`; 503 with no client id. |
| `GET me` | `{player}` or 401. `player` = `{name, email, updates, termsVersion, termsCurrent, today: {games, limit}}`. |
| `POST terms {terms, adult: true}` | `{player}`: the new version accepted. |
| `POST updates {updates}` | `{player}`. |
| `POST signout` | Clears the cookie; the player's sign-in generation moves on, so no copy of it signs in again; a live game's socket is closed (`auth`) and its conversation deleted. |
| `POST delete` | Deletes the player's row and counters and a live game's conversation, clears the cookie. A later signup starts a random generation: no cookie from before signs in. |

Off (the kill switch or no secret), everything but `config` answers 503 `{error: "off"}`; signing out and deleting
still work under the kill switch. A Durable Object out of reach answers 503 `busy`.

The game's WebSocket, `GET /api/commander/ws` (the cookie, this origin, terms current; refused: the socket opens, says
`{t: "error", code}` and closes). One socket per game. Client to relay: `{t: "hello", proto: 1, build, game: <16 hex,
random>, people, them?, level, map, size}` (answered `ready` or `error`; `them`: the enemy's people, for the voice's
sides, else the other people); `{t: "turn", n, at: "m:ss", lines, header, typed?,
why: start|wake|minute|typed|handback}` (lines as `commanderStream()` gives them, or their text); `{t: "results", n,
results: [{line, ok, reason?}]}` (told to the model with its next turn: "#3 ok", "cancel #2 refused: ..."); `{t: "end",
result: won|lost|left, at}`. Relay to client: `{t: "ready", mock, today}`; `{t: "line", n, line}` (one JSON object as
the model wrote it); `{t: "done", n, usage?: {input, cached, output}}`; `{t: "error", code: auth|limit|cap|off|busy|
proto|model, message}`. One turn is in flight per game: everything that arrives meanwhile goes as one turn once it
ends (its stream lines in order, the latest header, every typed order in order: typed orders are never dropped, a
turn whose model call fails carries them to the next, and more than 20 waiting at once are refused as `proto`), its
lines under the latest `n`, a `done` for every `n` it covered whatever happens (the usage on the last). A line the
model wrote that is not one JSON object is not sent; the model is told so with its next turn. An `end`, or a hello for
another game, drops the game: a turn still running tells and stores nothing more (its cost is counted), those waiting
never run. A game id used again after its end is a new game, counted again. A turn number at or below the highest
taken buys no second answer: its `done` again, nothing more (the client's numbers rise). `results` count only for a
turn number sent and not yet reported. Before every frame and every turn the socket's sign-in is checked against the
player's row (the cookie's generation and expiry ride on the socket from its upgrade; signed out, deleted, expired or
the terms changed: `terms`) and the owner-only stage applied (`notopen`); either way the socket closes. A hello's
`level` (0 to 3) and `map` (0 to 63) are whole numbers or dropped; no client label is kept.

Each refusal is told (`{t: "error", code, message}`) and the socket closed with its own code, 4000 + n: auth 4001,
limit 4002, cap 4003, off 4004, busy 4005 (another tab took the game), proto 4006, notopen 4007, terms 4008, maxtime
4009: final for the client; `abandoned` 4100 is not (it comes back and resumes). A game that stops costing money
(do.js, the alarm; the numbers wrangler vars, told to the client in `config`): the client pings `{t: "ping"}` every
`COMMANDER_PING_S` (20; the runtime answers `{t: "pong"}` itself, the object left asleep); nothing from the game for
`COMMANDER_SILENT_S` (60: no frame, no ping) abandons it (the call under way stopped, its cost counted; no more model
calls; the voice hung up; closed 4100; a hello for it resumes it, counted once). `COMMANDER_GAME_MAX_MIN` (60) from a
game's start ends the commander's driving (`maxtime`, the same stops; a resume refused the same way). A page leaving
(`POST /api/commander/bye` by sendBeacon on pagehide, `{game}` as text, the cookie's player only, always 204; or its
socket closed "leaving") stops the calls and the voice at once and keeps the game `COMMANDER_BYE_GRACE_S` (30) for a
hello to resume it uncounted, then ends it. A hello with `prev`, the game this tab had live (a reload), still held and
not over, starts a new conversation without counting a game, and keeps the old game's start for its time. The voice
never outlives the game's socket: the close of its last socket hangs it up (an old one replaced by a newer, closing
late, does not), and no call starts for a game abandoned, left or out of time. A stop never loses an order: the turn
under way and those waiting are taken back (`ready`'s `turn` falls back to the last one answered, so the client
sends them again with their own orders at its resume) and what the halted call had carried from an earlier turn goes
back to be carried again; each order lands once. A resume past what the outbox keeps (its last 64 numbered frames)
is told `{t: "gap", from, to}`, the numbers it will never have. `COMMANDER_HIDDEN_S`, `COMMANDER_IDLE_S` and
`COMMANDER_IDLE_GRACE_S` are the client's (a hidden tab or an idle player parked, the socket closed "parked").

- **session.js** (pure; the Durable Object's and the Node server's): the protocol, the queue, the limits on what a
  client sends (400 lines, 500 typed characters, 64 KB of header, 120 brain calls a game, cut ones too, 32 turns and 20
  orders waiting at once, one results report a turn and only for turns sent, a turn's text at most 16 KB: the stream's
  oldest lines left out first; a frame is checked whole before it changes anything), the patch reports saved as they
  come (the object may sleep before the next turn), the turn as the model reads it
  (render.js: the lab's own rendering of the stream, header and plan, so the model reads what it was tuned on; the
  first turn names the people, the computer's level and the map; typed orders as `player: "..."` lines).
- **log.js**: the commander's diagnostic lines for Workers observability (`[observability]` on in wrangler.toml, every
  invocation sampled; `wrangler tail` or the dashboard), one line each, `commander <event> k=v ...`: `game object up`
  (each new instance: the first, after a sleep, an eviction, a reset or a deploy, with the sockets it inherits),
  `socket closed` (the code, the reason, the side: `client`, or the server's `server:replaced` by another tab,
  `server:signout`, `server:refused`; the game's age in seconds and its turns; also a `commander socket closed` row
  under the game's Braintrust span), `socket error`, `exception` (where, the error's name and message) and `proto` (a
  client frame refused). The player at most as `p`, the player key's first 8 hex digits; free text redacted (scrub.js
  `redact`, the traces' policy: credentials, IP addresses, emails, phones) and cut short.
- **do.js** `CommanderGame`: one Durable Object per player's live game (named by the player's key; a new game id starts
  afresh, the same one carries on after a reconnect; a second socket closes the first with `busy`), its socket through
  the WebSocket Hibernation API (the player's key and its sign-in in the socket's attachment, never in storage), one
  session whatever the socket (a reconnect mid-turn gets the rest of the turn; nothing is stored twice), the
  conversation in its storage (one key per message, appended); everything it stored is deleted when the game ends, at
  sign-out or delete (`POST https://do/close`, before the player's row changes, so a failure is retried with the same
  cookie), and two hours after its last change.
- **The listing** (`COMMANDER_LISTED`, config `listed`): off by default (production until "enable for real"), so OPTIONS
  shows no commander toggle at all, and a device that had it on turns it off; "on" lists it for everyone (staging, where
  Stelian tests behind Cloudflare Access, and "enable for real"). It is a listing, not access. The Node server lists it.
- **The owner-only stage** (owner.js): `COMMANDER_ALLOW` is `owner` (the default) or `all` (the live site's since Stelian's test, Dec 16, with the listing off). Under
  `owner` anyone may sign in (the row is made, the flow can be tested), but a game's hello is refused with `notopen`
  ("The commander isn't open yet.") for everyone but the owner, before the game counts or any turn of any brain runs;
  the owner plays the normal path (the mock while the call guards are closed, the model when they are open). The
  owner is a dashboard secret, `COMMANDER_OWNER` (the repo is public): `sub:<Google account id>` (recommended: an
  address can change hands while Google still calls it verified), or a Google email, plain or `sha256:<hex>` of it
  lowercased, compared trimmed and case-insensitively with the player's email; no secret, no owner. The rule applies
  at every socket's attach and before every frame and turn, so a switch from `all` to `owner` reaches live games. Sign-in takes only
  a verified email (`email_verified` true), so an unverified one never matches. Under `all` everyone passes; the other
  guards still apply. The Node server defaults to `all` (`--allow owner` with COMMANDER_OWNER from the environment).
- **players.js** `CommanderPlayer`: one Durable Object per player, named by its key, hex HMAC-SHA-256(COMMANDER_SECRET,
  "sub:" + Google's sub). Its row: name, email, Google sub, signup time, terms version and time, adult, updates, the
  sign-in generation (random at signup) and usage (turns, input, cache reads and writes, output, USD; in all and today).
  Apart: today's games (a count, never a game id), which a deletion keeps to the end of its UTC day, and the sign-in
  nonces used (random ids), each kept to its own expiry, a deletion or not: one alarm at the earliest (a new sign-up the
  same day carries on the count, as the terms say). `COMMANDER_DAILY_GAMES` games a UTC day (5); a game counts at its first hello (a reconnect to
  a game its game object still holds counts nothing; the game id never reaches the player's object).
- **registry.js**: the account registry, the owner's one place to read the accounts: a D1 table `accounts` (binding
  `COMMANDER_ACCOUNTS`, database `commander-accounts`), one row per account (key, name, email, first sign-up, last
  sign-in, updates, terms version and time, last seen), a mirror of the player's object the Worker only writes and never reads.
  Three more columns are reserved for a future access-by-request flow (a waitlist once the commander is listed):
  `status` ('approved' for now; 'pending' and 'denied' later), `requested_at`, `approved_at`, set at the row's first
  insert (approved, both at the first sign-up) and never changed by an upsert; nothing reads or enforces them yet.
  The plan they serve: only new sign-ups will wait (a first sign-in makes a 'pending' row: that player signs in, sees
  that it waits for approval, may sign out or delete the data, and starts no game until approved); an approved player
  signs in as ever and is never asked again; rows from before the waitlist stay approved. Sign-in never reads the
  status: it gates games, never a sign-in, a sign-out or a deletion.
  Written at sign-in and at a terms acceptance best effort (D1 down never refuses a sign-in or locks anyone out after
  new terms; a sign-in turning updates off after a yes whose write missed fails, so no opt-out is lost), at a change of
  the updates choice or the request fails, and on `/me` once an isolate (an upsert: a missing or stale row put right,
  but never its updates choice, which only those three write). Deleted by
  DELETE MY DATA in the same request (a cookie that no longer signs in: 401, nothing deleted), before the player's
  object and again after it (a /me or sign-in elsewhere in between cannot bring it back): the first failing fails the
  request; the last failing three times hands the key (nothing else) to the budget object (one storage entry a key,
  `retry:<key>`, at most 10,000: beyond, refused and logged), whose alarm deletes the row once D1 takes it (doubling
  back-off from 30 s, at most an hour; one log line a failure, the key's first 8 hex digits). The table makes itself
  on the first write. To read it: the D1 console in the Cloudflare dashboard (Storage & Databases, D1,
  `commander-accounts`), or `npx wrangler d1 execute commander-accounts --remote --command "SELECT name, email,
  first_signup, last_signin, updates FROM accounts ORDER BY first_signup"` from `site/`. Personal data: never copy it
  into the repo, logs, Notion or a chat. `last_seen` (an ISO time, the terms' "activity") is the player's last use, written on `/me` and at a game's
  start at most once a UTC day (the day cached per isolate, so most requests touch no D1; a row already seen that day
  left as it is), best effort, never holding up `/me` or a game; the next `/me` backfills it; `last_signin` stays for
  real sign-ins. Its column is added to a table made before it (`ALTER TABLE ... ADD COLUMN`, once an isolate; a
  duplicate column refusal ignored).
- **budget.js** `CommanderBudget`: one global object, this UTC month's spend against `COMMANDER_MONTHLY_USD` (0: every
  model call refused, the mock still answers) and the kill switch `COMMANDER_OFF`. Every model call reserves a
  conservative amount first, atomically (its whole input uncached at 2.5 characters a token and the longest reply it
  may write; a last event without usage is charged the estimate: the month's
  spend plus every reservation outstanding plus this one within the cap, so concurrent games never pass it), and
  settles it with the reported cost after, by the call's id, once; a reservation never settled is charged in full
  after an hour.
- **google.js**: Google's ID token checked with WebCrypto: RS256 against Google's JWKS (kept for its Cache-Control
  max-age; one fetch at a time for the isolate; an unknown key id fetches again at most once a minute; after a failed
  fetch, 30 s before the next; keys serve stale while Google's cannot be fetched, never past a day), `aud` the client
  id, `iss` Google's, `exp` and `iat` within a minute's skew, `email_verified` true, the `nonce` (checked and used once
  by the sign-in, never kept). Only `sub`, `email` and `name` are kept. **token.js**: the player key, the signed cookie
  and the sign-in nonce, under two keys. `COMMANDER_SECRET` names the players' objects and must never rotate: every
  player's object is named by a key derived from it. `COMMANDER_SESSION_KEY` signs the cookie (`ebc=v2.<payload>.<mac>`)
  and the nonce (`v2.<id>.<exp>.<mac>`) and can be rotated (everyone signs in again, every account kept). While it is
  unset the Worker signs v1 cookies and nonces (no `v2.` label) with `COMMANDER_SECRET`, as before it existed; once it
  is set new ones are v2, and a v1 one is still accepted, checked with `COMMANDER_SECRET`, to its own expiry (30 days a
  cookie, `COOKIE_DAYS`; ten minutes a nonce; never one claiming a later expiry than a fresh one's), so setting the key
  signs nobody out. `COMMANDER_V1_UNTIL` (a date or epoch seconds; set it 30 days after the key, when no genuine v1
  cookie is left) ends v1 beside the key: past it, no v1 cookie or nonce is accepted, so whoever might hold
  `COMMANDER_SECRET` can no longer mint them; token.js's v1 branch can then go. A session key under 32 characters
  counts as unset. **routes.js**: the endpoints (the Worker's objects
  by `workerDeps`; the routes a Map, so a path naming an inherited property routes nowhere; a POST's and a socket's
  Origin must be this site's, scheme, host and port); `COMMANDER_LIMIT` (20 a minute an address) on sign-ins and
  their nonces.
- **The brain** (ports.js `brainFor`, one interface whatever the provider): `COMMANDER_PROVIDER` (`openai`, the
  default, or `anthropic`) and its model, `COMMANDER_MODEL` (`gpt-6.1-terra`, the lab's bake-off pick; Anthropic's
  default `claude-sonnet-5-5`). Reasoning effort by urgency: the start, a typed order, a wake or a hand-back at
  `COMMANDER_EFFORT_URGENT`, each minute at `COMMANDER_EFFORT_BACKGROUND`, both `none` by default (the lab's games, Dec
  16, found none for every turn best; Anthropic's provider: `low` at least). A background turn never delays an urgent
  one: an urgent turn arriving while a background turn is in its budget check or its call is still reasoning cuts it
  short (the call aborted, its usage charged, estimated on the dear side when the provider never said), nothing of it
  enters the history, and its turn (number, lines, orders, reports) goes with the urgent one at once. Once a background
  call's first line is out (the client acts on each line at once) it runs to its end and the urgent turn follows, so
  the model always knows what it said. A reply is priced by the model asked for (a provider may answer with a dated
  snapshot's name). **Model calls go out only
  with both guards open**:
  `COMMANDER_CALLS` on and `COMMANDER_MONTHLY_USD` above 0, and the provider's key set (config.js `mock`); otherwise
  the mock answers, whatever keys exist (the live site: both open since Dec 16, under a $20 monthly cap; a test plays a game
  through every closed combination with fetch spied and sees no call).
  - **openai.js**: the Responses API over fetch, streamed, `store: false`. The system prompt goes as `instructions`,
    first, and the conversation as input messages appended turn by turn (each reply's text), so OpenAI's implicit
    prompt caching (`prompt_cache_options: {mode: "implicit", ttl: "30m"}`) reads the prefix so far each turn and writes
    only what the turn added. The top-level `reasoning.effort` stays the first turn's; each change of effort is a
    `{type: "configuration_update", reasoning: {effort}}` item before the turn that makes it (changing the top-level
    one would rewrite the cached prefix), derived from the history, so the input stays append-only. Usage: `input_tokens` less `input_tokens_details.cached_tokens` and `cache_write_tokens`,
    those two, and `output_tokens`.
  - **model.js**: Anthropic's: the Messages API, adaptive thinking, the API's default refusal fallback, the effort per
    call (a change costs its message cache's reuse: the system prompt's breakpoint still holds); a cache
    breakpoint on the system prompt and the request's automatic one on the conversation, which only ever grows by
    appending (each reply's content blocks kept whole, thinking signatures included). After a fallback, the declined
    attempt's thinking is left out of the echo, as the API asks.
  - **prices.js**: the published prices a million tokens (input, cache read, cache write, output). `gpt-6.1-terra` $1,
    $0.05, $1.25, $5; `gpt-6-luna` $0.10, $0.01, $0.125, $0.50 (and the GPT-5.6 pair); past 272,000 input tokens
    OpenAI's long-context rates (https://developers.openai.com/api/docs/pricing, read 2026-12-16). Sonnet 5.5 $2, $0.10,
    $2.50, $10; Opus 5.5 $4, $0.20, $5, $20. Another model, or a reply a fallback served, at the dearest.
  - Either way: a failed call adds nothing to the history and counts what it used; an empty reply adds no assistant
    message. The system prompt (**prompt.js**: claude/commander-lab/PROMPT.md's text, its "Lab play" section replaced
    by a short "Live play"; written by prompt-build.mjs, which the site's build step runs before every deploy;
    committed, and a test fails while it is stale).
- **trace.js**: Braintrust tracing, `COMMANDER_TRACE` (off by default) into `BRAINTRUST_PROJECT`
  (`ebbfall-commander-prod`), over its HTTP API (`POST /v1/project` for the project's id, kept per isolate; `POST
  /v1/project_logs/{id}/insert`): no SDK, plain fetch from the game object. One span per game (`task`: the random game
  id, mode `live`, the setup, provider and model) and one child span per brain turn (`llm`: the turn's text and the
  player's orders in, the reply's lines out, tokens, cost, start and end, model), the client's results for its lines
  (refusals included) merged in later (`_is_merge`). Every string of input and output redacted (scrub.js `redact`:
  credentials, JWTs, IP addresses, emails, phones; names in free text stay, as the terms say); no name, email, Google id or player key
  in any row. Fire and forget: a 2-second timeout each, failures dropped; the object waits for them only after the
  client has its answer. The Node server does not trace.
- **What a trace keeps** (trace.js, field by field; test/commander-redact.test.js pins every field of every kind of
  row, so a new one fails until it is added on purpose). The traces are for debugging the commander and judging how
  well it understood the player's orders; a free-text field stays only if that needs it, cut to a length (trace.js
  `TEXT`) and redacted. Every other field is an id, a number, or a value of ours from a fixed set.
  - Game: the setup (people, level, map, size), the game id, provider and model. No free text.
  - Turn: `input.turn`, what the model read that turn (the game's state, its stream, the plan, the reports), 16 KB at
    most, without the player's order lines; `input.player`, those orders, typed or spoken, once (40 of 520 characters at
    most: 20 carried from a failed turn and 20 new, a spoken one marked); `output.lines`, the model's lines as JSON (200 of 1,000 at most: its orders, plan edits and what it said);
    `output.notJson`, its lines that were not JSON (16 of 200); `output.error`, why the turn failed (200); the results.
  - Results (merged into the turn): each line's label (`say`, `#3`, `cancel #2`), whether it went, and a refusal's reason (200).
    The line itself is not sent again: it is in the turn's `output.lines`.
  - Voice: the call (game id, model); what it heard (the player's words as transcribed, before the voice turned them
    into an order) and what it said back, 1,000 characters each, never audio; why the call ended (ours).
  - Socket closed: who closed it and why (ours, or the browser's close reason, 60), the close code, the game's age and
    turns.
- **The voice** (voice.js, realtime.js; `POST /api/commander/voice/call`): a live game's voice call, OpenAI Realtime over
  WebRTC between the browser and OpenAI, made here with the server key (`OPENAI_API_KEY`) and watched here over a
  sideband socket on the call. The browser's SDP offer (`application/sdp`) in, OpenAI's answer SDP and `Location:
  /api/commander/voice/call/<call id>` out. Checked as the game socket is (on, this origin, signed in, the terms, the
  owner-only stage), then the call guards (the voice's own switch `COMMANDER_VOICE` "on", off by default and on the
  live site; `COMMANDER_CALLS` on, `COMMANDER_MONTHLY_USD` above 0, OpenAI's key: 503 `off` "Voice is switched off for
  now." otherwise; config's `voice` says whether all are open), rate-limited with the
  sign-ins, and needing the player's live game on its game object (409 `nogame`). The session, the call's creation, its
  hang-up and the prices are the voice's shared server side (src/client/commander/voice/server.js: `voiceSessionConfig`,
  `gpt-realtime-2.1-mini`, semantic voice detection at low eagerness, far-field noise reduction, the tools stop,
  cancel_last, dispatch_order and the direct orders train, hold, your_turn, and their instructions; `workerConnect`, the
  sideband's upgrade over fetch carrying the key; `usageCost` and `priceOf`, which refuse a model with no price). Its
  `Sideband` class is the local runner's: the game object's (voice.js) keeps its state in storage, to survive an
  eviction, and also traces transcripts, hangs up on a session priced differently and checks the switches and the owner. The browser handles the tool calls (its gate): a dispatched order goes to the
  game socket as a turn's `typed` text with `spoken: true` (the model reads `player (spoken): "..."`), a direct order
  becomes plan lines there. The game object reserves the call's allowance (`COMMANDER_VOICE_GAME_USD`, 0.5, or what is
  left of the player's day under `COMMANDER_VOICE_DAY_USD`, 2) in the month's budget before OpenAI is asked; the
  sideband meters each `response.done` and each transcription's usage at the Realtime prices into the call's record
  (in storage) and hangs up (`POST /v1/realtime/calls/{id}/hangup`) at the allowance, at the game's end or a new game,
  at sign-out or delete, on the kill switch, when the owner-only stage refuses the player, when the browser asks for
  a session priced differently (another model, transcription model or modalities, more output tokens), and at the call's deadline (`COMMANDER_VOICE_MINUTES`, 30: OpenAI documents no session-length
  setting at creation, so the deadline is ours, kept by the alarm); the reservation is then settled at the spend and
  the player's day grows by it (kept, as the day's games, to the end of the day). The sideband is the voice's own
  (server.js `Sideband`, `connect: workerConnect()`): it meters, reconnects once when its socket closes or fails and
  then hangs up (no reply goes unmetered), retries a hang-up with a back-off, and gives a response the hang-up cut short
  up to 2 s to report its usage before it closes; voice.js's `GameSideband` adds the
  stored spend, the traces, the model guard and the switch and gate checks. A call or a sideband OpenAI refuses logs
  one line for Workers observability (`wrangler tail`, the dashboard): `commander voice call|sideband failed: status=
  code= type= message=` (OpenAI's error, the message cut to 200 characters, anything key-like and email-like taken
  out; never a header, the key, the SDP or the player's words); the player gets the generic 502. One start at a time:
  a start holds a lock (in memory, and a
  marker in storage), a second is refused (409 `busy`), a hang-up waits for it. The record survives an eviction: the
  alarm comes every 30 s while a call lives (marking its sideband alive), and a new instance's first event rejoins at
  once, the time since the sideband was last alive charged at a rate above any real call's, then a sideband opened
  again with what is left of the allowance (one that will not open, or a gap that spends it: hung up); a call whose game socket is gone is hung up. A hang-up OpenAI never takes is kept (its call id, through
  a sign-out's wipe) and tried again by the alarm. A voice model with no price is refused before anything is spent. With tracing on, a `voice call` span under the game's, and its `voice heard` and `voice
  reply` transcripts (scrubbed, never audio) with each response's cost.
- **peoples.js**: both peoples' names, trained units and worker, for the voice's sides (realtime.js `sidesOf`, the
  call's instructions naming both): generated from the data tables by `node site/commander/peoples-build.mjs` and kept
  in the repo, since the Worker's deploy has no data tables; a test fails when it falls out of step.
- **mock.js**: the scripted mock, shared with the lab (claude/commander-lab/mock.mjs looks typed buildings up in the
  data tables; the relay by the header's names). **scrub.js**: the one redaction policy: `scrub`, email addresses
  and phone numbers out of what the game itself keeps and sends the model; `redact`, that and credentials (bearer and
  basic tokens and any Authorization value, a URL's user and password, sk-/rk-/ek-/pk-/bt- keys and other providers'
  key shapes, masked keys, JWTs, `password=`-style assignments quoted or not, long opaque tokens) and IPv4 and IPv6 addresses out of what leaves the Worker (the traces, log.js's lines,
  the voice's error lines; test/commander-redact.test.js through the trace serializer itself); and a
  game record's shape, built field by field (text only: speech as its transcript, never audio; no name, email, Google
  id or player key); nothing is recorded yet (the PRD's "Not now").
- **The terms' facts** (the account and commander terms, 2026-12-16), each with a test (test/commander-relay.test.js,
  test/site-commander.test.js): (a) speech is kept as text, never audio (the record's shape); (b) nothing links a game
  to an account (no game id in the player's row or counters); (c) from Google only name, email and sub are kept; (d)
  the commander logs nothing about a player on any path, so no IP is kept beyond Cloudflare's own, and none is stored
  (its diagnostic lines, log.js, and a voice call OpenAI refused, below, carry no address, name, email, Google id, key
  or player words); (e) the scrub
  runs before anything holds the text: what the player typed (at once, so the model, the history, storage and the
  trace see it scrubbed), the turn's text, the client's reasons and the model's own replies.
- Secrets, set in the Cloudflare dashboard on ebbfall-site (no deploy sets them): `COMMANDER_SECRET`,
  `COMMANDER_SESSION_KEY` (the cookies' and nonces' signing key, random, 32 characters or more; optional: unset, they
  are signed with `COMMANDER_SECRET`; token.js above), `COMMANDER_V1_UNTIL` (optional, not secret but set beside the
  key in the dashboard as a secret, so a deploy keeps it: the end of v1 cookies; token.js above), `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `BRAINTRUST_API_KEY`,
  `COMMANDER_OWNER`. No var may share their names (it would shadow the secret): a test fails
  if wrangler.toml or ci.yml ever does. Vars in wrangler.toml: `COMMANDER_CLIENT_ID` (Google Identity Services' client
  id, public), `COMMANDER_TERMS_VERSION` (site/commander/terms.js's, `2026-12-16-3`, also in wrangler.staging.toml,
  which the terms page /docs/terms/commander/ carries: tools/docs UNLISTED, linked nowhere and, with the guide
  /docs/lieutenant/, out of the sitemap and llms.txt and noindex while `COMMANDER_LISTED` is off (site/listing.mjs); a new version asks every player to accept again. **The terms version**, its change policy
  (Stelian, Dec 16): it changes only for a new category of personal data, a new purpose, a new kind of recipient, or
  a material change to players' rights or to the service, as the PM or Stelian decides; a new field within a
  category, a provider swap of the same kind, limits and clearer wording go on the privacy page only, with its "Last
  updated" date, and no new acceptance; never bumped as a side effect of other work. The terms name data by category
  (account details, choices, activity) and recipients by kind; providers are named on the privacy page only; the privacy notice is About's privacy section, `/docs/about/#privacy`,
  terms.js PRIVACY_URL; test/docs.test.js checks every anchor link in the docs lands on an id), `COMMANDER_DAILY_GAMES`, `COMMANDER_PROVIDER`, `COMMANDER_MODEL`,
  `COMMANDER_EFFORT_URGENT`, `COMMANDER_EFFORT_BACKGROUND`, `COMMANDER_ALLOW`, `COMMANDER_CALLS`, `COMMANDER_VOICE_GAME_USD`,
  `COMMANDER_VOICE_DAY_USD`, `COMMANDER_VOICE_MINUTES`, `COMMANDER_MONTHLY_USD`, `COMMANDER_TRACE`,
  `BRAINTRUST_PROJECT`,
  `COMMANDER_OFF`. Nothing logs personal data, a key or a Google id.

#### Staging (site/staging.js, staging.ebbfall.com)

A second Worker, `ebbfall-staging` at https://staging.ebbfall.com/ (site/wrangler.staging.toml: a custom domain on the
ebbfall.com zone, `workers_dev` and preview URLs off), for testing the commander on Cloudflare's runtime (its Durable
Objects, its sockets, real model calls) before the live site, by the owner and by agents. Linked from nowhere. It is the
site's Worker and the same built game: its entry, site/staging.js, imports worker.js and adds three things. (1)
Cloudflare Access: an Access application covers the hostname (the owner's email, and a service token for agents), and
the Worker checks Access's token again on every request, files included (`run_worker_first = true`; the files come from
the assets binding with the site's headers, cache.js), the socket's upgrade too: `Cf-Access-Jwt-Assertion`, an RS256 JWT
verified against the team's keys (`https://<team>/cdn-cgi/access/certs`, cached by their max-age), `aud` holding
`ACCESS_AUD`, `iss` the team, `exp` and `nbf` (site/access.js); without a valid one, or with `ACCESS_TEAM_DOMAIN` or
`ACCESS_AUD` unset, 403. (2) The fake sign-in (site/fake-signin.js, the local server's too): the commander's sign-in
takes a `fake:{...}` credential beside Google's (Google's works too, with the live site's client id, staging's origin
added in Google's console). worker.js never imports it: test/site-staging.test.js walks worker.js's imports, and CI's
build job runs `node site/bundle-check.mjs`, which builds both bundles with `wrangler deploy --dry-run` and fails if the
site's holds `FAKE_SIGNIN_MARKER` or the staging one does not. (3) The live site's feedback, training uploads and game
counts answer not found (no bindings). Its own Durable Objects (players, budget, games), its own rate-limit namespace
(1901), its own account registry (D1 `commander-accounts-staging`, bound as `COMMANDER_ACCOUNTS`: staging's sign-ups, never the live site's), and its own vars: `COMMANDER_MONTHLY_USD` 10,
calls on, allow all, listed, the voice on, tracing on (with its own `BRAINTRUST_API_KEY` secret), `BRAINTRUST_PROJECT` `ebbfall-commander-staging`; every other
var as the live site's (the test holds them equal: a var added to wrangler.toml goes into wrangler.staging.toml too).
Secrets, set in the Cloudflare dashboard on ebbfall-staging (never vars; they stay across deploys): `COMMANDER_SECRET`
(random, its own, set by the PM; without it the commander is off there), `COMMANDER_SESSION_KEY` (optional, its own,
as the live site's) and `OPENAI_API_KEY` (set by the owner).
Deployed only by hand: Actions, Staging, Run workflow, or `gh workflow run staging.yml -f ref=<branch>` (.github/workflows/staging.yml).
The workflow runs from main; its `ref` input (main by default) picks the code: any branch, tag or commit, so a draft can
be seen before it merges. Staging is one slot (each deploy replaces the last), and `/api/commander/config` names what is
deployed (`staging`: the ref and its short SHA). Two jobs keep a branch's code away from the Cloudflare token: the build
job builds the ref with no secret (the build, `site/build.mjs`, the staging tests and the bundle check) and uploads the
tree; the deploy job, on a fresh runner, lays main's wrangler.staging.toml (its [build] dropped) over that tree and runs
`wrangler deploy` with CI's Cloudflare secrets and `--var STAGING_REF`. So a branch's new vars or Durable Object classes
reach staging only once on main (its code needs defaults till then); staging's objects and secrets are shared by
whatever is deployed, so a branch that changes stored formats says so in its PR, and whoever deploys a branch names it
in the PR. (The first run, from main, created the Worker, its objects and its custom domain.) An agent signs in with `node tools/staging-signin.mjs [--sub S]`: the service token
from ~/.config/ebbfall/staging.env (`CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, written by a rotation job) as
Access's `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers, the fake sign-in, and the session written to a
Playwright storage state file (~/.cache/ebbfall/staging-state.json, 0600), whose path it prints, never a cookie or the
token. A headless game: the script's `stagingContext(browser)`, then OPTIONS, COMMANDER ON, as
test/e2e/commander.e2e.mjs. The token must reach the commander's WebSocket upgrade too, and the Access organization has
strict service token authentication (Access sets no `CF_Authorization` cookie for a service token), while Playwright's
`route` never sees a WebSocket: so the context sends the two headers as `extraHTTPHeaders` and lets nothing leave for
another host (every other request aborted before it is sent, every other WebSocket closed unopened, service workers
blocked). test/e2e/staging-context.e2e.mjs holds it to that against two local servers.

### The gameplay tests' rules in detail

- `crates/endfall-sim/tests/golden.rs`: whole games pinned to literal state hashes (native, and two of them in WASM in
  `test/engine.test.js`). Refactors must leave them unchanged; a rule change updates the table on purpose.
- `crates/endfall-sim/tests/gameplay/` (one test binary: `common/` helpers, then `orders`, `construction`, `economy`,
  `combat`, `recovery` (living units, machine repairs, AI use and replay), `ai`, `maps`, `seats`, `paths`, `water`, `tide`, `random_play`, ...): the rules scenario by scenario
  (what each file covers: ARCHITECTURE.md, "Tests that guard gameplay"), and `random_play_never_breaks_the_world`:
  random orders (including stale and nonsense ids) through the same `Game` API the browser uses, across many seeds,
  checking world invariants after every tick. Add a scenario here for every rule you add or change.
- `test/e2e/visibility.e2e.mjs`: command unlocks, completed research and earned levels through the HUD.
- `test/e2e/gameplay.e2e.mjs`: the same journeys through the real UI (click/tap units and buildings, hotkeys, command
  card buttons) on desktop and a landscape phone. The debug handle may only be used to read state, fast-forward
  (`endfall.skip`), grant resources and set up a scene (`engine.debugSpawn`, `engine.debugSetHp`, `engine.debugResearch`, `engine.debugSetGold`); the actions under
  test must go through the UI. Add a scenario for every new UI flow.

### Testing a change by hand, in detail

`npm run dev`, open the URL, Medium difficulty. `window.endfall` in the console exposes `G`, `ui`, the camera and
`setResources` for poking at a running game (scripted playtests use it too), and `status()` (the audio context's
state, mute, full screen and whether the page may go full screen at all (`fullscreenEnabled`, the browser's word: false
on iPhone Safari; branch on it, not on the button), the page's errors since it opened; the device checks read it). A sanity run: select Villagers, `B` then `W`, place a Cottage near the
Castle, train Guards from a Barracks (`B` then `C`; `K` trains), `A`-move into the enemy base on the far side of the map. On a phone on the same
network, open the LAN URL Vite prints (touch controls: tap/drag to select, tap to command, two fingers to pan).

## CI and the deploy

CI (`.github/workflows/ci.yml`) runs rustfmt, clippy and `cargo test` (the `rust` job), beside the WASM build, `npm test`
and `npm run build` (the `build` job, whose dist/ the browser tests use), then the browser tests (all in Chromium, split
over ten `e2e` jobs by measured time, summed up by `e2e: all`, red unless the build and every shard passed; the cross-engine subset in WebKit and Firefox, `engines`, on the same dist/ inside Playwright's container image (pinned
to playwright-core's exact version and digest: the browsers and their libraries come with it, no apt step; Firefox under
the image's xvfb), and the golden games on an ARM Mac, `arm`,
which hold neither a merge nor a deploy (`arm` since 2026-11-04, `engines` since 2026-11-07) and are read by hand: the
ruleset requires build, rust and `e2e: all`, and `relay` and `deploy` wait on the same) on every pull request, and publishes
`main` to https://ebbfall.com/, a Cloudflare Worker with static assets (site/; GitHub Pages until 2026-10-30;
Notion: Multiplayer design, Hosting: the deploy, analytics, the rollback). On `main` the relay goes first (the `relay` job,
then `deploy`): it is deployed when the live relay is not this commit's, by what is live rather than by what the push changed (a cancelled
run must not leave a relay change undeployed): the job hashes the bundle wrangler would upload (`deploy --dry-run`,
wrangler pinned) with wrangler.toml, reads the live build from `GET https://relay.ebbfall.com/version`
(`{proto, build}`, relay/version.js), and deploys with `--var RELAY_BUILD:<hash>` when they differ, when there is no
/version, or on a run started by hand; then waits for /version to say the new build. The `deploy` job (the site)
publishes only when the live relay's `proto` is relay/room.js's PROTO (src/net/net.js's, which a test keeps equal), so
the site never outruns the relay. Every file of the site but the docs' videos is served by Cloudflare's assets with no
Worker (the game's page at /, the docs, the other pages; site/wrangler.toml): a tripped Workers spending limit (error
1103 for every Worker request) leaves the game, the docs and single player up, and takes online play (the relay), a
room's and a challenge's card addresses (/r/CODE, /vs/CODE), the docs' feedback form's sending (it offers the address
to write to instead), the CSP's reports and the docs' videos (/docs/media/*.mp4, the Worker's for their byte ranges,
which the assets do not serve and Safari needs: their posters stay). The deploy's build step (site/build.mjs) writes dist/_headers and, from the repo
variable CF_ANALYTICS_TOKEN, the analytics beacon into every page. The build job ends with `node site/bundle-check.mjs`
(the fake sign-in in the staging Worker's bundle only). The **Staging** workflow (`staging.yml`, by hand, from main,
any ref as input) builds that ref's game and deploys the staging Worker to https://staging.ebbfall.com/ (Commander, "Staging"). The **Devices** workflow (`devices.yml`, by hand and weekly) checks an
iPad, an iPhone and a Pixel (Notion: Multiplayer design, "Browsers and devices").

The workflows' supply chain: every action is pinned by its full commit SHA, its version in the line's comment
(`uses: actions/checkout@<sha> # v7.0.1`), and Dependabot (`.github/dependabot.yml`) proposes their updates weekly.
The Cloudflare secrets reach only the steps that call Cloudflare (wrangler's deploys and site/dns.mjs), never a job's
whole environment: `relay` and `deploy` know only whether they are set (`CF_TOKEN_SET`, `CF_SET`: true or false), their
checkouts keep no git credentials, and wrangler (pinned, from npx) installs with `--ignore-scripts` (its packages'
install scripts, esbuild's and workerd's, only swap a launcher for the native binary: the bundle is the same byte for
byte). The `audit` job runs `npm audit --audit-level=high` and `cargo audit` (cargo-audit pinned, `--locked`) on every
pull request and on main; like `arm` and `engines` it holds neither a merge nor a deploy and is read by hand.


## Tests that guard gameplay

- `crates/endfall-sim/tests/gameplay/` (one test binary: `common.rs` helpers, then `orders`, `construction`, `economy`,
  `income` (the AI's income bonus, Brutal's alone since Dec 9: its multiplier exactly over many trips, 1.0 as before,
  replays with fractions pending), `crews` (Hard's crews at the knee and spread over its mines),
  `combat`, `leash`, `ai`, `styles`, `maps`, `mines`, `seats`, `team` (play beside allies: an AI answers an attack on
  an ally's base, not a lone poke nor while its own base is attacked, and its helpers come home once the ally's base is
  clear; every ally plays against the same foe, 2v2 and 4v4; an AI follows the attack it sees a person ally make; a
  duel and a free-for-all never read the team rules), `ffa` (finishing a free-for-all: a wave weighs only its foe's
  army, a raid calls a wave home only when worth 1.5 times the army at home and the wave is not winning at a building,
  an AI turns on the last enemy to come at its buildings within two minutes unless its start is over 1.5 times as far,
  and from 25:00 with three seats in goes for the weakest enemy it knows; a duel and a team game read none of it;
  the endgame's massing, push, reinforcements and sweep are unit tests in ai/ffa.rs),
  `paths`, `water`, `tide`, `peoples`, `radio`,
  `expedition`, `summary`, `plans`, `commander`, `random_play`, ...): the commander (`commander`: "Commander" in Rules
  in detail; random play runs a plan under random and nonsense edits on every other seed), the game summary (`summary`: the same seed and orders give the same
  summary byte for byte, it moves no state hash, a seat's view of its foe holds only what its sight showed (an enemy
  Factory and expansion out of sight left out until a Guard walks up), a person's units come near enemy buildings make
  an attack, a fifteen-minute game under 10 KB with every trainable unit type counted), plans for an AI seat (`plans`:
  a plan clamped and noted, for an AI seat before play only, playing Hard; plans and deltas refused in lockstep and a
  plan set before dropped; a planned game with deltas and orders replayed exactly, and the same plan and deltas the
  same game; an empty plan playing exactly as Hard and a field winning over the style; the dare holding and never taking
  the line unit; later waves gathering to `m`; the intents; a bad code changing nothing; check-ins moving no hash and
  showing only what the seat saw), the AI styles (`styles`: each AI seat's draw at its first turn, the same for the
  same seed, every level's styles over many games and never Easy's Pressure, nothing emitted, a forced style keeping
  the other draws, a lab plan played as it is, mirrored seats' stalled-game pushes apart, Pressure's sooner wave and
  later natural and Boom's later wave, Easy's Boom at most two top-tier units from 15:00 and its Timing none, each
  people's own opening at a level before its style: Easy's Kingdom's first wave of five, Medium's and
  Hard's Expedition's Lab at 3:30 and 4:15), Easy's readable first attack (`easy`: each of its openings builds and
  rallies at home and sends nothing armed out before its first wave, one group that never splits nor kites, no wave
  before 8:00 at full supply or after a beaten attack, waves 80 s apart growing by one fighter only after 12:00 and a
  contact, an affordable queue paused in a lapse then training again, a Cottage now and then late and placed within 15 s
  of the block, a lost scout and razed Barracks recovered), Medium's plans (`medium`: each opening's army in its window
  despite a missed cycle, nothing at the foe before it, a wave below 40% regrouping by its mine and the next leaving
  from there), Hard's Expedition's plans (`hard_expedition`: each opening's army in its window, nothing at the foe
  before it; six Sellswords meeting eight Guards come home and return with eight and a Bruiser), Hard's Kingdom's
  (`hard_kingdom`: four openings, each one's army in its window on both sizes, nothing at the foe before it), Hard's
  answers (`answers`: shown Drones, its Blacksmith sooner, its Workshop and a Watchtower by every base, no upgrade
  until answered; shown Buggies, its Workshop and Cannons; the Expedition shown Cannons, its Portal sooner; Easy and
  Medium none), Hard's judgment (`wits`: its switch to the Natural timing off since Dec 9 (the scene ignored until the Hard
  Kingdom pass), a motor pool whose Drone sees a greedy natural switches to its Buggy timing and goes between 8:30 and
  9:30 with Buggies, no worker sent; a wave turns back before a fight it has seen it would lose; Easy and Medium none), how
  Medium and Hard spend early (`spend`: Hard's Four sellswords taking its natural right after its first wave, within
  two and a half minutes, with workers past one field's crew, never before its first wave by its crew; on a plan, surplus
  workers on a near free field until the natural stands, then home, a raid there bringing them home for a minute, and the
  tech building's hold from half to all of its price over a minute once the first wave has gone; a second Portal on Hard
  once its first is kept busy, one on Medium; Barracks only when kept busy on Hard and Brutal, never by the clock, Medium's
  clock kept; Easy none of it), the AI's
  placement
  (`placement`: Hard places no building on three or more of its own ground units, `Diff::clear_crowds`, where seed 17's
  turbine went under nine queueing Bots), Hard's AI (`hard`: the
  Kingdom's Balloon over the foe's likely expansion
  within 3:20 on Hard and never near it on Medium, three of six Guards sent at a newly seen undefended expansion and
  hitting it, none at one whose masts and Sellswords outweigh them nor on Medium, a wave out at the foe's buildings
  growing from home on Hard and not on Medium, Hard's Expedition finishing from 20:00, the Expedition's Factory first
  giving a machine by the time its Uplink stands where today's order gives none, Easy's and Medium's tuning as it
  was), the leash (`leash`: an idle Guard chasing a passer-by only `CHASE_LEASH` from its
  spot and walking back, an attack-move group never more than the leash off its line after a fleeing unit and all
  reaching its goal, an attack-move killing an Archer where its route bends far off the straight line (Standard and Labyrinth, seed 4), Riders shelled from past their leash going for the gun, an attack order with none), the top units
  and siege (`balance`: an elite against four of its line and 1.2-1.7 times its gold of the other's, siege behind towers
  holding 2-2.5 times its gold of massed basics and falling to the other side's tech at no more, `entrenched`; the
  probes `top_unit_probe` and `entrenched_probe` print the curves), the end (`combat`: a side with nothing left to fight with and no gold
  to train more is out, a Barracks keeping it in only with the gold for a fighter, an AI with a Barracks out when it
  falls or at once when broke, each with its `OutWhy`),
  placement (`construction`: every refusal named, unexplored ground before what lies under it, the order's error in
  the same words, `can_place` exactly "no refusal" over the map, deep water, a headquarters `HQ_MINE_GAP` tiles of
  ground from every mine in its own words while every other building keeps one), gold
  mines (`mines`: workers at a mine that runs dry going on to the nearest mine with gold; one per field on every map kind and size, holding the field's gold; any two
  mines `MINE_APART` apart and every start's own mine `HQ_MINE_GAP` off its headquarters on every kind, size and start
  count; every map symmetric mine for
  mine, each image holding the same gold and every start seeing the same mines at the same distances; a worker inside
  hidden, out of sight and reach, no healer tending it, coming out with its load; the cap and the rest waiting; a crowd of thirty never jamming; an empty
  mine taking nobody in; a mine fitting eight Villagers or five Bots and a saturated Bot mine paying about 83% of a Villager
  mine's (pinned), a main mine lasting over 20 minutes at its full rate for either people (mines last the game:
  scarcity from the rate, `CRYSTAL_GOLD`), a loaded worker walking slower (`economy`); each
  people's AI at every level gathering from mines and taking an expansion's, its headquarters `HQ_MINE_GAP` off every mine; an AI whose every base is dry taking
  another, a natural still going up counting as a base), the Market (one a
  Castle, it pays by itself), the Recruiting post (anywhere, any number, pays nothing), no map with a shaft; every building can be built and every unit
  trained (but the healers, kept in the tables and trained nowhere), each people's production lists, requirements (the
  Bruiser's Lab), no cloak, detection or shields, every ground unit walking (`peoples`), Brace and the Cannon's deploy (by itself whenever it stops),
  standing firm (`firm`: units rallied or sent to a point a firm friend covers arriving, Cannons in formation and on one
  target all setting up, a unit ringed by firm friends getting out, walking through two touching Cannons of its own but
  not an enemy's, one settling in pushed clear and never moved once settled),
  crowds (`crowd`: groups in formation passing a waypoint they crowd and arriving, groups sent to one point stopping
  round it, one held up far from its goal still on its way, a packing Cannon driving off, Balloons hanging a body apart),
  the gathering round never freezing (`round`: two starting workers stopped on their way, a line holding along the
  headquarters, the seat's own or an ally's or Cannons set up, an idle crowd against it, a Castle ringed by Cottages
  but for a gap, never banking through a one-tile ring of rock or of deep water at high tide),
  construction that stalls without a builder and resumes, a builder waiting idle beside what it finished, a
  headquarters' rally on its nearest mine (a Castle or Data center built later too) and its new workers mining there by
  themselves while a builder, a mover and a repairer do as before, a rally cleared on the building itself, the
  AI sending its new workers and builders to a mine within its next turns (`economy`), workers hopping only to a mine
  no farther from their drop-off, supply and refunds, turrets, the AI finishing
  games (also four AIs free for all and two against two on 96x96, six and eight on 128x128, and three-, four-, six- and
  eight-seat games to their end through `Game::with_seats`; a seat that is out refused and inert; every AI thinking
  every 16 ticks on a tick of its own; the Kingdom's AI raising its Market early, one a Castle, and a lost one again; one
  headquarters by each mine, and another base once every base's mines run dry), maps of 4 and 8 starts that are walkable and
  alike for every start (no vent by any main or expansion, one mine by each main), group paths (one search for a group's order, long searches budgeted,
  no shared route through rock), water (each unit's movement class, a walker's route around deep water and an
  amphibian's across it, wading, nothing firing from deep water, each people building on its own ground: a hand-built map), the tide (its cycle alike for a seed and in the hash
  only when on, no walker ever on or routed through deep water as it moves, the warning and the retreat and its
  switch, the sweep and its stun, the flood destroying behind its switch, building by the tide, nothing firing from
  under high water, a worker inside a mine not swept and coming out on ground it may stand on: a hand-built map), the Data center's area and the signal (`radio`, the arc, a penalty since Nov 27, placement and
  signal apart since Nov 27: the combat machines need signal, Bots, people and the Kingdom never; x1.3 with it and x0.5
  without, either way; an Uplink in the map's far corner giving it everywhere; the area by exact distance from the Data
  center's center, just inside and just outside the edge, off tile centers; nothing from a site or a Sentry mast, the
  signal and no area from an Uplink, its player told when it stands and when it falls; the Data center's area staying
  and the Uplink's signal gone when it falls; an ally's area and Uplink count, the enemy's not; a machine ordered out
  of the area going there, slower, striking a building out there and quick again back inside; with an Uplink the bonus
  out there, and when it falls slow again where it stood, fighting there; a seat with no source left slowed
  everywhere; the straight way taken across two overlapping areas' waist, and no word to the player for a group sent
  far out; the Expedition AI's Uplink its next building once its Lab stands and again once it falls, its machines kept
  inside its area and out of its waves until its Uplink stands (its hired people going out meanwhile), then out with a
  wave, and its one Uplink at home, in its area, never two; Expedition buildings placed only inside a Data center's area even with an
  Uplink standing, the Data center and the Uplink anywhere explored, a new Data center bringing its own area, a post and
  a turbine standing and working after their Data center falls), the
  Expedition's economy (`expedition`: energy and one grid, Nov 14: the
  grid from the Data center (12) and Substations (15) up to `GRID_MAX` 150, the Kingdom's population `POP_MAX` 200, only
  units drawing it (buildings none, a building placed whatever the grid); machines and
  mercenaries alike refused on a full grid and trained once a Substation stands; a mercenary's grid freed by its death,
  a lost Substation leaving the use over the cap; "Not enough energy" and the grid's refusals; Wind turbines paying
  `TURBINE_RATE`, five a Data center, as one Market at full Trade; Energy efficiency at the Lab, in place of Armor and
  Better drills, cutting what machines cost (each queue entry keeps the price paid for its refund); no armor on its units,
  their hp carrying it; the Rover's heavy slow salvo; as many Portals as a side builds (one a seat until Dec 8), none
  drawing grid; the Android's numbers, its grid and its training time; the Lab unlocking the Uplink (275 gold; no satellite since Nov
  13) and the Portal (an Uplink's until Nov 27), the Portal going up and training (Androids and Rovers) with no Uplink; Bots
  repairing buildings and nearby friendly machines; melee Sellswords and Bruisers hitting only the ground up close,
  the Expedition AI at every level raising Substations, turbines (five a Data center at most) and posts, an Uplink, a
  Portal (a second only on Hard, kept busy) and training Androids there), and `random_play_never_breaks_the_world`: random orders (including stale and nonsense ids) through the same
  `Game` API the browser uses, across many seeds, checking world invariants (positions, no walker in deep water, hp, occupancy grid, each seat's
  places (`check_pools`: the use over the cap only as a lost building left it, never by growing; nothing over the
  maximum, `World::sup_max`; one a seat at most of a `single` building, none since Dec 8),
  resources, miner counters, a worker inside a mine out of reach and out of its enemies' sight) after every tick. Add a
  scenario here for every rule you add or change.

## Layout

```
claude/bots/league.mjs  the pipe bot league CLI. league-schedule.mjs builds cross and mirror fixtures, including paired
                      starts. options.mjs resolves menu and lab maps. league-survey.mjs computes map summaries, mirror
                      grids and start fairness. league-report.mjs writes the tables. test/index.js runs the host and
                      league.test.mjs suites with node --test claude/bots/test/. match.mjs writes each computer seat's
                      opening as drawn at its first turn into the log header once play is over (`openings`, from
                      `Game::aiOpenings`; null for a pipe bot, never sent to one); replay.mjs forces it (`setAiOpening`).
claude/commander-voice/ the commander's voice prototype (README.md there): run.mjs (a real-time game against the computer:
                      runner.mjs with the voice session, the mock brain, the gate and the speech policy; mouth.mjs
                      speaks the order scripts in orders/ through local TTS, tts.mjs and tts_server.py; soundtrack.mjs;
                      viewer.mjs and viewer.html), scenarios.mjs (the awkward cases), capture.mjs (the demo video),
                      fake-openai.mjs and fake-gemini.mjs (local fakes of the protocols),
                      key.mjs (the OpenAI and Braintrust keys, read in code only), spend.mjs (live charges to the
                      shared commander ledger and the $45 runaway guard), trace.mjs (Braintrust spans per game),
                      openai-brain.mjs (an OpenAI text model as the brain, the Responses API) and sfx.mjs (a battle's
                      sound rendered through audio.js for the speaker-echo test)
claude/commander-lab/lab.mjs  the commander's offline lab (README.md there): a model or the scripted mock (mock.mjs, over
                      site/commander/mock.js, which the relay shares; the turn text over site/commander/render.js) plays
                      the player's seat through plan edits against the computer, a turn per wake; PROMPT.md is the
                      draft system prompt it tunes. Each game directory (target/commander-lab/) holds game.json (setup
                      and the wire edits by turn: rebuilt exactly, hashes checked), turns.jsonl (with each turn's
                      order-to-action timing from the runner's announcement events) and result.json.
                      `play` (play.mjs) has an OpenAI model play a game (openai.mjs: streamed Responses API, prices;
                      keys.mjs: keys from ~/.config/ebbfall only; spend.mjs: the shared $45 guard; trace.mjs: Braintrust
                      spans, fire and forget).
replay.html           the unlisted /replay page for local agent sparring logs. Under src/client/replay/, log.js reads
                      the JSONL and playback.js applies the seed, opening plan, the AI openings the header names
                      (`openings`, optional: each seat's as recorded, forced through `setAiOpening`; older logs draw
                      again) and accepted changes at their ticks.
                      viewer.js handles files and the replay clock, battle.js uses the game's renderer and camera,
                      timeline.js lists and seeks decisions, and viewer.css lays them out beside or below the field.
voice-lab.html        a page apart from the game for judging the announcer's voices (a second Vite entry;
                      src/client/voice-lab.js): each race's synth styles A, B, C and the device's voice D, one tap a phrase
selftest.html         the device check (a third entry): plays the golden games, says whether this device computes them
                      exactly (online play needs it); open it on a phone to check that phone
?bench                the device test (src/client/bench.js, in the game's own page): an 8-AI 128x128 game from 3:00, a
                      minute measured through main.js's loop (`probe`), the report POSTed to the relay for a PERF-XXXXXX code
index.html            page shell: top bar, canvas stage, HUD (minimap, selection panel, command card), overlays; its head is
                      what search engines and shared links show (title, description, canonical, og: and twitter: cards
                      with public/og.png, JSON-LD; test/site-preview.test.js); the help sheet (the ? in the top bar,
                      help.js); the text crawlers read is the docs' (tools/docs)
src/boot.js           entry: asks for the art (client/gl/artload.js); the menu first (menu.js, online.js's lobby, the sound and full screen (corner.js) wired at once,
                      no renderer in its graph), then loads the game (main.js) behind it; a start waits, its button LOADING…
                      (RELOAD if the game could not load; READY likewise, online.js; a page from before a deploy whose
                      game files are gone reloads into the new build once: client/stale.js); the service worker's registration
                      (an update reloads the menu at once, into the room or the challenge it was on); the first page's
                      trailer wired (trailer.js)
src/main.js           the game (boot.js loads it): wires the sim (via src/engine) to the client, fixed-step loop, start/end
                      screens (the end card's line says what ended the game from the sim's `G.outWhy`: a side's last
                      building fell, it had nothing left to fight with and no gold to train more, or it conceded), events; awaits the WASM (`engine.ready`) and, through gl/render.js, the art
src/style.css         all styling; design tokens at the top of :root; a desktop (a fine pointer, wider than 620 px) and a
                      tablet (a coarse pointer neither on its side at most 500 px tall nor at most 620 px wide: the
                      phones' blocks) have the canvas edge to edge, the top bar floating over it as the HUD does, what
                      sat in the stage kept in place (the safe area counted); phones keep the box;
                      the desktop HUD (a fine pointer, at least 1100 x 560 px; its last block): the same floating layout
                      at a monitor's size in units of --u (1 px at 1440 x 810, 0.9 to 1.1), every size from one table
                      of custom properties (three text sizes, 12, 14 and 17 units, none under 12 px; the icons; the
                      minimap's 190), the top bar as two corner clusters (gold and POP; the clock and the buttons, icons
                      only), 88 x 68 card slots whose blank ones are wells (quiet ones under an army's card: card.js
                      `army`); the menu's small text on a monitor (14 and 12 px)
src/engine/           the client's view of the Rust sim: index.js starts instantiating the WASM (`ready`: nothing calls
                      the sim before it has resolved), core.js mirrors it into the
                      G / map / entity-object shape the client reads and turns orders into calls by id (and keeps
                      the last few `mapPreview`s: the menu's thumbnail and the ground's starts ask for the same one).
                      constants.js reads the sim's tables (pkg/data.js, generated by build:wasm) and adds hotkeys
                      and descriptions;
                      util.js small helpers (and the menus' levels: `LEVELS`, Easy, Medium and Hard as the sim's 0, 1
                      and 2 since Nov 13, `levelOf` reading a stored 3 as 2, `DIFF_TIPS` each level's chip, Hard's
                      income bonus told); golden.js the golden games' table and runner (Node test, browsers in CI,
                      selftest.html). pkg/ is generated by build:wasm and not committed
claude/               play against Claude: PLAN_VOCAB.md (the plan vocabulary Claude writes from: every field, its range and
                      default, how the AI economy and its waves work, deltas and intents, reading the summary) and
                      PROTOCOL.md (the embed contract: the link's modes, the allowed origins, every message in and out)
crates/endfall-lab/   the balance lab (README.md): a binary on the sim as a library, all I/O, clocks and threads
                      here; batch.rs (the cells and seeds, one game played and recorded, threads in a fixed order),
                      many.rs (many-seat cells, seeded matches and idle/control pairs), many/metrics.rs (tick timing,
                      allied responses, the answerable ones and those on the idle seat, and wave arrivals), many/report.rs (format totals and targeting intervals),
                      many/tests.rs (seat layouts, observer scenarios and the reproducible batch),
                      report.rs (figures, Wilson intervals, target checks, key figures, Markdown and JSON), styles.rs
                      (each level's win rate by the style its seats drew, against itself and across the levels, and
                      the style parity checks; in report),
                      compare.rs (two reports seed for seed, both seatings of a seed one unit; unpaired intervals
                      when they share no seeds), paired.rs (the paired bootstrap interval and the exact sign-flip
                      test), sheet.rs (the formula sheet, the sim's own absorb/hull_loss), json.rs, stats.rs,
                      plans.rs (random AI plans through World::set_ai_plans, the batch, the controls, the report),
                      turtle.rs (a never-attacking Medium against Medium; with --weak against Easy, the newcomer's
                      first hit: when, and that wave's units), waves.rs (every AI wave: its units and value, against
                      the defense on arrival, its result, where its units fell; in report and turtle), human.rs (a
                      human's opening: a plain scripted player alone, its bank, its waits for gold and its production's
                      busy share from 1:00 to 8:00; in report), trace.rs (one game of any seats and teams, each
                      seat's gold, workers, buildings, army and AI wave state at intervals: a stall from a grind; a
                      seat may follow a lab plan, `--plans`), early.rs (the Expedition's first eight minutes in the
                      report's games: banks, workers, army, buildings and gold mined at 2, 4, 6 and 8 minutes, where its
                      bank floats by what its AI did with its gold, `AiNotes::spend`, and its first wave), duel.rs (play against Claude: `duel`, a written plan code
                      on Hard against an AI, with check-ins answered from a file, each answer landing `--delay`
                      game-seconds later; `plan-gate`, plain Hard against Hard with an empty plan, seed for seed), the `summary` command (main.rs: one game's summary JSON, src/summary/), bets.rs (rush, defense, tech: the 3x3, from Medium's tuning or `--level Hard`; and expand wide and mass, the owner's opening against each plan), owner.rs (the owner's
                      opening, a frozen scripted Expedition, `owner-v1`: an early second Data center, turbines, a mass
                      and a push, defended or undefended; `owner` against the Kingdom's AI at each level, with when the
                      Kingdom first hit its natural and whether it contested its third base within two minutes of its
                      finishing), tiers.rs
                      (attack now or invest further: a committer at each layer, basic, mid or top, against a teching
                      opponent, the bets' tech plan or the greedy human),
                      model.rs (logistic regression by IRLS, deterministic).
                      experiment.mjs pins and caches the native price-sheet build. price-sheet.mjs resolves the
                      manifest against its control and generates the typed definition overrides. prices/ holds the
                      staged sim lookup patch, the Portal queue check and the three sheets for the paired screen.
                      map-sheet.mjs validates local generator and duel settings. maps/staged.patch connects the native
                      map generator and start assignment. maps/terrain.rs places symmetric features.
                      maps/measure.rs checks the finished map before play and records measurements and skipped seeds.
                      An empty map sheet bypasses the map patch. Active sheets share a binary per price treatment
                      and write separate reports under target/lab/maps/ keyed by both manifests
crates/endfall-sim/   THE GAME. Rust, no I/O, no clock, no HashMap iteration. Builds natively for cargo test.
  src/data/duty.rs    standing-order contract, validation and presets using the production data in humans.rs and vael.rs
  src/duty_game.rs    player-seat WASM methods for standing orders and HUD readback
  src/world/duties.rs per-seat duty scheduler, expiry, command handling and hash
  src/world/duty_orders.rs ordinary purchase and worker assignment paths used by both duties
  src/world/duty_economy.rs worker target, safe mining, supply and expansion
  src/world/duty_production.rs building targets, prerequisite order and weighted unit mix
  tests/gameplay/duties.rs standing order gameplay, validation, replay and lockstep scenarios
  tests/gameplay/linked.rs a challenge's setup check (linked.rs): every setup the menu makes passes, what none makes is
                      refused (no panic on short lists), and a check changes no game
  src/commander_game.rs the commander's WASM methods for this Game's seat (`planEdit`, `planStatus`, `commanderStream`,
                      `commanderWake`, `commanderHeader`) and `Game::may_carry_plans`, the one lockstep predicate
  src/world/commander/ the commander (experimental, off by default; "Commander" in Rules in detail): mod.rs (the
                      seat's `Commander`, edits on and off), items.rs (items, edits, states and reasons as values),
                      codec.rs (wire command 21's body), checks.rs (an item against the world: every id, kind and point),
                      edits.rs (insert, replace, cancel, reorder, clear, pause, resume, drive), pending.rs (bids and
                      announced actions: the priority, the event, the lead by steps, the check when due), hands.rs (the Master
                      profile's budget),
                      runner.rs (the turn, `when`, spend order, the standing rules first), known.rs (the enemy
                      buildings the seat knows of), spend.rs (build, build by a mine, train, research), units.rs (move,
                      attack, gather, hold, defend, rules), produce.rs, waves.rs (wave, raze), home.rs (the home pool, units sent coming home), army.rs
                      (the enemy army seen), scout.rs (the scout item and scouting for a headquarters by a mine),
                      sites.rs (candidate sites from the AI's placement and site scorer), hash.rs, status.rs
                      (`planStatus`'s JSON)
  tests/gameplay/commander.rs every item kind, `when`, spend order, the driver, announced actions, shared units,
                      holds, seen deaths, mines as last seen, refusals, the hands' cap, duties, off, pause, the stream
                      (fights gathered, stable labels) and header (sites apart), lockstep and replays
  tests/gameplay/commander_batch3.rs units coming home, home by any base, a defense going in together, a rally held,
                      scouting (with a worker; finding a hidden expansion), the enemy army and attackers counted,
                      status, the supply lead, turbine sites, a wave's strength check and return, saving, background,
                      spending held
  tests/gameplay/commander_batch4.rs the enemy estimate (its floor, staleness, production in the header), produce taking
                      turns and shares (a starved one told), a gather at a mine not seen yet, a defense's leash, train
                      unit by unit, a large enemy group near ours waking the model
  tests/gameplay/commander_batch5.rs produce's turns (Knights at half with Guards and Archers, Knights beside Guards
                      on four Barracks, no income), production stalled told, produce's status and a replace keeping its
                      count, pokes and stragglers as news, a real attack waking at once even right after another wake,
                      a wake held within the merge window told when it ends, losses counted over the fight's window
  tests/gameplay/commander_batch5b.rs the estimate's labels (seen now, a partial view), an attack's leash, a raze's
                      minimum into defenses, a wave's cooldown for units pulled back, the idle-home reflex, a train
                      batch beside produce, a raid at home waking at most once, a group out meeting an equal
                      force waking, a big raze spreading
  tests/gameplay/commander_review3.rs a defense's gathering never walked home, its gathering point on open ground, the
                      saving clock only while saving, the background floor, taking control forgetting units sent, a new
                      order's first action ahead of the standing items' upkeep
  tests/gameplay/commander_items.rs the home group, mine roles and a headquarters by a mine, the header's additions,
                      battle news, falling back behind a group, the end line, produce, wave, raze (its group once, never
                      the wave's home pool, never a trickle) and their refusals
  src/data/           the only source of game numbers: mod.rs (constants, kinds declared once by `kinds!`, the shape
                      of definitions and factions), humans.rs and vael.rs (each race's units, buildings and faction: the
                      Kingdom and the Expedition since the re-theme, their sim keys `humans` and `vael`), abilities.rs,
                      upgrades.rs (Energy efficiency, two levels at the Lab: machines cost `ENERGY_COST` of their price, `World::unit_cost`; Trade at the Market), diff.rs (AI tuning per difficulty: its tier by the clock, `tier_at`, Easy
                      to its mid tier only, Medium's and Hard's top tier from 8:00; Easy never retreats; Easy's clumsy waves
                      growing by one from `clumsy_until`; a people's own expansion time, `expand_at_of`: Medium's and
                      Hard's Kingdom at 7:00 on 96, 10:00 on bigger maps, Hard's Expedition at 7:00, read through `World::expand_time`;
                      a people's own opening, `people`, `PeopleTune`: its workers, first wave and Lab's time over its
                      level's, applied before its style, `Diff::for_people`: Easy's Kingdom, Medium's and Hard's
                      Expedition),
                      plan.rs (a plan for an AI seat, play against Claude: the code's grammar, strict, each value
                      clamped and noted, `Plan::apply` over Hard as its drawn style plays it, deltas, intents;
                      claude/PLAN_VOCAB.md), style.rs (AI play styles, PRD: AI styles and the level ladder: Pressure, Timing, Boom, weighted
                      per level, `STYLE_WEIGHTS`, Easy never Pressure; `styled` turns a level's tuning into a style's
                      with a seat's six draws: a leaning unit, `Diff::focus`, its mix ratio at two thirds; Easy's army
                      cap, 8 to 14, its finishing time, 20:00 to 23:00, and mid tier, 10:00 to 13:00, and Boom's one or two top-tier units from 15:00,
                      `top_max`; every seat's stalled-game push from 13:00 to 17:00, Hard's from 10:00 to 13:00; drawn at each AI seat's first turn
                      from the world's RNG, `World::draw_style` in ai/mod.rs, kept in its brain and read through
                      `World::tuning`; a lab plan's seat plays its plan; `World::set_ai_styles` forces one, the lab's
                      only; never shown to the player; since Dec 1 the style itself is the seat's opening draw,
                      `World::seat_opening`, from the match's seeds and the seat, the six world-RNG draws kept),
                      opening.rs (the AI's openings as data over a level's tuning, `OPENINGS`: per people and level, each
                      with the style its draws are made in, a row in `HELD` out of its level's draw but still played when
                      forced or switched to, `Opening::drawn`: Hard's Cavalry and siege, Four sellswords (retimed Dec 10 to six out at
                      5:00-6:30) and Castle watch since Dec 9; Easy's gentle company or Archer line and home Sellswords or
                      late motor pool, Medium's Vanguard or Castle watch and Motor pool or Portal, each with its window,
                      `Diff::first` to `first_by`, and its push's unit, `first_needs`; Hard's Expedition's Four sellswords,
                      Motor pool or Portal, each from one Recruiting post, followed up its own way after its first wave,
                      `Opening::then`: the Sellswords' recall, `Diff::recall_at`, a wave that meets more fighters than it
                      has left coming home to return with eight and a Bruiser, their Factory first after the rush, and
                      every wave rallying home when visibly outmatched; the Motor pool's sixteen at 6:30-8:00; the
                      Portal's Uplink after its first elite, `Diff::relay_after_gate`; Hard's Kingdom's Vanguard, Archer
                      company, Cavalry and siege (a second Castle at 2:30, saved for, its Watchtower first, Cannons and
                      Knights by 10:00, the answer to a Portal) or Castle watch, its towers before its tech,
                      `Diff::towers_first`; drawn with
                      equal
                      weights by the seat's opening draw, `World::set_ai_openings` forces one by its name among its level's
                      rows, the lab's and the tests' only; never shown; a seat's plan, play against Claude, applies over
                      the opening and over the level's play after its first wave alike),
                      profile.rs (the AI's hands per level, `Diff::profile`: the bot league host's numbers,
                      claude/bots/profile.mjs, 40/80/120/150 orders a rolling minute, 1/1/2/3 a second, 75/45/24/15 ticks
                      to react, 1/1/2/3 attention areas of 24x16 tiles over 3 s, and the seeded lapses; `seat_draw`, a
                      seat's own draws from the match's seeds, never the world's RNG),
                      tide.rs (the tide's cycle, levels, warning and sweep), radio.rs (the area's and the signal's
                      numbers: which machines need signal, the Data center's area, the Uplink's map-wide signal, the speed
                      with and without it), export.rs (the tables as
                      JSON, one small writer). Places: the Kingdom's population, the Expedition's grid (`Faction::grid`):
                      a unit takes its `supply` (`World::takes`), a building gives its `supply` once finished and
                      takes none (only units take places, on both sides); capped by
                      the buildings and the maximum (`World::sup_max`: `POP_MAX`, `GRID_MAX`, the same on every
                      map; `room`). A building that `pays` earns its rate a second (the Market, the Wind turbine),
                      `per_hq` of them a finished headquarters. Each side's words: `Faction::money` (gold, energy)
                      and `ore` (gold, thorium). A `single` building is one a seat (`World::single_room`; none since Dec 8, the Portal was)
  src/jsmath.rs       JS-exact helpers: Math.round, Math.sign, ToInt32, V8's Math.hypot; libm for trig
  src/map.rs          the map's size (`MapSize`), terrain generation (2, 4 or 8 starts, one start's share and its
                      symmetric images: `max_starts`, `seat_starts`, `team_starts`), nodes (each base's crystals in an
                      uneven clump to one flank of its headquarters, `add_clump`; no map has a mine shaft since the re-theme's
                      economy: the generator still lays them, so the ground they shaped stays, and takes them up at the
                      end, `take_up_shafts`; then each field's crystals become one gold mine, `lay_mines`: 2x2
                      (`MINE_SIZE`), neutral, holding the field's gold, by orbit under the map's symmetry: the orbit's
                      first field finds a square where its crystals lay whose images all fit too (`mine_spot`: open
                      ground on its sides facing the nearest start or expansion, `HQ_MINE_GAP` off every start's
                      headquarters and a start's own exactly that far square to a side, `MINE_APART` from every other
                      mine and image, its own image under any element that maps the field onto itself, every start and
                      mine still in a walker's reach) and every image square gets a mine of the first's gold; the
                      expansions' sites keep their mines apart as they are drawn (`exp_mine_apart`, a field turned off
                      the far side where it must, `exp_outs`), the center's mines lie on a ring between neighboring
                      starts (`centre_ring`); the Kingdom's Market is built in its base, one a Castle),
                      occupancy grid, nearest_free;
                      heights and water (`height`, `ground`: land, shallows or deep at a water level; `Foot`, `passable`,
                      `nearest_passable`, `reach_from`: where a unit of a movement class may stand)
  src/path.rs         A* + line-of-sight smoothing for a walker's `Foot` (f32 cost grid, fixed heap tie-breaks, a
                      look-ahead window)
  src/world/          the world: mod.rs (World, step, state_hash), types (entities, events), seats.rs (seats, teams,
                      starts, who is out and why, `beaten`, `OutWhy`: an AI's seat once its last building falls, a
                      person's once no worker is left either, or anyone's with no finished headquarters, worker, fighter
                      or factory with a unit in training or the gold to train a fighter; the last team standing), orders (placing:
                      `place_refusal`, the one placement check, a `Refusal` and its words (an Expedition building but the Data center and
                      the Uplink only with its center inside its side's area, a Data center's, `Refusal::Area`, data/radio.rs
                      `needs_area`: placing only, nothing goes offline), that `can_place`, the order,
                      the AI and the client's ghost read), spawn (a headquarters' rally starts on its nearest mine,
                      `default_rally`; a new worker walks to its rally point, or mines there for a rally on a mine, and
                      waits where it stepped out with none; the AI
                      orders its own, `ai/economy.rs`, from any mine on its side once those by home run dry), economy (gold mines: a worker walks
                      to a mine's side and goes in, `Phase::Mine`, `Unit::inside`: not drawn, not targeted or hit, out
                      of its enemies' sight, pushing nobody, safe from fleeing; up to its kind's `mine_cap` inside (eight
                      Villagers, five Bots: whoever is inside counts) for `MINE_TIME`, the rest waiting at its side,
                      and out with its kind's `mine_load` (a loaded worker walks at `LOADED_SPEED`; an AI seat's income
                      multiplier, `Diff::income`, applies once, to each load banked, its rounding's fraction carried per
                      seat in `World::income_frac`, hashed, `bonus_load`, and to a paying building's rate); a main mine holds seven
                      `CRYSTAL_GOLD`, over 20 minutes at its full rate, so a normal game never runs it dry and expanding
                      is a choice for rate; an empty mine stays, takes nobody in, its workers to the nearest other; a
                      worker held up by units `WORK_PATIENCE` on its route within two bodies of touching its mine or
                      drop-off, the ground between walkable, is there, `reach_work`, so a crowd by the headquarters
                      never freezes the round), construction (a finished building's crew waits idle beside it),
                      repair.rs (paid repairs for buildings and parked machines), ai/repair.rs (idle workers service the home rally),
                      wire.rs (commands as numbers for the network: encode, a total decode),
                      combat (the leash, `CHASE_LEASH` in data: a fight a unit picks up itself, idle, at a rally point,
                      on an attack-move or answering fire, follows its target only that far from where the fight began
                      (its spot, or the point of its route where the march turned: `Back`), the longer reach of the two
                      on top (a gun shelling it from afar can be gone for); let go there, it walks back to that point
                      (`Task::AMove`'s `rejoin`, picking no fight on the way) and only then marches on, so a fleeing
                      target cannot pull it along leash by leash; a shooter off the leash is not answered; idle guards answer a
                      shooter that hits a building in their idle look, `guards_answer`), movement, paths.rs (a group's one route shared by the units of one order, long
                      searches budgeted per seat per tick), fog, tide.rs (the water level's cycle, the warning and the
                      retreat, the sweep), radio.rs (the area and the signal: a finished Data
                      center's 18 tiles of its side or an ally, by exact distance from its center, are where the
                      Expedition's buildings go up (`in_area`); the combat machines go anywhere, moving x1.3
                      (`IN_RANGE_SPEED`) with the signal, inside the area or anywhere while a finished Uplink of their
                      side or an ally stands (`signal_everywhere`, `has_signal`), and x0.5 (`OUT_OF_RANGE_SPEED`)
                      without, everywhere for a side with no source left (`radio_speed`, read by `live_speed`); only
                      speed changes, not damage; the sources listed again when they change (checked each tick: derived,
                      not hashed; a seat told when its map-wide signal comes or goes), and handed to the client as the
                      areas' circles (`radio_circles`, Game.radioCircles: x, y, reach per Data center of a side and its
                      allies) and Game.radioWide. The AI raises one Uplink at home as its next building once its Lab
                      stands, and again when it falls, `uplink_due` in ai/build.rs; its forward Uplinks went on Nov 27); economy.rs keeps each seat's places (`World::supply`, `recalc_supply`)
  src/ai/             scripted opponent: mod.rs (its turn every 16 ticks, each brain on a tick of its own, phase by phase),
                      economy, build, research, produce, army, press, scouting, spend (how it spends early), team.rs (Dec 3, the PM: play beside
                      allies, only while the seat has an ally still in, `World::has_ally`, its numbers `Diff::team`:
                      an attack on an ally's base it sees, worth two line units or more and within reach of its rally,
                      draws its idle fighters at home, nearest first, until with the ally's own there they are worth a
                      third more than the attackers (from two thirds of its army at home, all of it against an attack
                      bigger than that), or its wave out not yet at its goal and nearer the attack (`tend_help`,
                      `divert_wave`; never while an armed enemy is at its own buildings; more from home every 10 s while
                      the attack still outweighs them; home after the ally's base is clear 10 s, 90 s at most; its
                      helpers hashed); every ally plays against the team's foe (`team_foe_of`: the
                      enemy an ally's fighters press at a building it sees, else the one nearest the team's starts,
                      ties by seat from the team's lowest: the same for every ally, a person's attack drawing it as an
                      AI's does), gathers at the team's rendezvous short of the foe's start (`rendezvous`), goes in once
                      an ally on its way out is there too (45 s at most) and sends half its count or more to join an
                      ally pressing the foe (`joins_ally`, `WaveWhy::Joined`)), ffa.rs (Dec 4, the PM: finishing a
                      free-for-all, only in one, `World::free_for_all`, its numbers `Diff::ffa`: its `army_seen` counts
                      its foe's army only; a raid at home calls its wave out back only when worth 1.5 times its army
                      at home and the wave is not winning at a building (`recall_wave`, `wave_winning`); its foe is the
                      nearest enemy, or the last whose fighters worth 125 came at its buildings, within two minutes, if
                      that one's start is no more than 1.5 times as far (`ffa_foe_of`, `Ai::hit_by`); from 25:00 with
                      three seats or fewer in, the endgame (`ffa_endgame`): the weakest enemy it knows a building of
                      (fewest known, then the smallest army it saw, `Ai::sightings`, then the nearest), every wave
                      massed to its cap (or for 5 minutes since the last left, with its count) and sent as a push with
                      no reserve and no strength check, its idle fighters at home joining the wave out every 30 s,
                      three or more, while it is not outmatched, at any level, and a sweep of every enemy start still
                      in that a wave keeps up until it finds something; `hit_by` and `sightings` hashed, set only in a free-for-all), and hands.rs (Dec 1; Stelian: one brain, a
                      profile per level, never pro speed): the phases never touch the world, every player-equivalent
                      order goes through `World::ai_order`, waits in the seat's backlog, is charged against its level's
                      profile in priority order (fight, army, economy, build, produce, scout; an order whose attention
                      area is not free waits), waits out the reaction delay and is checked again when due (its units
                      still the seat's, an enemy target still seen, still legal). Orders given on one tick with one
                      purpose, verb and target are one action (one click); an order a unit already carries out costs
                      nothing (`ai_task`: the task the brain counts on); a newer order for a unit replaces its waiting
                      one; gold the held orders will spend is spoken for (`ai_afford`); an order not charged within 10 s
                      is forgotten. Lapses (`World::lapse`): in a minute drawn from the match's seeds, production or
                      scouting forgotten for a while (Easy often, Medium now and then, Hard and up rarely). The hands
                      live in the seat's brain and are hashed; `World::set_ai_instant` (tests of the brain's decisions,
                      the lab) carries orders out at once, exactly as before the hands. Hard's Kingdom (the AI rework, Dec 1;
                      Brutal too, sooner and more): its Balloon flies round the foe's likely expansions, the free mines
                      nearest the foe's start, one a minute (scouting.rs `tend_rescout`, `Diff::rescout`); an enemy
                      expansion it knows of draws three foot units from home at once unless the defense it knows of
                      there (the units it sees, the towers it has seen) is worth as much (press.rs `tend_hunt`,
                      `Diff::hunt`); and its idle fighters at home join a wave that stands at an enemy building it
                      sees, not outmatched, four or more every 30 s at most (press.rs `reinforce_winning`,
                      `Diff::reinforce_every`). A people's own tuning at a level (`PeopleTune`) may set these, its
                      income, its finishing and its air factory first (`Diff::air_first`, a lab variant, on no level).
                      Hard's Expedition finishes from 20:00 as Easy does (`finish_from`). The Expedition's at the balance pass: its
                      mercenary line is held to its own share of the grid (`line_grid`, `line_max`); at that share
                      (`line_capped`) it raises its Factory sooner and adds Factories, not posts, as money piles up;
                      it keeps grid free for its Portal and an Android (`elite_reserve`), raises one Portal
                      (`tech2_due`; a second only kept busy on Hard, spend.rs), and trains the Android
                      there first when the grid is tight; its Wind turbines are its Market (five a Data center). Its crew is sized by income (`crew_of`: as much gold a trip as the
                      Kingdom's Villagers, so fewer Bots). Easy is clumsy (`Diff::wave_only`): its waves are just
                      their size (its first three or four units at 8:00, the rest at home), growing by one, and since
                      Nov 14 they never retreat (`retreat_below` 0, `give_up` 0: they fight to the last unit): until
                      12:00 and a wave of its has reached the foe (`clumsy_until`, `Ai::reached`) a wave that fell does
                      not grow the next, then each grows by one; its first wave leaves at 8:00 (no hit before it on any
                      map) and its army stops at the cap its style drew, 8 to 14 fighters (`army_max`, by units: its
                      gold banks) until it starts finishing (`finish_from`, 20:00 to 23:00, once a wave of its has reached the foe): then the cap lifts, its
                      waves take its whole army and its idle fighters at home join a wave out once a wave's count
                      (`reinforce_finishing`), so Easy against Easy ends. A Boom seat holds its natural's price from its other buildings while it is due
                      (`Diff::natural_first`). A level may cap a
                      race's towers (`tower_max`: one Sentry mast for Easy and Medium, one Watchtower for Easy). A wave
                      left with only machines held quiet at their coverage's edge is over, and so is any wave quiet for
                      90 s (`WAVE_QUIET`); the army it expects of the foe falls with the units of that sighting it sees
                      fall (`army_seen_ids`), and a wave short of its count goes when it crushes that (`crushing`). The
                      Expedition's Uplink (the signal across the whole map, Nov 27) is its build order's first building
                      once its Lab stands, ahead of supply and its natural, its price held from its factories as the
                      build order's `want`, and again when it falls (`uplink_due`); until one stands its machines stay
                      home (`held_machines`): out of its waves, defending only within their reach of its Data centers'
                      areas, back at the rally when idle; machines out when it falls stay with their wave. A wave's
                      machines march at the pace of its slowest hired walker (`pace_machines`). Against enemy siege
                      seen (`siege_seen`, the Cannon, the Rover) a level that adapts trains its dive unit (`AiScript::
                      dive`: the Knight, the Drone) one per line unit and holds its price (`dive_hold`); on contact
                      its wave's melee units and dive unit go for the nearest enemy siege gun it sees within 14 tiles
                      (`dive_at_siege`) and its Balloon flies over its wave, its sight past a Cannon's reach
                      (`escort_scout`), both on a level that adapts; a stalled game (`Diff::stall_from`, drawn per
                      seat between 13:00 and 17:00 for Medium, 10:00 and 13:00 for Hard and up: nothing razed by its side for 5 minutes, 3 on Hard,
                      `Diff::stall_window`, with some of the foe's army
                      it saw still standing) masses its next wave for
                      up to 3 minutes towards the cap (`STALL_HOLD`), never leaves while the foe is at its buildings,
                      and pushes without giving up (`Ai::push`); Hard's push takes everything (`Diff::push_all`: its
                      reserve goes too, and past the hold it goes with half its count or more), and from its stall time
                      a Hard seat behind the foe's army it last saw builds nothing but supply until it has caught up
                      (`Diff::army_first`; a Medium seat at any time, its Expedition never while it has no barracks of its own); the home reserve alone never keeps a wave short of its count (two passive
                      Kingdoms each kept a quarter home and neither came: Nov 15); its Portal
                      holds the price of the elite it trains next (`gate_hold`, the Android first); its crew grows with
                      each base past the first up to four (army.rs, produce.rs, economy.rs)
                      Its answers to what it has seen (answer.rs, Hard and up, `Diff::reacts`, `data::Answer`; Dec 6):
                      the most of a class (armed flyers, siege, a Buggy mass) seen at once, kept for a memory
                      (`Ai::seen`); alarmed, it raises the buildings its answer's unit needs right after supply, holding
                      their price from its units (`Diff::tech_hold`, a half on every level otherwise), fields the
                      answer's mix with a least count, caps its line, wants towers by every base, expansions too, and
                      researches nothing until answered; against air its anti-air counts the flyers it remembers
                      Its judgment of what it sees (wits.rs, Hard and up, `Diff::wits`, `data::Wits`; Dec 8): its waves
                      go for an enemy headquarters with no tower it knows of by it first (`soft_target`), turn back
                      before contact from more than they can take and join the next (`turns_back`), wait past the all-in
                      clock for a bigger army seen lately (`gate_seen`; never a stalled game's push), wait while a foe's
                      wave is on its side of the map (`foe_coming`); a quarter of its army stays home while a
                      headquarters of its goes up (`expanding`); with no scout unit a worker looks at the foe's natural
                      spot (the Expedition after its first wave, the Kingdom while it may switch); and (its Cavalry and
                      siege's switch to its Natural timing off since Dec 9) a motor pool (by
                      6:30) or a Four sellswords' follow-up (by 7:30) to its Buggy timing (three Factories, Buggies only,
                      `Diff::air_factories`, `air_only`), the Expedition looking with a spare Drone, never a worker,
                      before its first wave
                      (`tend_switch`, `World::settle_opening`); none of it while the seat has an ally still in (`World::wits`)
                      How it spends early (spend.rs, `Diff::spend`, `data::Spend`; Dec 8): on Hard and Brutal, another
                      producer of a kind kept busy 70% of the last minute with gold piling up (`busy_producer`,
                      `Ai::busy`, up to `Spend::busy_most`: a second Portal; never a barracks ahead of a due air
                      factory) in place of the schedule's clock (`rax_schedule`; Medium keeps its clock), both peoples;
                      at Medium and Hard the Expedition's natural
                      once its crew saturates its home field (Hard's before its first wave in a duel, after it with an
                      ally still in, `Spend::natural_solo`, and after its press for the Four sellswords; `natural_by_crew`, a share of
                      its price held from its units, `Spend::natural_hold`, and all of it from its buildings) and its
                      crew one base ahead while it goes up (`Spend::base_crew`; the Kingdom keeps its clock,
                      `SPEND_KINGDOM_HARD`, and at Medium spends as before). Long-distance mining (`ai_far_mining`, `far_field`: workers past
                      the home crew to the nearest free field on its side within `far_tiles` path tiles until the
                      natural stands, home on a raid near the field or them for `far_rest`) and the tech building's hold
                      ramped to all of its price after the first wave (`Diff::tech_ramp`, `tech_share`) are on no level,
                      a plan's (both cost the Kingdom its games, data/diff.rs); its state hashed once set
                      (`Ai::hash_spend`)
                      Crews at the knee (crews.rs, Hard, `Spend::mine_crew`; phase 4, Dec 9): a mine pays at most 448
                      gold a minute (eight Villagers or six Bots inside), reached with 11 Villagers or 9 Bots at the menu
                      maps' headquarters distances, a worker past that adding 0-2 a minute; Hard trains that crew for
                      each mine its headquarters work (`worked_mines`, `knee_crew`; one going up counted while ahead; up
                      to `crew_mines`), the headquarters whose own mines are shortest first, and spreads its workers so
                      each mine has its crew (`ai_balance_crews`); another base once every mine it works has its crew
                      and nothing armed has come at its buildings for a while, past its openings (`base_at_knee`,
                      `base_after`); a plan's `workers` keeps its own head count; an opening's towers by each base
                      past its main from the moment one goes up (`Spend::base_towers`, `base_tower_spot`: Hard's
                      Portal, a Sentry mast by its natural, Dec 10). Where it takes a base (sites.rs,
                      `Spend::site_mine`, the AI branch of `expansion_for`; a player's duty keeps the nearest mine it
                      has seen): by the gold one headquarters reaches, two free mines within `site_reach` of one spot
                      counting double (one base mining both), less the walk from its main, the ground nearer the foe's
                      known bases than half the way, and how open the spot lies (`best_site_by`: with its tuning's
                      numbers; the commander's header weighs a person's seat's candidates with Hard's)
                      Taking control (control.rs, Hard and up, `Wits`, off with an ally still in; phase 4, Dec 9): a
                      wave that pulled back merges into the next, which leaves once the army has gathered at its rally
                      (`regroup_wait`); once an attack at its buildings worth `recover_min` has broken, its next wave
                      hits within `recover_for` with half its count, whatever its gap (`tend_recovery`, `recovering`);
                      pressure from a small group (`tend_harass`, `Ai::harass`): a squad of its quick units (Riders and
                      Knights, Drones and Buggies once the Expedition's signal reaches everywhere; a quarter of its
                      fighters at most) goes at a foe's headquarters going up as soon as it sees one (its builders,
                      then the site: `deny_target`), else, after its first wave, at the workers by an untowered base
                      (those farthest from the foe's towers first) or an exposed producer while its own base goes up or
                      its next wave gathers; in by a way off the straight one, a hurt unit home on its own
                      (`harass_hurt`) to wait at its rally out of its squads and waves until it has `harass_ready` of
                      its health again (`Ai::mending`, `tend_mending`: a living unit recovers there, a machine parks
                      within `repair_rally` for its workers to repair; 75 s at most), out once
                      the defenders are worth `harass_flee` times it or a tower reaches it, then a rest and the other
                      side; its siege guns are not moved while set up with an enemy in reach (`siege_holds`; stepping,
                      `siege_way`, a plan's only); a few ranged units a turn step back from melee while reloading
                      (`tend_kiting`); its state hashed once set (`Ai::hash_control`). No action cap is raised
  src/lib.rs          the wasm-bindgen surface: Game (orders, queries, flat snapshot arrays, events)
  src/linked.rs       a single-player setup from a link (a challenge): the menu's maps, sizes, seats, peoples and
                      levels only, seat 0 the one person (`checkLinkedSetup`, asked before a challenge is played: an
                      extra guard after challenge.js's strict decoding; pure, no game changes)
  src/lockstep.rs     a networked Game: orders out to the relay, everyone's back on their tick (Notion: Multiplayer design)
  src/snapshot.rs     the snapshot records, each declared once (writer + field names the client reads by name)
  src/summary/        the game summary (opt-in, `Game::recordSummary`; `summaryJson`, core.js `summary()`, null while
                      off; `npm run lab -- summary`): each seat's
                      economy and army by the minute (its units every 5 minutes), spending (workers, army, buildings,
                      expansions, towers, tech), production, research, attacks (an AI's waves, a person's units come
                      near enemy buildings: attacks.rs; why each wave went and ended, `World::ai_notes`, and its
                      strength against what it met at contact), trades by unit type in value, losses, what it saw of its
                      foes by its own sight (`World::seen`), an AI seat's drawn style, the main fights and the end,
                      places named after bases, as compact JSON (json.rs) for a reader between games; a planned seat's
                      "plan vs what happened" (plan.rs: each step's planned time against when it happened, with the AI's
                      own reasons for the wait); check-ins for a planned seat during play (checkin.rs, opt-in,
                      `Game::recordCheckIns`, `takeCheckIn`: every 2 game-minutes and on key events, a short digest of
                      its own state and what its sight showed); the commander's stream for a seat with it on
                      (stream.rs, started by `planEdit` on: ranked lines; stream_header.rs, the header; groups.rs,
                      distance clusters with stable labels; sight.rs, the seat's memory of mines and enemy buildings;
                      mines.rs, the mines' fixed roles and walks;
                      "Commander" in Rules in detail);
                      read-only, observed after each tick, no hash moves; no UI shows it
src/client/           everything that touches the browser
  gl/render.js        PixiJS renderer: camera + zoom (a phone starts at 1, a desktop with 1050 px of the map across its window (never closer than ZOOM_MAX, 2.5), both on the map: nothing past its edges at the sides or the top; all the way out a window shows at most 1800 x 1012.5 world px² of the map in its own shape, `zoomLimit`, so a bigger monitor shows bigger units, not more map: a phone's limit stays ZOOM_MIN, 0.75; and never wider or taller than the map; a desktop's and a tablet's map edge to edge, `bleed`: the camera keeps to the map at the sides and past the top and the foot only as far as the floating top bar and panels cover (the foot's room up to the minimap's top, or SELECT's over it on a touch screen, read on each resize), where the apron, rock drawn APRON tiles past the map with its edge's fog, shows instead of the dark; a phone's box keeps its room past every edge), dual-grid terrain,
                      sprites (buildings, gold mines and walking units in one layer sorted by ground y: a mine by what
                      it has left, `mineStage`, mine_full/low/empty, a worker inside it not drawn; this side's units behind a
                      building as faint silhouettes, masked to the building's pixels), effects, lights, fog, minimap;
                      the selection marks (one thin whole ring, red for an enemy, round a unit's feet or a building's
                      footprint, `selRing`) and the health bars (4 px, lit along the top, a unit's at most 24 px wide,
                      34 for a large one, `slimBar`) in screen pixels at any zoom; a gold mine selected, worked or just ordered marked
                      along its painted outline (`hullOf`, read once from the frame), a building to work on likewise;
                      the range (the sim's circles round each Data center and Uplink, a soft tint at 7% faded as one
                      layer and the signal rim round their union, range.js: a 4.5 px dark halo at 55% under a 2.5 px
                      light line at 85%, `RIM`, and inside it a feathered band, 28 px of the rim's light from 36% to nothing,
                      in screen px at every zoom (`rimZoom`, a step of the zoom in the redraw's key);
                      on the ground, under the rings, the units, the trees and the buildings, and over ground not yet seen a 1.5 px line
                      over the fog (`drawFogRim`); shown while a machine, a Data
                      center or an Uplink of this side is selected or any Expedition building placed, drawn again only
                      when the sources or the zoom's step change; the no-signal sign over a machine of ours out of
                      coverage (slowed; every one, for a side with no source left), by exact distance as the sim; on the minimap
                      an Expedition seat's union outline always, over the fog (unexplored black too), drawn each frame
                      over the cached base, a 1.75 px line at 80% over a 3.5 px dark halo at 50% in CSS px (scaled by
                      the minimap's box); `rangeShown` for the tests); the minimap drawn in 168 units across its box
                      (its old fixed canvas: the same widths and dots as then) onto a backing of its CSS size times
                      the screen's pixels per CSS px (read each frame: another screen or the browser's zoom), times
                      its scale while enlarged under a finger (`#minimap.big`), at most 3 per CSS px of its box; the
                      ground scaled to that backing once a map and size; the placing hint (ui.js
                      `setHint`, `#hint.placing`) in 15 px type in its slot; a selected building's flat oval under it (look.js `selOval`; the placement ghost
                      stays square); the turning heads (aimed, spun or panned, look.js `headFrame`) and the Portal's
                      swirl, brighter each time a unit comes through (look.js `portalOpen`); a Cannon's muzzle smoke at its barrel's mouth (`muzzleFx`), the
                      rifles' muzzle cone (`muzzleFlash`), a melee blow's glint of steel on its target and a heavy one's dust
                      (`meleeHit`), each shot's impact (`impactFx`, in steel's cool: look.js `HIT_STEEL`; up on the body of a flyer, `hitY`, look.js `HIT_LIFT`, or of a walker, `WALKER_HIT_LIFT`: main.js `struckWalker` finds whose), a hit's weight by how hard it hits (`tierHit`, `tierMuzzle`: look.js `hitTier`; main.js picks the tier from the shooter's weapon in the data, a tower's by its people, against what it struck, a flyer's air damage or the ground's; a muzzle flash by the shooter's target as far as the client knows, `shotTarget`), the shots in flight (look.js `SHOT_STYLE`: a Kingdom shaft scaled over a dark bar, an Expedition tracer tinted and lit, a heavy shot's stretched trail, `HEAVY_TRAIL`, its tier against the unit at its aim point), a fighter falling into dust, a Balloon tearing into scraps of canvas that flutter down (`canvasScraps`) and a machine exploding (`boom`), a building collapsing (`collapse`: a sinking ghost, dust or smoke, look.js `BLDG_DEATH`); a melee unit's strike poses in a fight (look.js `strikePose`);
                      construction you can read (construct.js `REVEAL`): a site is its building's own picture rising in
                      color to 90% of its height, the rest gray and faint, in a low timber frame (the Kingdom's) or on a
                      slab (the Expedition's), its build bar in
                      the hp bar's place, the half-second done moment (`BldgObj.update`,
                      only for a site watched finish on screen), a builder's strikes (`UnitObj.work`); `sitesShown`
                      for the tests;
                      each unit kind's drawn height (`unitTop`, the index's `unitTops`); the HUD's portraits cut from the
                      art's pages (`portrait`: the selection console, its queue, the guided first game; not the command card)
  gl/fx.js            the effects, the shots and the light, painted in code on one small canvas (`paintFx`: fire in
                      three castings, smoke, flash, spark, glint, a gun's flame, dust, a scrap of canvas turning over, what flies, the light blob): one
                      texture, one batch; render.js `addEffect` plays them from a pool of sprites
  gl/artload.js       the game's art on its way in: every file of public/art/new/index.json (its groups `bldg`,
                      `land`, `unit`, and each file's bytes) asked for at once by boot.js, in parallel, counted as it comes
                      (`art`, `onArt`), tried four times (also a stall of 20 s), then waiting for RETRY (`retryArt`); kept
                      decoded for render.js (`loadArt`). There is no other art to fall back to
  gl/newart.js        how the units are drawn, by kind: their size, their selection ring, how their builders work
  gl/puff.js          the smoke puff, painted in code (soft lobes, lit from the upper left, no outline)
  gl/rallyflag.js     the rally flag, painted in code: a red pennant with a dark outline in a red ring on the ground, red
                      whatever the seat, drawn (`rallyMarks`) for this side's selected buildings alone; `rallyShown` for the
                      tests
  gl/ground.js        the ground's picks, pure: each rock region's kind, a forest or a rocky hill, picked once per region
                      by a seeded flood fill (`rockKinds`, `regionAt`), and the shade at one texel a tile on a dry map
                      (the land's shade, the meadows' tone, the rock's tone; the water's tints and light), which the
                      ground's shader lays (gl/newlandgl.js) (test/ground.test.js)
  gl/groundplan.js    the ground broken up at large scale, pure: what goes where from the map alone (its rock, water,
                      gold mines and every start from `mapPreview`, seated or not) and its seed, the same for every
                      player whoever sits where, exact arithmetic only (`planGround`): dry and lush meadows 5 to 12
                      tiles across; worn dirt, a yard at every start and tracks (start to its mines, between the starts,
                      every other mine to the nearest track: the cheapest walk over a winding cost, joining trunks),
                      kept to open land and fading out over TRACK_FADE tiles where a pass, a gate or a ford cuts them,
                      no piece under TRACK_MIN tiles; each hill and forest toned warm or cool with a drift along it, off
                      its outer tiles and the map's edge; an upper tier (crags; nothing draws it now, the
                      plan's hash pins it). gl/newlandgl.js draws the worn dirt in the ground's mix and the meadows in
                      its shade; the tracks on the minimap; `endfall.ground()` what
                      it laid and its cost (test/groundplan.test.js, test/e2e/ground.e2e.mjs)
  gl/newland.js       the land, pure: where every tree, rock and low plant stands on a
                      map (`planLand`: a standing piece's base whole on blocked cells (a rock's base: the core of its
                      width, `baseWidth`; a clump of rock on every cell at a hill's border, bushes at a wood's), its top over walkable ground no
                      deeper than `LAND.cap` tiles, `allowance`; a piece a unit may stand behind marked `live`), the
                      ground's mix of grass, worn dirt, forest floor and scree as a small image (`groundMix`), fading out
                      past the blocked cells' rounded, wobbled outline (`MIX_RIM`), the trodden earth under the
                      buildings laid into that mix (`wearMix`, `WORN`: a rounded, faded patch over each footprint, the
                      Wind turbine's stronger and rounder by its own row; gl/newlandgl.js `Land.wear` writes it when the buildings drawn
                      change, so it costs nothing a frame), and the
                      art over the walkable cells for the test (`cover`); from the map's blocked cells, the ground plan
                      and the seed alone, exact arithmetic only (test/newland.test.js)
  gl/newland-pieces.js  the land pieces' measured numbers (size, base, profile), written by tools/newart/land/build.mjs
                      from pictures that are not in the repo: the placement's and its test's source of truth
  gl/newlandgl.js     the new land drawn: the ground as one quad with a shader of its own (the tiling grounds mixed by
                      the mix image, a soft contact shadow round blocked ground, darker to the south and east; the apron too; `MINIMAP`: the minimap's ground
                      colors and gold mines with the new land), the pieces nothing can stand behind laid in rows under the units,
                      the live ones among the units and buildings, sorted with them, only those on screen; gl/render.js
                      shows a unit behind them as a silhouette (ours in our color, another seat's in red)
  loadline.js         the menu's loading line: while a start (or the lobby's READY) waits, a bar over its row with the MB in
                      of the total (gl/artload.js), and RETRY when the art could not be fetched
  screen.js           full screen / landscape lock where the page's full screen works (`pageFullscreenWorks`: not on
                      iPad or iPhone); START, TUTORIAL, REMATCH and READY go full screen on a touch screen only (with a
                      mouse, a desktop has room enough: only the button goes in; BACK TO GAME restores it either way); the
                      player's choice to leave it, the page held still in a browser tab, the short confirmation shared by Back, Leave game and Restart; in the
                      installed app (display fullscreen, the manifest's orientation `any`: the menu and the docs turn
                      with the phone) those same entries lock landscape with no page full screen (Chrome 124+; refused:
                      the page's full screen as in a tab), and the menu unlocks it (`releaseLandscape`)
  wake-lock.js        the screen kept awake (Screen Wake Lock) while a reason holds: `game` (main.js, by `screenAwake`:
                      any game running in view, single player, online, the guided game and the commander's; a pause, a
                      card, the end and the menu let it sleep), `voice` (`wake.hold` / `wake.release`); one lock for
                      all; let go when the page is hidden, asked again when it is shown; silent where unsupported or
                      refused
  corner.js           sound and full screen always in reach: the top bar's pair in a game, the screen's corner (#corner)
                      over every menu page, the lobby and every card (the pause card: full screen only, as it pauses the
                      sound); one sound setting; on iPad/iPhone the full-screen button opens the Add to Home Screen card
                      (#homeTip)
  store.js            what this device remembers (localStorage, endfall.*; endfall.controls: the keyboard scheme); the
                      player's name, one key (endfall.name) and one sanitizer (`cleanName`: trimmed, 16 at most, as the
                      relay takes it) behind the lobby's name field (`playerName` get/set) (test/store.test.js)
  controls.js         the desktop keyboard scheme: CLASSIC (letters; arrows, edge, minimap, middle drag) or WASD (W A S D
                      always pan; a command's key is its card slot's, GRID: E R T / F G H / C V B by key position),
                      `keyed`; and MOUSE (endfall.mouse): LEFT OR RIGHT CLICK orders, or RIGHT CLICK ONLY; both shown
                      where `(pointer: fine)`
  options.js          anonymous game counts and the experimental Lieutenant and Commander toggles on every device (the
                      commander's row and account controls: commander/account.js), plus keyboard and mouse settings with a fine primary pointer.
                      Options opens from the landing page or Pause and focuses the first selected choice.
  lieutenant.js, lieutenant.css   solo HUD button and status chips (off by default), standing-order editor, card actions and presets.
                      The cards read canonical status on the HUD clock. The dialog sizes to its contents and scrolls.
  help.js             the in-game help sheet: the ? in the top bar (between the clock and FULL SCREEN) or the pause card's
                      HOW TO PLAY opens it in the stage's top-right corner (over the pause card, below the corner's
                      pair): the controls in a few lines (a mouse's five or touch's four, by the pointer), the goal in the
                      player's people's words, the docs' full guide in a new tab, and Send feedback (feedback.js); the
                      game runs on under it; Esc, its close button or the ? again close it
  feedback.js         the game's ways to the docs' feedback form: the first page's quiet second link beside Learn more
                      and the help sheet's, each to ./docs/feedback/ with `from` (menu or game), `v` and `c` (the sim's
                      build and the last game update's commit) and `touch`, in a new tab
  menu.js             start menu: a first page, one for everyone (SINGLE PLAYER and PLAY A FRIEND big; TUTORIAL, the
                      guided game, OPTIONS and PLAY OFFLINE small under them;
                      the trailer's poster above them, trailer.js; the line under the name says what the game is (the
                      trailer tells the story); the record of games is kept but not shown;
                      a room's, a challenge's or a plan's link opens its own page; the footer line: Learn more, Send
                      feedback; the build stamp at
                      its foot, "Updated <date> · <hash>": the last game update, the newest commit under
                      vite.config.js `SHIPPED`, which also goes in <meta name="build"> for CI's deploy to read back
                      from the live site; a docs- or CI-only commit ships the same bytes). Single player opens Simple
                      (basic.js), which remembers the player's side and enemy level for a duel on Dust Quarter.
                      Customize opens a temporary board for that duel. Back keeps the draft for this visit. New game returns
                      to the setup that launched the game. The board (eight fixed spots, you and one to
                      seven AIs, a token per seat whose sheet sets its race, RANDOM too, an AI's level, and its team;
                      with no board saved: you the Expedition against the Kingdom on Easy;
                      + AI in the lowest empty spot; the map list, any offered map that seats them, with a preview, on
                      Dust Quarter (96x96, two players) by default, a retired map ID opening the default; no FIRST
                      GAME there; `?seed=` selects the 96x96 random map and `?map=N` selects a stable map ID),
                      the footer line under the buttons, Learn more (the docs home, in a new tab), the stamp's
                      tooltip and `data-build` the Version (the sim's build); the map list and terrain preview the lobby
                      shares, with gold mines, start circles and a generic drawing for Random. A challenge link
                      (`?vs=`, challenge.js) opens its challenge screen (friend.js). Send a challenge (PLAY A FRIEND)
                      opens Simple and Customize in their send mode (`setSending`: PLAY IT FIRST plays it, SEND NOW
                      sends it at once, not played, share.js); a plan link (`?plan=`,
                      plan.js) sets the AI's plan until Back closes the board, its line in the footer, nothing saved
  seats.js            the board's eight fixed spots (a seat keeps its spot, and its spot's color in the game, whatever
                      its team; adding fills the lowest empty spot; single player's REMOVE moves the players after it
                      up a spot and numbers the teams again without a gap, `removeAt`; the lobby's empties the spot): a
                      spot per entry (`{ race, team, diff }`, null when empty, you in spot 0) and how they become the
                      game's seats (`arrange` puts each team's seats side by side, your team first; `startSetup`, with
                      `spots`, each seat's spot), pure (test/seats.test.js: `arrange`, `startSetup`, `enemyLevel`,
                      `newAi`, `canRemove`, `removeAt`, `sideChoices`, ...); and the board's DOM pieces, the lobby's
                      too, built from a seat's view: `tokenEl` (color band, name, race, level pips, its team's tag; a host's crown, a
                      ready check, AWAY, an open seat's SIT HERE), `emptySpot` (+ AI, + SEAT, or a faint outline),
                      `chipRow` (a radio group), `seatSheet` (RACE, LEVEL, TEAM; footer buttons), `sheetDialog` (a
                      modal <dialog>)
  maps.js             the maps the menus offer, every one whatever the players (a map seats as many as its starts: 4 on 96x96, 8 on 128x128; the chosen map decides the size; `fits`, `fitMap`: the
                      smallest offered that seats them when they outgrow it), named fixed maps and a random one per
                      size. The native lab and client share crates/endfall-sim/menu-maps.json for map names, layouts and
                      permanent wire IDs. A row with a replacement stays loadable by ID for challenges, rooms and recordings.
                      The old endfall.map preference selects the replacement in Customize. Explicit ?map= IDs and /vs/
                      challenge codes still select the original. The relay keeps the ID in lobby.map and game setup.map.
                      Training records carry setup.map even in the local retry queue. Sparring traces keep settings.map
                      and replay from the recorded kind, size, side and terrain seed, as bot match logs do.
                      `DEFAULT_MAP` (Dust Quarter on single player's first visit and in a new room); a map's label ("Iron Compass · up to 8"), the map an online setup plays, the team splits a saved
                      setup of the menu before the board names; pure (test/maps.test.js; the relay imports it too)
  challenge.js        a challenge link (CHALLENGE A FRIEND, SEND NOW, CHALLENGE THEM BACK; on the site its card address,
                      `/vs/CODE`, answered by the site's Worker with the challenge's card, on to `/?vs=CODE`; elsewhere
                      `?vs=CODE` itself): a single-player setup (the map, its seed and starts, each spot's race, side
                      and level) and its sender's result (won in, lasted, or not played) as a short versioned code of
                      numbers and enumerated values (version 2; version 1, a win, still reads), `encode`/`decode`
                      (strict: only exactly what encode makes in its version, 64 characters at most), `fromSetup`
                      (the menu's game), and every word said of it (the link's card, the share line, the challenge
                      screen, the end card's comparison); pure, no free text in the code (test/challenge.test.js;
                      site/preview.js imports it for the link's card). The sender's first name rides in the link's
                      fragment only (`#by=`), never sent to a server, so never on a card, in a log or in a counter
  firstname.js        a challenge's first name: Unicode letters and their marks (NFC), one inner hyphen, 12 at most;
                      the `#by=` fragment written and read; none when the player sends "Without my name"
                      (test/challenge.test.js)
  friend.js           PLAY A FRIEND's page (the remembered name; SEND A CHALLENGE: Simple in its send mode; PLAY LIVE
                      NOW: online.js's rooms, where a relay is known) and the challenge screen a challenge link opens
                      (who sent it, the map, the sides, the level, their result; ACCEPT THE CHALLENGE, PLAY THEM LIVE:
                      online.js `playLive`, a room of the player's own, only the challenge's map suggested to the
                      relay); counts a good link opened (src/metrics)
  plan.js             a plan link (`?plan=CODE`, `&watch=1`; play against Claude, claude/PLAN_VOCAB.md): the plan
                      code's grammar, strict, canonical in the vocabulary's order (`decode`/`encode`); the sim reads
                      the same grammar and validates and clamps every value; pure, no free text (test/plan.test.js)
  commander/adapter.js the commander's model-facing JSON lines (an item is an insert; `op` edits; `say`) as plan-edit
                      wire numbers for `Game.planEdit`: player-facing names (data keys too; the seat's own people's
                      first) to schema indices, tiles and mine roles ("their natural", from the header's mines) to px,
                      "m:ss" to ticks, produce/wave/raze and build by a mine, an insert with no place last (`at` 255),
                      drive as op 10, shape and type checks with reasons; pure, shared by the client, the relay
                      and claude/commander-lab/ (test/commander-adapter.test.js)
  commander/          the commander's client ("Commander" in Rules in detail): commander.js (in a game: start and stop,
                      the chip, the order box, events, the debug panel; main.js calls in), turns.js (the turn loop,
                      pure), transport.js (the relay's frames and the WebSocket), mock.js (the in-page mock relay,
                      `?commanderMock=1`), play.js (visible play through the real HUD: cursor,
                      selection, command card presses, ripple, ghost), choreo.js (its steps a kind and their times,
                      pure), camera.js (the
                      ease and when to move, pure), driver.js (the chip's state, when a selection takes control),
                      api.js (the account calls, where the relay is, the sign-in's checks), net.js (the connection dot's
                      states and each refusal's words, pure), guard.js (a hidden tab's and an absent player's limits,
                      pure), account.js and signin.js
                      (OPTIONS: the toggle, the account's rows, the sign-in sheet; the menu's graph), mic.js (the voice's
                      toggle, in the main bundle: offered by the config's `voice`, the in-app browser notice, the tap's
                      audio unlock; loads voice-run.js on the first tap), voice-run.js (the voice in a game, its own
                      chunk: the WebRTC call through the relay, the gate, the tool calls, acknowledgments, news and
                      warnings, the mic let go on every way out), bubble.js and bubble.css (the commander's head and the
                      voice's replies: one line beside the head, fading; a warning bold; the last five lines on the
                      head's tap; the head's states at its glow point; it stands a fixed height over the HUD's foot,
                      clear of a three-row card, so it never moves with the selection), bubble-state.js (what the
                      bubble and the head show when, as plain values: the line, the history, the head's state and
                      when it next changes), characters.js (the characters' manifest: the
                      heads' files, glow points and lights; the greeting), cursor-art.js (the cursors drawn in code at
                      the pixel ratio), commander.css, account.css
                      (test/commander-client.test.js, test/commander-voice-client.test.js, test/e2e/commander.e2e.mjs,
                      test/e2e/commander-voice.e2e.mjs)
  commander/voice/    the commander's voice (claude/commander-voice/README.md): speech in, text out (Stelian, Dec 16):
                      the player talks, the replies are one line in a bubble (commander/bubble.js).
                      - session.js: the provider-neutral session.
                      - openai-realtime.js, gemini-live.js, mock.js: the providers.
                      - voice-tools.js: the voice layer's tools and instructions (one voice: it speaks as "I", never of
                        anyone else on our side; an order goes out silently with a short acknowledgment).
                      - rules.js: the game's rules from the page's tables (costs, requirements, limits, build times,
                        descriptions; per people), for the details tool's `rules` topic: rules questions never routed.
                      - terse.js: the replies' rules enforced: acknowledgments 2 to 5 words, answers one short
                        sentence, narration of checking or thinking taken out (English and Romanian), nothing
                        unprompted but a warning.
                      - lang.js: the player's language (English or Romanian, from what was heard), Romanian names
                        read as the game's, and the app's own lines (acknowledgments, refusals, warnings) in either.
                      - places.js: places in words, never ids, tiles or JSON: a phrase for each mine ("the east mine",
                        "your natural mine") and tile (near a mine or a landmark, else a direction from our base) for
                        the details answers, and `scrubIds`, the reply filter: ids, tiles and group labels rewritten to
                        those words (Romanian too), JSON and anything unknown dropped; counts and costs stay.
                      - brain.js: the text brain's interface and the mock brain.
                      - direct.js: the four orders the voice may carry out itself (the speed test).
                      - sides.js: both sides and their units for the voice's instructions, and the check that
                        refuses a unit our side lacks.
                      - server.js: the Realtime call's server side, shared with the relay (site/commander/): the
                        session config (`voiceSessionConfig`), `createCall`, the `Sideband` and its cap, prices.
                      - client.js: the browser's only entry (the WebRTC session, gate, tools, policy, headlines,
                        joinSpeech; no server side, prices, Gemini, mock or one-model tools: a test walks its imports).
                      - gate.js: epoch, idempotency, plan version.
                      - policy.js: when the voice speaks.
                      - headlines.js: the stream as short sentences.
                      - details.js, tools.js, prompt.js: the one-model alternative's tools and prompt.
                      - pcm.js.
                      Pure apart from the providers' transports.
  claude.js           play against Claude in the game (claude/PROTOCOL.md): the plan applied to the first enemy AI seat
                      as a single-player game starts (watching: an AI-only duel, the plan on seat 0, no orders), and with
                      `?embed=1` in a frame, the message channel to an allowed parent (check-ins and the summary out;
                      plans, deltas and a line for the player in, the line shown as text)
  embed.js            the channel's checks: allowed origins (loopback, or exactly `embedder=`), each message field by
                      field, the player's line (capped, no control characters); pure (test/plan.test.js)
  share.js            the end card's CHALLENGE A FRIEND after a game against the computer, won or lost (not online, not
                      the guided game, a watched game or the device test; CHALLENGE THEM BACK after a challenge's game,
                      its comparison line beside it): the challenge link with the result and the remembered first name
                      (sharelink.js), counted once sent; SEND NOW's too
  shareas.js          the line under every button that sends a challenge (the end card, Simple's and Customize's send
                      mode): "Shared as Ștefan", and "Without my name", remembered on the device (store.js
                      `shareAnon`, `endfall.shareAnon`); no line without a first name; never counted
  sharelink.js        sending a link: the share sheet where there is one, else copied with a note ("Link copied"); a
                      sheet the player closed does nothing, one that failed or was refused copies
  note.js             a short note over every screen (the menu, the lobby, the end card): "Link copied", a friend who
                      joined the room; a live region
  tutorial.js         the Expedition's six-step checklist on Dust Quarter (seed 1291, side 0). A player's mine order starts the energy
                      step's check for income. The final step sends the army at the Easy Kingdom's base and completes
                      on the first melee blow or projectile hit from a player's unit.
  grouphint.js        on touch, fighters tapped one by one (3 within 8 s) bring a hint, once: a finger held on the
                      ground then a box, SELECT, ARMY (the two buttons pulse); back after 3 more games (endfall.games, endfall.groupHint);
                      never over the Expedition tutorial's checklist
  groundhint.js       with a mouse set to RIGHT CLICK ONLY, the ground left-clicked while units are selected brings "Right-click to move or
                      attack", three times a device at most (endfall.groundHint), not again while it shows
  ui.js               client UI state (ui.sel, ui.mode, ui.place), the armed-order table, hint (while placing over a red
                      spot, why, in red: `placeRefusal`, the sim's check), toasts, setSelection
  hud.js              top bar (the Kingdom's gold as coins and population, the Expedition's energy as a bolt and grid)
                      and selection panel (what a Market or a Wind turbine earns, in its side's money; the unit in
                      training shows the time it still needs on its slot, `timeLeft`). A selected unit shows its earned
                      upgrade levels below its fight figures.
  cards.js            what the command card holds for a selection: its buttons by slot and their keys (pure: read by
                      test/cards.test.js). Three columns; buttons of a type (units, researches, orders, abilities) pack
                      among themselves, actions never shift: on a building, its units in the top row in the order they
                      unlock (three at most), Rally in the second row's middle (slot 4), the queue's Cancel in the
                      corner (5), its researches from slot 3 (from 0 on one that trains nothing), each in a fixed
                      slot, a running one's Cancel in its place. `productionOffer` hides locked commands and finished
                      research, offers the next research level, and grays an offer short of money or places.
                      A Build page keeps each building in the slot it was first shown in for the game (per seat and page,
                      forgotten when a new WASM game starts), so a newly opened one (the
                      Uplink too) takes the first free slot, and Back keeps the corner; `buildPages`: the sim's two
                      lists with every defense (the Watchtower, the Sentry mast) on the basic page, before Advanced
  card.js             the command card's buttons (cards.js holds them), long-press details, what a button does; a unit
                      or a building button (its item's `por`: [what, kind]) shows its symbol (icons.js `glyph`), the
                      others their icon. Available buttons use yellow (--ally2). Busy buttons and offers short of money
                      or places are gray. The mouse hover panel keeps room for its longest shortage message.
  stats.js            the long-press details' stat chips, and only there: two fixed rows from the sim's tables (Health,
                      Shields for a shielded race (none since the re-theme), Armor; damage, ground/air, tags), base
                      stats only (test/stats.test.js)
  tools.js            player helpers: select the army / an idle factory / same type, control groups, alerts (no
                      idle-worker key or counter: workers wait for orders by design)
  bench.js            the device test (?bench): the card, its game, the per-frame timings, the report and its code
  pause.js            the pause card: alone it pauses, online a menu over a game that goes on, with a pause for
                      everyone (the relay's) and its state on every side; full screen out/in
  clock.js            the top bar's game clock (#rClock, m:ss): the sim's time (G.time), so it stops when paused and
                      follows fast-forward; written only when its text changes; `clock`, the format the pause card uses
  icons.js            line icons (inline SVG; no imports: the menu draws them before the game has loaded), and a flat
                      two-tone symbol for every unit and building of both peoples (`glyph`: lines over a faint fill),
                      the command card's pictures. A unit shows who, an action a tool: a person is one solid bust
                      holding a big tool (`who`, `BUST`), a mount its horse or helm, a machine its machine;
                      test/cards.test.js: every button has its drawing, no two buttons a card shows together share
                      one, nor any two units or buildings, no unit is drawn like an action, every person has the bust
                      and nothing else does
  range.js            the range's circles, pure: `inRange` (the sim's rule, exact distance), `unionArcs` (the outline
                      of their union)
                      (test/range.test.js)
  construct.js        construction you can read, pure: a site's reveal (`REVEAL`, `revealRows`, `revealMatrix`), what
                      it stands on (`frameOf`, `slabOf`), the build bar, the done moment's curves
                      (`DONE`, `doneAt`, `donePuffs`), a site's damage against its growing hp (`siteHurt`), a builder's
                      strikes (`WORK`, `strikeCount`, `strikeAt`, `atSite`), the cards' and the paused toast's words
                      (`builderLine`, `siteLine`, `pausedToast`, once a site a minute) (test/construct.test.js)
  look.js             per-kind presentation the sim does not know: building lights, chimney smoke (points measured on
                      the turned models; puffs only while the building trains or researches, `chimneyActive`) and
                      heads (a turret's aimed, a rotor's spun, the Uplink's dish panned: `headFrame`; the Portal's
                      swirl brightening each time a unit comes through, then settling, `portalOpen`),
                      a selected building's oval (`selOval`), muzzle smoke at the gun's mouth (`MUZZLE_SMOKE`, `mouthOf`) and flash (`MUZZLE_FLASH`), a Balloon's fall (`AIR_SCRAPS`), a melee
                      blow's dust and a fighter's fall (`MELEE_PUFF`, `HIT_DUST`, `DEATH_DUST`: the round `trail` earth-tinted, `DUST`), each shot's impact (`IMPACT`, `impactOf`), how hard a hit lands, one scale for every unit and tower by its weapon's damage per hit against what it struck (`hitTier`, `HIT_TIERS`: light, medium, heavy, siege; `HIT_LOOK`: light as before, medium a flash, heavy a bright blow with chips of steel, siege a blast, each with its muzzle flash and the impact sound's `weight`, audio.js `hit`; every hit in steel's cool, `HIT_STEEL`, the muzzle flashes warm; a shot on a walker up on its body, `WALKER_HIT_LIFT`), who falls as a machine (`EXPLODING_UNITS`), the melee units' strike poses (`STRIKE`, `strikePose`, `inReach`), each shot's
                      sprite by its shooter or people (`shotArt`) and how it is drawn to read on a phone (`SHOT_STYLE`, `SHOT_BAR`, `SHOT_GLOW`, `HEAVY_TRAIL`: the Kingdom's shafts larger on a dark bar and never lit, every Expedition shot but the rocket a cool lit tracer, a heavy shot's trail), unit poses and voices, the seat colors
                      and the spot each game seat plays in (`setSpots`, `colorOf`: a player keeps its board spot's color),
                      `UNIT_ART_SCALE` (scales unit hit radii and selection rings to match the drawn bodies)
  input.js            mouse / touch / keyboard / minimap handling -> selection changes and sim commands (the keys' and the
                      mouse edge's pan at PAN_SPEED world px a second, the same time across the map at any zoom); a unit is hit
                      on a circle round its drawn body (half its drawn height above its feet; over a building of ours our
                      walkers on their lowest 28 px alone, above that the building), a gold mine on its
                      footprint and the rock just over it; a worker inside a mine is not picked or boxed; workers sent
                      to an empty mine are told so ("This mine is empty"; the sim sends them on to the nearest with gold);
                      touch: a finger held still on the map for HOLD_MS (350 ms, within the pan's 10 px; a ring fills
                      under it) arms a box there (a tick, SELECT lit amber, the map's edge aglow, the hint), dragged it
                      draws, lifted unmoved it does nothing; a move, a second finger, placing or an armed order means no
                      hold, and a late timer yields to the finger's own timestamps; a box that takes nothing keeps the
                      selection (a mouse's, what is ours); a mouse's left click with units of ours selected orders as a right click does
                      (`orderTarget`: the ground, a mine, an enemy, with workers a site; a damaged building is selected, its repair a right click's or the Repair button's, as on touch; workers given
                      a job so, by an armed Mine or Repair or by placing without Shift are let go, as on touch) unless MOUSE is RIGHT CLICK ONLY, where it selects and the ground
                      keeps the selection; Esc and Deselect let go; SELECT (with HOME and ARMY on touch and
                      with the desktop HUD; a mouse's click arms one box, a plain click lets it go): tap to toggle, or hold
  audio.js            Web Audio synthesized sfx; the context opens only in a gesture WebKit counts (a touch's end, a click,
                      a key) and nothing plays until it runs; `holdSound`: the pause card suspends it; a hidden tab
                      suspends it too; `gameSound`: the wind bed plays in a game only (main.js `begin`, the end card,
                      menu.js `showMenu`), the menu's clicks either way
  voice.js            the formant-synthesized announcer (audio.js `say`: under attack, research complete, not enough
                      gold, in each race's voice): STYLES, three a race, and each race's device style
  speech.js           the announcer in the device's own voice (Web Speech API): a voice per race picked from the device's
                      English voices, the synth where it has none; unlocked in a gesture, cut by the pause card and mute.
                      The announcer is OFF in the game (audio.js `audio.announcer = null`, 2026-10-28) until the owner
                      finds a voice they like in voice-lab.html; 'device' or 'synth' turns it back on
  fx.js               client particles and order markers (the renderer draws local orders in screen space above fog)
  pings.js            minimap event styles and drawing: danger rings, completion checks and notices (test/pings.test.js)
  trailer.js          the trailer on the menu's first page (index.html #menuTrailer and #trailerDlg; style.css): its
                      poster (public/menu/trailer.jpg, the King's card; in the offline cache), a still with a play
                      button, framed above the buttons, beside them on a phone on its side (a still, not a moving clip:
                      the field under the page shows the same armies); a tap opens a dialog and plays it there with its
                      sound and the browser's controls, its <video> made only then (none in the markup: nothing fetched
                      before, and Firefox no longer cancels a fetch of the backdrop on a reload under the service
                      worker; public/docs/media/ebbfall-trailer.mp4, the Worker's byte ranges, web-only); its sound its
                      own (a muted game does not mute it: the player chose it with a tap; no WebAudio); never autoplayed
                      or looped; paused for good on CLOSE or Esc, a hidden or left tab, a link followed, another menu
                      page; let go of when a game starts (any button, or over the socket); offline it says it needs a
                      connection; no frame if the poster never comes
  memory.js           enemy buildings as this side last saw them: in fog the field, the minimap and picking show the
                      remembered copy (a building never seen is not shown), forgotten when its ground is seen without it
  stale.js            a failed game load on a page from before a deploy (the host keeps one build's assets/): asks the
                      host for its page, and when that names another build (<meta name="build">) reloads into it, once
                      per build in the tab (sessionStorage endfall.staleReload, the builds it reloaded into: never a
                      loop, even with two builds served in turn); the same build, no answer or a page being left
                      meanwhile: RELOAD as before (test/stale.test.js; gameplay e2e)
  offline.js          PLAY OFFLINE on the landing page: the install offer where there is one (the
                      browser's prompt, else the Home Screen card on iPad/iPhone); on the first page, once installed or where
                      nothing installs, it asks the service worker and says so until everything is saved
  online.js           Play live (PLAY A FRIEND's PLAY LIVE NOW, a room's link, a challenge's PLAY THEM LIVE: `playLive`):
                      the lobby (open/join a room by code or link, a line on how; the room is single
                      player's board of eight spots: people, AIs and open seats as tokens, your race in your token's
                      sheet, READY a lit toggle; the host's sheets put anyone on any team, set an AI's race and level,
                      share or fill or remove an open seat (SHARE, COMPUTER, OPEN: short words, their meaning in the
                      hover titles; the host's sheet one size whatever the seat); + AI / + SEAT in the lowest empty
                      spot; the map list; a guest's board read-only, SIT HERE; the host's REMOVE in a person's sheet (a stranger who guessed
                      the code: the relay bars their address from the room); a name first, Create room and Join dimmed
                      without one; in a room the address is ?room=CODE, the link a reload or a friend opens) and the glue between
                      src/net and the game (relay URL: ?relay=, VITE_RELAY_URL, or the dev host's port 8788: PLAY LIVE
                      NOW and PLAY THEM LIVE only then); SHARE LINK through sharelink.js; a friend who takes a seat
                      said a moment (note.js)
src/net/net.js        the network client (Notion: Multiplayer design): hello/rejoin, lobby messages (seats by spot), its game seat
                      from `start`, sends this side's orders,
                      feeds the relay's turns to the lockstep Game, acks with checkpoint hashes, reconnects; no DOM
src/net/roomcode.js   room codes, one module for the relay, the lobby and the link's card: six letters of a vowel-free
                      alphabet (64 million), made from crypto random numbers, shown BCD-FGH, read in any case with or
                      without the hyphen or spaces (`parseCode`), the first format's four letters told apart (`oldCode`)
test/engine.test.js   the WASM sim through src/engine in Node: presentation of every kind, RNG/hypot, golden hashes, gameplay
test/rallyflag.test.js  the rally flag's red (src/client/gl/rallyflag.js) against every seat's color
test/range.test.js    the range's circles (src/client/range.js): in range by exact distance, the union's outline
test/art.test.js      the art against the game: every trained unit, every building and the archer's head has its team mask, a
                      tint per seat, a drawn height per unit kind, the gold mine's three stages, neutral; and look.js's
                      presentation: a selected building's oval, the
                      heads' frames (aimed, spun, panned), the Portal brightening as a unit comes through
test/strike.test.js   the melee units' strike poses (look.js `strikePose`): the strike just after a blow, the wind-up
                      in reach between blows (shoved or not), the walk out of reach; reach as the sim's; both frames in every facing with
                      their masks, out of the walk animation
test/construct.test.js construction you can read (construct.js): the designer's numbers, the 7-of-8 reveal, the raw
                      matrix (saturation, brightness kept, warm), the hologram's cap and shimmer, the done moment's
                      curves, a site's damage, a builder's strikes, the cards' and the toast's words, the knock
test/tiers.test.js    how hard a hit lands (look.js `hitTier`): every armed unit and tower pinned to its tier from the live
                      data, on the ground and against a flyer (the Ballista bolt heavy there), the lines, the looks and
                      sound weights, a tower told by its people; no camera shake from hits
test/shots.test.js    how each shot is drawn to read on a phone (look.js `SHOT_STYLE`, `SHOT_LIT`, `HIT_STEEL`): the
                      Kingdom's shafts on a dark bar and never lit, every Expedition shot but the rocket a cool lit tracer
                      (the Drone's the Sentry mast's), hits in steel's cool and muzzle flashes warm, the heavy trail
test/collapse.test.js a building's fall (look.js `BLDG_DEATH`, `bldgDeath`): no fire but the Data center's small boom, the
                      ghost's timing, the shake for a headquarters only, the Portal's power lost, the burning flash's chance
test/newart.test.js   the game's art: the loader's tries and RETRY, the index's sizes (tools/newart/bytes.mjs), the effects
                      painted on one canvas (gl/fx.js), their dimensions and anchors and the seat tints checked against
                      test/fixtures/art.json, and every frame the client names in the packs or paints;
                      test/newart-tone.test.js the tone curve; test/e2e/newart.e2e.mjs what a page asks for (never the
                      older atlas), the loading line and RETRY, the portraits
test/ground.test.js   the ground's picks (src/client/gl/ground.js): one kind per rock region, through corners and off the
                      map, fixed by the seed
test/groundplan.test.js  the ground's plan (src/client/gl/groundplan.js): the same plan, grid for grid, whoever is seated
                      where (two to eight seated, any starts filled, on the 96 and 128 maps), another for
                      another seed; worn ground only on open land, a track through a one-tile pass faded each side and
                      no small piece; the tones off the rock's edge, the water and the map's edge; the e2e map's plan
                      hash
test/audio.test.js    the sound engine on a stub Web Audio API: every recipe plays, every sound the sim names exists
test/e2e/             browser tests: harness.mjs (serves dist/ as Cloudflare does, test/cloudflare-assets.mjs: the pages
                      at their canonical addresses, the _headers the deploy writes and the site's CSP (site/cache.js; its
                      relay allowed too: `TEST_CSP`), /api/commander and its socket to a commander server a test
                      starts (`site.commander`), and what is not a file by the site's Worker, the docs' videos
                      first (run_worker_first, with ASSETS faked as Cloudflare's: no byte ranges), or its 1103 when
                      `site.blocked`), drives mouse/keys/touch, stops workers through the UI for a
                      tap, `stopByUI`: a box and S; its `test` takes `engines: true`
                      for the cross-engine subset and `chromium: 'why'` for Chromium-only), shards.mjs and times.json
                      (ENDFALL_SHARD's split by measured time; tools/e2e-times.mjs), gameplay.e2e.mjs (scenarios),
                      panel.e2e.mjs (with a mouse, a button's details panel has one size, its price in reach or not:
                      every unit, building and research of both peoples),
                      rally.e2e.mjs (the rally flag: for the selected building of ours alone, red whatever our seat's
                      color), construct.e2e.mjs (construction you can read: the unfinished looks, the cards' percentages, the
                      paused toast once a minute, the done moment),
                      pick.e2e.mjs (a click or a tap where a unit stands over a building),
                      tutorial.e2e.mjs (the six Expedition steps on desktop and a landscape phone),
                      mouse.e2e.mjs (the MOUSE setting: what a left click orders, selects and keeps, the right-click hint),
                      touch.e2e.mjs (phone gestures: one-finger pan and glide, hold-then-drag box, SELECT box, minimap nudge),
                      online.e2e.mjs (two browsers through a local relay: room, join link, lockstep, leaving concedes,
                      the pause card's menu and a pause for everyone, the board (AIs, levels, teams, nothing moving, a
                      guest's view, an open seat's SHARE LINK), two people against two AIs, six with AI seats in their
                      spots' colors, eight seats on phones; a code typed as shown or not, the share line, an
                      out-of-date link, the host's REMOVE, the limits' line),
                      csp.e2e.mjs (no CSP violation, in any frame or worker, on the menu, the service worker and a
                      reload under it, a game, the help sheet, a room on the relay, the bench's report, the
                      challenge's embedded plan link, the device check, the voice lab, the commander's sign-in
                      (Google's script, frame, styles and calls stood in for at /gsi/), the docs and the clip: each
                      surface a test of its own, in a context of its own),
                      feedback.e2e.mjs (the docs' feedback form on a portrait phone and a desktop through the site's
                      Worker, the email binding faked by the harness (`site.mail`): the details from the game's link,
                      the counter, the email as it would go, the thank-you; a failed send and a blocked Worker (1103):
                      "Couldn't send" and its mailto link, a long text cut; JavaScript off: no SEND, a line to write;
                      the menu's and the help sheet's links with their details),
                      docs.e2e.mjs (the first page's footer line: Learn more, the docs home in a new tab, the old buttons
                      gone; the ? and its help sheet, the game running on, closed by Esc, its button or the ?, from the
                      pause card too; every docs page with JavaScript off at 360 px: whole, every unit and building
                      listed, no sideways scroll, finger-sized tabs and buttons, a slim bar in landscape; the
                      Kingdom's glance at most 700 px tall at 390x844, the top bar opaque on every page; How to play's
                      touch table: a row's ? opens its loop under the words and plays it, nothing of it fetched before
                      the tap, another row's ? closes the first, the ? again closes it; under reduced motion the
                      poster with controls instead; the ? hidden with JavaScript off; the docs' videos playing on past
                      their loop's end, where WebKit asks for a byte range, the Worker's 206),
                      field.e2e.mjs (the field under the first page: the right image per size class, under the buttons
                      (what the poster and they leave: a low band on most desktops, none where there is no room), the
                      buttons unmoved, the plain floor when the image does not come, no tide line and no drift, the
                      plain floor on the setup pages and on a screen too short for the band),
                      menutrailer.e2e.mjs (the first page's trailer: its poster beside the buttons on a phone on its
                      side, both big buttons whole on screen and nothing scrolling at 844x390, 667x375, 568x320 and
                      844x340; framed above them upright and on a desktop; nothing of the video asked for before the
                      tap (reduced motion too); the tap plays it in the dialog with its sound, a muted game too, the
                      controls, no loop, from the Worker's byte ranges, the dialog whole on a phone on its side; paused
                      for good on CLOSE, a hidden tab, the credit's link; START GAME on screen, a game started lets go
                      of it; offline it says it needs a connection; no frame without the poster; the same page whether
                      `tall` or not, fitting with PLAY OFFLINE's answer),
                      lieutenant.e2e.mjs (phone and desktop duty controls, crew and supply growth, and screenshots
                      in target/codex/shots; online.e2e.mjs checks that both online clients hide the controls),
                      commander-connection.e2e.mjs (phone and desktop, the same server, its sockets cut by the harness as
                      a network drop: a pause through a long drop resumed as the same game, uncounted; a drop mid-game
                      "Reconnecting…" and an order typed meanwhile landing once; the dot red with each refusal's words;
                      "Still there?" answered and unanswered, a hidden tab set aside, both picked up as the same game),
                      commander-character.e2e.mjs (phone and desktop, the voice faked as in commander-voice.e2e.mjs
                      through commander-fakes.mjs: the side's head at the bottom right, its file for the size and pixel
                      ratio, clear of the command card, the minimap and the order box; the greeting once, in Romanian
                      for a Romanian browser, never on the next game; the head's states; each side's cursor at 1x and
                      2x with its ground ring, shot on grass and on sand),
                      commander.e2e.mjs (phone and desktop, against the relay's own tools/commander-server.mjs with its
                      fake sign-in, proxied by the harness (`site.commander`: /api/commander and its socket):
                      OPTIONS's toggle, the sign-in's required box, the Lieutenant hidden, the updates choice, sign out
                      and delete my data; a typed order acknowledged, the plan changed and the units acting, the cursor
                      and box mid-action, a selected unit taking control and the chip handing back; "not available
                      yet"; screenshots in target/commander-shots),
                      commander-voice.e2e.mjs (phone and desktop, the same server; the voice's call faked in the page:
                      RTCPeerConnection and getUserMedia replaced, POST voice/call answered by the test, never OpenAI:
                      the mic toggled on and off, its constraints, a spoken and a direct order, text responses only,
                      the app's acknowledgment in the bubble, ducking and the announcer off; the bubble: a reply with
                      its narration taken out, the history on the portrait's tap, the fade, a real attack's warning
                      bold with its ping; busy, a cap, a hang-up and a lost link; the mic let go when tapped off, the
                      game left, on sign-out and the page hidden; the in-app notice),
                      hudsizes.e2e.mjs (the desktop HUD's size table at 1280x720, 1920x1080 and 2560x1440: --u never
                      over 1.1, no HUD text under 12 px and three sizes in all, the minimap, the portraits, the hint
                      over the minimap and the camera's room past the foot over a three-row card; a landscape phone's
                      HUD piece by piece as it was),
                      replay.e2e.mjs (test/fixtures/sparring-hard.jsonl through the file picker to its final hash at 8×,
                      and a dropped trace with another build ID and a different final hash),
                      bench.e2e.mjs (?bench: a short run measured, its report sent through a local relay, read back by code;
                      no keys while it measures, a swapped game stops it, a relay that does not answer),
                      corner.e2e.mjs (sound and full screen on every screen and card, clear of their content; the wind
                      in a game only, a hidden tab silent; iPad and iPhone: no page full screen, the Home Screen card;
                      the player's choice to leave full screen wins),
                      screen-off.e2e.mjs (the screen kept on in a game, over a counting stand-in for the Wake Lock
                      API: one lock at a time, let go on PAUSE, a hidden page, the end card and the menu, taken again
                      on resume and back in view; a single-player game stopped while the page is hidden with its
                      frames held, as a locked phone does (Playwright's Chromium cannot hide a page: no CDP freeze,
                      minimize or tab switch does), going on once shown),
                      clock.e2e.mjs (the top bar's clock on a desktop and a landscape phone: at the start, after a
                      fast-forward, still while paused, clear of POP and the buttons),
                      window.e2e.mjs (an iPad's and a phone's browser tab with its bars: the menus, the HUD and the cards
                      fit, no page scroll, the map fills the room and fits again when the bars collapse),
                      plan.e2e.mjs (a plan link: the AI seat plays it on Hard, watch plays it against Hard, a bad code
                      is the plain menu; an embedding page at a loopback origin gets a check-in, its delta applied and
                      its line shown as text, bad messages ignored), share.e2e.mjs (CHALLENGE A FRIEND after a game: the link copied or shared, a cancelled sheet, the end card on
                      small screens; the link opens its challenge screen and ACCEPT plays the same start, nothing saved;
                      a bad link opens the plain menu; none after the guided game), friend.e2e.mjs (PLAY A FRIEND: Send
                      a challenge, PLAY IT FIRST and SEND NOW with a stubbed share and clipboard; a link's challenge
                      screen with and without a name, ACCEPT, the comparison card, CHALLENGE THEM BACK; PLAY THEM LIVE's
                      room and SHARE LINK; the join note; SHARE LINK copying when the sheet fails; the share line and
                      "Without my name", remembered; the pages on short landscape phones, a name remembered),
                      selftest.e2e.mjs (the golden games in the engine under test), ground.e2e.mjs (the ground laid at
                      a game's start on a desktop and a phone, its plan bit for bit Node's in every engine, no page
                      error), offline.e2e.mjs (PLAY OFFLINE:
                      the install offer, and against the real service worker, the app icons), static.e2e.mjs (the Worker blocked, as a tripped spending limit
                      leaves it: the game's page, the docs and a single-player game from the files alone, the service
                      worker installed, no error, nothing reaching the Worker but the docs' videos, which fail), voice.e2e.mjs (the voice lab
                      loads and plays; every synth style rendered offline and measured: peak, loudness, length, no
                      rumble; ENDFALL_VOICE_OUT=dir writes WAVs to listen to)
test/offline.test.js  the service worker (tools/offline/sw.js) on a fake Cache Storage: PLAY OFFLINE's answer, a resumed
                      install, a page the host redirects stored as a response of its own at both addresses, Cloudflare's
                      analytics beacon and byte ranges (the docs' videos) left to the network; the manifest's app icons;
                      its scope, display and orientation (`any`) and the game's own landscape lock
test/net.test.js      two Net clients with WASM Games through the Node relay: same world every tick through a dropped socket,
                      a suspended page, a wake during a pending reconnect, orders given while offline; rooms of three,
                      four (two AIs at different levels) and eight with AI seats; a guest at spot 1 who plays game
                      seat 2 (the start arranges the sides); a flooding client (an ack flood keeps few hashes, a huge
                      or oversized order refused, a message flood closes its socket and it comes back by its token);
                      invite links through a relay that counts the limits (a typo or two, rooms nobody sat in, a scan);
                      a quiet room closed by the relay: the lobby Net shows why and does not reconnect
test/menu-art.test.js the menu's field images (public/menu/) have no alpha channel: their fade is baked into the floor's
                      color (Safari on iPad and iPhone drew their old alpha as opaque; Playwright's WebKit cannot show that)
test/menu-trailer.test.js the first page's trailer: the line under the name and the page's descriptions what the game is;
                      the poster a button with its play mark and words, in the offline cache; no video in the page,
                      the one trailer.js makes with controls, inline, preload none, no autoplay, mute or loop, its words
                      from the dialog's frame, the music's
                      credit word for word with its license linked; the script plays it on the tap only and pauses it
                      for good (CLOSE, hidden, a link), a game lets go of it; the file under the Worker's rule,
                      web-only, under 8 MB, faststart
test/memory.test.js   the last-seen memory of enemy buildings on the WASM sim: an enemy Market unseen until a unit
                      looks, remembered after it walks away and after it dies out of sight, own and allied ones live
test/stats.test.js    the preview card's stat rows for every unit and building kind (src/client/stats.js)
test/cards.test.js    every card of both races (units, buildings, Build pages, armed orders, placing) on the WASM sim:
                      a WASD key per button by slot, none twice on a card, never W A S D, Q or P; every building's
                      layout, production offers, and the upgrade levels that apply to a unit
test/shards.test.js   the e2e shards (test/e2e/shards.mjs): every test in exactly one shard for n = 1 to 6, deterministic,
                      balanced, a test missing from the table placed by the median
test/seats.test.js    the board's rules: spots to seats, team ids and each seat's spot, a new AI's spot and team, the
                      teams a sheet offers, a saved board checked (and one from before the spots)
test/relay-bench.test.js the Node relay's HTTP side for the device test's reports (POST/GET, chunked oversize, limits);
                      the Worker's (codes, ORIGINS, limits per address and in all, expiry) are in relay-worker.test.js,
                      with the rooms' limits (opening per address and per IPv6 /48 a minute and an hour, everyone's
                      counted at a room's first seat, joins with a miss costing more, everyone's misses reported in
                      batches and a scan from rotating networks tripping them, on a fake clock; wrangler.toml's
                      bindings equal relay/limits.js's numbers), the first format's codes told to update, the host's
                      REMOVE barring an address, PROTO, a flooding connection closed (MSG_CLOSE); hibernation on a fake
                      runtime that keeps the sockets and their attachments and hibernates only with no timer pending
                      (a lobby with no clock; ready, race and seats through a hibernation, a game started, played and
                      over, then a rematch; a token back; a close while hibernated; holds and an over game's grace by
                      the alarm; a quiet lobby or over room closed, a game never; an over game's lost turns; eight
                      sockets; the message bucket and everyone's count after a wake); the spend ceiling (relay/limits.js
                      Ceiling: the 11th room at once refused with its words, joins to a room open never, a closed room's
                      slot freed, a crashed one's reclaimed when its lease runs out; the month's room-hours charged
                      ahead, spent refusing new rooms and closing active ones on their next report, kept through a restart, afresh on the 1st UTC;
                      the limits object down or erring: new rooms refused, joins still let in)
test/roomcode.test.js room codes (src/net/roomcode.js): made, read as typed or shown, shown BCD-FGH; the lobby uses them
test/site-worker.test.js the site as deployed: the files by Cloudflare's assets (test/cloudflare-assets.mjs: html_handling
                      auto-trailing-slash, the _headers file) and the Worker (site/worker.js) only for what is not a
                      file: the game's page for every link, the docs and the other pages served with no Worker and with
                      every security header, their other spellings sent on (307), the cache headers, the docs' videos
                      the Worker's (run_worker_first): whole with Accept-Ranges, a byte range 206, past the end 416,
                      HEAD, If-Range, If-None-Match, their posters the assets'; what is not a
                      file, www and http, a room's card address, a tripped limit (1103), the CSP's reports, the beacon
                      only with a token, _headers, wrangler.toml; with dist/ built, every file the service worker
                      stores and every page served by the assets, and the deploy's build step writing the beacon into
                      every page with a token and none without; a challenge's card address (/vs/CODE: its card, the
                      same script on to /?vs=, anything not exactly a code the game makes the game's page); POST
                      /api/feedback the Worker's, the feedback bindings in wrangler.toml (the email to one address, a
                      Rate Limiting namespace not the relay's, the budget object), the module exporting its handler and
                      that object's class
test/site-feedback.test.js the docs' feedback endpoint (site/feedback.js) through the Worker, its bindings faked: only a
                      same-origin JSON POST, the body and the message capped, the honeypot (answered as sent, nothing
                      sent), the time on the page, every field checked, header injection (CR, LF and every control
                      kept out of the subject and Reply-To; a bad Reply-To refused), the email (to contact@, from
                      feedback@, Reply-To, the subject's first eight words, plain text, the details at the bottom, never
                      the address it came from), the minute's binding, the hour per address and the day for everyone
                      (the budget's rule and object: a short hash of the address, counters only, fails closed), a
                      failed send (502, its code logged, never the message)
test/cloudflare-assets.mjs Cloudflare's static assets for the tests (no tests of its own): which file answers an address
                      (auto-trailing-slash), _headers parsed and matched
test/site-csp.test.js the CSP (site/cache.js): no unsafe-inline or unsafe-eval, every directive, the relay and the beacon
                      the code uses; no <style>, style="" or inline handler in the pages, every inline script hashed
                      (with dist/ built, every page of the build, the docs too, with and without the beacon; a room's
                      and a challenge's card page, one script for both; CI runs it after the build)
test/site-preview.test.js the link cards (site/preview.js): a room's code in its card address read as the relay's
                      (src/net/roomcode.js: hostile, overlong, four letters, lower case, a hyphen), its card and page
                      (the site's image fields as index.html's, one script on to the room), SHARE LINK's address on the
                      site and elsewhere; a challenge's code in its card address (/vs/CODE: exactly what the game
                      makes, nothing decoded), its card and page; the head, the JSON-LD, og.png's size,
                      robots.txt and the sitemap, and that the build's service worker leaves those out
test/docs.test.js     the docs (tools/docs) built into a temporary folder: every unit and building of each people on its
                      page in the Build list's order, each figure the data's (cost, population or grid, what it needs,
                      its description without the need), the healers on no page; How to play's figures and the
                      diagrams' the data's; every token known; the crops cut from today's art (each plate's alt
                      from the data: "Ebbfall's Guard, a Kingdom unit: ..."); each page's head and index.html's (own
                      title and description of search-result length, canonical, Open Graph and X cards that agree);
                      every JSON-LD block checked against schema.org's properties by a small built-in table
                      (VideoGame the same on / and /docs/, the clip's VideoObject, breadcrumbs inside) and links;
                      the clip's words and size; the controls videos (the loop at the top of How to play's phone
                      section, the one video that plays by itself, its poster fetched first; none on About;
                      the controls tables slim, every control in the game's ? sheet, no per-row loops); images with alt (empty only when decorative, aria-hidden), sizes,
                      WebP, lazy, a phone's own files; the sitemap with lastmod, llms.txt; no em dash, American
                      spelling, About's one quiet line naming Stelian; the glance's tiers (one per requirement in
                      Build-list order, each building in its tier, its units in order, a "needs" tag only where the
                      building's chain does not imply it); the feedback page (the form as site/feedback.js checks it,
                      the honeypot, the details, SEND only with scripts, the fallback and the thank-you) and About's
                      privacy line about it, checked against what the code sends
test/site-dns.test.js site/dns.mjs on a fake Cloudflare API: GitHub Pages' records of the apex and www picked out (never
                      relay.ebbfall.com or others), the summary, proxy/unproxy (one batch of PATCHes of `proxied`, nothing
                      the second time), a leftover custom domain dropped, a restore past a failure
test/build-stamp.test.js the build stamp: the commit and its date baked in, <meta name="build"> in the page's head
test/build-inputs.test.js every file the production build reads lies under vite.config.js `SHIPPED` (a path missing
                      there would ship a game update under an older stamp)
test/stale.test.js    a failed load's reload (src/client/stale.js): into a newer build once per build, never for the same
                      build, a dev build, no answer, an error page, a page being left or no session storage
test/store.test.js    the player's name: `cleanName` (and that the relay names a hello the same), `playerName`'s one key
test/wake-lock.test.js the screen kept awake (src/client/wake-lock.js) on a fake `navigator.wakeLock` and visibility: the
                      rule (`screenAwake`), a game's reason, pause, end and menu, the page hidden (let go) and shown
                      again, one request at a time, the voice's reason alone, silent when unsupported or refused
test/plan.test.js     a plan link's code (src/client/plan.js): round-trips, strict, the sim taking exactly the codes
                      the link takes (WASM), plans and deltas refused in lockstep; the embed channel's checks
                      (src/client/embed.js): every message shape, the player's line, allowed origins only
test/commander-adapter.test.js the commander's JSON adapter: every op, item and `when`, refusals, the sim decoding all
test/commander-voice.test.js the voice's headlines, details, PCM, prompt, gate and speech policy, and the voice layer over
                      the mock brain on a game (an order lands; a stop during a slow brain commits nothing after it)
test/commander-voice-openai.test.js the OpenAI Realtime client against a local fake: the session config, audio, voice
                      detection that never answers by itself, tool calls, silent and text-only context, barge-in
                      and truncation, push-to-talk, one response at a time, a dropped session; the server stubs
test/commander-voice-gemini.test.js the Gemini Live client against a local fake: setup, audio, tool calls, context,
                      barge-in, resuming on goAway
test/commander-voice-live.test.js the voice's live-run pieces against fake fetches: Braintrust spans, the OpenAI brain's
                      request and parsing, the shared ledger and its guard
test/commander-play.test.js the commander lab's model play without live calls: keys only from their files and never
                      leaked, the streamed reply parsed, cost, the shared spend guard, tracing that never breaks a game,
                      a short game against a fake model
test/commander-lab.test.js the commander lab: mock turns deterministic, a rebuilt game telling what the live one did
test/commander-net.test.js the connection dot's states and each refusal's words; the guards' timing and config
test/commander-characters.test.js the characters' manifest (each head's files in public/, its glow point, its light), the
                      greeting's language, the head's state order, the cursors drawn at the pixel ratio in their light
test/commander-bubble.test.js the commander's bubble and head as plain values over a clock of its own: idle, listening,
                      speaking and a warning's flash and the moves between them, how long a line shows, the history
                      (the last five, never the greeting), when the next change falls due, the flash again
test/commander-choreo.test.js visible play's steps for each kind of order through the HUD, a repeat's lighter touch, and
                      their times in the sim's lead
test/commander-voice-client.test.js the voice in the browser (voice-run.js, mic.js) over a fake session, mic and game:
                      the mic's constraints, speech bumping the gate, each tool call carried out, the app's
                      acknowledgment, the echo guard, the mic let go on every way out, refusals in the player's words,
                      in-app browsers; a rules question answered from the page's tables; text out: narration
                      dropped, answers cut, nothing unprompted, warnings bold at once, the player's language followed
test/commander-voice-places.test.js places in words: every details topic without ids or tiles, the mine and tile
                      phrases, `scrubIds`'s rewrites and drops (English and Romanian), the numbers that stay
test/commander-voice-text.test.js speech in, text out: terse.js's caps and narration filter (English and Romanian),
                      replyOf, the language's detection, names and lines, a Romanian enemy unit refused, the relay's
                      text session (repriced, a response asking for audio hung up, the gap priced as text out)
test/commander-voice-one.test.js one voice: the instructions, tool descriptions, their example lines and the app's
                      scripted replies never name a commander, brain, planner or teammate nor ask or hand off; the
                      rules topic's limits, costs and requirements from the tables, with no unit naming another
test/commander-client.test.js the commander's client: the turn loop (when turns go, typed at once, lines applied,
                      results after done, errors, reconnects), the transport's framing, the driver chip, the sign-in's
                      checks and the relay's address, the camera's ease and choices; the loop with the mock relay on
                      the real sim (WASM)
test/commander-render.test.js the turn text the model reads of the enemy army: seen now only in sight, a partial view
test/commander-relay.test.js the commander's relay (site/commander/): one turn in flight and what waits merged (typed
                      orders kept, lines in order), protocol errors, the mock's lines through the adapter, the daily
                      games, the cap and the kill switch, the model's call on a fake API (streamed lines, the request's
                      cache and effort, the history append-only, thinking blocks kept, the cost), the game object waking
                      from storage, prompt.js and the terms version in step
test/commander-drop-logs.test.js the commander's diagnostic lines (site/commander/log.js): a new instance, every
                      socket close with its side, code, reason, age and turns (after a sleep too) and its trace row, a
                      socket error, a handler's and the session's exceptions; nothing personal in any of them
test/commander-voice-relay.test.js the voice commander's server side against the voice prototype's fake OpenAI
                      Realtime (no network): the call made with the server key and the voice's session, its replies
                      and transcriptions metered, hang-ups at the cap, the game's end, sign-out, the kill switch, the
                      owner-only stage, the deadline and another model, the call joined again after an eviction, the
                      route's guards, spoken orders, the transcripts traced scrubbed
test/site-commander.test.js the commander's endpoints through the Worker: Google ID tokens (a key made in the test as the
                      JWKS: signature, aud, iss, exp, iat, the key cache), the cookie set, read and cleared, sign-out
                      outdoing old cookies, delete removing the row, off and unconfigured; the session key (v1 and v2
                      cookies and nonces, setting it signing nobody out, rotating it keeping every account); the
                      scrubber; the Node server with a fake sign-in and the mock over a real WebSocket
test/commander-redact.test.js the one redaction policy (scrub.js `redact`): synthetic emails, phones, IPv4 and IPv6,
                      bearer and basic tokens, sk-/bt-/provider keys and JWTs through the trace serializer (every kind
                      of row), log.js's cleaner and the voice's error lines, none left; names and game talk kept; every
                      field of every kind of trace row pinned, the orders sent once, each free-text field capped
test/commander-registry.test.js the account registry (site/commander/registry.js) on node:sqlite as D1: the row at
                      sign-in, the last sign-in moved, updates and terms written, deleted with the data; a failed write
                      fails the request; /me makes a missing row once; no route reads the binding
test/challenge.test.js a challenge's code (src/client/challenge.js): setups and results round-trip, version 1 still read,
                      the code canonical (teams as they first appear, the side modulo starts x players), hostile,
                      malformed, overlong and other versions refused (a fuzz too), a game's setup (a RANDOM race as
                      drawn), every word (the card's and the share's plain text); the link: the card address on the
                      site, `?vs=` anywhere else, the name in its fragment only; first names (firstname.js): Ștefan,
                      Ana-Maria and José, not digits, emoji, two hyphens, an end hyphen or more than 12
test/maps.test.js     the menus' maps (src/client/maps.js): the players each map seats, retired IDs and the
                      default, maps that fit (the smallest offered that does when they outgrow one), labels, an online
                      setup's map at its own size, the team splits
relay/                the multiplayer relay (Notion: Multiplayer design): room.js, the room rules and paced reconnect replay (seats on
                      the board's fixed spots (a seat keeps its spot in the lobby), AI seats and their levels, the
                      game's seats arranged by team only at the start (`setup.spots`), the room's map checked against
                      its seats (it imports src/client/maps.js; a new room on `DEFAULT_MAP`), lobby, the turn clock, the log, away and back,
                      desync checks, the host's remove: the address barred while the room lasts, in its record; the
                      caps: numbers per order and per turn, a seat's numbers per game, checkpoint hashes kept, 90 minutes of turns with reconnect history sent in chunks);
                      server.mjs, a Node WebSocket server for local play and the tests (`node relay/server.mjs`); worker.js, the same rules on Cloudflare (a
                      Worker and one Durable Object per room on the WebSocket Hibernation API: a turn clock only while
                      a game runs, an alarm for the rest, the room back from its record and the sockets' attachments
                      after a hibernation; a lobby or an over game quiet 30 minutes closed, room.js QUIET_MS;
                      wrangler.toml; CI deploys it when the live one is not this commit's build), its front door edge.js (codes, the Origin check, the limits, which object);
                      limits.js, the limits per address (and IPv6 /48) and in all (Notion: Multiplayer design, Security:
                      Workers Rate Limiting bindings for an address's minute, an object named `limits` for its hour,
                      everyone's rooms (counted once someone sits in one) and everyone's misses (a scan's brake), all
                      in memory in the Node relay but for this machine; and the spend ceiling, the Worker's only, in
                      that object's storage: at most MAX_ROOMS (10) rooms at once, two per opener and four per network, and ROOM_HOURS_PER_MONTH (6,000) a UTC
                      month, Durable Objects being outside the Workers spending limit; each room holds a lease from its
                      opening, renewed while it runs, charged ahead, given back when it closes, reclaimed when it runs
                      out; past either, a new room is told "Multiplayer is busy", and so is one while that object cannot
                      be asked; usage.js serializes room reports and retries lost receipts; a spent month closes rooms on their next report), the messages per connection (a 20/s token bucket,
                      both adapters) and the counter bench.js shares;
                      bench.js, the device test's reports over HTTP (POST /bench, GET
                      /bench/<CODE>), in both; version.js, GET /version (`{proto, build}`, what CI reads), in both
site/                 the site, https://ebbfall.com/ (Notion: Multiplayer design, Hosting): dist/ as a Worker's static assets
                      (wrangler.toml: ebbfall.com/* and www as zone routes; html_handling "auto-trailing-slash": / is
                      index.html, /docs/kingdom/ that folder's, /selftest selftest.html, the .html spellings sent on;
                      run_worker_first only for the docs' videos, /docs/media/*.mp4: every other file is served with no
                      Worker, so a tripped Workers spending limit leaves the game, the docs and single player up);
                      media.js (the docs' videos and the menu's trailer read from env.ASSETS and answered with byte
                      ranges: 206 and
                      Content-Range, 416, Accept-Ranges; the assets answer a Range with the whole file, 200, which
                      Safari refuses to play); worker.js (the videos, then only what is not a file: a room's
                      card address /r/CODE, the room's own link card then on to /?room=CODE; a challenge's, /vs/CODE,
                      the challenge's card ("Can you beat this?") then on to /?vs=CODE; the docs' feedback form, POST
                      /api/feedback: feedback.js; www and http to
                      https://ebbfall.com/; a page load that is not a file goes to /, a missing file is a 404; the
                      CSP's reports, POST /csp-report, at most 8 KB, answered 204 and logged as their directive, the blocked origin or
                      keyword and the page's path alone, csp-report.js, report-uri's shape and the Reporting API's), preview.js (pure: a room's card
                      and its page, `roomPage(code)`, CODE read as the relay's (src/net/roomcode.js, which also gives
                      SHARE LINK's address: `shareLink`); a challenge's, `challengePage(code)`, CODE exactly what
                      src/client/challenge.js makes (whose `link` gives the address on the site); both pages one
                      script, allowed by its hash; every link to the game's page, ?room= and ?vs= among them, shows
                      the site's card from index.html), feedback.js (POST /api/feedback, the docs' form mailed to
                      contact@ebbfall.com from feedback@ebbfall.com through Cloudflare Email Sending, the
                      `send_email` binding FEEDBACK_EMAIL, which may mail that one address only; Reply-To the
                      player's address when given and valid; plain text, no control character in a header; refused,
                      cheapest first: same-origin JSON POST, minute limits (2 per address, 8 per IPv6 /48), then the
                      body (body.js streams at most 12 KB, also used for CSP reports at 8 KB), a filled honeypot (answered as sent),
                      under 3 s on the page (the page's own count: a speed bump), a field of the wrong shape; then the
                      Durable Object FeedbackBudget (3 an hour per address, 12 per IPv6 /48, 200 a UTC day from everyone; one record of counters, an
                      address only as a short hash, nothing older than an hour; unreachable: nothing sent). Nothing
                      of a message is stored: the email is the record), cache.js (by served address: assets/ immutable; /, the
                      other pages, sw.js and the manifest no-cache; the security headers every response carries,
                      _headers' and the Worker's, the CSP among them (enforced), its sources directive by directive;
                      Google Identity Services' script and /gsi/ for the commander's sign-in, `GIS`; NOINDEX, the test
                      pages /selftest, /voice-lab and /replay with X-Robots-Tag: noindex, and `headersFile`'s
                      `unlisted`; WWW_RULE, every file on www.ebbfall.com noindex with its ebbfall.com address as
                      canonical), listing.mjs (the commander's listing switch, wrangler.toml's COMMANDER_LISTED read
                      as the Worker reads it, for the two builds: while it is off, its docs pages, /docs/lieutenant/
                      and /docs/terms/commander/, stay out of the sitemap and llms.txt (tools/docs) and get noindex
                      in _headers (build.mjs); listing it brings them back),
                      build.mjs (wrangler's build step, at deploy: dist/_headers from cache.js, the commander's
                      system prompt (commander/prompt.js), and with CF_ANALYTICS_TOKEN the analytics beacon into every
                      page of dist/, beacon.js), dns.mjs (the two
                      hostnames' records: logged before a deploy, GitHub Pages' own proxied after it so the routes see
                      the traffic, DNS-only again for a rollback); CI's deploy job. commander/: the commander's sign-in
                      and relay under /api/commander/ (Commander, "The relay and sign-in"), its Durable Objects
                      CommanderPlayer, CommanderBudget and CommanderGame exported by worker.js
tools/commander-server.mjs the commander's relay and sign-in on this machine (local dev, the e2e tests): the Worker's
                      routes and session with its objects in memory, a fake Google sign-in only under --fake-google
tools/chromium.mjs    headless Chromium launcher with software WebGL and no font hinting (FONT_ARGS: text as real browsers draw it), shared by the art generator and the e2e tests
tools/engines.mjs     the e2e tests' engine (ENDFALL_ENGINE: chromium, webkit, firefox) and its device profiles
tools/devices/        the device smoke (Devices workflow): devices.mjs (the iPad, iPhone, Pixel per backend), drivers.mjs
                      (BrowserStack, iOS Simulator through Appium, Android emulator, local Playwright, any WebDriver),
                      webdriver.mjs (a fetch-only W3C client), smoke.mjs (the steps, screenshots, summary.json; it sets
                      endfall.dev on the menu, so its games are not counted as players'); README.md
tools/offline/        the Vite plugin that writes dist/sw.js (plugin.mjs) from the service worker's template (sw.js): every
                      file of dist/ but source maps and WEB_ONLY, each asked of the host (`no-cache`: a 304 where the
                      browser has it, so a first visit downloads the art once); the site's API (/api/) never through it
tools/icons.mjs       public/icon-*.png (the install prompt's PNG icons) from public/icon.svg; output committed
tools/docs/           the docs microsite at /docs/ (PRD "Docs microsite"; the Vite plugin in build.mjs writes it into dist/
                      with the game: dist/docs/<page>/index.html, dist/sitemap.xml with every page and its lastmod,
                      dist/llms.txt): data.mjs (each people's buildings in the Build list's order with the units each
                      trains, the facts strip, FIGURES: every number the copy names, from the data), copy/*.html (each
                      page's words: a head comment with its title and description, then HTML with tokens, pages.mjs:
                      {{roster}}, {{figure}}, {{diagram}}, {{n}} ...), pages.mjs (the tokens filled), diagrams.mjs
                      (the loop, the economy, the caps, the Expedition's signal, a people's tree (a row of columns; on a
                      portrait phone the "Ledger": tiers by what each building needs first) and research, the
                      home's tiles, About's network (a phone and a laptop on the same game, orders through the relay)
                      and strip: HTML and two SVGs from the data and the crops), html.mjs (the
                      shell: head, cards, structured data (the home: index.html's VideoGame as it is, build.mjs
                      `videoGame`, and the clip's VideoObject), the slim top bar, the footer; nothing
                      inline but the structured data (the CSP): one stylesheet, dist/docs/docs.css (docs.css, the
                      designer's "Field manual", the fonts, and each page's positions and sizes as classes, `styled`),
                      and one deferred script, docs.js (the tabs scrolled to the current one, the clip fetched once the
                      page has loaded and played in view, the touch table's gesture loops made and played on a row's ?);
                      two fonts preloaded, the page's first media (a screenshot or a clip's poster) fetched first, every
                      other image lazy), sprites.mjs and crops.mjs (the sprite crops: the
                      recipe, the list, cut in Chromium from public/art/new, the units from sharp pictures in a local folder and
                      the buildings from their pack built again at 4x into target/bldg4
                      (EBBFALL_PICTURES; without it the tool stops and changes nothing), into public/docs/img/sprites/ as WebP at
                      desktop and phone size, committed; sprites.json what each was cut from, test/docs.test.js
                      fails when stale), shots.mjs (the screenshots and the gameplay clip, staged in the built game
                      in Chromium: the AI off, units spawned, the fog layer hidden (render.js `showFog`, endfall.fog),
                      committed in public/docs/img/shots/ and public/docs/media/ (trailer.mp4, the docs home's clip; the
                      game's trailer, the menu's, is ebbfall-trailer.mp4 beside it, not made here; the clip is Drones swarming a Watchtower by a Castle on Sunken Court, Archers and a
                      Ballista coming to its help, 11 s at 30 fps, one tick a frame (tools/trailer/stage.mjs `freeze`)
                      but for one slow-motion beat on the Ballista's first hit (a fraction of a tick a frame), from
                      DPR 2 frames in target/docs-clip/ encoded by ffmpeg under the home's budget, its end dissolving
                      into its first half second so it loops without a cut, its poster its middle frame); shots.json
                      their sizes, words and the boxes the annotated ones mark).
                      public/docs/fonts/: IBM Plex Sans (OFL); the game's two fonts are copied from src/fonts/. The
                      Worker serves the docs' folders (site/worker.js `folder`); not stored for offline play.
                      /docs/lieutenant/ (copy/lieutenant.html): standing orders, presets and controls for solo play;
                      out of the sitemap and llms.txt while the commander is unlisted (site/listing.mjs).
                      /docs/play-vs-computer/ (copy/play-vs-computer.html): the six links into a game against the
                      computer (a side, a level: src/client/basic-link.js), for a newcomer's search and an assistant
                      asked for such a game. data.mjs STARTS is their one list: this page ({{starts side}}), How to
                      play ({{starts}}), llms.txt, and index.html's <noscript>, which says what the game is to a reader
                      without scripts (written by hand; test/docs.test.js compares them, and the VideoGame's PlayAction).
                      /docs/what-is-an-rts/ and /docs/rts-on-your-phone/ (copy/what-is-an-rts.html,
                      copy/rts-on-your-phone.html): two guides for a newcomer's searches (what a real-time strategy
                      game is, with the loop and economy diagrams, a short history, tips and common questions; playing
                      on a phone: the touch loop, upright or on its side, the screen, the Home Screen, tips). No tab:
                      linked from the home's cards and How to play, in the sitemap and llms.txt as every page of
                      pages.mjs PAGES is. test/docs.test.js checks their figures against the data and the phone
                      guide's claims against the code (the wake lock's one reason for a game and its rule, the
                      manifest, PLAY OFFLINE); test/e2e/screen-off.e2e.mjs the screen and a hidden page in a game.
                      /docs/feedback/ (copy/feedback.html, pages.mjs {{feedback}}): the feedback form, linked from
                      About and from the game's menu and help sheet (src/client/feedback.js), not a tab; the kinds,
                      the text's limit and the endpoint site/feedback.js's; docs.js fills in the details (the game's
                      version from the link or the page's stamp, the browser and system in a few words, the screen,
                      touch or mouse, where it came from), counts the characters, sends it as JSON and shows the
                      thank-you, or, on any answer but `{ ok: true }` (error 1103 among them), "Couldn't send" with a
                      mailto link carrying the kind and the text; without scripts the form shows, SEND hidden, a line
                      to write instead
tools/trailer/        the trailer (the 30-second storyboard), recorded in the built game in Chromium; videos are not
                      committed (target/trailer/). shots.mjs: the shot list as data (each segment a staged page: the
                      people it plays, its scene through the debug handle, its parts with a camera per frame, ticks per
                      frame for a time-lapse, actions, overlays); stage.mjs: the page (the sim takes orders only for its
                      own seat, so a shot plays the people it orders: `endfall.paint` keeps the Kingdom blue and the
                      Expedition red-pink, `engine.revealAll` draws the other seat and the mines wherever they are (it and `endfall.fog(false)` are refused
                      in an online game: no console map hack), `endfall.bars`
                      hides the bars over the map) and the frame clock
                      (requestAnimationFrame and performance.now taken over: a frame is 1/30 s of game time);
                      overlay.mjs: captions, the flash, the grading and the end card in the game's fonts; record.mjs:
                      the frames at DPR 2 piped into ffmpeg per part, with the effects the game asked for (audio.js
                      `audio.record`); sound.mjs: those effects rendered offline through audio.js's recipes
                      (`renderSfx`); cut.mjs: the versions (openings A and B, 9:16, the YouTube hold) and contact
                      sheets, 720p web copies and 2 fps frames. ffmpeg: FFMPEG, .tools/ffmpeg/ffmpeg (a static build with libx264) or the PATH's
tools/controls/       the controls videos (the docs' touch and desktop tables, as films). The phone's: the real built game on a landscape phone
                      (844x390, DPR 2, touch) on the trailer's stage, one scene (beats.mjs `scene`: a small Kingdom base
                      on Gold Crown's first start, well inside the map so HOME and a pan never show past its edge; a
                      group of soldiers, a Knight apart) and six beats in the docs' order (select and move, a hold then a
                      box, a double-tap, ARMY and HOME, a drag and a pinch, Deselect and a button held). The fingers go
                      through the real touch input (touch.mjs: CDP Input.dispatchTouchEvent, stamped on the recorded
                      clock; the page's timers and CSS animations on that clock too (stage.mjs `freeze`'s `__tick`), so
                      the game's hold ring, SELECT lighting up, the selection and the card's details are its own) and
                      draw the indicator (overlay.mjs: a finger dot, a ring that fills as the game's does, a trail, a
                      ripple a tap, two dots for a pinch). record.mjs: the frames per beat into ffmpeg (target/controls/,
                      not committed), the captions rendered once as PNGs; cut.mjs: the deliverables, committed in
                      public/docs/media/controls/ (controls-loop.mp4 the essentials under 400 KB, a WebP poster; --review copies them with a contact sheet,
                      a still near the end of each caption; tools/docs/controls.json lists them for the docs' tokens).
                      How to play shows the loop at the start of its phone section (before the desktop's), About none
                      (pages.mjs {{clip name}}: the poster an image over the video until it plays, the video fetched only
                      when played, as the home's clip); the only videos on the page (the per-row loops, pages.mjs {{loop name}}
                      and docs.js's ?, are no longer used: the tables are slim and send to the game's ? sheet). The
                      desktop's (record.mjs `--set desktop`, desktop.mjs): the same scene on a 1280x720 window at the
                      docs' desktop zoom, a mouse and a keyboard through CDP input events (mouse.mjs: the cursor's glides,
                      clicks, drags, double-clicks and keys stamped on the recorded clock; a drawn arrow cursor, a white
                      ring at a left click and a teal one at a right click, the keys as keycaps just above the minimap), seven
                      beats in the desktop tables' words (a box, a right-click, a double-click, A then a click, B then a
                      building, Ctrl+1 and 1, the arrow keys) and the WASD scheme's one (`--set desktop-wasd`: the
                      device's setting through stage.mjs `init`); cut.mjs `--set desktop`: desktop-loop.mp4 (1280x720,
                      ~16 s, captioned), its poster a frame after the answer. How to play shows it at the start of its
                      desktop section (lazy: the phone's loop is the page's first media).
tools/newart/         the builders for public/art/new/ read source pictures from EBBFALL_PICTURES (a local folder).
                      bldg/build.mjs packs buildings, heads and rubble. Each builder calls bytes.mjs to stamp file sizes
                      into index.json. tone.mjs supplies the shared tone curve and shadow settings.
tools/newart/unit/    build.mjs packs unit poses and their team masks. frames.json lists the original pose suffixes for
                      each kind across all 16 facings and its reference height for the build report. A missing pose
                      reuses the standing body and mask for that facing.
tools/view-capture.mjs  how the game looks on a desktop monitor against a landscape phone (npm run build first; a
                      Chromium): one staged instant of seed 4242 under a held clock (the start's framing, then a fight
                      with 12 of ours box-selected through the UI), shot at 1440x900, 1920x1080 and 2560x1440 per START_SPAN
                      candidate (--spans) and on an 844x390 phone, a Knight's share of the canvas's height each, with a
                      contact sheet; output to ../ebbfall-article/desktop-start (--out), not committed. `--set edge --tag T`:
                      the build at hand (ENDFALL_DIST) at those sizes, 3440x1440 and the phone, the start, two corners all
                      the way out and the fight; `--set edge --sheet` lays tags today and edge side by side (desktop-edge). It draws through
                      `endfall.draw` (main.js: the HUD and one frame, tools only). `--set hud --tag T`: the desktop HUD's
                      stills (a base, a raid met, the army of 12 selected with Q) at 1920x1080, 1440x900, 2560x1440 at
                      DPR 2 and the phone, the melee close up, one unit and a queue (../ebbfall-article/hud-pr/T); `--set hud
                      --sheet` lays tags main and pr side by side. `--set tablet --tag T` / `--sheet`: the edge set on
                      tablets (1024x768, 1180x820, 1366x1024, 820x1180 upright, touch) and the phone, main beside pr
                      (../ebbfall-article/tablet-edge). `--set ground --tag T` / `--sheet`: the ground's stills (the
                      start, a fight, all the way out, the fog, the minimap, 2560x1440 at DPR 2, the phone, whole maps
                      of two 96 seeds, the 128 map, `gates`: 1:1 pieces of the passes a track runs
                      through), main beside pr (../ebbfall-article/ground-pr).
tools/og.mjs          public/og.png, the link preview's image (1200x630): the icon, the wordmark and the battle as a painted
                      picture of tools/scene.mjs's composition as it was with the Kingdom on the left (a local picture,
                      EBBFALL_PICTURES opt/band/a-1.jpg: never
                      committed; the tool stops without it), cropped round the meeting, reduced to 256 colors; output committed
tools/scene.mjs       the battle the menu's field shows, the Expedition on the left: buildings, units, land pieces and blasts
                      with their places
tools/field.mjs       that battle composed as a picture of any size: the game's land (public/art/new), the buildings' pack
                      built at 4x (target/bldg4, tools/docs/sprites.mjs BUILD), the units' sharp pictures (local:
                      EBBFALL_PICTURES leftovers/hires), the blasts by gl/fx.js; contact and cast shadows under each unit
tools/menu-art.mjs    public/menu/menu-<wide|desktop|landscape|portrait>.webp, the field under the menu's first page: the
                      battle of tools/field.mjs at each class's size (the upright phone's a crop of the desktop's), the night
                      veil and the top fade into the floor's color baked in (opaque: Safari's decoder drew these WebPs' alpha
                      as opaque; test/menu-art.test.js), written as WebP in headless Chromium; output committed
public/               copied as is into dist/: the icons, the manifest, art/, menu/ (the landing page's field and trailer poster, the side cards).
                      menu/side-*.webp are 720 x 405 crops of the matching docs/img/shots/hero-*-2000.webp, from
                      (280, 0) at 1440 x 810 to keep the headquarters' roofs. og.png, robots.txt and sitemap.xml are for
                      crawlers and link previews (tools/offline/plugin.mjs WEB_ONLY: not stored for offline play)
scripts/headless.js   scripted bot-vs-AI run for balance checks
scripts/build-wasm.mjs cargo build for wasm32 + wasm-bindgen into src/engine/pkg/
tools/newart/land/    the land, built from a local folder of pictures (EBBFALL_PICTURES) into public/art/new/:
                      build.mjs (every tuned number in its CFG: the sheets' parts keyed and cut, lit by tone.mjs, their
                      shadows, the gold mine's three states, the page and the tiling grounds as WebP, the land's entry
                      in index.json, and gl/newland-pieces.js), decode.mjs (a JPEG's pixels through headless Chromium,
                      cached under target/), img.js (the pixel arithmetic), capture.mjs (stills of today's art beside
                      the new at one held instant, the canopy caps, a frame time and memory note)
tools/art/            shared image helpers (png.js and webp.mjs, which encodes with libwebp in WASM through @jsquash/webp),
                      battle-shots.mjs (the built game's brawls) and glyph-strip.mjs (the command card's glyphs)
public/art/           new/: the game's art (index.json, the groups' pages; NOTICE.txt)
```

