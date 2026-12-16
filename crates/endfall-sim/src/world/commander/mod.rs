//! The commander (experimental, off by default, single player only): a seat's plan, a queue of typed items a model
//! writes and edits, carried out by a runner in the rules as ordinary orders for that seat.
//!
//! As the duties (duties.rs): only edits enter the log (`Command::Plan`, wire code 21); the runner turns items into
//! orders through the ordinary checked `execute` path (never `apply`: runner orders are not the player's). Nothing here
//! runs, draws randomness or enters the state hash unless a seat has the commander on.
//!
//! One driver at a time: the commander or the player. Any ordinary order the seat's player gives (`World::apply`) takes
//! control at once, failing the items under way ("control taken"); the player hands back with a drive edit. While the
//! player drives the runner gives no orders; edits are still taken. Play is visible: the runner announces each action
//! (`Event::CommanderAction`, for the client's cursor, selection box, ripple or ghost) and carries it out `lead` ticks
//! later, checked again then (`pending.rs`); one action in flight at a time, charged to the Master level's hands when
//! announced (`hands.rs`).

mod army;
mod checks;
mod codec;
mod edits;
mod hands;
mod hash;
mod home;
mod items;
mod known;
mod pending;
mod produce;
mod runner;
mod scout;
mod sites;
mod spend;
mod status;
mod units;
mod waves;

use super::wire::MAX_UNITS;
use super::*;
pub use army::{ESTIMATE_STALE, Estimate, PEAK_FLOOR};
pub use items::*;
pub use status::counted;

/// The most items a plan holds.
pub const PLAN_MAX: usize = 32;
/// The runner's turn: every this many ticks. With one action in flight at a time and its `lead`, between one and two
/// actions a second at most (some 45 to 80 a minute, under the Master hands' 150), each watchable step by step.
pub const RUN_EVERY: u32 = 5;
/// The shortest lead an announced action had before visible play drove the HUD (0.4 s).
pub const LEAD: u32 = 12;
/// An announced action is carried out `lead` ticks later: `LEAD_BASE` plus `LEAD_STEP` for each step a player takes to
/// give it (the client's cursor makes them: select, a command card button, the target), about a quarter of a second a
/// step. Train or research: the building, its button (2: 20 ticks); move, gather, repair, hold: the units, the target
/// or Hold (2: 20); attack: the units, Attack, the target (3: 27, 0.9 s); build: the worker, Build, the building's
/// button, its tile (4: 34, 1.13 s). Standing production's repeats are a lighter touch: the button pressed again (1:
/// 13 ticks, `REPEAT_LEAD`), so a produce item keeps its buildings as busy as it did at the old fixed lead. The hands
/// are charged once an action, whatever its steps.
pub const LEAD_BASE: u32 = 6;
pub const LEAD_STEP: u32 = 7;
pub const REPEAT_LEAD: u32 = LEAD_BASE + LEAD_STEP;
pub const fn lead(cmd: &Command) -> u32 {
    let steps = match cmd {
        Command::Attack { .. } | Command::AttackMove { .. } | Command::GroupAttackMove { .. } => 3,
        Command::Place { .. } | Command::Build { .. } => 4,
        _ => 2,
    };
    LEAD_BASE + LEAD_STEP * steps
}
/// An item done or failed stays in the queue this long (ticks) to be reported, then leaves it.
pub const KEEP_ENDED: u32 = 2 * crate::TICK_RATE;
/// A produce item yields to a spend item that has waited for gold this long (ticks, 20 s).
pub const SAVING_TICKS: u32 = 20 * crate::TICK_RATE;
/// The home pool: idle army within this many tiles of the main base's headquarters.
pub const HOME_RADIUS: f64 = 16.0;
/// A defense's group by default, and the most it may ask for.
pub const DEFEND_MIN: u16 = 4;
/// Units out idle (or a wave's units out with no enemy near) this long (ticks, 10 s) walk home.
pub const CALM_TICKS: u32 = 10 * crate::TICK_RATE;
/// The enemy army's largest count is kept over this long (ticks, 2 minutes).
pub const ARMY_WINDOW: u32 = 120 * crate::TICK_RATE;
/// The most a wave may wait for, and kinds a produce mix may weigh.
pub const WAVE_MAX: u16 = 200;
/// The items ended and gone that `planStatus` still shows.
pub const RECENT_KEPT: usize = 8;
/// The items ended that a `When::Done` may still name (the most recent).
pub const FINISHED_KEPT: usize = 64;
/// Units a train item keeps queued at one building at most (the rest of its count waits for room).
pub const QUEUE_DEPTH: usize = 2;
/// The most a train item may ask for.
pub const TRAIN_MAX: u16 = 50;
/// The largest radius (tiles) a group selector or an area may have.
pub const RADIUS_MAX: f64 = 128.0;

