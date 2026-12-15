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

    /// Whether the budget would allow one more action at `tick`.
    pub(super) fn can_charge(&self, tick: u32) -> bool {
        let (minute, second) = self.recent_actions(tick);
        minute < HANDS.apm && second < HANDS.burst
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hands_give_three_orders_a_second_and_150_a_rolling_minute() {
        let mut c = Commander::default();
        assert!((0..3).all(|_| c.charge(0)));
        assert!(!c.charge(0) && !c.charge(29), "a fourth in the same second");
        assert!(c.charge(30));
        // Three every second: the minute's 150 are spent within the first 50 s, then nothing until the oldest age out.
        let mut charged = 4;
        for t in 31..MINUTE_TICKS {
            charged += c.charge(t) as usize;
        }
        assert_eq!(charged, HANDS.apm);
        assert!(!c.charge(MINUTE_TICKS - 1));
        // (the first second's three aged out: three more, back at the cap)
        assert!((0..3).all(|_| c.charge(MINUTE_TICKS)));
        assert!(!c.charge(MINUTE_TICKS));
        assert_eq!(c.recent_actions(MINUTE_TICKS).0, HANDS.apm);
    }
}
