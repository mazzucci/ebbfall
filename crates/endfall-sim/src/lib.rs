//! Endfall simulation in Rust, compiled to WASM for the browser.
//!
//! Originally a bit-exact port of the prototype's JS sim (it keeps JS arithmetic: see jsmath.rs). The rules from
//! CLAUDE.md apply: fixed tick, all randomness from the
//! seeded RNG, no wall clock, iterate `Vec`s (never `HashMap`s) where order affects results. The JS client talks
//! to it only through the `#[wasm_bindgen]` surface below; `src/engine/` wraps that in the shape the client uses.

mod ai;
mod bot_game;
mod commander_game;
pub mod data;
mod duty_game;
pub mod jsmath;
pub mod linked;
mod lockstep;
pub mod map;
pub mod path;
mod replay_inputs;
mod rng;
pub mod snapshot;
pub mod summary;
pub mod world;

pub use ai::HandStats;
use data::{BldgKind, ProjKind, UNIT_KINDS, UnitKind};
pub use rng::Mulberry32;
use wasm_bindgen::prelude::*;
use world::{Command, Event, World};

/// Simulation ticks per second; `DT` is `1 / TICK_RATE`.
pub const TICK_RATE: u32 = 30;

/// Record sizes of the flat snapshot arrays (one f64 per field; the layouts are in snapshot.rs).
pub const UNIT_STRIDE: usize = snapshot::UNIT_FIELDS.len();
pub const BLDG_STRIDE: usize = snapshot::BLDG_FIELDS.len();
pub const PROJ_STRIDE: usize = snapshot::PROJ_FIELDS.len();
pub const NODE_STRIDE: usize = snapshot::NODE_FIELDS.len();

#[wasm_bindgen]
pub struct Game {
    w: World,
    bots: Vec<Option<world::bot::View>>,
    /// The team whose orders this Game accepts (the local player). Orders for anything else are ignored.
    me: u8,
    /// Watching the game just played again: its log, the next entry to apply, and the tick it ended on.
    replay: Option<Replay>,
    /// A knob outside the log was used (the guided game's hold, a debug setter): the log is not the whole game, so
    /// no replay.
    untracked: bool,
    /// A networked game: orders go out to the relay and come back scheduled (lockstep.rs).
    lock: Option<lockstep::Lockstep>,
    /// The game summary, observed after every tick while recorded (`recordSummary`; off by default: read-only on the
    /// world, src/summary/).
    summary: Option<summary::Summary>,
    /// The plans set before play (`setPlan`: seat, canonical code) and each delta during it (`planDelta`: tick, seat,
    /// code as sent): the game's record of them, so a replay plays them on the same ticks.
    plans: Vec<(u8, String)>,
    deltas: Vec<(u32, u8, String)>,
    /// Watching an AI-only game (`watch`): no orders taken, every seat's sight (claude/PROTOCOL.md, watch mode).
    watching: bool,
    /// What the last `setPlan` or `planDelta` adjusted.
    notes: Vec<String>,
}

struct Replay {
    log: Vec<world::Logged>,
    next: usize,
    end: u32,
    /// The plan deltas to play again, and the next one.
    deltas: Vec<(u32, u8, String)>,
    next_delta: usize,
}

impl Game {
    fn wrap(mut w: World) -> Game {
        w.record(true); // every game can be watched again
        Game {
            bots: Vec::new(),
            summary: None,
            plans: Vec::new(),
            deltas: Vec::new(),
            watching: false,
            notes: Vec::new(),
            w,
            me: data::PLAYER,
            replay: None,
            untracked: false,
            lock: None,
        }
    }

    /// An order from this Game's player, applied for its seat (orders for anything else are ignored); none while a
    /// replay plays (the log is the game).
    fn apply(&mut self, cmd: &Command) -> Result<(), String> {
        if self.replay.is_some() {
            return Err("Watching a replay".into());
        }
        if self.watching {
            return Err("Watching".into());
        }
        if let Some(sent) = self.send(cmd) {
            return sent; // (it runs when the relay sends it back)
        }
        self.w.apply(self.me, cmd)
    }

    fn apply_replay_inputs(&mut self) {
        if let Some(r) = &mut self.replay {
            while let Some((tick, seat, cmd)) = r.log.get(r.next)
                && *tick == self.w.tick
            {
                if *tick != r.end || !cmd.edits_a_plan() {
                    let _ = self.w.apply(*seat, cmd);
                }
                r.next += 1;
            }
            while let Some((tick, seat, code)) = r.deltas.get(r.next_delta)
                && *tick == self.w.tick
            {
                let _ = self.w.plan_delta(*seat, code);
                r.next_delta += 1;
            }
        }
    }

    // A player can give one last order after the final step (also in a zero-tick recording).
    fn finish_replay_tick(&mut self) {
        if let Some(r) = &mut self.replay
            && r.end == self.w.tick
        {
            for (_, seat, cmd) in &r.log[r.next..] {
                if cmd.edits_a_plan() {
                    let _ = self.w.apply(*seat, cmd);
                }
            }
        }
    }

    /// Whether a knob outside the log may be used (never in a networked game: every world must stay the same).
    fn knob(&mut self) -> bool {
        self.untracked = true;
        self.lock.is_none()
    }

    fn order(&mut self, cmd: Command) {
        let _ = self.apply(&cmd);
    }
}

fn res(r: Result<(), String>) -> String {
    r.err().unwrap_or_default()
}

impl Game {
    /// Seats from JS are validated here: an out-of-range index would panic, and a panic poisons the Game object.
    pub(crate) fn valid_team(&self, t: u8) -> Option<u8> {
        ((t as usize) < self.w.seats()).then_some(t)
    }

    /// `withSeats` with every AI at the game's `diff` (Rust callers; JS leaves `diffs` out).
    #[allow(clippy::too_many_arguments)]
    pub fn with_seats(
        seed: u32,
        diff: u32,
        map: u32,
        side: u32,
        factions: &[u32],
        teams: &[u8],
        ai: &[u8],
        me: u8,
        size: Option<u32>,
    ) -> Result<Game, String> {
        Game::with_seat_diffs(seed, diff, map, side, factions, teams, ai, me, size, None)
    }
}

