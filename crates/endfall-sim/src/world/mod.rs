//! The world and the rules that change it: entities, placement, economy, supply, production, fog of war,
//! combat, orders and the per-tick update. A port of src/sim/{state,commands,update}.js that keeps the JS
//! evaluation order (including the order of RNG draws and stable sorts) so per-tick state hashes match.
//!
//! Entities refer to each other by id. Units, buildings and nodes are each kept sorted by id (ids only grow
//! and removal preserves order), so lookups are binary searches and "not found" means "dead".

mod abilities;
pub mod bot;
mod combat;
mod command;
pub mod commander;
mod construction;
mod duties;
mod duty_economy;
mod duty_orders;
mod duty_production;
mod economy;
mod flee;
mod fog;
mod movement;
mod orders;
mod paths;
pub mod radio;
mod repair;
mod seats;
mod spawn;
mod tide;
mod types;
mod wire;

use crate::ai::Ai;
use crate::data::*;
use crate::jsmath::{self, PI, clamp, dist};
use crate::map::{Foot, Ground, Id, Map, MapKind, MapSize, Node};
use crate::path::{PathScratch, Pt, astar};
use crate::rng::Mulberry32;
pub(crate) use combat::settled_armor;
pub use combat::{absorb, hull_loss};
pub use command::{Command, Logged};
pub use commander::{Commander, PlanEdit};
pub use economy::MINE_LOW;
pub use paths::{LONG_SEARCH, LONG_SEARCHES, PathWork};
pub use radio::RadioSrc;
pub use types::*;

/// The spatial hash's cells, in world pixels (two tiles).
const CELL: f64 = 64.0;

