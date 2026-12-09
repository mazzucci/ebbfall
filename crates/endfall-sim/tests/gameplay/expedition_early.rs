//! The Expedition's first eight minutes at Medium and Hard (Dec 3): its tech openings hold their first wave until it is
//! worth the foe's army, looking first when they have never seen it (`Diff::look_first`) and expecting at least a share
//! of what they hold themselves (`Diff::foe_share`); and its gold goes into its army as it comes, not into a bank: the
//! Medium motor pool takes its natural at saturation (since Dec 9, #509), not in its push (it saved for it with its
//! factories stopped), and its Factory waits for its Buggies rather than buying the cheaper Drone each time
//! (`Diff::mix_waits`).

use super::common::*;
use endfall_sim::world::{LaunchWhy, Slip};

/// Seat 1, an AI of the Expedition at `level` playing `opening`, against an idle Kingdom at seat 0 whose buildings never
/// fall and whose army of `guards` Guards and as many Archers stands at home, on 96x96.
fn against_army(seed: u32, level: usize, opening: &str, guards: usize) -> World {
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, &VAEL],
    );
    assert!(w.set_ai_seats([false, true]));
    assert!(w.set_ai_openings(&[None, Some(opening)]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    // (its army in a group on open ground by its Castle, toward the foe, as at its rally)
    let (bx, by) = w.map.bases[PLAYER as usize];
    let (ex, ey) = w.map.bases[ENEMY as usize];
    let ang = (ey as f64 - by as f64).atan2(ex as f64 - bx as f64);
    let (gx, gy) = (
        bx as f64 + 2.0 + ang.cos() * 8.0,
        by as f64 + 2.0 + ang.sin() * 8.0,
    );
    let foot = w.foot(UnitKind::Trooper);
    let mut spots: Vec<(i32, i32)> = (-6..=6)
        .flat_map(|dy| (-6..=6).map(move |dx| (gx as i32 + dx, gy as i32 + dy)))
        .filter(|&(tx, ty)| w.map.in_map(tx, ty) && w.map.passable(foot, tx, ty))
        .collect();
    spots.sort_by(|a, b| {
        let d = |p: &(i32, i32)| (p.0 as f64 - gx).hypot(p.1 as f64 - gy);
        d(a).total_cmp(&d(b)).then(a.cmp(b))
    });
    spots.truncate(guards * 2);
    for (i, &(tx, ty)) in spots.iter().enumerate() {
        let kind = if i % 2 == 0 {
            UnitKind::Trooper
        } else {
            UnitKind::Lancer
        };
        w.make_unit(
            kind,
            PLAYER,
            (tx as f64 + 0.5) * TILE,
            (ty as f64 + 0.5) * TILE,
        );
    }
    w
}

/// Its first wave: when it left, its armed worth then, and the Kingdom's army's.
fn first_wave(w: &mut World, until: f64) -> Option<(f64, f64, f64)> {
    let worth = |w: &World, team: u8| -> f64 {
        w.units
            .iter()
            .filter(|u| u.team == team && !u.kind.def().worker && u.kind.def().armed())
            .map(|u| u.kind.def().cost[0] as f64)
            .sum()
    };
    while w.time < until {
        w.step();
        w.events.clear();
        if let Some(v) = w.ai_wave_of(ENEMY) {
            let mine: f64 = v
                .iter()
                .filter_map(|&id| w.unit(id))
                .filter(|u| u.kind.def().armed())
                .map(|u| u.kind.def().cost[0] as f64)
                .sum();
            return Some((w.time, mine, worth(w, PLAYER)));
        }
    }
    None
}

#[test]
fn a_tech_opening_s_first_wave_waits_at_home_while_the_foe_s_army_is_worth_more() {
    // A Kingdom army of 1,500 at home: the motor pool's push and the Portal's never reach it by their window's end, so
    // each holds its wave to that end (its window's promise, `Diff::first_by`), where on main the motor pool's went at
    // 5:30 with seven, never having seen it (its all-in clock ran from the game's start).
    for (level, opening, by) in [
        (1, "Motor pool", 480.0),
        (1, "Portal", 600.0),
        (2, "Motor pool", 480.0),
    ] {
        let mut w = against_army(3, level, opening, 12);
        let (t, mine, theirs) = first_wave(&mut w, by + 60.0)
            .unwrap_or_else(|| panic!("{opening} ({level}): a wave by {by}"));
        assert!(
            t >= by - 1.0 && t <= by + 1.0,
            "{opening} ({level}): its first wave at {t:.0}, worth {mine:.0} against {theirs:.0}: held to {by}"
        );
    }
}

#[test]
fn a_tech_opening_s_first_wave_goes_once_it_is_worth_what_it_saw_and_what_an_even_foe_has() {
    // Two Guards and two Archers at home: it looks (it had never seen them), and goes once its wave is worth its level's
    // margin over what it saw and at least a third of what it holds itself, from its window's start and no later than its
    // window's end. (Dec 9, #509, the PM's decision: Medium's Expedition takes its natural at saturation, before its
    // first wave, and a third of what it holds, its second Data center in it, now keeps this wave home to its window's
    // end; before #509 it left before then. Its look and its worth are what stay checked.)
    let (level, opening, by) = (1, "Motor pool", 480.0);
    for seed in [3, 4, 11] {
        let mut w = against_army(seed, level, opening, 2);
        let mut looked = false;
        let mut left = None;
        while w.time < by + 60.0 && left.is_none() {
            w.step();
            w.events.clear();
            looked |= w
                .ai_notes(ENEMY)
                .is_some_and(|n| n.wave == Some(Slip::Looking));
            if let Some(v) = w.ai_wave_of(ENEMY) {
                let mine: f64 = v
                    .iter()
                    .filter_map(|&id| w.unit(id))
                    .filter(|u| u.kind.def().armed())
                    .map(|u| u.kind.def().cost[0] as f64)
                    .sum();
                left = Some((w.time, mine));
            }
        }
        let (t, mine) =
            left.unwrap_or_else(|| panic!("{opening} ({level}), seed {seed}: a wave by {by}"));
        let first = w.tuning(ENEMY).first;
        assert!(
            t >= first && t <= by + 1.0,
            "{opening} ({level}), seed {seed}: at {t:.0}, its window {first}-{by}"
        );
        assert!(looked, "{opening} ({level}), seed {seed}: it looked first");
        assert!(
            mine >= 250.0 * DIFF[level].wave_margin,
            "{opening} ({level}), seed {seed}: worth {mine:.0}, against 250 seen"
        );
        // (and a wave out before its window's end went by its strength check: its margin over what it saw)
        if t < by - 1.0 {
            let check = w.ai_launch_check(ENEMY).expect("its strength checked");
            assert!(
                matches!(check.why, LaunchWhy::Fresh | LaunchWhy::Stale)
                    && check.expected >= 250.0 * DIFF[level].wave_margin
                    && check.mine >= check.expected,
                "{opening} ({level}), seed {seed}: {check:?}"
            );
        }
    }
}

#[test]
fn the_medium_motor_pool_spends_its_gold_on_its_army_by_7_00() {
    // Against Medium's Kingdom, both seat orders: at 6:00 the motor pool's bank is a unit or two (on main it saved some
    // 260 for its natural from 5:30, its factories stopped, as its first wave left), its natural standing or going up
    // beside its main, and by 7:00 its Factory has trained a Buggy (on main its Drones only, the cheaper price coming
    // first every time). (Dec 9, #509, the PM's decision: Medium's Expedition takes its natural at saturation, at about
    // 2:10 here, its units holding half its price meanwhile, not stopped; its Lab comes after it, and its first Buggy at
    // 6:04 to 6:45 on these seeds, where before #509 it had one base and a Buggy at 6:00.)
    let mut banks = Vec::new();
    for seed in 1..=3 {
        for exp in [0u8, 1] {
            let f: [&'static Faction; 2] = if exp == 0 {
                [&VAEL, &HUMANS]
            } else {
                [&HUMANS, &VAEL]
            };
            let mut w = World::with_size(seed, 1, MapKind::Standard, MapSize::square(96), 0, &f);
            assert!(w.set_ai_seats([true, true]));
            let mut names = [None, None];
            names[exp as usize] = Some("Motor pool");
            assert!(w.set_ai_openings(&names));
            run(&mut w, 360);
            banks.push(w.res[exp as usize][0]);
            let bases = w
                .bldgs
                .iter()
                .filter(|b| b.team == exp && b.kind == BldgKind::Conflux)
                .count();
            assert_eq!(
                bases, 2,
                "seed {seed}, seat {exp}: its natural by 6:00, at saturation"
            );
            // (trained by 7:00: one may already have fallen raiding by then)
            let mut buggy = count(&w, exp, UnitKind::Scythe) >= 1;
            while w.time < 420.0 && !buggy {
                w.step();
                buggy = count(&w, exp, UnitKind::Scythe) >= 1;
            }
            assert!(buggy, "seed {seed}, seat {exp}: a Buggy by 7:00");
        }
    }
    let mean = banks.iter().sum::<i32>() as f64 / banks.len() as f64;
    assert!(mean <= 150.0, "its banks at 6:00: {banks:?}");
}
