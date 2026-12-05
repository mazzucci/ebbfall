//! Hard's Kingdom follows its drawn opening (the AI rework, step 3b): each of its four openings (`data::opening`) reaches
//! the army it is built for and sends it in its window, nothing of its at the foe before then; the Castle watch builds its
//! Watchtower before its Blacksmith (`Diff::towers_first`) and saves for its natural from 8:00 on 96, the Vanguard and the
//! Archer company from 9:00 there.

use super::common::*;

/// Hard's Kingdom openings, by name.
fn openings() -> Vec<&'static str> {
    OPENINGS
        .iter()
        .filter(|o| o.hq == HUMANS.hq && o.levels.contains(&2))
        .map(|o| o.name)
        .collect()
}

/// Seat 1, a Hard AI of the Kingdom playing `opening`, against an idle Expedition at seat 0 whose buildings never fall,
/// on `size`.
fn against_idle(seed: u32, opening: &str, size: i32) -> World {
    let mut w = World::with_size(
        seed,
        2,
        MapKind::Standard,
        MapSize::square(size),
        0,
        &[&VAEL, &HUMANS],
    );
    assert!(w.set_ai_seats([false, true]));
    assert!(w.set_ai_openings(&[None, Some(opening)]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

/// A first wave: when it left and the kinds of its units.
type Wave = Option<(f64, Vec<UnitKind>)>;

/// Its first wave; its opening's window (its tuning's `first` to `first_by`) and the unit its push waits for, read at its
/// first turn.
fn first_wave(w: &mut World, until: f64) -> (Wave, (f64, f64), Option<UnitKind>) {
    let mut window = (0.0, 0.0);
    let mut needs = None;
    while w.time < until {
        w.step();
        w.events.clear();
        if window.1 == 0.0 && w.ai_turns()[ENEMY as usize] > 0 {
            let d = w.tuning(ENEMY);
            window = (d.first, d.first_by);
            needs = d.first_needs;
        }
        if let Some(v) = w.ai_wave_of(ENEMY) {
            let kinds = v
                .iter()
                .filter_map(|&id| w.unit(id))
                .map(|u| u.kind)
                .collect();
            return (Some((w.time, kinds)), window, needs);
        }
    }
    (None, window, needs)
}

#[test]
fn hard_s_kingdom_draws_one_of_four_openings() {
    let rows = openings();
    assert_eq!(rows.len(), 4, "{rows:?}");
    for o in [
        "Vanguard",
        "Archer company",
        "Cavalry and siege",
        "Castle watch",
    ] {
        assert!(rows.contains(&o), "{o}");
    }
}

#[test]
fn each_hard_kingdom_opening_reaches_its_army_and_leaves_in_its_window() {
    for size in [96, 128] {
        for seed in [1, 2] {
            for opening in openings() {
                let mut w = against_idle(seed, opening, size);
                let (wave, (from, by), needs) = first_wave(&mut w, 900.0);
                let (t, kinds) = wave
                    .unwrap_or_else(|| panic!("{opening} (seed {seed}, {size}): a wave by {by}"));
                assert_eq!(w.ai_opening(ENEMY), Some(opening));
                assert!(
                    t >= from && t <= by + 1.0,
                    "{opening} (seed {seed}, {size}): its first wave at {t:.0}, its window {from}-{by}"
                );
                let n = |k: UnitKind| kinds.iter().filter(|&&x| x == k).count();
                // (its push's unit among them, or it waited for it to its window's end: the Castle watch's Ballista
                // most often comes after its push)
                if let Some(k) = needs {
                    assert!(
                        n(k) >= 1 || t >= by - 1.0,
                        "{opening} (seed {seed}, {size}): at {t:.0}, {kinds:?}"
                    );
                }
                assert!(
                    kinds.len() >= 10,
                    "{opening} (seed {seed}, {size}): {kinds:?}"
                );
                match opening {
                    // (a company of Guards and Archers)
                    "Vanguard" => assert!(
                        n(UnitKind::Trooper) >= 3 && n(UnitKind::Lancer) >= 3,
                        "{opening}: {kinds:?}"
                    ),
                    // (its Archers, a Guard or two among them)
                    "Archer company" => {
                        assert!(n(UnitKind::Lancer) >= 10, "{opening}: {kinds:?}")
                    }
                    _ => {}
                }
                // (nothing of its at the foe before its window: its raiders, scouts and hunters neither)
                let hostile = w.ai_hands(ENEMY).unwrap().first_hostile as f64 / TPS as f64;
                assert!(
                    hostile == 0.0 || hostile >= from,
                    "{opening} (seed {seed}, {size}): an order at the foe at {hostile:.0}"
                );
            }
        }
    }
}

#[test]
fn the_castle_watch_raises_its_watchtower_by_3_30_before_its_blacksmith() {
    // (`Diff::towers_first`: before it, its two Barracks spending as the gold came, its first Watchtower waited on its
    // Blacksmith's 300 and came at 7:00)
    for seed in [1, 2] {
        let mut w = against_idle(seed, "Castle watch", 96);
        let first = |w: &World, k: BldgKind| {
            w.bldgs
                .iter()
                .filter(|b| b.team == ENEMY && b.kind == k)
                .map(|b| b.id)
                .min()
        };
        while w.time < 210.0 {
            w.step();
            w.events.clear();
        }
        let (tower, forge) = (first(&w, BldgKind::Turret), first(&w, BldgKind::Forge));
        assert!(tower.is_some(), "seed {seed}: a Watchtower by 3:30");
        assert!(
            forge.is_none_or(|f| tower < Some(f)),
            "seed {seed}: placed before its Blacksmith"
        );
    }
}

#[test]
fn the_castle_watch_saves_for_its_natural_from_8_00_on_96() {
    // (from 7:00 until Dec 4, its level's: its factories stopped for the Castle as the Expedition's machines came, its
    // Blacksmith waited, its push went at 9:00 without a Ballista, and it won 26% of its games on 96 against Hard's
    // Expedition, 62% on 128, where its natural is due at 10:00; the forced-opening harness, 12 seeds)
    for seed in [1, 2] {
        let mut w = against_idle(seed, "Castle watch", 96);
        let mut first = None;
        while w.time < 540.0 && first.is_none() {
            w.step();
            w.events.clear();
            if w.ai_notes(ENEMY).is_some_and(|n| n.spend.saving) {
                first = Some(w.time);
            }
        }
        let t = first.unwrap_or_else(|| panic!("seed {seed}: saving for its natural by 9:00"));
        assert!(
            t >= 480.0,
            "seed {seed}: saving from {t:.0}, not before 8:00"
        );
    }
}

#[test]
fn the_vanguard_and_the_archer_company_save_for_their_natural_from_9_00_on_96() {
    // (Dec 5, tech paying in time: at its level's 7:00 Hard's Kingdom won 38% of its games on 96 against Hard's
    // Expedition, these two openings some 20%, their Castle going up as the Expedition's machines came; 47% with both
    // at 9:00, the lab, seeds 101 to 160. On bigger maps their natural stays at the level's 10:00)
    for opening in ["Vanguard", "Archer company"] {
        for seed in [1, 2] {
            let mut w = against_idle(seed, opening, 96);
            // (its second Castle's site: placed once due, never before)
            let mut placed = None;
            while w.time < 840.0 && placed.is_none() {
                w.step();
                w.events.clear();
                let cores = w
                    .bldgs
                    .iter()
                    .filter(|b| b.team == ENEMY && b.kind == BldgKind::Core)
                    .count();
                if cores >= 2 {
                    placed = Some(w.time);
                }
            }
            let t = placed
                .unwrap_or_else(|| panic!("{opening} (seed {seed}): its natural placed by 14:00"));
            assert!(
                t >= 540.0,
                "{opening} (seed {seed}): its natural placed at {t:.0}, not before 9:00"
            );
        }
    }
}