pub struct World {
    pub seed: u32,
    /// The map's character (kept for resets).
    pub map_kind: MapKind,
    /// The map's size in tiles (kept for resets).
    pub map_size: MapSize,
    /// Turns the seats round the map's starts (`map::seat_starts`; two seats: 1 trades their places). Drawn by the
    /// client for each game; every start of a generated map gets the same ground, so any is fair.
    pub side: u32,
    /// Each seat's race (headquarters, worker, Build list). Its length is the number of seats (`seats()`); every
    /// per-seat list below has one entry per seat, indexed by seat.
    pub factions: Vec<&'static Faction>,
    /// Each seat's team (alliance): seats of one team never fight each other and win together (`enemies`). Each seat
    /// its own by default. Fixed for the game (`set_teams`, at setup).
    pub teams: Vec<u8>,
    /// The seats that are out (beaten or conceded): the game is over when the seats still in are all one team.
    pub out: Vec<bool>,
    /// Why each seat that is out went out (`OutWhy::In` while it is in): the end screen's words.
    pub out_why: Vec<OutWhy>,
    /// Applied commands with their tick and seat, while recording (see `record`).
    pub log: Option<Vec<Logged>>,
    pub duties: Vec<[Option<Duty>; 2]>,
    /// Each seat's commander (commander/: a plan a model writes, carried out as ordinary orders), None while off (the
    /// default). Single player only; hashed only for a seat with it on.
    pub commander: Vec<Option<Commander>>,
    pub diff: usize,
    /// Each AI seat's difficulty, when they differ (`set_diffs`; empty: every AI plays `diff`). Read through `diff_of`.
    pub diffs: Vec<usize>,
    /// A seat's AI tuning in place of its level's (`set_ai_plans`): the balance lab's random plans, set only from
    /// Rust, never by the menus, JS or the network, so not hashed. Empty (always, outside the lab): every AI plays its
    /// level. Read through `tuning`.
    pub ai_plans: Vec<Option<Diff>>,
    /// A seat's AI style in place of the one it draws (`set_ai_styles`): the balance lab's per-style rows, set only from
    /// Rust, never by the menus, JS or the network, so not hashed. Empty outside the lab: every AI draws its own.
    pub ai_styles: Vec<Option<Style>>,
    /// A seat's AI opening in place of the one it draws (`set_ai_openings`, an index into `OPENINGS`): the lab's and the
    /// tests' per-opening games, as `ai_styles`. Empty outside them: every AI draws its own.
    pub ai_openings: Vec<Option<usize>>,
    /// Each seat's plan (play against Claude; `set_plan`, `plan_delta`, data/plan.rs): Hard's AI with the fields a writer
    /// set. Single player only (the `Game` refuses it in lockstep); recorded with the game and hashed once any is set.
    /// Empty: no seat has one.
    pub seat_plans: Vec<Option<crate::data::Plan>>,
    /// The game's draw seed (`set_game_seed`, a planned or watched single-player game's): the world's RNG drawn from it
    /// as well as the map's seed, so one map plays fresh games (the AI's style draws among them). None: the map's seed
    /// alone, as every other game. Its effect is in the hash (the RNG's state).
    pub game_seed: Option<u32>,
    /// The RNG as it stood before a game seed replaced it (`clear_game_seed` puts it back: an online game has none).
    rng_unseeded: Option<Mulberry32>,
    pub time: f64,
    pub tick: u32,
    pub units: Vec<Unit>,
    pub bldgs: Vec<Bldg>,
    pub projs: Vec<Proj>,
    pub res: Vec<[i32; 2]>,
    /// Each seat's places, `[used, cap]`: the Kingdom's population, the Expedition's grid (`recalc_supply`).
    pub supply: Vec<[i32; 2]>,
    /// Tiles each seat has ever seen, and sees now (from `update_fog`: its own sight and its allies'). Not hashed: a
    /// difference shows in what the AI does, which is.
    pub explored: Vec<Vec<u8>>,
    pub vis: Vec<Vec<u8>>,
    pub over: bool,
    /// The team that won (-1: none yet). With every seat its own team, the winning seat.
    pub winner: i32,
    /// The seat that conceded (-1: nobody), for the end screen's words.
    pub conceded: i32,
    /// The guided first game: the scripted opponent sends no wave while this is set (at most `HOLD_WAVES_MAX` s).
    pub hold_waves: bool,
    /// The guided first game (`guided_hold`): the opponent's army stops growing at `GUIDED_ARMY` units while its waves
    /// are held (its first wave about half the army the guide asks for), at `GUIDED_ARMY_AFTER` once released, and it
    /// raises no towers. Not hashed (a knob outside the log, like `hold_waves`).
    pub guided: bool,
    /// The water level, in tile units: against each tile's height (`Map::height`) it makes land, shallows and deep
    /// water (`Map::ground`). 0 without the tide (the map and the constant decide it, so not hashed); with it, the
    /// tide's (`tide`), hashed.
    pub water: i8,
    /// The tide (`set_tide`; None: off, the water level stays 0): the level's cycle, low to high and back.
    pub tide: Option<Tide>,
    /// Seats whose walkers do not leave ground the flood will cover when it is announced (a bit per seat; `SetRetreat`;
    /// none by default).
    pub no_retreat: u8,
    /// The flood destroys the walkers it catches instead of sweeping them ashore (`set_flood_kills`: the balance lab's
    /// comparison; off by default).
    pub flood_kills: bool,
    /// Each seat's game summary (units trained and lost, enemy units killed and buildings razed).
    pub stats: Vec<Stats>,
    /// Each seat's army value (the gold its fighting units cost), sampled every `ARMY_LOG_EVERY` ticks: the end
    /// screen's chart. Not world state (derived, not hashed).
    pub army_log: Vec<Vec<u32>>,
    /// Each seat's units lost, counted by what killed them: a unit kind's index, or `UNIT_KINDS.len()` plus a
    /// building kind's (a turret). The end screen's "what beat you". Not hashed, like `army_log`.
    pub lost_to: Vec<Vec<u32>>,
    /// Each seat's resources mined and spent so far (`Ledger`). Not hashed, like `army_log`.
    pub ledger: Vec<Ledger>,
    /// Each seat's part of a gold its income multiplier earned on the loads it brought home, not yet banked
    /// (`World::bonus_load`: at most half a gold either way). Always 0 for a seat at income 1.0 (a person, Easy,
    /// Medium); hashed once any seat's is not 0, so a game without a bonus hashes as before.
    pub income_frac: Vec<f64>,
    /// While a projectile lands: its shooter's `lost_to` slot and seat (the shooter may be gone by then).
    hit_by: Option<(usize, u8)>,
    /// Upgrade levels per seat, in `UPGRADES` order.
    pub upgrades: Vec<[u8; UPGRADES.len()]>,
    /// Recent "under attack" alerts (team, time, x, y, was a building), for throttling.
    alerts: Vec<(u8, f64, f64, f64, bool)>,
    pub events: Vec<Event>,
    pub map: Map,
    /// Each seat's scripted opponent, if it has one (indexed by team).
    pub(crate) ai: Vec<Option<Ai>>,
    /// The seat whose AI is taking its turn (see `World::seat`).
    pub(crate) ai_turn: u8,
    /// Which seats the scripted opponent plays (they get the difficulty's income and may build in unexplored
    /// ground; the others are people). Fixed for the game, even when the AI is switched off.
    pub ai_seats: Vec<bool>,
    /// The AI's orders carried out at once, without its hands (`set_ai_instant`: tests and the lab only). Not hashed.
    pub(crate) ai_instant: bool,
    pub(crate) rng: Mulberry32,
    next_id: Id,
    scratch: PathScratch,
    /// Routes planned this tick for groups to share, and each seat's long searches (paths.rs). Derived: not hashed,
    /// emptied after every step.
    plans: paths::Plans,
    /// The spatial hash: units by `CELL` square, row by row, `hash_w` cells across (sized to the map).
    hash: Vec<Vec<Id>>,
    hash_w: i32,
    /// Units killed since the spatial hash was built. The JS hash keeps references to them, and separation
    /// still pushes against their last position, so the port keeps them around until the next rebuild.
    graveyard: Vec<Unit>,
    /// The range's sources (radio.rs: finished, in id order) and a count of the times they were listed again.
    /// Derived from the buildings: not hashed.
    radio_src: Vec<RadioSrc>,
    radio_ver: u32,
}

