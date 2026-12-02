//! The AI's openings: what one AI seat plays in one game, drawn at its first turn (`World::draw_style`) from the seat's
//! own draw (`World::seat_opening`), with equal weights among the rows its people and level may play. An opening is
//! data over its level's tuning (`Diff`): the build order, when and with what its first wave leaves, its army's makeup;
//! the brain (ai/) plays every one the same way. A level without rows draws a style as before (`style_of`). The
//! opening, like the style, is never shown to the player.

use super::{BldgKind, Diff, NEVER, Style, UnitKind};

/// One opening: its name (the lab's and the tests'), the people that plays it (by its headquarters' kind), the levels
/// that may draw it (`DIFF`'s index), the style its level's draws are made in (`styled`), its numbers over the
/// level's (as that people plays it, `Diff::for_people`, before the style), and whether they hold only until its first
/// wave leaves (`until_first`: an opening proper, its level's own play after it, in the same style) or the whole game.
pub struct Opening {
    pub name: &'static str,
    pub hq: BldgKind,
    pub levels: &'static [usize],
    pub style: Style,
    pub tune: fn(Diff) -> Diff,
    pub until_first: bool,
    /// For an opening that lasts until its first wave (`until_first`): its numbers over its level's own after that wave
    /// (how it follows its opening up: the Sellswords' recall and the wave they return with), before the style.
    pub then: fn(Diff) -> Diff,
}