/// A race by index into FACTIONS (unknown = the Kingdom).
fn faction(i: u32) -> &'static data::Faction {
    data::FACTIONS.get(i as usize).unwrap_or(&data::FACTIONS[0])
}

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(constructor)]
    pub fn new(seed: u32, diff: u32) -> Game {
        Game::wrap(World::new(seed, diff as usize))
    }

    /// A new game with the races chosen (index into FACTIONS for the player and for the AI; unknown = the Kingdom).
    #[wasm_bindgen(js_name = withSetup)]
    pub fn with_setup(seed: u32, diff: u32, map: u32, side: u32, player: u32, ai: u32) -> Game {
        let f = [faction(player), faction(ai)]; // (the player is seat 0)
        Game::wrap(World::with_setup(
            seed,
            diff as usize,
            map::MapKind::from_index(map),
            side == 1,
            f,
        ))
    }

    /// `withSetup` on a map of `size` x `size` tiles, 96 or 128 (throws otherwise): two seats on a map with all its
    /// starts (`side` turns them round it), the rest free ground. Single player's duel on any map.
    #[wasm_bindgen(js_name = withSize)]
    #[allow(clippy::too_many_arguments)]
    pub fn with_size(
        seed: u32,
        diff: u32,
        map: u32,
        side: u32,
        player: u32,
        ai: u32,
        size: u32,
    ) -> Result<Game, String> {
        if ![96, 128].contains(&size) {
            return Err(format!("A {size}x{size} map: 96 or 128 tiles across"));
        }
        Ok(Game::wrap(World::with_size(
            seed,
            diff as usize,
            map::MapKind::from_index(map),
            map::MapSize::square(size as i32),
            side,
            &[faction(player), faction(ai)],
        )))
    }

    /// A game for any number of seats, seen from seat `me`: each seat's race (index into FACTIONS), team (empty: each
    /// seat its own) and whether the scripted opponent plays it (1) or a person (0; empty: nobody's an AI), on a map
    /// of `size` x `size` tiles (96, the default, has 4 starts; 128 has 8); `side` turns the seats round the
    /// starts; `diffs`, each AI seat's own difficulty (empty or left out: every AI plays `diff`). Throws for a setup
    /// the sim cannot play (fewer than 2 seats, more than the map's starts, another size, lists of other lengths, one
    /// team).
    #[wasm_bindgen(js_name = withSeats)]
    #[allow(clippy::too_many_arguments)]
    pub fn with_seat_diffs(
        seed: u32,
        diff: u32,
        map: u32,
        side: u32,
        factions: &[u32],
        teams: &[u8],
        ai: &[u8],
        me: u8,
        size: Option<u32>,
        diffs: Option<Vec<u8>>,
    ) -> Result<Game, String> {
        let n = factions.len();
        let size = size.unwrap_or(map::MapSize::DEFAULT.w as u32);
        if ![96, 128].contains(&size) {
            return Err(format!("A {size}x{size} map: 96 or 128 tiles across"));
        }
        let size = map::MapSize::square(size as i32);
        let starts = map::max_starts(size).min(data::MAX_SEATS);
        if !(2..=starts).contains(&n) {
            return Err(format!(
                "{n} seats: a {}x{} map has {starts} starts",
                size.w, size.h
            ));
        }
        if (me as usize) >= n || ![0, n].contains(&ai.len()) || ![0, n].contains(&teams.len()) {
            return Err("A seat list of the wrong length, or no such seat".into());
        }
        let f: Vec<_> = factions.iter().map(|&i| faction(i)).collect();
        // With teams, the seats turn round the ring by whole starts only (`side % k`): turning the pattern among the
        // seats too (`seat_starts`' `side / k`) would split a team of consecutive seats round a free start (six seats
        // on eight starts sit on 0, 1, 2 and 4, 5, 6: three against three must take one group each).
        let teamed = (0..teams.len()).any(|a| (a + 1..teams.len()).any(|b| teams[a] == teams[b])); // (two seats sharing a team)
        let side = if teamed { side % starts as u32 } else { side };
        let mut w = World::with_size(
            seed,
            diff as usize,
            map::MapKind::from_index(map),
            size,
            side,
            &f,
        );
        if !teams.is_empty() && !w.set_teams(teams) {
            return Err(
                "Teams: an id per seat, below the number of seats, two teams at least".into(),
            );
        }
        if !w.set_diffs(diffs.as_deref().unwrap_or(&[])) {
            return Err("A difficulty list of the wrong length".into());
        }
        let ai: Vec<bool> = (0..n).map(|s| ai.get(s).is_some_and(|&a| a != 0)).collect();
        w.set_ai_seats(ai);
        let mut g = Game::wrap(w);
        g.me = me;
        Ok(g)
    }

    /// The seat this Game plays: its orders, its fog, its events.
    pub fn me(&self) -> u8 {
        self.me
    }

    /// The most places this Game's seat can have: its population or its grid (`World::sup_max`: the client's refusal
    /// tips).
    #[wasm_bindgen(js_name = supMax)]
    pub fn sup_max(&self) -> i32 {
        self.w.sup_max(self.me)
    }

    /// Advance the world by one fixed tick (in a replay, after the orders logged for this tick; in lockstep, after the
    /// orders scheduled for it, and only if it may run: see `canStep`).
    pub fn step(&mut self) {
        if !self.can_step() {
            return;
        }
        self.run_due();
        self.apply_replay_inputs();
        self.w.step();
        self.finish_replay_tick();
        for view in self.bots.iter_mut().flatten() {
            view.observe(&self.w);
        }
        if let Some(s) = &mut self.summary {
            s.observe(&self.w);
        }
    }

    /// Advance a local watched duel in bounded chunks, stopping on the tick that decided the game.
    #[wasm_bindgen(js_name = advanceWatch)]
    pub fn advance_watch(&mut self, target: u32) {
        if self.watching && self.lock.is_none() {
            while self.w.tick < target && !self.w.over {
                self.step();
            }
        }
    }

    /// Watch the game played so far again from its first tick: the same setup, the logged orders on their ticks
    /// (the scripted opponent replays itself: it draws only from the world's RNG). Both sides' vision; no orders
    /// taken. False if this game cannot be replayed (nothing logged, or a knob outside the log was used).
    #[wasm_bindgen(js_name = startReplay)]
    pub fn start_replay(&mut self) -> bool {
        if self.lock.is_some() {
            return false; // (a networked game is watched again once it is over: a later step)
        }
        let log = match &self.replay {
            Some(r) => r.log.clone(), // (watching again)
            None => match self.w.log.clone() {
                Some(log) if !self.untracked => log,
                _ => return false,
            },
        };
        let end = self.replay.as_ref().map_or(self.w.tick, |r| r.end);
        let old = &self.w;
        let mut w = World::with_size(
            old.seed,
            old.diff,
            old.map_kind,
            old.map_size,
            old.side,
            &old.factions,
        );
        w.set_teams(&old.teams);
        w.diffs = old.diffs.clone();
        w.set_ai_seats(&old.ai_seats);
        // (its game seed, the plans it started with, and its deltas on their ticks: a planned game replays exactly)
        if let Some(seed) = old.game_seed {
            let _ = w.set_game_seed(seed);
        }
        for (seat, code) in &self.plans {
            let _ = w.set_plan(*seat, code);
        }
        // (and any opening forced before play, `setAiOpening`)
        w.ai_openings = old.ai_openings.clone();
        let deltas = match &self.replay {
            Some(r) => r.deltas.clone(),
            None => self.deltas.clone(),
        };
        if let Some(s) = &self.summary {
            let mut fresh = summary::Summary::new(&w);
            fresh.check_in_for(s.check_in_seat());
            self.summary = Some(fresh);
        }
        self.bots.clear();
        self.w = w;
        self.replay = Some(Replay {
            log,
            next: 0,
            end,
            deltas,
            next_delta: 0,
        });
        self.finish_replay_tick();
        true
    }

    /// Whether a replay is playing, and the tick it ends on (0 when none).
    #[wasm_bindgen(js_name = replayEnd)]
    pub fn replay_end(&self) -> u32 {
        self.replay.as_ref().map_or(0, |r| r.end)
    }

    pub fn tick(&self) -> u32 {
        self.w.tick
    }

    /// The difficulty seat `seat`'s AI plays at (its own, else the game's; 0 for no such seat).
    #[wasm_bindgen(js_name = diffOf)]
    pub fn diff_of(&self, seat: u8) -> u32 {
        self.valid_team(seat)
            .map_or(0, |s| self.w.diff_of(s) as u32)
    }

    /// Give AI seat `seat` a plan before play (play against Claude: claude/PLAN_VOCAB.md): Hard's AI with the code's
    /// fields over its own. Single player only: refused in lockstep, never sent over the network; recorded with the
    /// game, so a replay plays it. "" when it is set (values out of range clamped: `planNotes`), else why not (no such
    /// AI seat, the game already started, a replay, or not a plan code).
    #[wasm_bindgen(js_name = setPlan)]
    pub fn set_plan(&mut self, seat: u8, code: &str) -> String {
        if self.lock.is_some() {
            return "No plans in an online game".into();
        }
        if self.replay.is_some() {
            return "Watching a replay".into();
        }
        match self.w.set_plan(seat, code) {
            Ok(notes) => {
                let canon = self.w.plan_of(seat).map(|p| p.code()).unwrap_or_default();
                self.plans.retain(|p| p.0 != seat);
                self.plans.push((seat, canon));
                self.notes = notes;
                String::new()
            }
            Err(e) => e,
        }
    }

    /// A delta for planned seat `seat` during play (the same vocabulary, plus intents): its fields over the plan and its
    /// intents carried out, from this tick. Single player only: refused in lockstep; recorded with its tick, so a replay
    /// plays it on the same one. "" when applied (adjustments: `planNotes`), else why not.
    #[wasm_bindgen(js_name = planDelta)]
    pub fn plan_delta(&mut self, seat: u8, code: &str) -> String {
        if self.lock.is_some() {
            return "No plans in an online game".into();
        }
        if self.replay.is_some() {
            return "Watching a replay".into();
        }
        match self.w.plan_delta(seat, code) {
            Ok(notes) => {
                self.deltas.push((self.w.tick, seat, code.to_string()));
                self.notes = notes;
                String::new()
            }
            Err(e) => e,
        }
    }

    /// Force AI seat `seat`'s opening by its name before play, in place of the one it draws (`World::set_ai_openings`):
    /// a sparring trace replayed as it was recorded (src/client/replay/playback.js), whatever today's draw. Single player
    /// only: refused in lockstep and while watching a replay; a replay of this game plays it. "" when set, else why not
    /// (no such AI seat, the game already started, or no opening of that seat's people by that name).
    #[wasm_bindgen(js_name = setAiOpening)]
    pub fn set_ai_opening(&mut self, seat: u8, name: &str) -> String {
        if self.lock.is_some() {
            return "No forced opening in an online game".into();
        }
        if self.replay.is_some() {
            return "Watching a replay".into();
        }
        let Some(s) = self.valid_team(seat).filter(|&s| self.w.is_ai(s)) else {
            return "No such AI seat".into();
        };
        if self.w.tick > 0 {
            return "The game already started".into();
        }
        let mut names: Vec<Option<&str>> = (0..self.w.seats())
            .map(|i| {
                self.w
                    .ai_openings
                    .get(i)
                    .copied()
                    .flatten()
                    .map(|o| data::OPENINGS[o].name)
            })
            .collect();
        names[s as usize] = Some(name);
        if self.w.set_ai_openings(&names) {
            String::new()
        } else {
            format!("No opening {name:?} for that seat")
        }
    }

    /// Draw this game's randomness (the AI's style among it) from `seed` as well as the map's, before play: a planned or
    /// watched game's own seed, so one map plays a fresh game each time (claude/PROTOCOL.md, `&seed=`). Single player
    /// only: refused in lockstep; recorded with the game, so a replay plays it. "" when set, else why not.
    #[wasm_bindgen(js_name = setGameSeed)]
    pub fn set_game_seed(&mut self, seed: u32) -> String {
        if self.lock.is_some() {
            return "No game seed in an online game".into();
        }
        if self.replay.is_some() {
            return "Watching a replay".into();
        }
        res(self.w.set_game_seed(seed))
    }

    /// What the last `setPlan` or `planDelta` clamped or dropped, one line each (JSON array of strings).
    #[wasm_bindgen(js_name = planNotes)]
    pub fn plan_notes(&self) -> String {
        data::array(self.notes.iter().map(|n| data::quote(n)))
    }

    /// Seat `seat`'s plan as its canonical code ("" for a seat without one).
    #[wasm_bindgen(js_name = planCode)]
    pub fn plan_code(&self, seat: u8) -> String {
        self.w.plan_of(seat).map(|p| p.code()).unwrap_or_default()
    }

    /// Watch this game from now on (an AI-only game, claude/PROTOCOL.md's watch mode): no orders taken, every seat's
    /// sight. Not in lockstep.
    pub fn watch(&mut self) {
        if self.lock.is_none() {
            self.watching = true;
        }
    }

    /// Check-ins for planned seat `seat` from now on (claude/PROTOCOL.md): every 2 game-minutes and on key events, a
    /// short digest of what that seat has and has seen (its own sight only). Records the summary too (`recordSummary`).
    /// Read-only on the world: no hash moves. A seat out of range turns them off.
    #[wasm_bindgen(js_name = recordCheckIns)]
    pub fn record_check_ins(&mut self, seat: u8) {
        let seat = self.valid_team(seat);
        self.summary
            .get_or_insert_with(|| summary::Summary::new(&self.w))
            .check_in_for(seat);
    }

    #[wasm_bindgen(js_name = decisionDigest)]
    pub fn decision_digest(&mut self) -> Option<String> {
        self.summary.as_mut()?.decision_digest(&self.w)
    }

    /// The next check-in due, oldest first, as JSON (`{kind: "checkin"|"event", tick, digest}`), or None (null).
    #[wasm_bindgen(js_name = takeCheckIn)]
    pub fn take_check_in(&mut self) -> Option<String> {
        self.summary.as_mut()?.take_check_in()
    }

    /// Record the game summary from now on (`on`; from the game's start when called before its first step), or stop
    /// and drop it. Off by default: only a reader between games needs it. Read-only on the world: no hash moves.
    #[wasm_bindgen(js_name = recordSummary)]
    pub fn record_summary(&mut self, on: bool) {
        match (on, &self.summary) {
            (true, None) => self.summary = Some(summary::Summary::new(&self.w)),
            (false, _) => self.summary = None,
            _ => {}
        }
    }

    /// The game summary so far as compact JSON (src/summary/): each seat's economy, army, production, research, attacks,
    /// losses and what it saw of its foes, the main fights and how the game ended; None (null) unless recorded
    /// (`recordSummary`). Read-only; still readable once the game is over (it stops recording then). Nothing
    /// player-facing reads it.
    #[wasm_bindgen(js_name = summaryJson)]
    pub fn summary_json(&self) -> Option<String> {
        self.summary.as_ref().map(|s| s.json(&self.w, false))
    }

    #[wasm_bindgen(js_name = stateHash)]
    pub fn state_hash(&self) -> u32 {
        self.w.state_hash()
    }

    // ---- orders: unit/building/node ids in, error message out ("" = ok) ----
    #[wasm_bindgen(js_name = moveTo)]
    pub fn move_to(&mut self, unit: u32, x: f64, y: f64) {
        self.order(Command::Move { unit, x, y });
    }
    #[wasm_bindgen(js_name = attackMove)]
    pub fn attack_move(&mut self, unit: u32, x: f64, y: f64) {
        self.order(Command::AttackMove { unit, x, y });
    }
    #[wasm_bindgen(js_name = attackEnt)]
    pub fn attack_ent(&mut self, unit: u32, target: u32) {
        self.order(Command::Attack { unit, target });
    }
    #[wasm_bindgen(js_name = stopUnit)]
    pub fn stop_unit(&mut self, unit: u32) {
        self.order(Command::Stop { unit });
    }
    #[wasm_bindgen(js_name = holdUnit)]
    pub fn hold_unit(&mut self, unit: u32) {
        self.order(Command::Hold { unit });
    }
    #[wasm_bindgen(js_name = startGather)]
    pub fn start_gather(&mut self, unit: u32, node: u32) {
        self.order(Command::Gather { unit, node });
    }
    #[wasm_bindgen(js_name = startBuild)]
    pub fn start_build(&mut self, unit: u32, bldg: u32) {
        self.order(Command::Build { unit, bldg });
    }
    #[wasm_bindgen(js_name = canRepair)]
    pub fn can_repair(&self, unit: u32, target: u32) -> bool {
        self.w.unit(unit).is_some_and(|u| u.team == self.me) && self.w.can_repair(unit, target)
    }

    /// Repair an owned building or a nearby allied machine. Both use the existing wire target slot.
    pub fn repair(&mut self, unit: u32, bldg: u32) {
        self.order(Command::Repair { unit, bldg });
    }
    /// `builder` 0 = none.
    #[wasm_bindgen(js_name = placeBuilding)]
    pub fn place_building(
        &mut self,
        team: u8,
        kind: &str,
        tx: i32,
        ty: i32,
        builder: u32,
    ) -> String {
        let (Some(kind), Some(_)) = (
            BldgKind::parse(kind),
            self.valid_team(team).filter(|&t| t == self.me),
        ) else {
            return "Unknown building or team".into();
        };
        let builder = (builder != 0).then_some(builder);
        res(self.apply(&Command::Place {
            kind,
            tx,
            ty,
            builder,
        }))
    }
    #[wasm_bindgen(js_name = queueUnit)]
    pub fn queue_unit(&mut self, bldg: u32, kind: &str) -> String {
        let Some(kind) = UnitKind::parse(kind) else {
            return "Unknown unit".into();
        };
        res(self.apply(&Command::Queue { bldg, kind }))
    }
    #[wasm_bindgen(js_name = cancelQueue)]
    pub fn cancel_queue(&mut self, bldg: u32, i: u32) {
        self.order(Command::CancelQueue {
            bldg,
            index: i as usize,
        });
    }
    /// Research the next level of an upgrade key ("weapons", "armor", "shields") at one of our research buildings ("" = started).
    pub fn research(&mut self, bldg: u32, upgrade: &str) -> String {
        let Some(up) = data::Upgrade::parse(upgrade) else {
            return "Unknown upgrade".into();
        };
        res(self.apply(&Command::Research { bldg, up }))
    }
    /// Stop the research at one of our buildings (full refund).
    #[wasm_bindgen(js_name = cancelResearch)]
    pub fn cancel_research(&mut self, bldg: u32) {
        self.order(Command::CancelResearch { bldg });
    }

    /// Cancel one of our unfinished buildings (75% refund).
    #[wasm_bindgen(js_name = cancelConstruction)]
    pub fn cancel_construction(&mut self, bldg: u32) {
        self.order(Command::CancelConstruction { bldg });
    }
    /// `node` 0 = none.
    #[wasm_bindgen(js_name = setRally)]
    pub fn set_rally(&mut self, bldg: u32, x: f64, y: f64, node: u32) {
        self.order(Command::Rally {
            bldg,
            x,
            y,
            node: (node != 0).then_some(node),
        });
    }
    /// This seat gives up: it is out (with two seats, the game ends and the other wins).
    pub fn concede(&mut self) {
        self.order(Command::Concede);
    }
    /// Whether this seat's idle walkers leave ground the flood will cover when it is announced (the tide; on by
    /// default).
    #[wasm_bindgen(js_name = setRetreat)]
    pub fn set_retreat(&mut self, on: bool) {
        self.order(Command::SetRetreat { on });
    }
    /// Attack-move for a selection: together, at the pace of its slowest unit.
    #[wasm_bindgen(js_name = attackMoveGroup)]
    pub fn attack_move_group(&mut self, units: &[u32], x: f64, y: f64) {
        self.order(Command::GroupAttackMove {
            units: units.to_vec(),
            x,
            y,
        });
    }
    pub fn formation(&mut self, units: &[u32], x: f64, y: f64) {
        self.order(Command::Formation {
            units: units.to_vec(),
            x,
            y,
        });
    }
    /// Every unit of `units` that has the ability (by key) and can use it now does; "" = used, else why not.
    pub fn cast(&mut self, units: &[u32], ability: &str) -> String {
        let Some(ability) = data::AbilityKind::parse(ability) else {
            return "Unknown ability".into();
        };
        let cmd = Command::Cast {
            units: units.to_vec(),
            ability,
        };
        res(self.apply(&cmd))
    }
    /// Log every order given from now on (with its tick), for replays and desync reports.
    pub fn record(&mut self, on: bool) {
        if !self.knob() {
            return; // (a networked game's log is the game)
        }
        self.w.record(on);
    }

    // ---- rule queries ----
    #[wasm_bindgen(js_name = canPlace)]
    pub fn can_place(&self, kind: &str, tx: i32, ty: i32, team: u8) -> bool {
        self.valid_team(team)
            .is_some_and(|t| BldgKind::parse(kind).is_some_and(|k| self.w.can_place(k, tx, ty, t)))
    }
    /// Why `kind` cannot go up at (tx, ty) for `team`, in a few words for the player ("" where it can, or for an
    /// unknown kind or team): the same check as `canPlace` and the order's (`World::place_refusal`).
    #[wasm_bindgen(js_name = placeRefusal)]
    pub fn place_refusal(&self, kind: &str, tx: i32, ty: i32, team: u8) -> String {
        let (Some(k), Some(t)) = (BldgKind::parse(kind), self.valid_team(team)) else {
            return String::new();
        };
        self.w
            .place_refusal(k, tx, ty, t)
            .map_or(String::new(), |r| r.message().into())
    }
    #[wasm_bindgen(js_name = hasReq)]
    pub fn has_req(&self, team: u8, kind: &str) -> bool {
        self.valid_team(team)
            .is_some_and(|t| BldgKind::parse(kind).is_some_and(|k| self.w.has_req(t, k)))
    }
    #[wasm_bindgen(js_name = canAfford)]
    pub fn can_afford(&self, team: u8, gold: i32, other: i32) -> bool {
        self.valid_team(team)
            .is_some_and(|t| self.w.can_afford(t, [gold, other]))
    }

    /// Set an entity's hp, within 1..max (tests and tools only).
    #[wasm_bindgen(js_name = debugSetHp)]
    pub fn debug_set_hp(&mut self, id: u32, hp: f64) {
        if !self.knob() || !hp.is_finite() {
            return;
        }
        if let Some(u) = self.w.units.iter_mut().find(|u| u.id == id) {
            let hp = hp.clamp(1.0, u.maxhp);
            if hp < u.hp {
                u.combat_tick = self.w.tick;
            }
            u.hp = hp;
        } else if let Some(b) = self.w.bldgs.iter_mut().find(|b| b.id == id) {
            b.hp = hp.clamp(1.0, b.maxhp);
        }
    }

    /// Set the gold left in a gold mine, from 0 to what it held (tests and tools only: a scene with an empty mine).
    #[wasm_bindgen(js_name = debugSetGold)]
    pub fn debug_set_gold(&mut self, node: u32, amount: i32) {
        if !self.knob() {
            return;
        }
        if let Some(n) = self.w.map.node_mut(node) {
            n.amount = amount.clamp(0, n.total.max(n.amount).max(0));
        }
    }

    /// Put a unit on the map (tests and tools only). Returns its id, or 0 for an unknown kind or team.
    #[wasm_bindgen(js_name = debugSpawn)]
    pub fn debug_spawn(&mut self, team: u8, kind: &str, x: f64, y: f64) -> u32 {
        if !self.knob() {
            return 0;
        }
        let (Some(k), Some(t)) = (UnitKind::parse(kind), self.valid_team(team)) else {
            return 0;
        };
        let (x, y) = (self.w.map.clamp_x(x), self.w.map.clamp_y(y));
        let id = self.w.make_unit(k, t, x, y);
        self.w.recalc_supply(t);
        id
    }

    /// Give a seat an upgrade's level (tests and tools only; a set-up, not a command). Returns false for an unknown
    /// upgrade or team, or a level it does not have.
    #[wasm_bindgen(js_name = debugResearch)]
    pub fn debug_research(&mut self, team: u8, key: &str, level: u8) -> bool {
        if !self.knob() {
            return false;
        }
        let (Some(up), Some(t)) = (data::Upgrade::parse(key), self.valid_team(team)) else {
            return false;
        };
        if level > up.levels() {
            return false;
        }
        self.w.upgrades[t as usize][up.index()] = level;
        self.w.recalc_supply(t);
        true
    }

    /// Switch the opponent off (tests and tools only).
    #[wasm_bindgen(js_name = disableAi)]
    pub fn disable_ai(&mut self) {
        if !self.knob() {
            return;
        }
        self.w.disable_ai();
    }

    /// The guided first game: hold the opponent's waves back (until 6:00 at most; its army meanwhile no bigger than
    /// half the guide's; small and without towers all game: `World::guided_hold`), or let them come. A setup knob, not a command: a replay of a guided
    /// game does not carry it.
    #[wasm_bindgen(js_name = holdWaves)]
    pub fn hold_waves(&mut self, on: bool) {
        if self.lock.is_some() {
            return;
        }
        self.untracked |= on;
        self.w.guided_hold(on);
    }

    /// Set a team's resources (tests and tools only).
    #[wasm_bindgen(js_name = setResources)]
    pub fn set_resources(&mut self, team: u8, gold: i32, other: i32) {
        if !self.knob() {
            return;
        }
        if let Some(t) = self.valid_team(team) {
            self.w.res[t as usize] = [gold, other];
        }
    }

    /// The world's scalars (fields: snapshot::INFO_FIELDS), then a record per seat (snapshot::SEAT_FIELDS), then
    /// the upgrade levels (snapshot::push_upgrades).
    pub fn info(&self) -> Vec<f64> {
        let n = self.w.seats();
        let mut out = Vec::with_capacity(
            snapshot::INFO_FIELDS.len() + n * (snapshot::SEAT_FIELDS.len() + data::UPGRADES.len()),
        );
        snapshot::push_info(&mut out, &self.w, &self.w);
        for seat in 0..n as u8 {
            snapshot::push_seat(&mut out, &seat, &self.w);
        }
        snapshot::push_upgrades(&mut out, &self.w);
        out
    }

    /// One record per unit (fields: snapshot::UNIT_FIELDS).
    pub fn units(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.w.units.len() * UNIT_STRIDE);
        for u in &self.w.units {
            snapshot::push_unit(&mut out, u, &self.w);
        }
        out
    }

    /// One record per building (fields: snapshot::BLDG_FIELDS).
    pub fn buildings(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.w.bldgs.len() * BLDG_STRIDE);
        for b in &self.w.bldgs {
            snapshot::push_bldg(&mut out, b, &self.w);
        }
        out
    }

    /// One record per projectile (fields: snapshot::PROJ_FIELDS).
    pub fn projectiles(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.w.projs.len() * PROJ_STRIDE);
        for p in &self.w.projs {
            snapshot::push_proj(&mut out, p, &self.w);
        }
        out
    }

    /// One record per resource node (fields: snapshot::NODE_FIELDS).
    pub fn nodes(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.w.map.nodes.len() * NODE_STRIDE);
        for n in &self.w.map.nodes {
            snapshot::push_node(&mut out, n, &self.w);
        }
        out
    }

    /// The map's width in tiles (every per-tile list is `mapW * mapH`, row by row). Fixed for the whole game.
    #[wasm_bindgen(js_name = mapW)]
    pub fn map_w(&self) -> i32 {
        self.w.map.w
    }
    /// The map's height in tiles.
    #[wasm_bindgen(js_name = mapH)]
    pub fn map_h(&self) -> i32 {
        self.w.map.h
    }
    /// Terrain: 1 = rock. Fixed for the whole game.
    pub fn rock(&self) -> Vec<u8> {
        self.w.map.rock.clone()
    }
    /// Noise value per tile, for the renderer. Fixed for the whole game.
    pub fn shade(&self) -> Vec<f32> {
        self.w.map.shade.clone()
    }
    /// Each tile's height (tile units): against `water` it is land, shallows or deep water (`Map::ground`). Fixed for
    /// the whole game.
    pub fn height(&self) -> Vec<i8> {
        self.w.map.height.clone()
    }
    /// The water level (fixed for now).
    pub fn water(&self) -> i8 {
        self.w.water
    }
    /// Occupancy: 0 free, >0 building id, <0 negative node id.
    pub fn occ(&self) -> Vec<i32> {
        self.w.map.occ.clone()
    }
    /// Tiles `team` sees right now, with its allies (they share vision; in a replay: what any seat sees).
    pub fn vis(&self, team: u8) -> Vec<u8> {
        self.sight(&self.w.vis, team)
    }
    /// `team`'s army value every 10 s since the start (the end screen's chart).
    #[wasm_bindgen(js_name = armyLog)]
    pub fn army_log(&self, team: u8) -> Vec<u32> {
        self.valid_team(team)
            .map_or_else(Vec::new, |t| self.w.army_log[t as usize].clone())
    }
    /// `team`'s units lost, by what killed them (unit kinds, then building kinds; empty before any loss).
    #[wasm_bindgen(js_name = lostTo)]
    pub fn lost_to(&self, team: u8) -> Vec<u32> {
        self.valid_team(team)
            .map_or_else(Vec::new, |t| self.w.lost_to[t as usize].clone())
    }
    /// The Data centers' areas `team` has, with its allies': `x, y, reach` (world px) per Data center, where its
    /// buildings go up and, with no Uplink, its machines have the signal (empty for a bad seat).
    #[wasm_bindgen(js_name = radioCircles)]
    pub fn radio_circles(&self, team: u8) -> Vec<f64> {
        self.valid_team(team)
            .map_or_else(Vec::new, |t| self.w.radio_circles(t))
    }
    /// Whether `team`'s machines have the signal across the whole map: a finished Uplink of its own or an ally's
    /// stands (false for a bad seat).
    #[wasm_bindgen(js_name = radioWide)]
    pub fn radio_wide(&self, team: u8) -> bool {
        self.valid_team(team)
            .is_some_and(|t| self.w.signal_everywhere(t))
    }
    /// Bumped whenever the sources change (a Data center or an Uplink finished or fell): the client copies them only
    /// then.
    #[wasm_bindgen(js_name = radioVer)]
    pub fn radio_ver(&self) -> u32 {
        self.w.radio_version()
    }
    /// Tiles `team` or an ally has ever seen (in a replay: any seat).
    pub fn explored(&self, team: u8) -> Vec<u8> {
        self.sight(&self.w.explored, team)
    }

    fn sight(&self, layers: &[Vec<u8>], team: u8) -> Vec<u8> {
        if self.replay.is_some() || self.watching {
            let mut all = layers[0].clone();
            for l in &layers[1..] {
                all.iter_mut().zip(l).for_each(|(a, b)| *a |= b);
            }
            all
        } else {
            self.valid_team(team)
                .map_or_else(|| vec![0; layers[0].len()], |t| layers[t as usize].clone())
        }
    }

    /// Events since the last call, as a JSON array of {t:'sfx'|'toast'|'burst'|'hit', ...}.
    #[wasm_bindgen(js_name = drainEvents)]
    pub fn drain_events(&mut self) -> String {
        let me = self.me;
        let parts: Vec<String> = self
            .w
            .events
            .drain(..)
            .filter_map(|e| match e {
                Event::Sfx { team, .. }
                | Event::Placement { team, .. }
                | Event::Toast { team, .. }
                | Event::Ping { team, .. }
                | Event::Attacked { team, .. }
                | Event::CommanderAction { team, .. }
                    if team != me =>
                {
                    None
                }
                Event::Fire { seen, .. } | Event::Cast { seen, .. } | Event::Heal { seen, .. }
                    if (seen >> me) & 1 == 0 && self.replay.is_none() && !self.watching =>
                {
                    None
                }
                e => Some(e),
            })
            .map(|e| event_json(&e))
            .collect();
        format!("[{}]", parts.join(","))
    }
}

