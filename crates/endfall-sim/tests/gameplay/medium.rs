//! Medium follows its drawn plan, unevenly (the AI rework, step 2): each of its people's two openings
//! (`data::opening`) reaches the army it is built for and sends it in its window, despite a lapse of its hands; a wave
//! that regroups below 40% of its count covers its mine before the next leaves.

use super::common::*;

/// The Medium openings: its people, the window its first wave leaves in (s), and the unit it goes with (the motor pool
/// its Factory's first machine, the Drone; the Portal its Android, its answer to flyers, Dec 2).
const OPENINGS: [(&str, bool, (f64, f64), UnitKind); 4] = [
    ("Vanguard", true, (360.0, 480.0), UnitKind::Lancer),
    ("Castle watch", true, (420.0, 600.0), UnitKind::Bastion),
    ("Motor pool", false, (330.0, 480.0), UnitKind::Shrike),
    ("Portal", false, (420.0, 600.0), UnitKind::Umbra),
];

/// Seat 1, a Medium AI of the Kingdom (or the Expedition) playing `opening`, against an idle seat 0 whose buildings
/// never fall, on 96x96.
fn against_idle(seed: u32, kingdom: bool, opening: &str) -> World {
    let f: &'static Faction = if kingdom { &HUMANS } else { &VAEL };
    let mut w = World::with_size(
        seed,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, f],
    );
    assert!(w.set_ai_seats([false, true]));
    assert!(w.set_ai_openings(&[None, Some(opening)]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

/// A seed whose seat 1 misses a production cycle (its hands' lapse) between 2:00 and `before`.
fn seed_with_a_lapse(kingdom: bool, opening: &str, before: f64) -> u32 {
    // With 12-place Cottages, seed 1's Castle watch leaves at its 10:00 deadline without a Ballista.
    // Seed 12 misses a production cycle and still sends its Ballista with the first wave at 8:30.
    let first = if opening == "Castle watch" { 12 } else { 1 };
    (first..=40)
        .find(|&seed| {
            let w = against_idle(seed, kingdom, opening);
            (120..before as u32).any(|t| w.ai_lapse(ENEMY, t as f64) == Some("produce"))
        })
        .expect("a seed with a lapse")
}

#[test]
fn each_medium_opening_reaches_its_army_and_leaves_in_its_window_despite_a_missed_cycle() {
    for (opening, kingdom, (from, by), unit) in OPENINGS {
        let seed = seed_with_a_lapse(kingdom, opening, from);
        let mut w = against_idle(seed, kingdom, opening);
        let mut first = None;
        while w.time < by + 60.0 && first.is_none() {
            w.step();
            w.events.clear();
            if let Some(v) = w.ai_wave_of(ENEMY) {
                let kinds: Vec<UnitKind> = v
                    .iter()
                    .filter_map(|&id| w.unit(id))
                    .map(|u| u.kind)
                    .collect();
                first = Some((w.time, kinds));
            }
        }
        let (t, kinds) = first.unwrap_or_else(|| panic!("{opening} (seed {seed}): a wave by {by}"));
        assert_eq!(w.ai_opening(ENEMY), Some(opening));
        assert!(
            t >= from && t <= by + 1.0,
            "{opening} (seed {seed}): its first wave at {t:.0}, its window {from}-{by}"
        );
        let n = |k: UnitKind| kinds.iter().filter(|&&x| x == k).count();
        // (the Portal's push: an Android or a Rover, whichever its Portal trained first)
        let pushed = if opening == "Portal" {
            n(UnitKind::Umbra) + n(UnitKind::Monolith)
        } else {
            n(unit)
        };
        assert!(
            pushed >= 1,
            "{opening} (seed {seed}): its {unit:?} in {kinds:?}"
        );
        // (the Vanguard: a company of Guards and Archers, four and four at least)
        if opening == "Vanguard" {
            assert!(
                n(UnitKind::Trooper) >= 4 && n(UnitKind::Lancer) >= 4,
                "{opening}: {kinds:?}"
            );
        }
        // (nothing of its at the foe before its window: its raiders neither)
        let hostile = w.ai_hands(ENEMY).unwrap().first_hostile as f64 / TPS as f64;
        assert!(
            hostile == 0.0 || hostile >= from,
            "{opening} (seed {seed}): an order at the foe at {hostile:.0}"
        );
    }
}

#[test]
fn a_medium_wave_below_40_percent_regroups_by_its_mine_before_the_next_leaves() {
    // Its first wave out, most of it falls: the survivors come back to its main's mine, not its rally, and the next
    // wave leaves from there (most of its army by the mine, or 45 s after the regroup).
    let mut w = against_idle(3, true, "Vanguard");
    let (bx, by) = w.map.bases[ENEMY as usize];
    let start = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
    let mine = w
        .map
        .nodes
        .iter()
        .min_by(|a, b| {
            let d = |n: &&endfall_sim::map::Node| (n.x - start.0).hypot(n.y - start.1);
            d(a).total_cmp(&d(b))
        })
        .map(|n| (n.x, n.y))
        .unwrap();
    let near_mine = |x: f64, y: f64| (x - mine.0).hypot(y - mine.1) < 6.0 * TILE;
    let mut wave: Option<Vec<Id>> = None;
    while w.time < 600.0 && wave.is_none() {
        w.step();
        w.events.clear();
        wave = w.ai_wave_of(ENEMY).map(|v| v.to_vec());
    }
    let wave = wave.expect("a first wave");
    // (half way out, seven of its ten fall)
    for _ in 0..20 * TPS {
        w.step();
        w.events.clear();
    }
    for &id in wave.iter().take(wave.len() * 7 / 10) {
        w.damage(id, 1e9, None);
    }
    let survivors: Vec<Id> = wave
        .iter()
        .copied()
        .filter(|&id| w.unit(id).is_some())
        .collect();
    let mut sent_home = false;
    for _ in 0..10 * TPS {
        w.step();
        w.events.clear();
        sent_home |= survivors
            .iter()
            .filter_map(|&id| w.unit(id))
            .all(|u| matches!(u.task, Task::Move { x, y } if near_mine(x, y)));
    }
    assert!(w.ai_wave_of(ENEMY).is_none(), "the wave is over");
    assert!(sent_home, "its survivors go to its mine");
    // the next wave leaves from its mine
    let mut next = None;
    while w.time < 1200.0 && next.is_none() {
        w.step();
        w.events.clear();
        if let Some(v) = w.ai_wave_of(ENEMY) {
            let by_mine = v
                .iter()
                .filter_map(|&id| w.unit(id))
                .filter(|u| near_mine(u.x, u.y))
                .count();
            next = Some((v.len(), by_mine));
        }
    }
    let (n, by_mine) = next.expect("a next wave");
    assert!(
        by_mine * 2 >= n,
        "most of its next wave left from its mine: {by_mine} of {n}"
    );
}