impl Opening {
    /// The rows people `hq` may draw at `level`, in table order (none: the level draws a style).
    pub fn eligible(hq: BldgKind, level: usize) -> Vec<&'static Opening> {
        OPENINGS
            .iter()
            .filter(|o| o.hq == hq && o.levels.contains(&level))
            .collect()
    }

    /// The opening a draw in [0, 1) picks among `rows`, each as likely.
    pub fn pick(rows: &[&'static Opening], u: f64) -> Option<&'static Opening> {
        if rows.is_empty() {
            return None;
        }
        let i = crate::jsmath::to_i32((u * rows.len() as f64).floor()).max(0) as usize;
        Some(rows[i.min(rows.len() - 1)])
    }

    /// Its index in `OPENINGS`.
    pub fn index(&self) -> usize {
        OPENINGS
            .iter()
            .position(|o| std::ptr::eq(o, self))
            .unwrap_or(0)
    }
}

const KINGDOM: BldgKind = BldgKind::Core;
const EXPEDITION: BldgKind = BldgKind::Conflux;

/// Every opening, by people and level. Easy's are gentle (its readability rules are its level's: `Diff::home_only`,
/// `one_group`, `wave_only`; no first wave before 8:00); Medium's each follow one plan to a first push in a window of
/// its own (`Diff::first` to `first_by`).
pub static OPENINGS: &[Opening] = &[
    // Easy, the Kingdom: a small mixed company of Guards and Archers at 8:00 (the level's own), a worker more and one
    // or two of its top tier late (its style, Boom, its first wave a minute sooner than that style's own).
    Opening {
        name: "Gentle vanguard",
        hq: KINGDOM,
        levels: &[0],
        style: Style::Boom,
        tune: |d| Diff {
            first: d.first - 60.0,
            ..d
        },
        until_first: false,
        then: |d| d,
    },
    // Easy, the Kingdom: a line of Archers with a Guard in front of each two, a worker more, its first company a
    // minute later, one or two of its top tier late (its style, Boom).
    Opening {
        name: "Archer line",
        hq: KINGDOM,
        levels: &[0],
        style: Style::Boom,
        tune: |d| Diff {
            line: Some(UnitKind::Lancer),
            mix_over: &[(UnitKind::Trooper, 2, 0.0)],
            ..d
        },
        until_first: false,
        then: |d| d,
    },
    // Easy, the Expedition: hired Sellswords that wait at home, three at 8:00 (the level's own opening).
    Opening {
        name: "Home sellswords",
        hq: EXPEDITION,
        levels: &[0],
        style: Style::Timing,
        tune: |d| d,
        until_first: false,
        then: |d| d,
    },
    // Easy, the Expedition: four Sellswords at 9:30 (its style, Boom, a minute after 8:30), then a motor pool: once its
    // mid tier comes (drawn, 10:00 to 13:00, as every Easy seat's) a Buggy beside each Sellsword.
    Opening {
        name: "Late motor pool",
        hq: EXPEDITION,
        levels: &[0],
        style: Style::Boom,
        tune: |d| Diff {
            first: 510.0,
            wave: 6,
            mix_over: &[(UnitKind::Scythe, 1, 0.0)],
            ..d
        },
        until_first: false,
        then: |d| d,
    },
    // Medium, the Kingdom: one base and a company of eight Guards and Archers out between 6:00 and 8:00 (fives more after
    // a winning company, as every Medium wave), its natural a minute and a half later than its level's.
    Opening {
        name: "Vanguard",
        hq: KINGDOM,
        levels: &[1],
        style: Style::Timing,
        tune: |d| Diff {
            first: 360.0,
            first_by: 480.0,
            wave: 8,
            expand_shift: d.expand_shift + 90.0,
            ..d
        },
        until_first: true,
        then: |d| d,
    },
    // Medium, the Kingdom: an early Watchtower at home, one Barracks and its Blacksmith soon, then the Workshop and a
    // Ballista for each three Guards, its Stables later: twelve with a Ballista out between 7:00 and 10:00.
    Opening {
        name: "Castle watch",
        hq: KINGDOM,
        levels: &[1],
        style: Style::Timing,
        tune: |d| Diff {
            towers: &[140.0, 480.0],
            rax: 1,
            tech_at: 120.0,
            air_at: 600.0,
            mix_over: &[(UnitKind::Bastion, 3, 0.0)],
            first: 420.0,
            first_by: 600.0,
            first_needs: Some(UnitKind::Bastion),
            wave: 12,
            ..d
        },
        until_first: true,
        then: |d| d,
    },
    // Medium, the Expedition: its Factory and its Lab at 2:30, the Factory first, a Buggy beside each Sellsword, its
    // natural sooner (its style, Boom), nine out with a Drone among them between 5:30 and 8:00.
    Opening {
        name: "Motor pool",
        hq: EXPEDITION,
        levels: &[1],
        style: Style::Boom,
        tune: |d| Diff {
            air_at: 210.0,
            tech_at: 120.0,
            mix_over: &[(UnitKind::Scythe, 1, 0.0)],
            first: 330.0,
            first_by: 480.0,
            first_needs: Some(UnitKind::Shrike),
            wave: 9,
            ..d
        },
        until_first: true,
        then: |d| d,
    },
    // Medium, the Expedition: a Sentry mast by its mine, its Lab early and its Portal next once five escorts stand, an
    // Android per two Sellswords and a Rover per three (its Bruisers fewer and later, its Factory and its natural later,
    // the energy saved for it), its top tier from 4:00: seven with an Android out between 7:00 and 10:00.
    Opening {
        name: "Portal",
        hq: EXPEDITION,
        levels: &[1],
        style: Style::Timing,
        tune: |d| Diff {
            towers: &[120.0, 480.0],
            tech_at: 150.0,
            gate_first: true,
            air_at: 540.0,
            expand_shift: d.expand_shift + 120.0,
            tier_at: [240.0, NEVER],
            mix_over: &[
                (UnitKind::Umbra, 2, 0.0),
                (UnitKind::Monolith, 3, 0.0),
                (UnitKind::Bruiser, 8, 600.0),
            ],
            first: 420.0,
            first_by: 600.0,
            first_needs: Some(UnitKind::Umbra),
            wave: 7,
            ..d
        },
        until_first: true,
        then: |d| d,
    },
    // Hard, the Expedition: four Sellswords hired at once from its one Recruiting post, out between 3:30 and 5:00 (its
    // Lab and its masts after them). After that wave, a wave that meets five fighters or more, more than it has left,
    // comes home and returns with eight and a Bruiser (`Diff::recall_at`; its top tier from 5:00 for it), and every
    // wave of its rallies home when visibly outmatched (`Diff::retreat_any`).
    Opening {
        name: "Four sellswords",
        hq: EXPEDITION,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 1,
            towers: &[420.0, 480.0],
            tech_at: 300.0,
            first: 210.0,
            first_by: 300.0,
            wave: 6,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            recall_at: 5,
            recall_wave: 13,
            recall_needs: Some(UnitKind::Bruiser),
            retreat_any: true,
            tier_at: [300.0, NEVER],
            ..d
        },
    },
    // Hard, the Expedition: one Recruiting post, its Factory first at 2:00 and its Lab after it (`Diff::air_first`:
    // Drones first, then a Buggy beside each Sellsword): eight out with a Buggy among them between 5:00 and 6:30.
    Opening {
        name: "Motor pool",
        hq: EXPEDITION,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 1,
            air_first: true,
            air_at: 150.0,
            tech_at: 150.0,
            mix_over: &[(UnitKind::Scythe, 1, 0.0)],
            first: 300.0,
            first_by: 390.0,
            first_needs: Some(UnitKind::Scythe),
            wave: 12,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            retreat_any: true,
            ..d
        },
    },
    // Hard, the Expedition: one Recruiting post, a Sentry mast by its mine, its Lab early and its Portal next once five
    // escorts stand (`Diff::gate_first`), an Android per two Sellswords and a Rover per two (its top tier from 4:00, its
    // Factory and its natural later): five with an Android out between 6:00 and 9:00.
    Opening {
        name: "Portal",
        hq: EXPEDITION,
        levels: &[2],
        style: Style::Timing,
        tune: |d| Diff {
            rax: 1,
            towers: &[100.0, 480.0],
            tech_at: 150.0,
            gate_first: true,
            air_at: 540.0,
            expand_shift: d.expand_shift + 120.0,
            tier_at: [240.0, NEVER],
            mix_over: &[(UnitKind::Umbra, 2, 0.0), (UnitKind::Monolith, 2, 0.0)],
            first: 360.0,
            first_by: 540.0,
            first_needs: Some(UnitKind::Umbra),
            wave: 8,
            ..d
        },
        until_first: true,
        then: |d| Diff {
            retreat_any: true,
            ..d
        },
    },
];