/// One event as the JSON object the client reads (`t`: its type; see src/main.js).
fn event_json(e: &Event) -> String {
    use data::Obj;
    let o = |t: &str| Obj::new().str("t", t);
    match e {
        Event::Sfx { name, .. } => o("sfx").str("name", name),
        Event::CommanderAction {
            item,
            kind,
            key,
            units,
            x,
            y,
            tile,
            at,
            ..
        } => o("commander")
            .num("item", item)
            .str("kind", kind)
            .str("key", key)
            .raw("units", data::array(units.iter()))
            .num("x", x)
            .num("y", y)
            .raw(
                "tile",
                tile.map_or("null".into(), |(tx, ty)| format!("[{tx},{ty}]")),
            )
            .num("at", at),
        Event::Toast { msg, bad, .. } => o("toast").str("msg", msg).num("bad", bad),
        Event::Placement {
            tx, ty, accepted, ..
        } => o("placement")
            .num("tx", tx)
            .num("ty", ty)
            .num("accepted", accepted),
        Event::Ping { x, y, .. } => o("ping").num("x", x).num("y", y),
        Event::Burst {
            x,
            y,
            r,
            team,
            n,
            unit,
        } => o("burst")
            .num("x", x)
            .num("y", y)
            .num("r", r)
            .num("team", team)
            .num("n", n)
            .num("unit", unit.map_or(-1.0, |k| k.index() as f64)), // (its index in `unitKinds`, -1 for a building)
        Event::Attacked { x, y, building, .. } => o("attacked")
            .num("x", x)
            .num("y", y)
            .num("building", building),
        Event::Heal {
            x, y, tx, ty, mend, ..
        } => o("heal")
            .num("x", x)
            .num("y", y)
            .num("tx", tx)
            .num("ty", ty)
            .num("mend", mend),
        Event::Hit {
            x,
            y,
            big,
            shot,
            air,
        } => {
            // (the shot: its kind 0 bolt, 1 shell, 2 missile, -1 none; `by` the shooter's unit kind, its index in
            // `unitKinds`, -1 for a building's or none; `team` its seat, -1 for none; `air` the struck flyer's kind,
            // its index in `unitKinds`, -1 when what was struck is on the ground)
            let (kind, by, team) = match shot {
                Some((k, slot, t)) => (
                    match k {
                        ProjKind::Bolt => 0.0,
                        ProjKind::Shell => 1.0,
                        ProjKind::Missile => 2.0,
                    },
                    if *slot < UNIT_KINDS.len() {
                        *slot as f64
                    } else {
                        -1.0
                    },
                    *t as f64,
                ),
                None => (-1.0, -1.0, -1.0),
            };
            o("hit")
                .num("x", x)
                .num("y", y)
                .num("big", big)
                .num("kind", kind)
                .num("by", by)
                .num("team", team)
                .num("air", air.map_or(-1.0, |k| k.index() as f64))
        }
        Event::Fire { x, y, weapon, .. } => o("fire").num("x", x).num("y", y).str("w", weapon),
        Event::Cast { x, y, ability, .. } => {
            o("cast").num("x", x).num("y", y).str("ability", ability)
        }
    }
    .done()
}

