//! The runner's hands: every order it gives is charged to the Master level's profile (data/profile.rs, level 3: 150
//! orders a rolling minute, 3 a second), as a person's hands would be. An order to a group is one action; the player's
//! own orders are never charged. The AI's hands scheduler (ai/hands.rs) lives in an AI seat's brain, with its reaction
//! delay, attention areas and lapses; a seat no AI plays keeps only this budget, with the same numbers.

use super::*;

/// The profile the runner's hands follow.
pub const HANDS: Profile = PROFILES[3];

impl Commander {
    /// The actions charged within the last minute and the last second, as of `tick`.
    pub fn recent_actions(&self, tick: u32) -> (usize, usize) {
        let within = |n: u32| self.acts.iter().filter(|&&a| a + n > tick).count();
        (within(MINUTE_TICKS), within(SECOND_TICKS))
    }

    /// Charge one action at `tick` if the budget allows: false when the minute's or the second's is spent.
    pub(super) fn charge(&mut self, tick: u32) -> bool {
        self.acts.retain(|&a| a + MINUTE_TICKS > tick);
        let (minute, second) = self.recent_actions(tick);
        if minute >= HANDS.apm || second >= HANDS.burst {
            return false;
        }
        self.acts.push(tick);
        true
    }
}