/// Easy's floor: no opening of its sends its first wave before 8:00 (`Diff::first`).
pub const EASY_FIRST_FLOOR: f64 = 480.0;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::{DIFF, HUMANS, StyleDraws, VAEL, styled};

    #[test]
    fn each_people_has_two_openings_at_easy_and_a_draw_picks_each_as_often() {
        for f in [&HUMANS, &VAEL] {
            let rows = Opening::eligible(f.hq, 0);
            assert_eq!(rows.len(), 2, "{}", f.name);
            let mut n = [0; 2];
            for i in 0..1000 {
                let o = Opening::pick(&rows, i as f64 / 1000.0).unwrap();
                n[rows.iter().position(|r| r.name == o.name).unwrap()] += 1;
            }
            assert_eq!(n, [500, 500]);
        }
        assert!(
            Opening::eligible(HUMANS.hq, 3).is_empty(),
            "no rows: a style"
        );
    }

    #[test]
    fn each_medium_opening_has_a_window_from_5_00_to_10_00() {
        for f in [&HUMANS, &VAEL] {
            let rows = Opening::eligible(f.hq, 1);
            assert_eq!(rows.len(), 2, "{}", f.name);
            for o in rows {
                let d = styled(
                    (o.tune)(DIFF[1].for_people(f.hq)),
                    1,
                    o.style,
                    f.ai.mix,
                    &StyleDraws([0.5; 6]),
                );
                assert!(
                    d.first >= 300.0 && d.first_by <= 600.0 && d.first < d.first_by,
                    "{}",
                    o.name
                );
            }
        }
    }

    #[test]
    fn no_easy_opening_leaves_before_8_00() {
        for o in OPENINGS.iter().filter(|o| o.levels.contains(&0)) {
            let f = if o.hq == HUMANS.hq { &HUMANS } else { &VAEL };
            let mix = f.ai.mix;
            let d = styled(
                (o.tune)(DIFF[0].for_people(f.hq)),
                0,
                o.style,
                mix,
                &StyleDraws([0.5; 6]),
            );
            assert!(d.first >= EASY_FIRST_FLOOR, "{}: {}", o.name, d.first);
            assert!(d.first_by >= d.first && d.first_by == NEVER, "{}", o.name);
        }
    }
}
