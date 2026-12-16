# Commander voice

The voice prototype of the commander (the PRD, step 2): the player talks; a live speech model listens, answers in a few
words and routes; the text commander (the brain) makes every plan edit. Everything here runs locally on the WASM build
like the lab (`npm run build:wasm`), against the computer, in real time (30 ticks a second).

## The design

- **Voice layer** (`src/client/commander/voice/`, shared with the client): one open session per game, provider-neutral
  (`session.js`). Its tools are only `stop`, `cancel_last` and `dispatch_order` (`voice-tools.js`): it can't invent
  placements. OpenAI Realtime (`openai-realtime.js`, gpt-realtime-2.1-mini) is the default. Gemini Live
  (`gemini-live.js`) sits behind the same interface and is tested against a fake only. `mock.js` routes from transcripts
  for key-free runs.
- **The voice's own orders** (`direct.js`, `--direct`; arm (b) of the speed test): with them on, the voice also has
  `train {unit, n}`, `hold {}` and `your_turn {}`, and does those (and `stop`) itself. They become the same plan lines
  the brain would write (a train at the front of the plan; one hold per army group where its units stand; drive back
  and resume) and go through the same gate: the epoch the answer was asked in, an idempotency key, an order batch
  "undo that" can take back. Each is logged with the words that led to it (`directOrder`) and shown to the brain on
  its next call, to correct. A compound order ("train five knights and attack") still goes to the brain.
- **Sides and questions** (`sides.js`, `voice-tools.js`): the session's instructions name both sides ("You command the
  Expedition; the enemy is the Kingdom") with both peoples' units, marked yours and theirs (`sidesFor(data, us, them)`,
  passed to `voiceConfig` or `voiceSessionConfig` as `sides`). A unit our side lacks is refused with a short spoken line
  ("Knights are theirs, not ours."), never guessed at. Questions ("how many Bots do we have?", "where's their army?",
  "how much energy?") the voice answers itself from the `details` tool, on by default (`answers`), and never sends to
  the brain: the app runs `details(args, header, status, rules)`, returns it as the tool's result and asks the voice to
  say it (`respond`). The scripts `orders/aware-*.json` add three questions and an enemy-unit order.