impl Game {
    /// The world behind the WASM surface, for Rust-side tests and tools.
    pub fn world(&self) -> &World {
        &self.w
    }
    /// The game summary behind `summaryJson` (Rust-side tests and tools).
    pub fn summary(&self) -> Option<&summary::Summary> {
        self.summary.as_ref()
    }
    /// Turn the tide on or off and start the game again with it (Rust-side tests and the balance lab; the menus play
    /// on dry terrain).
    pub fn set_tide(&mut self, on: bool) {
        self.w.set_tide(on);
    }
}

/// Crate version, so the client can log which sim build it loaded.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// The first `n` raw outputs of the seeded RNG (the client's `mulberry` in util.js produces the same stream).
#[wasm_bindgen(js_name = rngSequence)]
pub fn rng_sequence(seed: u32, n: u32) -> Vec<u32> {
    let mut r = Mulberry32::new(seed);
    (0..n).map(|_| r.next_u32()).collect()
}

/// The snapshot record layouts and code names as JSON (build:wasm puts them in src/engine/pkg/data.js).
#[wasm_bindgen(js_name = schemaJson)]
pub fn schema_json() -> String {
    snapshot::schema_json()
}

/// The game's data tables as JSON (written to src/engine/pkg/data.js by build:wasm: the client's only source of them).
#[wasm_bindgen(js_name = dataJson)]
pub fn data_json() -> String {
    data::data_json()
}

