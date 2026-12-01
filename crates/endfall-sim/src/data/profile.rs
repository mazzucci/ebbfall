//! The computer's hands per level (Stelian: one brain, a profile per level, never pro speed): how many orders a minute
//! and a second it gives, how long it takes to react, how many places it attends to at once, and how often it slips.
//! The numbers are the bot league host's (claude/bots/profile.mjs), so a league profile and an in-game level mean the
//! same thing: Easy, Medium, Hard and the sim's level 3 are the host's easy, medium, hard and master. Read through
//! `Diff::profile` (`World::tuning`); the scheduler that enforces them is ai/hands.rs.

/// One level's hands. `apm`: orders charged in any rolling minute (60 s of ticks); `burst`: in any one second; `delay`:
/// ticks from an order being charged to it being carried out (the reaction delay); `areas`: attention areas (24x16
/// tiles, `ATTENTION_W` by `ATTENTION_H`) touched within the last `ATTENTION_TICKS`. `slip`: the chance in each minute
/// of the game of a lapse (production or scouting forgotten for a while), lasting `slip_s` seconds (seeded per seat:
/// `World::lapse`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Profile {
    pub apm: usize,
    pub burst: usize,
    pub delay: u32,
    pub areas: usize,
    pub slip: f64,
    pub slip_s: (f64, f64),
    /// A late supply building (Easy, a newcomer's): the chance that one comes late, drawn per supply building it raises
    /// (seeded per seat: `World::late_supply`); it is then placed only once the seat's places have run out, and up to
    /// `late_s` seconds after (a newcomer who notices the block), so its places stay out for that and the building's time.
    pub late_supply: f64,
    pub late_s: (f64, f64),
    /// The units it keeps queued at a production building (headquarters left out): Easy one at a time, as a newcomer
    /// clicks, so a lapse leaves the building standing idle (to 12:00, `Diff::clumsy_until`; two after); the others two.
    pub queue: usize,
}

/// The attention areas' size in tiles (the host's `attentionMap`), and how long one stays attended (3 s).
pub const ATTENTION_W: f64 = 24.0;
pub const ATTENTION_H: f64 = 16.0;
pub const ATTENTION_TICKS: u32 = 90;
/// The rolling windows in ticks: a minute for `Profile::apm`, a second for `Profile::burst`.
pub const MINUTE_TICKS: u32 = 1800;
pub const SECOND_TICKS: u32 = 30;
/// How long (ticks) an order may wait for the hands before it is forgotten (the brain proposes it again if it still
/// wants it): a backlog never grows stale.
pub const PATIENCE_TICKS: u32 = 300;
/// The length (s) of the windows a lapse is drawn in (`Profile::slip`).
pub const SLIP_WINDOW: f64 = 60.0;

/// Per level, as the host's easy, medium, hard and master (claude/bots/profile.mjs): 40, 80, 120 and 150 a minute; one,
/// one, two and three a second (Medium's burst holds it to 60 a minute in practice, as the host's does); 2.5, 1.5, 0.8
/// and 0.5 s to react (75, 45, 24 and 15 ticks); one, one, two and three places at once. The slips are the sim's own (the
/// host's bots make theirs): Easy forgets its production often, for 10 to 20 s (a newcomer's idle Barracks); Medium
/// now and then misses a queue or a scouting round; Hard and the level 3 rarely. Easy also raises every other supply
/// building or so late, once its places have run out (a newcomer's supply block).
pub const PROFILES: [Profile; 4] = [
    Profile {
        apm: 40,
        burst: 1,
        delay: 75,
        areas: 1,
        slip: 0.4,
        slip_s: (10.0, 20.0),
        late_supply: 0.5,
        late_s: (0.0, 10.0),
        queue: 1,
    },
    Profile {
        apm: 80,
        burst: 1,
        delay: 45,
        areas: 1,
        slip: 0.25,
        slip_s: (8.0, 15.0),
        late_supply: 0.0,
        late_s: (0.0, 0.0),
        queue: 2,
    },
    Profile {
        apm: 120,
        burst: 2,
        delay: 24,
        areas: 2,
        slip: 0.1,
        slip_s: (6.0, 10.0),
        late_supply: 0.0,
        late_s: (0.0, 0.0),
        queue: 2,
    },
    Profile {
        apm: 150,
        burst: 3,
        delay: 15,
        areas: 3,
        slip: 0.05,
        slip_s: (5.0, 8.0),
        late_supply: 0.0,
        late_s: (0.0, 0.0),
        queue: 2,
    },
];

/// A float in [0, 1) from the match's seeds, a seat, a purpose (`salt`) and an index: the seat's own draws, which never
/// touch the world's RNG (its draws stay where they were, and one seat's draws never move another's). Integer mixing
/// only (murmur3's finalizer), so every player computes the same.
pub fn seat_draw(seed: u32, game_seed: Option<u32>, seat: u8, salt: u32, k: u32) -> f64 {
    fn fmix(mut h: u32) -> u32 {
        h ^= h >> 16;
        h = h.wrapping_mul(0x85eb_ca6b);
        h ^= h >> 13;
        h = h.wrapping_mul(0xc2b2_ae35);
        h ^ (h >> 16)
    }
    let g = game_seed.map_or(0, |g| fmix(g ^ 0x5bd1_e995));
    let mut h = fmix(seed ^ salt.wrapping_mul(0x9e37_79b9));
    h = fmix(h ^ g);
    h = fmix(h ^ (seat as u32 + 1).wrapping_mul(0x27d4_eb2f));
    h = fmix(h ^ k.wrapping_mul(0x1656_67b1));
    h as f64 / 4_294_967_296.0
}

/// The purposes of a seat's draws (`seat_draw`'s salt).
pub const DRAW_OPENING: u32 = 1;
pub const DRAW_SLIP: u32 = 2;
pub const DRAW_LATE_SUPPLY: u32 = 3;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_levels_match_the_league_hosts_profiles() {
        // claude/bots/profile.mjs: easy, medium, hard, master.
        let host = [
            (40, 1, 75, 1),
            (80, 1, 45, 1),
            (120, 2, 24, 2),
            (150, 3, 15, 3),
        ];
        for (p, h) in PROFILES.iter().zip(host) {
            assert_eq!((p.apm, p.burst, p.delay, p.areas), h);
        }
    }

    #[test]
    fn a_seat_draw_depends_on_every_input_and_nothing_else() {
        let d = seat_draw(7, None, 1, DRAW_OPENING, 0);
        assert_eq!(d, seat_draw(7, None, 1, DRAW_OPENING, 0));
        assert!((0.0..1.0).contains(&d));
        for other in [
            seat_draw(8, None, 1, DRAW_OPENING, 0),
            seat_draw(7, Some(3), 1, DRAW_OPENING, 0),
            seat_draw(7, None, 2, DRAW_OPENING, 0),
            seat_draw(7, None, 1, DRAW_SLIP, 0),
            seat_draw(7, None, 1, DRAW_OPENING, 1),
        ] {
            assert_ne!(d, other);
        }
    }
}