- **Speech in, text out** (Stelian, Dec 16): the session writes text (`realtimeSession`'s `output_modalities:
  ['text']`, no audio output; `audioOut: true` gives this runner its audio back for the old measures), the game shows
  each reply as one line in a bubble, terse and enforced (`terse.js`), in the player's language (`lang.js`: English or
  Romanian, no fixed transcription language). The app's own lines (`speak`) are shown, never sent to the model.
- **One voice** (Stelian, Dec 16): the player hears one entity. The voice speaks as "I" and never mentions a commander,
  a brain, a planner, a teammate or handing off; `dispatch_order` goes out silently with a short acknowledgment ("On
  it.", "Building now."); the context lines of what was done start "Done:". Rules questions ("how many Wind turbines
  can I build?", costs, requirements, what a unit is good against) are the `rules` topic of `details`, answered from the
  game's own tables (`rules.js` `rulesBook`: per people, each unit, building and research with its cost, requirement,
  limit, build time and description, which names no other unit), never routed. `orders/one-voice.json` asks four.
- **Brain** (`brain.js`; `openai-brain.mjs`, `--brain openai:<model id>`): the text commander. A request carries the player's orders not yet carried out, in order, so a
  correction reads with what it corrects. It also carries the news since the last request and, once, the refusals to
  retry. The answer is the lab's JSON lines. `MockBrain` is the lab's phrase matcher and scripted play. `RelayBrain`
  documents the relay's call (below).
- **Gate** (`gate.js`): every edit passes it.
  - An epoch bumps when the player starts speaking, stops or cancels. Older work is refused as "superseded", and edits
    already applied stay (a cough never cancels standing orders).
  - Idempotency keys (a request and the line's index): a retry can't train ten more Knights.
  - A plan version (`edit_queue` with a stale version is refused).
  - The "all" mode rolls back its own inserts.
  - `cancelLast` takes back the last order's inserts.
- **Speech policy** (`policy.js`): the app, not the prompt, decides when the voice speaks.
  - No audio on autonomous decisions.
  - One acknowledgment per order batch: the voice's own words when it dispatched count. The live model mostly routes
    without a word, so the app then says "On it." ("Stopping.", "Cancelled.") as soon as that turn ends; a batch
    that fails gets a short reason, and an order the brain answered without changing anything gets its answer.
  - The game's announcer is off while the voice commander is on (the owner's call, Dec 16): the commander's warnings
    replace it. Runs play the battle's effects without it (`--battle`, looping into the mic all game).
  - The model's transcript is joined in the voice layer (`joinSpeech`): streamed pieces as they come, whole lines with
    a space, never a space before punctuation; each piece comes with the turn's clean `full` text for captions.
  - The echo guard: a call triggered by the commander's own words of the last 12 s, or by the announcer's lines,
    is refused ("that was the game speaking"). The announcer's synthesized voice is misheard, though ("Base under
    attack" as "Very soldier attack"): in the live speaker-echo test it is the source of false orders, so the game's
    announcer should be off while the voice commander is on (the commander's warnings replace it).
  - Warnings once per place, with a 30 s cooldown; two places at once make one line.
  - Spoken lines without tiles or ids.
  - The game's sound ducks a little only while the commander speaks.
  - Open mic (the owner's call, Dec 16): the mic button toggles on and stays on until tapped again or the game ends,
    on phones and desktop. No hold-to-talk. The guards are the browser's WebRTC echo cancellation, OpenAI's input
    noise reduction (`far_field` by default) and `semantic_vad`. No headphones hint unless the speaker-echo test shows
    false turns. `pushToTalk` stays in the interface for tests.
- **Headlines** (`headlines.js`): the stream as short sentences. The brain gets them all. The voice gets only urgent
  ones (silently, with a text-only response) and one-line summaries of what the commander did.

OpenAI session control: `semantic_vad` by default (`--vad server --silence-ms 350` is the alternative to measure),
with `create_response: false` and `interrupt_response: true`, so the game
decides when the model runs (`respond`). Silent context is a `conversation.item.create` with no response. Urgent news
is a silent item too: the brain acts on news, and in live games a text-only response to it competed with the
player's turn (`--news-response` asks for one, as the research page had it). The app's lines use `speak` (audio, no tools). Only one response
runs at a time: a second waits for the first's `response.done`. When the player finishes speaking during a response,
that response is cut off first.

## Running a game

```sh
node claude/commander-voice/run.mjs --out target/voice/g1 --seed 1 --vs easy [--people kingdom|expedition] \
  [--provider mock|openai-realtime|gemini-live] [--fake | --live] [--minutes 30] [--brain-ms 800] [--silence-ms 350] \
  [--vad semantic|server] [--noise far|near|off] [--brain mock|openai:<model id>] [--brain-effort low]
  [--direct] [--eagerness low|medium|high|auto] [--battle target/voice/sfx/battle-nospeech.wav --battle-gain 0.35]
  [--trace | --no-trace] [--push-to-talk] [--orders orders/kingdom.json] [--no-tts] [--viewer 8765 --wait-viewer] [--run-cap 1.5]
```

- **The player agent** (`mouth.mjs`) speaks the order script (`orders/*.json`: `{at: "m:ss", text}`) into the session
  as a microphone does: continuous 20 ms PCM16 frames at the provider's rate, with silence between clips. Each clip's
  last frame carries its transcript as a hint (the mock's ears; never sent over the wire). The end of speech is the
  moment the clip's last frame was sent; clips are trimmed of the voice's own edge silence.
- **The fakes** (`fake-openai.mjs`, `fake-gemini.mjs`) speak each protocol locally. Their "voice" routes the utterance
  the runner logged as the instructions say. Long runs go under `flock /tmp/claude-1000/ebbfall-lab.lock nice -n 19`.
- **Files** written to `--out`:
  - `events.jsonl`: every event with its wall time.
  - `turns.jsonl`: the lab's rows, so `measures.mjs` applies.
  - `measures.json`.
  - `soundtrack.wav`: both voices as heard.
- **Measures**:
  - The lab's play measures.
  - The voice latencies, from the end of speech to: the first audio, the first tool call, the game accepting a command
    (the gate's first accepted edit, or the stop applied), and the first announced action.
  - The bake-off measures: valid first tool calls, duplicates, edits committed after a stop or cancel, spoken replies
    to routine news, and cost.
  - The brain's requests, aborts and retries.
  - Latency by stage, per utterance and as medians and p95 (`voice.stages`, and on each utterance's trace span):
    capture (end of speech as streamed to the provider's speech_stopped), vad (to the voice's tool call), brain (the
    dispatch to its plan lines: one response, so first line = last line), accept (lines to accepted), announce
    (accepted to the first announced action), voiceOut (the tool call to the first audio).
  - When the player's transcript arrives (`voice.transcript`): the first input-transcription delta and `completed`,
    from the end of speech and against the voice's first tool call and response start (negative: the transcript
    came first), and how often `completed` beat the tool call: whether a transcript-based fast path could help.

`scenarios.mjs [--provider mock|openai-realtime] [--fake|--live] [--only a,b]` runs the PM's awkward cases (the
research page, Dec 15) with checks:
- a correction ("no, the other mine");
- a self-correcting order;
- "stop!" during a three-step plan;
- a site taken while the brain thinks;
- two attacks at once;
- the session dropped while a wave gathers;
- game speech through the speakers;
- the speaker-echo test: a battle's effects and the announcer's lines (`sfx.mjs` renders them through the game's own
  `renderSfx` and `speak` in headless Chromium into `target/voice/sfx/battle.wav`), with the commander's own voice
  coming back into the mic (`--echo`). Node has no browser echo cancellation, so live it is the worst case. The
  OpenAI fake fails it on purpose: its energy-only detector fires on the battle (54 false turns).

## Traces (Braintrust)

`trace.mjs` posts to the project "ebbfall-commander" over the REST API (`POST /v1/project`, then
`/v1/project_logs/{id}/insert`).
- One root span per game: a random game id, mode `voice-lab`, the provider, the models and the result.
- Child spans: each voice response (what was heard and said, the tool calls, tokens, cost, the model), each brain
  call (the orders, the news and refusals in; the lines and the gate's results out; tokens, cost, the model), and
  each utterance's latency chain (end of speech to tool call, accepted, first audio, announced).
- Text only, never audio. Fire and forget: batched, a 3 s timeout, failures counted and never thrown.
- On for live runs, opt-in with `--trace` for the rest, off with `--no-trace`.
- `BRAINTRUST_API_KEY` is read in code only from `~/.config/ebbfall/braintrust.env` (`key.mjs`).

## Live runs (OpenAI only)

- **The key**: `key.mjs` reads `OPENAI_API_KEY` from `~/.config/ebbfall/openai.env` (the owner's go-ahead, Dec 15) and
  returns it to the client constructor. It is never printed, logged or written; nothing else there is read.
- **The spend**: `spend.mjs` prices each `response.done` (and each transcription) with `src/client/commander/voice/server.js`'s
  `usageCost`, at the prices on developers.openai.com/api/docs/pricing. gpt-realtime-2.1-mini, per 1M tokens:
  - audio $10 in, $0.30 cached, $20 out;
  - text $0.60 in, $0.06 cached, $2.40 out;
  - gpt-4o-mini-transcribe at its own rates.
- **The ledger**: one shared, append-only file for both commander harnesses, outside any worktree:
  `~/.local/state/ebbfall/commander-spend.jsonl`, one line per charge `{at, who: "voice", run, usd, model}` (plus
  `estimated: true` for a response that reported no usage: an aborted or failed brain request, a Realtime response
  cut off before its usage), summed on read. The runaway guard stops a run once the sum reaches $45 (the owner's,
  Dec 16), or at the run's own cap (`--run-cap`). A ledger that can't be read stops the run: never $0. This code never
  creates it. `target/voice/spend.json` is only a per-run report.
- **The OpenAI brain** (`--brain openai:gpt-6-luna`, the lab's bake-off decides between luna and terra): the
  Responses API with strict structured output `{lines, say}`. gpt-6-luna is $0.10 in / $0.01 cached / $0.50 out per
  1M; gpt-6.1-terra $1 / $0.05 / $5.
- **The brain**, until `--brain openai:...` runs: the mock brain with no thinking time, so the latencies exclude a
  model brain's time.

## The browser's entry

`src/client/commander/voice/client.js` is all the client imports: the OpenAI WebRTC session, the gate, the voice
tools and its own orders, the speech policy (with `ackFor`), headlines and `joinSpeech`. About 50 KB minified, 17 KB
gzipped, adapter.js included; a test checks it imports no server side, prices, Gemini, mock or one-model tools.

## Server side (for the relay: site/commander/ is the relay agent's)

`src/client/commander/voice/server.js` holds the pieces as plain functions (no DOM), shared: the relay imports it, as does the runner; tested against the fake. The browser never holds a key, and
no client secret is minted: a secret can open several sessions and override its config, so it is not a cap.

- `createCall({sdp, session, apiKey})`: the Worker's half of the WebRTC handshake.
  - It does `POST https://api.openai.com/v1/realtime/calls`, multipart with `sdp` (the browser's offer) and `session`
    (`realtimeSession()`'s config), and the server key.
  - It returns the answer SDP, and the call id from `Location`.
- `Sideband({callId, apiKey, capUsd, model, connect})`: the per-game Durable Object's socket on the call
  (`wss://api.openai.com/v1/realtime?call_id=...`, server key), opened through `connect(url, headers)`:
  `workerConnect(fetch)` in a Worker (a fetch with `Upgrade: websocket`, then `accept()`), `nodeConnect(WebSocket)` with
  `ws`. A lost socket reconnects once, then the call is hung up; `opened` rejects if it can't connect; a hangup is
  retried with backoff, a final failure reported to `onEnd`. A model with no price is refused.
  - It meters every `response.done` and every input transcription, and hangs up (`POST /v1/realtime/calls/{id}/hangup`) at the cap.
  - Audio still flows browser to OpenAI directly.
  - Reported pitfall: a call created with an ephemeral key can't be joined by a sideband (forum reports of 404
    call_id_not_found). Creating the call server side avoids it.

The interface the relay is asked to serve:
- `POST /commander/voice/call`: an SDP offer in (`Content-Type: application/sdp`), the answer SDP out, `Location` the
  call id.
  - The Worker checks the game (single player, the commander on) and calls `createCall`.
  - It then starts the game's Durable Object with the call id and the per-game cap; the DO opens the `Sideband`.
  - The browser passes this URL as the session's `callUrl` (`transport: 'webrtc'`).
- `POST /commander/think`: the brain (`RelayBrain`).
  - In: `{orders: [{id, text}], news: [text], retry?: [text], turn}` (`turn`: the lab's rendered header and plan).
  - Out: `{lines: [JSON line], says?: [text], usage?}`.
  - Cancellable: a newer epoch aborts it.
- The DO stores the running spend with the game and refuses a new call once a game, a player or a day is over its cap.

What the commander client must do on phones (the client agent's job):
- Start audio from a tap: the mic toggle's tap creates and resumes the AudioContext and the WebRTC session (iOS needs
  a user gesture for both).
- Keep the game's sounds and the voice playing together on iOS Safari and Android Chrome. Open the mic once and keep
  it: iOS switches the audio session to play-and-record. Route the remote voice through the same output as the game.
- Show a clear listening indicator while the mic is on, and another while the commander speaks.
- Detect in-app browsers (Instagram, Facebook, LinkedIn, TikTok webviews: no mic or no WebRTC) and show "Open in your
  browser" instead of the mic button.

## The demo capture

`capture.mjs --out target/voice-demo [--minutes 1.75] [run.mjs options]`:
- Xvfb, a headed Chromium (Playwright's) in kiosk mode on the viewer page (`viewer.mjs`, `viewer.html`: the map with
  fog, units, buildings, action pings, both voices' captions, news and the plan), recorded by ffmpeg's x11grab with
  wall-clock frame times.
- There is no sound server here, so the run's soundtrack (both voices, mixed from the run's own times by
  `soundtrack.mjs`) is muxed under the video, aligned by wall clock.
- The output is `demo.mp4` (H.264 + AAC).

## Local tools (setup-tts.sh; nothing committed)

- **TTS**: piper-tts 1.9 (GPL-3.0-or-later, run as a separate process by `tts_server.py`, not linked into the repo's
  code), in `target/tts/venv`, with two voices in `target/tts/voices`:
  - the player: `en_US-ljspeech-medium` (LJ Speech, public domain);
  - the mock commander: `en_GB-northern_english_male-medium` (OpenSLR 83, CC BY-SA 4.0).
  - Without them, the clips are voiced-noise stand-ins with the transcripts alongside.
- **ffmpeg**: 9.0.2 from the imageio-ffmpeg wheel (the wheel BSD-2-Clause, the binary a GPL-3 build; x11grab, libx264,
  AAC), in `target/ffmpeg/`.
- pip is bootstrapped from its own wheel (the system has no ensurepip). Downloads land in their own directories and run
  from the worktree with `python -I`.

## The baseline to beat: the browser's speech recognition and the text commander

This needs a real Chrome with network speech recognition (Google's servers); it is a manual measurement for the owner.

1. In Chrome on a desktop, open a local game page with the commander on and a small script on top: start
   `webkitSpeechRecognition` (`continuous: true, interimResults: true, lang: 'en-US'`) on a push-to-talk key.
2. Log `performance.now()` at the key's release (the end of speech) and at the `result` event with `isFinal`.
3. Then log the text commander's reply (the relay's model), the first accepted `planEdit`, and the first `commander`
   event for an item it added.
4. Speak the same order script (`orders/kingdom.json`) from a phone or a second speaker playing the clips from
   `target/voice/clips/` (the same TTS voice), with the game's sound on and off.
5. Compare, from the end of speech: the final transcript, the first accepted edit and the first announced action, as
   medians and p95 over the script. Note the recognizer's waits: Chrome finalizes after about 0.8 to 1.2 s of silence.
   Also note its errors on game words ("Sellswords", "their natural") against the Realtime transcriber's.

## Tests

`npm test` runs:
- test/commander-voice.test.js: headlines, details, PCM, the prompt, the gate, the policy, and the voice layer over the
  mock brain on a game;
- test/commander-voice-openai.test.js: the Realtime client and the server stubs against the fake;
- test/commander-voice-gemini.test.js: the Gemini client against its fake;
- test/commander-voice-live.test.js: the tracer, the OpenAI brain and the runaway guard against fake fetches;
- test/commander-voice-one.test.js: one voice (no other entity named, no hand-off) and the rules topic.