/// Whether a single-player setup from a link (a challenge) is one the menu could have made: "" if so, else why not
/// (linked.rs). Each seat's people (index into FACTIONS), team (empty: each its own), whether the computer plays it,
/// the game's level and each seat's (empty: all at `diff`). The client asks before it plays a challenge.
#[wasm_bindgen(js_name = checkLinkedSetup)]
pub fn check_linked_setup(
    kind: u32,
    size: u32,
    factions: &[u32],
    teams: &[u8],
    ai: &[u8],
    diff: u32,
    diffs: &[u8],
) -> String {
    res(linked::check_linked_setup(
        kind, size, factions, teams, ai, diff, diffs,
    ))
}

/// A map's layout for the menu's thumbnail, generated alone (no game): one byte per tile, row by row, on a map of
/// `size` x `size` tiles (96: four starts; 128: eight;
/// default: 96) with every start the size has: 0 open ground, 1 rock, 2 a gold mine, 4 a starting base (3, a
/// mine shaft once, unused; all starts alike: which is whose is drawn each game).
#[wasm_bindgen(js_name = mapPreview)]
pub fn map_preview(seed: u32, kind: u32, size: Option<u32>) -> Vec<u8> {
    let mut next_id = 1;
    let size = match size {
        Some(n @ (96 | 128)) => map::MapSize::square(n as i32),
        _ => map::MapSize::DEFAULT,
    };
    let starts = map::max_starts(size);
    let m = map::Map::generate(
        seed,
        map::MapKind::from_index(kind),
        size,
        starts,
        &mut next_id,
    );
    // (0 ground, 1 rock, 5 shallows, 6 deep water; then 2 mines, 4 the starts)
    let mut g: Vec<u8> = (0..m.rock.len())
        .map(|i| {
            let (x, y) = (i as i32 % m.w, i as i32 / m.w);
            match (m.rock[i], m.ground(x, y, 0)) {
                (0, map::Ground::Shallow) => 5,
                (0, map::Ground::Deep) => 6,
                (r, _) => r,
            }
        })
        .collect();
    let mut mark = |x: i32, y: i32, v: u8| {
        if m.in_map(x, y) {
            g[m.idx(x, y)] = v;
        }
    };
    for n in &m.nodes {
        let (size, v) = (n.s, 2);
        for dy in 0..size {
            for dx in 0..size {
                mark(n.tx + dx, n.ty + dy, v);
            }
        }
    }
    for &(bx, by) in &m.bases {
        for dy in 0..4 {
            for dx in 0..4 {
                mark(bx + dx, by + dy, 4);
            }
        }
    }
    debug_assert_eq!(g.len(), (size.w * size.h) as usize);
    g
}