/// One seat's commander: its plan and what the runner keeps. Hashed (`hash.rs`) while on.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Commander {
    pub paused: bool,
    pub items: Vec<Run>,
    /// The player drives (the runner gives no orders); false: the commander drives.
    pub player_drives: bool,
    /// The action announced and not yet carried out, if any (one at a time).
    pub pending: Option<Pending>,
    /// The ticks of the actions charged within the last minute, oldest first.
    pub acts: Vec<u32>,
    /// The items ended lately, oldest first: (id, done rather than failed).
    pub finished: Vec<(u16, bool)>,
    pub rules: Rules,
    /// The mines this seat has seen empty, by id (a gather at one is refused; one at a mine that ran out unseen fails
    /// once seen).
    pub empty_mines: Vec<Id>,
    /// The last `RECENT_KEPT` items that ended and left the queue, oldest first: (id, in words, how it ended). Read by
    /// `planStatus` only: not hashed.
    pub recent: Vec<(u16, String, State)>,
    /// The enemy buildings this seat knows of (seen now, or remembered until it sees their spot empty), by id: what a
    /// raze goes at. Hashed.
    pub known: Vec<Known>,
    /// Units an attack, defend or raze sent, and since when each has been idle away from every base (0: not idle):
    /// idle `CALM_TICKS` there, they walk home (to the nearest headquarters) and join its pool. Hashed.
    pub sent: Vec<(Id, u32)>,
    /// The enemy army this seat has seen (`army.rs`). Hashed: a wave's strength check reads it.
    pub army: ArmySeen,
    /// The next item's place in the order of edits (hashed).
    pub next_seq: u32,
    /// The turn's bids (pending.rs): empty between turns; not hashed.
    pub bids: Vec<Bid>,
    /// The seat's gold mined so far, each second over the last minute: (tick, total). Hashed: produce reads its income.
    pub mined: Vec<(u32, i64)>,
    /// Units pulled back from a wave (by the player's order or a later item), and when: out of every wave's pool for
    /// `PULLED_COOLDOWN`. Hashed.
    pub pulled: Vec<(Id, u32)>,
    /// Idle units at home sent at enemies by them (home.rs `reflex`): (unit, its spot). Hashed.
    pub reflex: Vec<(Id, (f64, f64))>,
}

/// Units pulled back from a wave stay out of every wave's pool this long (ticks, 60 s).
pub const PULLED_COOLDOWN: u32 = 60 * crate::TICK_RATE;

/// The enemy army a seat has seen: its count each second over the last `ARMY_WINDOW` (only seconds with some in sight),
/// the last such count however old, and the largest ever.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ArmySeen {
    pub samples: Vec<ArmyAt>,
    pub last: Option<ArmyAt>,
    /// The largest army (by value) ever seen at once: a floor for the estimate (an army seen does not vanish).
    pub top: Option<ArmyAt>,
    /// The last empty look: none in sight while one of their headquarters or army buildings was.
    pub looked: Option<u32>,
}

/// The enemy army in sight at one moment: its units, their value (gold), by kind, and their middle.
#[derive(Clone, Debug, PartialEq)]
pub struct ArmyAt {
    pub tick: u32,
    pub count: u16,
    pub value: i32,
    pub kinds: Vec<(UnitKind, u16)>,
    pub x: f64,
    pub y: f64,
}

/// An enemy building as the seat last saw it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Known {
    pub id: Id,
    pub kind: BldgKind,
    pub team: u8,
    pub tx: i32,
    pub ty: i32,
}

impl Known {
    /// Its middle, world px.
    pub fn centre(&self) -> (f64, f64) {
        let d = self.kind.def();
        (
            (self.tx as f64 + d.w as f64 / 2.0) * TILE,
            (self.ty as f64 + d.h as f64 / 2.0) * TILE,
        )
    }
}

