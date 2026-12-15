//! The commander (experimental, off by default, single player only): a seat's plan, a queue of typed items a model
//! writes and edits, carried out by a runner in the rules as ordinary orders for that seat.
//!
//! As the duties (duties.rs): only edits enter the log (`Command::Plan`, wire code 21); each tick the runner turns items
//! into orders through the ordinary checked `execute` path (never `apply`: runner orders are not the player's). Nothing
//! here runs, draws randomness or enters the state hash unless a seat has the commander on. Each of the seat's units
//! has one owner: the plan, or the player once a direct order took it (`owner.rs`); the runner never orders the
//! player's. The runner's orders are charged to the Master level's hands (`hands.rs`).

mod checks;
mod codec;
mod edits;
mod hands;
mod hash;
mod items;
mod owner;
mod runner;
mod sites;
mod spend;
mod status;
mod units;

use super::wire::MAX_UNITS;
use super::*;
pub use items::*;
pub use status::counted;

/// The most items a plan holds.
pub const PLAN_MAX: usize = 32;
/// The runner's turn: every this many ticks.
pub const RUN_EVERY: u32 = 10;
/// A unit the player sent off (a move, an attack) goes back to the plan once idle and this long (ticks, 20 s) past
/// the player's last direct order to it.
pub const RELEASE_TICKS: u32 = 20 * crate::TICK_RATE;
/// An item done or failed stays in the queue this long (ticks) to be reported, then leaves it.
pub const KEEP_ENDED: u32 = 2 * crate::TICK_RATE;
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
    /// The player's units, by id.
    pub claims: Vec<Claim>,
    /// The ticks of the actions charged within the last minute, oldest first.
    pub acts: Vec<u32>,
    /// The items ended lately, oldest first: (id, done rather than failed).
    pub finished: Vec<(u16, bool)>,
    pub rules: Rules,
}

impl Commander {
    /// Whether the plan owns unit `id` (it is not the player's). Ownership of a unit of another seat means nothing.
    pub fn owns(&self, id: Id) -> bool {
        self.claims.binary_search_by_key(&id, |c| c.id).is_err()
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
                    self.commander[s] = Some(Commander::default());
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