/// `Math.hypot` as the sim computes it; exposed so the tests can compare it with V8's.
#[wasm_bindgen(js_name = jsHypot)]
pub fn js_hypot(a: f64, b: f64) -> f64 {
    jsmath::hypot(a, b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use data::{ENEMY, PLAYER};

    fn run(seed: u32, diff: u32, ticks: u32) -> Game {
        let mut g = Game::new(seed, diff);
        for _ in 0..ticks {
            g.step();
        }
        g
    }

    #[test]
    fn a_game_passes_on_only_its_own_seats_news() {
        let mut g = Game::new(1, 0);
        g.w.events.clear();
        g.w.toast(ENEMY, "theirs", false);
        g.w.toast(PLAYER, "mine", false);
        g.w.sfx(ENEMY, "coin");
        g.w.emit(Event::Fire {
            x: 1.0,
            y: 2.0,
            weapon: "bolt",
            seen: 0b10,
        });
        g.w.emit(Event::Fire {
            x: 3.0,
            y: 4.0,
            weapon: "shell",
            seen: 0b11,
        });
        g.w.emit(Event::Heal {
            x: 5.0,
            y: 6.0,
            tx: 7.0,
            ty: 8.0,
            mend: true,
            seen: 0b10,
        });
        let out = g.drain_events();
        assert!(!out.contains("heal"), "only mends this seat sees: {out}");
        assert!(
            out.contains("mine") && !out.contains("theirs") && !out.contains("coin"),
            "{out}"
        );
        assert!(
            out.contains("shell") && !out.contains("bolt"),
            "only shots this seat sees: {out}"
        );
    }

    #[test]
    fn fresh_game_has_two_cores_and_eight_harvesters() {
        let g = Game::new(12345, 1);
        assert_eq!(g.w.bldgs.len(), 2);
        assert_eq!(g.w.units.len(), 8);
        assert!(g.w.map.nodes.len() >= 6); // (a mine per field: each start's home and expansions)
        assert_eq!(g.w.sup(PLAYER), [4, 12]);
    }

    #[test]
    fn harvesters_bring_gold_home() {
        let g = run(777, 1, 60 * TICK_RATE);
        assert!(
            g.w.res[PLAYER as usize][0] > 50,
            "income: {}",
            g.w.res[PLAYER as usize][0]
        );
    }

    #[test]
    fn same_seed_same_hash() {
        assert_eq!(
            run(4242, 2, 2700).state_hash(),
            run(4242, 2, 2700).state_hash()
        );
        assert_ne!(run(1, 1, 300).state_hash(), run(2, 1, 300).state_hash());
    }

    #[test]
    fn placing_a_depot_costs_100_and_gets_built() {
        let mut g = Game::new(99, 0);
        g.set_resources(PLAYER, 500, 0);
        let core = g.w.bldgs.iter().find(|b| b.team == PLAYER).unwrap().clone();
        let h = g.w.units.iter().find(|u| u.team == PLAYER).unwrap().id;
        let mut placed = false;
        'search: for r in 3..9 {
            for a in 0..12 {
                #[allow(clippy::approx_constant)] // the JS test uses 6.28, not 2π
                let ang = a as f64 / 12.0 * 6.28;
                let tx =
                    jsmath::round(core.tx as f64 + 2.0 + jsmath::cos(ang) * r as f64 - 1.0) as i32;
                let ty =
                    jsmath::round(core.ty as f64 + 2.0 + jsmath::sin(ang) * r as f64 - 1.0) as i32;
                if g.can_place("depot", tx, ty, PLAYER) {
                    assert_eq!(g.place_building(PLAYER, "depot", tx, ty, h), "");
                    placed = true;
                    break 'search;
                }
            }
        }
        assert!(placed);
        assert_eq!(g.w.res[PLAYER as usize][0], 400);
        for _ in 0..45 * TICK_RATE {
            g.step();
        }
        assert!(
            g.w.bldgs
                .iter()
                .any(|b| b.team == PLAYER && b.kind == BldgKind::Depot && b.done)
        );
        assert_eq!(g.w.sup(PLAYER)[1], 24);
    }

    #[test]
    fn the_ai_ends_the_game_against_an_idle_player() {
        let mut g = Game::new(31337, 2);
        for _ in 0..900 * TICK_RATE {
            if g.w.over {
                break;
            }
            g.step();
        }
        assert!(g.w.bldgs.iter().filter(|b| b.team == ENEMY).count() > 3);
        assert!(g.w.over);
        assert_eq!(g.w.winner, ENEMY as i32);
    }

    #[test]
    fn snapshot_strides() {
        let g = run(5, 1, 30);
        assert_eq!(g.units().len(), g.w.units.len() * UNIT_STRIDE);
        assert_eq!(g.buildings().len(), g.w.bldgs.len() * BLDG_STRIDE);
        assert_eq!(g.nodes().len(), g.w.map.nodes.len() * NODE_STRIDE);
    }
}