impl Commander {
    /// The player's order `cmd` at `tick`: the units it names that a wave has out are pulled back from it.
    pub fn note_pulled(&mut self, cmd: &Command, tick: u32) {
        let ids: Vec<Id> = match cmd {
            Command::Move { unit, .. }
            | Command::AttackMove { unit, .. }
            | Command::Attack { unit, .. }
            | Command::Stop { unit }
            | Command::Hold { unit }
            | Command::Gather { unit, .. }
            | Command::Build { unit, .. }
            | Command::Repair { unit, .. } => vec![*unit],
            Command::Formation { units, .. }
            | Command::Cast { units, .. }
            | Command::GroupAttackMove { units, .. } => units.clone(),
            _ => Vec::new(),
        };
        for id in ids {
            let in_wave = self.items.iter().any(|r| {
                !r.state.ended()
                    && matches!(r.item.body, Body::Wave { .. })
                    && r.members.contains(&id)
            });
            if in_wave {
                self.pulled.retain(|p| p.0 != id);
                self.pulled.push((id, tick));
            }
        }
    }

    /// The gold the seat mines in `ticks` at its rate over the last minute (0 with under a second of samples).
    pub fn income(&self, ticks: u32) -> i64 {
        match (self.mined.first(), self.mined.last()) {
            (Some(a), Some(b)) if b.0 > a.0 => (b.1 - a.1) * ticks as i64 / (b.0 - a.0) as i64,
            _ => 0,
        }
    }

    /// The player takes control (any ordinary order of theirs, or a drive edit): the action announced is dropped and the
    /// items under way fail ("control taken"); waiting items and standing rules stay. Nothing is stopped: units keep
    /// their orders.
    pub fn player_takes(&mut self, tick: u32) {
        self.player_drives = true;
        self.pending = None;
        self.sent.clear(); // (the player places units as they like: none marched home on the hand-back)
        self.reflex.clear();
        for run in &mut self.items {
            if run.state == State::Active && !matches!(run.item.body, Body::Rules { .. }) {
                runner::end(
                    &mut self.finished,
                    run,
                    State::Failed(Why::ControlTaken),
                    tick,
                );
            }
        }
    }

    /// The action announced for item `id`, if any, dropped (its item cancelled or replaced).
    fn drop_pending_of(&mut self, id: u16) {
        if self.pending.as_ref().is_some_and(|p| p.item == id) {
            self.pending = None;
        }
    }

    /// The footprints (tx, ty, w, h) of the builds the plan has under way or waiting (not yet placed).
    pub fn planned_sites(&self) -> Vec<(i32, i32, i32, i32)> {
        self.items
            .iter()
            .filter(|r| !r.state.ended() && r.site.is_none())
            .filter_map(|r| match r.item.body {
                Body::Build { kind, tx, ty, .. } => Some((tx, ty, kind.def().w, kind.def().h)),
                _ => None,
            })
            .collect()
    }

    /// Item `id`'s place in the queue.
    pub fn at(&self, id: u16) -> Option<usize> {
        self.items.iter().position(|r| r.item.id == id)
    }
}

impl World {
    /// Whether seat `seat` has the commander on.
    pub fn commander_on(&self, seat: u8) -> bool {
        self.commander
            .get(seat as usize)
            .is_some_and(Option::is_some)
    }

    /// Seat `seat`'s commander, if on.
    pub fn commander_of(&self, seat: u8) -> Option<&Commander> {
        self.commander.get(seat as usize)?.as_ref()
    }

    /// A `Command::Plan` for `seat` (owner must be the seat itself, a seat no AI plays, in a game not over).
    pub(super) fn change_plan(
        &mut self,
        seat: u8,
        owner: u8,
        edit: &PlanEdit,
    ) -> Result<(), String> {
        if owner != seat || self.is_ai(seat) || self.over {
            return Err("The commander needs your own playing seat".into());
        }
        let s = seat as usize;
        match edit {
            PlanEdit::On => {
                if self.commander[s].is_none() {
                    self.commander[s] = Some(Commander::default()); // (the commander drives)
                    self.duties[s] = [None, None]; // (one planner per seat)
                }
                Ok(())
            }
            PlanEdit::Off => {
                self.commander[s] = None;
                Ok(())
            }
            _ => {
                let mut c = self.commander[s].take().ok_or("The commander is off")?;
                let result = self.edit_plan(seat, &mut c, edit);
                self.commander[s] = Some(c);
                result
            }
        }
    }
}