/// How urgent a unit is as a target: 0 a fighting unit that can hit the shooter's layer (Harvesters only scratch),
/// 1 any other unit.
fn unit_tier(kind: UnitKind, flier: bool) -> u8 {
    if !kind.def().worker && kind.def().damage_vs(flier) > 0.0 {
        0
    } else {
        1
    }
}

impl World {
    pub fn new(seed: u32, diff: usize) -> World {
        World::with_map(seed, diff, MapKind::Standard)
    }

    /// A new game on a map of the given character (World::new is the standard map).
    pub fn with_map(seed: u32, diff: usize, map_kind: MapKind) -> World {
        World::with_map_side(seed, diff, map_kind, false)
    }

    /// A new game where the two sides may trade starting places (`swap`): same map, the other corner.
    pub fn with_map_side(seed: u32, diff: usize, map_kind: MapKind, swap: bool) -> World {
        World::with_setup(seed, diff, map_kind, swap, [&HUMANS, &HUMANS])
    }

    /// A new two-seat game with each seat's race (faction) chosen: index = seat.
    pub fn with_setup(
        seed: u32,
        diff: usize,
        map_kind: MapKind,
        swap: bool,
        factions: [&'static Faction; 2],
    ) -> World {
        World::with_seats(seed, diff, map_kind, if swap { 2 } else { 0 }, &factions)
    }

    /// A new game for `factions.len()` seats (each seat's race; at least 2, at most `MAX_SEATS` and the map's starts:
    /// panics otherwise, so check what comes from outside first) on the default 96x96 map. Each seat its own team;
    /// seat 0 a person, the rest the scripted opponent (`set_teams`, `set_ai_seats` change that before play); `side`
    /// turns the seats round the starts.
    pub fn with_seats(
        seed: u32,
        diff: usize,
        map_kind: MapKind,
        side: u32,
        factions: &[&'static Faction],
    ) -> World {
        World::with_size(seed, diff, map_kind, MapSize::DEFAULT, side, factions)
    }

    /// `with_seats` on a map of `size` tiles, generated with every start its size has (`map::max_starts`: 4
    /// on 96x96, 8 on 128x128), whatever the seats: the map the menus showed, its free starts free ground.
    pub fn with_size(
        seed: u32,
        diff: usize,
        map_kind: MapKind,
        map_size: MapSize,
        side: u32,
        factions: &[&'static Faction],
    ) -> World {
        let n = factions.len();
        assert!((2..=MAX_SEATS).contains(&n), "{n} seats");
        let mut w = World {
            seed,
            diff,
            diffs: Vec::new(),
            ai_plans: Vec::new(),
            ai_styles: Vec::new(),
            ai_openings: Vec::new(),
            seat_plans: Vec::new(),
            game_seed: None,
            rng_unseeded: None,
            map_kind,
            map_size,
            side,
            factions: factions.to_vec(),
            teams: (0..n as u8).collect(),
            out: Vec::new(),
            out_why: Vec::new(),
            log: None,
            duties: Vec::new(),
            commander: Vec::new(),
            time: 0.0,
            tick: 0,
            units: Vec::new(),
            bldgs: Vec::new(),
            projs: Vec::new(),
            res: Vec::new(),
            supply: Vec::new(),
            explored: Vec::new(),
            vis: Vec::new(),
            over: false,
            winner: -1,
            conceded: -1,
            hold_waves: false,
            guided: false,
            water: 0,
            tide: None,
            no_retreat: 0,
            flood_kills: false,
            stats: Vec::new(),
            army_log: Vec::new(),
            lost_to: Vec::new(),
            ledger: Vec::new(),
            income_frac: Vec::new(),
            hit_by: None,
            upgrades: Vec::new(),
            alerts: Vec::new(),
            events: Vec::new(),
            map: Map::empty(map_size),
            ai: Vec::new(),
            ai_turn: ENEMY,
            ai_seats: (0..n).map(|s| s != PLAYER as usize).collect(),
            ai_instant: false,
            rng: Mulberry32::new(1),
            next_id: 1,
            scratch: PathScratch::new(0),
            plans: paths::Plans::default(),
            hash: Vec::new(),
            hash_w: 0,
            graveyard: Vec::new(),
            radio_src: Vec::new(),
            radio_ver: 0,
        };
        w.reset(seed, diff);
        w
    }

    /// Reset the world for a new game (resetGame).
    pub fn reset(&mut self, seed: u32, diff: usize) {
        self.seed = seed;
        self.diff = diff.min(DIFF.len() - 1);
        if self.log.is_some() {
            self.log = Some(Vec::new()); // a new game, a new log
        }
        self.rng = Mulberry32::new(seed ^ 0x9e37_79b9);
        self.next_id = 1;
        self.time = 0.0;
        self.tick = 0;
        self.units.clear();
        self.bldgs.clear();
        self.projs.clear();
        self.graveyard.clear();
        self.plans = paths::Plans::default();
        self.clear_seats();
        self.over = false;
        self.winner = -1;
        self.conceded = -1;
        self.hold_waves = false;
        self.guided = false;
        self.alerts.clear();
        self.events.clear();
        let starts = crate::map::max_starts(self.map_size);
        self.map = Map::generate(
            seed,
            self.map_kind,
            self.map_size,
            starts,
            &mut self.next_id,
        );
        self.size_grids();
        assert!(
            self.seats() <= starts,
            "{} seats on a map with {} starts",
            self.seats(),
            starts
        );
        // The seats onto the starts, then the starts nobody took.
        let ring = std::mem::take(&mut self.map.bases);
        let order = crate::map::team_starts(starts, &self.teams, self.side);
        self.map.bases = order.iter().map(|&i| ring[i]).collect();
        // (the tide's first cycle before the starts are dealt: they are placed at its high water; each seat retreats)
        self.water = 0;
        self.no_retreat = 0;
        if self.tide.is_some() {
            self.start_tide();
        }
        for team in 0..self.seats() as u8 {
            self.deal_start(team);
        }
        self.refresh_radio(true);
        self.init_ai();
        self.update_fog();
    }

    /// The path search's scratch and the spatial hash, sized to the map (once per game, never per tick).
    fn size_grids(&mut self) {
        let tiles = self.map.rock.len();
        if self.scratch.len() != tiles {
            self.scratch = PathScratch::new(tiles);
        }
        let cells = |px: f64| jsmath::to_i32((px / CELL).ceil());
        self.hash_w = cells(self.map.ww());
        self.hash
            .resize((self.hash_w * cells(self.map.wh())) as usize, Vec::new());
    }

    pub(crate) fn emit(&mut self, e: Event) {
        self.events.push(e);
    }
    /// A message for one seat's player.
    pub(crate) fn toast(&mut self, team: u8, msg: impl Into<String>, bad: bool) {
        self.emit(Event::Toast {
            team,
            msg: msg.into(),
            bad,
        });
    }
    /// A mark on one seat's minimap.
    pub(crate) fn ping(&mut self, team: u8, x: f64, y: f64) {
        self.emit(Event::Ping { team, x, y });
    }
    /// A sound for one seat's player.
    pub(crate) fn sfx(&mut self, team: u8, name: &'static str) {
        self.emit(Event::Sfx { team, name });
    }
    /// Whether the scripted opponent plays this seat.
    pub fn is_ai(&self, team: u8) -> bool {
        self.ai_seats[team as usize]
    }
    /// The difficulty an AI seat plays at (its own, else the game's).
    pub fn diff_of(&self, team: u8) -> usize {
        self.diffs.get(team as usize).copied().unwrap_or(self.diff)
    }
    /// The tuning a seat's AI plays by: the plan set for it (`set_ai_plans`), else its level's (`diff_of`) as its style
    /// plays it (`data::style`, drawn at its first turn; before that, its level's own), as its people plays that level
    /// (`Diff::people`). Every AI decision reads its numbers here.
    pub fn tuning(&self, team: u8) -> Diff {
        self.ai_plans
            .get(team as usize)
            .copied()
            .flatten()
            .or_else(|| self.ai.get(team as usize)?.as_ref()?.tuned)
            .unwrap_or_else(|| self.level_of_people(team))
    }
    /// Seat `team`'s level as its people plays it (`Diff::people`); in the guided first game its level's own (its
    /// opponent's opening stays as the guide was tuned with).
    pub(crate) fn level_of_people(&self, team: u8) -> Diff {
        let level = DIFF[self.diff_of(team)];
        if self.guided {
            level
        } else {
            level.for_people(self.factions[team as usize].hq)
        }
    }
    /// The style seat `team`'s AI drew (None: not an AI seat, or before its first turn). The balance lab's and the
    /// tests'; never shown to the player.
    pub fn ai_style(&self, team: u8) -> Option<Style> {
        self.ai.get(team as usize)?.as_ref()?.style
    }
    /// Force each seat's AI style (None: its own draw; empty: none forced) before play: the balance lab's per-style
    /// rows. Never from the menus, JS or the network. False (nothing changes) for a list of another length.
    pub fn set_ai_styles(&mut self, styles: &[Option<Style>]) -> bool {
        if !styles.is_empty() && styles.len() != self.seats() {
            return false;
        }
        self.ai_styles = styles.to_vec();
        true
    }
    /// Force each seat's AI opening by its name (`OPENINGS`; None: its own draw; empty: none forced) before play: the
    /// lab's and the tests' per-opening games, and a sparring trace replayed as recorded (`Game::setAiOpening`, single
    /// player). Never from the menus or the network. False (nothing changes) for a list
    /// of another length or a name that is no opening of that seat's people; a level without openings ignores it.
    pub fn set_ai_openings(&mut self, names: &[Option<&str>]) -> bool {
        if !names.is_empty() && names.len() != self.seats() {
            return false;
        }
        let mut out = Vec::new();
        for (s, n) in names.iter().enumerate() {
            let hq = self.factions[s].hq;
            match n {
                None => out.push(None),
                Some(n) => match OPENINGS.iter().position(|o| o.name == *n && o.hq == hq) {
                    Some(i) => out.push(Some(i)),
                    None => return false,
                },
            }
        }
        self.ai_openings = out;
        true
    }
    /// The opening seat `team`'s AI drew (its name; None: not an AI seat, before its first turn, or a level without
    /// openings). The lab's and the tests'; never shown to the player.
    pub fn ai_opening(&self, team: u8) -> Option<&'static str> {
        let i = self.ai.get(team as usize)?.as_ref()?.opening?;
        Some(OPENINGS[i].name)
    }
    /// The opening seat `team`'s AI drew at its first turn (its name; None as for `ai_opening`), kept through a switch:
    /// what a replay forces to play the game again (`Game::aiOpenings`). Never shown to the player.
    pub fn ai_drawn_opening(&self, team: u8) -> Option<&'static str> {
        let i = self.ai.get(team as usize)?.as_ref()?.drawn?;
        Some(OPENINGS[i].name)
    }
    /// Give each seat's AI a plan of its own before play, a whole `Diff` in place of its level's (None: its level's;
    /// empty: none), with fresh brains. The balance lab's only: never from the menus, JS or the network. False
    /// (nothing changes) for a list of another length.
    pub fn set_ai_plans(&mut self, plans: &[Option<Diff>]) -> bool {
        if !plans.is_empty() && plans.len() != self.seats() {
            return false;
        }
        self.ai_plans = plans.to_vec();
        self.init_ai();
        true
    }
    /// Give AI seat `seat` a plan before play (`code`, data/plan.rs): it plays Hard, its drawn style, with the plan's
    /// fields over them. Err (nothing changes): no such AI seat, a game already started, or not a plan code. Ok: what
    /// was clamped or dropped.
    pub fn set_plan(&mut self, seat: u8, code: &str) -> Result<Vec<String>, String> {
        let s = seat as usize;
        if s >= self.seats() || !self.is_ai(seat) {
            return Err("A plan is for an AI seat".into());
        }
        if self.tick > 0 {
            return Err("A plan is set before the game starts".into());
        }
        let p = crate::data::Plan::parse(code, self.factions[s], crate::data::PlanAt::Start)?;
        let mut diffs: Vec<u8> = (0..self.seats() as u8)
            .map(|t| self.diff_of(t) as u8)
            .collect();
        diffs[s] = crate::data::PLAN_LEVEL as u8;
        self.seat_plans.resize(self.seats(), None);
        self.seat_plans[s] = Some(p.plan);
        self.set_diffs(&diffs);
        Ok(p.notes)
    }
    /// Draw this game's randomness from `seed` too (the map stays the map seed's): before play only. Err: a game already
    /// started.
    pub fn set_game_seed(&mut self, seed: u32) -> Result<(), String> {
        if self.tick > 0 {
            return Err("A game seed is set before the game starts".into());
        }
        if self.game_seed.is_none() {
            self.rng_unseeded = Some(self.rng.clone());
        }
        self.game_seed = Some(seed);
        // (a mix of both seeds, never the map's alone: `Mulberry32` from the map seed is every other game's)
        let mixed = (self.seed ^ 0x9e37_79b9)
            ^ seed.wrapping_mul(0x85eb_ca6b).rotate_left(13)
            ^ 0xc2b2_ae35;
        self.rng = Mulberry32::new(mixed);
        Ok(())
    }
    /// Drop a game seed set before play: the RNG as the map's seed alone made it (an online game has none).
    pub fn clear_game_seed(&mut self) {
        if let Some(r) = self.rng_unseeded.take() {
            self.rng = r;
        }
        self.game_seed = None;
    }
    /// A delta for planned seat `seat` during play (`code`, data/plan.rs): its fields over the plan from now on, its
    /// intents carried out at the seat's next turn. Err (nothing changes): no plan on that seat, the seat or the game
    /// over, or not a delta code. Ok: what was clamped or dropped.
    pub fn plan_delta(&mut self, seat: u8, code: &str) -> Result<Vec<String>, String> {
        let s = seat as usize;
        let Some(Some(plan)) = self.seat_plans.get(s) else {
            return Err("No plan on that seat".into());
        };
        if self.over || self.out[s] {
            return Err("That seat's game is over".into());
        }
        let p = crate::data::Plan::parse(code, self.factions[s], crate::data::PlanAt::Delta)?;
        let mut plan = plan.clone();
        plan.merge(&p.plan);
        if let Some(a) = self.ai.get_mut(s).and_then(|a| a.as_mut()) {
            if let Some(base) = a.styled {
                a.tuned = Some(plan.apply(base));
            }
            for i in &p.intents {
                a.intend(*i, self.time);
            }
        }
        self.seat_plans[s] = Some(plan);
        Ok(p.notes)
    }
    /// Seat `seat`'s plan, if it has one.
    pub fn plan_of(&self, seat: u8) -> Option<&crate::data::Plan> {
        self.seat_plans.get(seat as usize)?.as_ref()
    }
    /// Whether planned seat `team`'s AI never trains `k` (its plan's `wont_build`; never for a seat without a plan).
    pub fn ai_banned(&self, team: u8, k: crate::data::UnitKind) -> bool {
        self.plan_of(team).is_some_and(|p| p.bans(k))
    }
    /// The times (s) from which seat `e`'s AI wants each of its towers: its plan's when it sets them, else its tuning's.
    pub(crate) fn tower_times(&self, e: u8) -> Vec<f64> {
        match self.plan_of(e).and_then(|p| p.towers.clone()) {
            Some(ts) => ts,
            None => self.tuning(e).towers.to_vec(),
        }
    }
    /// Give each seat's AI a difficulty of its own before play (a person's seat ignores its entry; empty: every AI
    /// plays the game's `diff`), with fresh brains. False (nothing changes) for a list of another length.
    pub fn set_diffs(&mut self, diffs: &[u8]) -> bool {
        if !diffs.is_empty() && diffs.len() != self.seats() {
            return false;
        }
        self.diffs = diffs
            .iter()
            .map(|&d| (d as usize).min(DIFF.len() - 1))
            .collect();
        self.init_ai();
        true
    }
    /// G.rng(): a float in [0, 1).
    pub(crate) fn rnd(&mut self) -> f64 {
        self.rng.next_u32() as f64 / 4_294_967_296.0
    }

    // ---- lookups ----
    pub fn ui(&self, id: Id) -> Option<usize> {
        self.units.binary_search_by_key(&id, |u| u.id).ok()
    }
    pub fn bi(&self, id: Id) -> Option<usize> {
        self.bldgs.binary_search_by_key(&id, |b| b.id).ok()
    }
    pub fn unit(&self, id: Id) -> Option<&Unit> {
        self.ui(id).map(|i| &self.units[i])
    }
    pub(crate) fn u(&self, id: Id) -> &Unit {
        &self.units[self.ui(id).expect("live unit")]
    }
    pub(crate) fn um(&mut self, id: Id) -> &mut Unit {
        let i = self.ui(id).expect("live unit");
        &mut self.units[i]
    }
    pub fn bldg(&self, id: Id) -> Option<&Bldg> {
        self.bi(id).map(|i| &self.bldgs[i])
    }
    pub(crate) fn bm(&mut self, id: Id) -> Option<&mut Bldg> {
        let i = self.bi(id)?;
        Some(&mut self.bldgs[i])
    }
    /// Team of a live unit or building.
    pub fn team_of(&self, id: Id) -> Option<u8> {
        self.unit(id)
            .map(|u| u.team)
            .or_else(|| self.bldg(id).map(|b| b.team))
    }
    /// Geometry of a live unit, building or node; none for a unit inside a mine (nothing can reach it there).
    pub fn geo(&self, id: Id) -> Option<Geo> {
        if let Some(u) = self.unit(id) {
            if u.inside() {
                return None;
            }
            return Some(Geo::Round {
                x: u.x,
                y: u.y,
                r: u.r,
            });
        }
        if let Some(b) = self.bldg(id) {
            return Some(b.geo());
        }
        self.map.node(id).map(|n| n.geo())
    }

    /// A unit's effective stats right now (the one place abilities and modes will change them).
    pub(crate) fn live(&self, uid: Id) -> Live {
        let u = self.u(uid);
        let d = u.kind.def();
        // Settled in: its toggle's extra reach; settling in or packing up: no reach at all (it cannot fire then).
        let range = match self.reach_add(uid) {
            Some(add) => self.active_weapon(uid).map_or(0.0, |w| w.range + add) * TILE,
            None => 0.0,
        };
        let min = d
            .weapon
            .filter(|w| w.min_range > 0.0)
            .map_or(0.0, |w| w.min_range * TILE + u.r);
        let siege = d
            .weapon
            .filter(|_| u.kind.siege())
            .map(|w| w.range * TILE + u.r);
        Live {
            range,
            min,
            siege,
            ring: siege.filter(|_| u.mode.is_some()).map(|_| min),
            combat: d.threat(),
            team: u.team,
            r: u.r,
            sight: d.sight,
            kind: u.kind,
            hits: Self::hits_of(u.kind),
        }
    }
    /// What a unit of `kind` may stand on now: its movement class at the current water level.
    pub fn foot(&self, kind: UnitKind) -> Foot {
        Foot {
            class: kind.def().mv,
            water: self.water,
        }
    }
    /// The ground under (x, y) (world px) at the current water level.
    pub fn ground_at(&self, x: f64, y: f64) -> Ground {
        let (tx, ty) = self.map.tile_of(x, y);
        self.map.ground(tx, ty, self.water)
    }
    /// A unit standing in deep water: it cannot fire from there (it is a road, not a battlefield).
    pub(crate) fn in_deep(&self, uid: Id) -> bool {
        let u = self.u(uid);
        !u.kind.def().air && self.ground_at(u.x, u.y) == Ground::Deep
    }

    /// A unit's walking speed right now (px/s).
    pub(crate) fn live_speed(&self, uid: Id) -> f64 {
        let u = self.u(uid);
        let mut own = self.base_speed(uid) * self.speed_mul(uid);
        if u.kind.def().mv == Move::Walk && self.ground_at(u.x, u.y) == Ground::Shallow {
            own *= WADE_SPEED; // (a walker wades through the shallows)
        }
        if u.carry > 0 && u.kind.def().worker {
            own *= LOADED_SPEED; // (a worker carrying gold)
        }
        own *= self.radio_speed(uid); // (a machine in range)
        match (u.pace, u.task) {
            (Some(p), Task::Move { .. } | Task::AMove { .. }) => own.min(p),
            _ => own,
        }
    }

    /// One unit's tick: its weapon and flash cool down, a healer heals, then its task runs.
    pub(crate) fn update_unit(&mut self, uid: Id, dt: f64) {
        let u = self.um(uid);
        u.cd -= dt;
        u.flash -= dt;
        if u.stun > 0.0 {
            u.stun = (u.stun - dt).max(0.0);
            return;
        }
        let c = self.live(uid);
        let task = self.u(uid).task;
        if c.kind.def().heal > 0.0 {
            self.medic(uid, dt);
        }
        // A worker at work (mining, or idle) runs from an armed enemy close by with nothing of its own to fight it
        // (looked at four times a second, staggered by id); one inside a mine is safe there until it comes out.
        if c.kind.def().worker
            && matches!(task, Task::Gather { .. } | Task::Idle)
            && !self.u(uid).inside()
            && (self.tick + uid).is_multiple_of(8)
            && let Some(from) = self.alarm(uid)
            && self.start_flee(uid, from)
        {
            return;
        }
        match task {
            Task::Flee { node, x, y, calm } => self.update_flee(uid, node, x, y, calm, dt),
            Task::Idle => {
                if let Some((site, tick)) = self.u(uid).finished_site
                    && self.tick.wrapping_sub(tick) >= crate::ai::AI_TURN
                {
                    self.step_off_site(uid, site);
                } else {
                    self.update_idle(uid, false, c, dt);
                }
            }
            Task::Hold => self.update_idle(uid, true, c, dt),
            Task::Move { x, y } => self.update_move(uid, x, y, dt),
            Task::AMove { x, y, rejoin } => self.update_amove(uid, (x, y), rejoin, c, dt),
            Task::Attack { target, back } => self.update_attack(uid, target, back, c, dt),
            Task::Gather { node, phase, timer } => self.update_gather(uid, node, phase, timer, dt),
            Task::Repair { b } => self.update_repair(uid, b, c.r, c.team, dt),
            Task::Build { b } => self.update_build(uid, b, c.r, c.team, dt),
        }
    }

    /// Advance the world by one fixed tick.
    pub fn step(&mut self) {
        let dt = DT;
        self.time += dt;
        self.tick += 1;
        // (the tide first: the walkers it sweeps are where they land when the spatial hash is built)
        if self.tide.is_some() {
            self.tide_tick();
        }
        self.rebuild_hash();
        self.refresh_radio(false); // (a source finished or fell last tick)
        let ids: Vec<Id> = self.units.iter().map(|u| u.id).collect();
        for id in ids {
            if self.unit(id).is_some_and(|u| !self.inert(u.team)) {
                self.update_unit(id, dt);
            } else if let Some(i) = self.ui(id) {
                let u = &mut self.units[i];
                u.flash = (u.flash - dt).max(0.0); // (an out seat's leftovers stand still, but a hit's flash fades)
            }
        }
        self.separate();
        let bids: Vec<Id> = self.bldgs.iter().map(|b| b.id).collect();
        for id in bids {
            if self.bldg(id).is_some_and(|b| !self.inert(b.team)) {
                self.update_building(id, dt);
            } else if let Some(b) = self.bm(id) {
                b.flash = (b.flash - dt).max(0.0);
            }
        }
        self.update_projs(dt);
        self.recover_health(dt);
        self.tick_abilities(dt);
        self.update_fog();
        self.ai_tick();
        self.tick_duties();
        self.tick_commander();
        if self.tick.is_multiple_of(ARMY_LOG_EVERY) {
            self.log_armies();
        }
        self.plans.clear();
    }

    /// One sample of each seat's army value for the end screen's chart.
    fn log_armies(&mut self) {
        for team in 0..self.seats() as u8 {
            let v = self
                .units
                .iter()
                .filter(|u| u.team == team && !u.kind.def().worker)
                .map(|u| u.kind.def().cost[0] + u.kind.def().cost[1])
                .sum::<i32>();
            self.army_log[team as usize].push(v.max(0) as u32);
        }
    }

    /// Cheap state fingerprint for desync detection; the same scheme and inputs as stateHash() in update.js.
    pub fn state_hash(&self) -> u32 {
        let mut h: u32 = 2_166_136_261;
        let mut mix = |v: i32| h = (h ^ v as u32).wrapping_mul(16_777_619);
        mix(self.tick as i32);
        for r in &self.res {
            mix(r[0]);
            mix(r[1]);
        }
        // Hidden state too, so a divergence shows on the tick it happens, not when a position drifts later.
        mix(self.rng.state() as i32);
        mix(self.next_id as i32);
        for s in &self.supply {
            mix(s[0]);
            mix(s[1]);
        }
        for n in &self.map.nodes {
            mix(n.id as i32);
            mix(n.amount);
            mix(n.miners);
        }
        for u in &self.units {
            mix(u.id as i32);
            mix(jsmath::to_i32(u.x * 16.0));
            mix(jsmath::to_i32(u.y * 16.0));
            mix(jsmath::to_i32(u.hp * 16.0));
            mix(u.task.code());
            if u.kind.def().living && u.hp < u.maxhp && !u.recovering(self.tick) {
                mix(u.combat_tick as i32);
            }
            if u.repair_debt[0] > 0.0 {
                mix(jsmath::to_i32(u.repair_debt[0] * 65536.0));
            }
            if let Task::Repair { b } = u.task {
                mix(b as i32);
            }
            if let Some((site, tick)) = u.finished_site {
                mix(site as i32);
                mix(tick as i32);
            }
            if u.maxsh > 0.0 {
                mix(jsmath::to_i32(u.sh * 16.0));
            }
            // Ability state, once there is any (a unit that never cast hashes as before).
            if u.mode.is_some() || u.swap > 0.0 || u.ab_cd.iter().any(|&c| c > 0.0) {
                for &c in &u.ab_cd {
                    mix(jsmath::to_i32(c * 16.0));
                }
                mix(u.mode.map_or(0, |k| k.index() as i32 + 1));
                mix(jsmath::to_i32(u.swap * 16.0));
            }
            if u.stun > 0.0 {
                mix(jsmath::to_i32(u.stun * 16.0) + 1); // (swept by the flood: only with the tide)
            }
            if let Some(p) = u.pace {
                mix(jsmath::to_i32(p * 16.0));
            }
        }
        for b in &self.bldgs {
            mix(b.id as i32);
            mix(jsmath::to_i32(b.hp * 16.0));
            if b.maxsh > 0.0 {
                mix(jsmath::to_i32(b.sh * 16.0));
            }
            mix(jsmath::to_i32(b.progress * 1024.0));
            mix(b.queue.len() as i32);
            // Only a price that has changed since purchase adds refund state to the fingerprint.
            for (i, entry) in b.queue.iter().enumerate() {
                if entry.paid != self.unit_cost(b.team, entry.kind) {
                    mix(i as i32);
                    mix(entry.paid[0]);
                    mix(entry.paid[1]);
                }
            }
            if b.earned > 0.0 {
                mix(jsmath::to_i32(b.earned * 1024.0) + 1);
            }
            if let Some((up, p)) = b.research {
                mix(up.index() as i32 + 1);
                mix(jsmath::to_i32(p * 1024.0));
            }
        }
        for levels in &self.upgrades {
            for &level in levels {
                mix(level as i32);
            }
        }
        // The income multiplier's fractions, once any seat has one pending (a game without a bonus hashes as before).
        if self.income_frac.iter().any(|&f| f != 0.0) {
            for &f in &self.income_frac {
                mix(jsmath::to_i32(f * 1_048_576.0));
            }
        }
        // The teams, when they are not the default (each seat its own: the goldens' games): every client must play
        // the same alliances.
        if self.teams.iter().enumerate().any(|(s, &t)| t as usize != s) {
            for &t in &self.teams {
                mix(t as i32 + 1);
            }
        }
        self.hash_duties(&mut mix);
        self.hash_commander(&mut mix);
        // The seats' plans, once any is set (a game without one hashes as before): every replay must play the same plans.
        if self.seat_plans.iter().any(|p| p.is_some()) {
            for p in &self.seat_plans {
                let code = p.as_ref().map_or(String::new(), |p| p.code());
                mix(code.len() as i32 + 1);
                for b in code.bytes() {
                    mix(b as i32);
                }
            }
        }
        // The AI's hands (ai/hands.rs: the orders it holds, the actions it was charged lately), for each AI seat (a game
        // without one hashes as before).
        for a in self.ai.iter().flatten() {
            a.hands.hash(&mut mix);
        }
        // Its helpers at an ally's base (ai/team.rs), while it has some out (only with an ally: a duel hashes as before).
        for a in self.ai.iter().flatten() {
            if let Some(h) = &a.helping {
                h.hash(&mut mix);
            }
        }
        // Its free-for-all memory (ai/ffa.rs: who last came at its buildings, each enemy's army it saw), only ever set in a
        // free-for-all (a duel and a team game hash as before).
        for a in self.ai.iter().flatten() {
            a.hash_ffa(&mut mix);
        }
        // How it spends early (ai/spend.rs), once any of it is set: only on a level that does (Easy's games hash as before).
        for a in self.ai.iter().flatten() {
            a.hash_spend(&mut mix);
        }
        // Its taking control (ai/control.rs), once any of it is set: only on a level that does (Easy's and Medium's games
        // hash as before).
        for a in self.ai.iter().flatten() {
            a.hash_control(&mut mix);
        }
        // The tide, when it is on (a game without it hashes as before): the level, the cycle, the seats' switches.
        if let Some(t) = &self.tide {
            mix(self.water as i32);
            mix(t.start as i32);
            for &p in &t.phases {
                mix(p as i32);
            }
            mix(t.warned as i32);
            mix(self.no_retreat as i32);
            mix(self.flood_kills as i32);
        }
        h
    }
}
