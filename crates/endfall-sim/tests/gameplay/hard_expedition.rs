//! Hard's Expedition follows its drawn opening (the AI rework, step 3): each of its three openings (`data::opening`)
//! reaches the army it is built for and sends it in its window, and the Sellswords' recall (`Diff::recall_at`) brings a
//! wave that meets more fighters than it has left home, to return bigger with a Bruiser; the motor pool waits for its
//! Buggies (`Diff::mix_waits`).

use super::common::*;

/// The Hard Expedition openings: the window its first wave leaves in (s), and the units its wave must hold.
const OPENINGS: [(&str, (f64, f64)); 3] = [
    // (Dec 10, the Hard Kingdom pass: its press out between 5:00 and 6:30, 3:30 and 5:00 before; the PM approved the
    // retiming; it stays held out of Hard's draw, `data::HELD`)
    ("Four sellswords", (300.0, 390.0)),
    ("Motor pool", (390.0, 480.0)),
    ("Portal", (360.0, 540.0)),
];

/// Seat 1, a Hard AI of the Expedition playing `opening`, against an idle Kingdom at seat 0 whose buildings never
/// fall, on 96x96.
fn against_idle(seed: u32, opening: &str) -> World {
    let mut w = World::with_size(
        seed,
        2,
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
    w
}

/// Its first wave: when it left and the kinds of its units.
fn first_wave(w: &mut World, until: f64) -> Option<(f64, Vec<UnitKind>)> {
    while w.time < until {
        w.step();
        w.events.clear();
        if let Some(v) = w.ai_wave_of(ENEMY) {
            let kinds = v
                .iter()
                .filter_map(|&id| w.unit(id))
                .map(|u| u.kind)
                .collect();
            return Some((w.time, kinds));
        }
    }
    None
}

#[test]
fn each_hard_expedition_opening_reaches_its_army_and_leaves_in_its_window() {
    for seed in [1, 2] {
        for (opening, (from, by)) in OPENINGS {
            let mut w = against_idle(seed, opening);
            let (t, kinds) = first_wave(&mut w, by + 60.0)
                .unwrap_or_else(|| panic!("{opening} (seed {seed}): a wave by {by}"));
            assert_eq!(w.ai_opening(ENEMY), Some(opening));
            assert!(
                t >= from && t <= by + 1.0,
                "{opening} (seed {seed}): its first wave at {t:.0}, its window {from}-{by}"
            );
            let n = |k: UnitKind| kinds.iter().filter(|&&x| x == k).count();
            match opening {
                // (four Sellswords, hired at once)
                "Four sellswords" => assert!(n(UnitKind::Prism) >= 4, "{opening}: {kinds:?}"),
                // (its machines: a Buggy, its Factory's Drones beside it)
                "Motor pool" => assert!(n(UnitKind::Scythe) >= 1, "{opening}: {kinds:?}"),
                // (the Portal's elite: its Android, or a Rover)
                _ => assert!(
                    n(UnitKind::Umbra) + n(UnitKind::Monolith) >= 1,
                    "{opening}: {kinds:?}"
                ),
            }
            // (nothing of its at the foe before its window: its raiders neither)
            let hostile = w.ai_hands(ENEMY).unwrap().first_hostile as f64 / TPS as f64;
            assert!(
                hostile == 0.0 || hostile >= from,
                "{opening} (seed {seed}): an order at the foe at {hostile:.0}"
            );
        }
    }
}

#[test]
fn four_sellswords_meeting_more_fighters_come_home_and_return_with_eight_and_a_bruiser() {
    let mut w = against_idle(1, "Four sellswords");
    let (_, kinds) = first_wave(&mut w, 360.0).expect("its four out");
    assert!(kinds.len() >= 4, "{kinds:?}");
    let wave = w.ai_wave_of(ENEMY).unwrap().to_vec();
    // (on its way: eight Guards of the foe's stand in its path, in its sight; six until Dec 10, the Hard Kingdom pass,
    // when its press grew from four Sellswords to six: eight are more than its wave again)
    for _ in 0..10 * TPS {
        w.step();
        w.events.clear();
    }
    let lead = wave
        .iter()
        .find_map(|&id| w.unit(id))
        .map(|u| (u.x, u.y))
        .unwrap();
    let guards: Vec<Id> = (0..8)
        .map(|i| {
            w.make_unit(
                UnitKind::Trooper,
                PLAYER,
                lead.0 + 40.0 + i as f64 * 12.0,
                lead.1 + 20.0,
            )
        })
        .collect();
    w.recalc_supply(PLAYER);
    let mut recalled = false;
    for _ in 0..3 * TPS {
        w.step();
        w.events.clear();
        if w.ai_wave_of(ENEMY).is_none() {
            recalled = true;
            break;
        }
    }
    let recalled_at = w.time;
    assert!(recalled, "eight fighters, more than its six: home");
    // (they go home once its hands carry the order out: a move, not a fight)
    let mut home = 0;
    for _ in 0..2 * TPS {
        w.step();
        w.events.clear();
        home = home.max(
            wave.iter()
                .filter_map(|&id| w.unit(id))
                .filter(|u| matches!(u.task, Task::Move { .. }))
                .count(),
        );
    }
    assert!(home >= 1, "its survivors walk home");
    for g in guards {
        w.damage(g, 1e9, None);
    }
    // Its next wave: eight at least, a Bruiser among them, or it waited its `all_in_after` for one (its Factory first
    // since Dec 3, its Lab and its Bruiser after it: against this foe, who loses nothing, its line's growth calls for more
    // Recruiting posts first).
    let (t, kinds) = first_wave(&mut w, 900.0).expect("a next wave");
    let bruisers = kinds.iter().filter(|&&k| k == UnitKind::Bruiser).count();
    let waited = t >= recalled_at + w.tuning(ENEMY).all_in_after - 1.0;
    assert!(
        kinds.len() >= 8 && (bruisers >= 1 || waited),
        "its return at {t:.0}: {kinds:?}"
    );
}

#[test]
fn the_hard_motor_pool_waits_for_its_buggy_when_its_drones_fall() {
    // (`Diff::mix_waits`: once a Drone stands, its Factory waits for its Buggy's price instead of buying a cheaper Drone;
    // until Dec 4 the Drone's price came first whenever its bank fell short, and Drones lost in a fight came back as Drones)
    for seed in [1, 2, 3] {
        let mut w = against_idle(seed, "Motor pool");
        // (its scene 45 s later since Dec 9, phase 4: Hard's Expedition takes its natural at saturation before its push,
        // so its Drones come about 45 s later; 5:45, 5:50 and 6:05 before)
        while w.time < 390.0 {
            w.step();
            w.events.clear();
        }
        // (its Drones fall to two, its bank to 70: a Drone's price, not a Buggy's)
        let gone: Vec<Id> = w
            .units
            .iter()
            .filter(|u| u.team == ENEMY && u.kind == UnitKind::Shrike)
            .map(|u| u.id)
            .skip(2)
            .collect();
        assert!(!gone.is_empty(), "seed {seed}: Drones by 6:30");
        // Start with a Buggy due and an empty Factory. An order from before the losses
        // says nothing about what the Factory chooses after them.
        w.units
            .retain(|u| !gone.contains(&u.id) && !(u.team == ENEMY && u.kind == UnitKind::Scythe));
        let factory = w
            .bldgs
            .iter()
            .find(|b| b.team == ENEMY && b.kind == BldgKind::Kiln && b.done)
            .unwrap()
            .id;
        while !w.bldg(factory).unwrap().queue.is_empty() {
            w.cancel_queue(factory, 0);
        }
        w.recalc_supply(ENEMY);
        while w.time < 395.0 {
            w.res[ENEMY as usize][0] = 70;
            w.step();
            w.events.clear();
            assert!(
                w.bldg(factory).unwrap().queue.is_empty(),
                "seed {seed}: wait for the Buggy"
            );
        }
        w.res[ENEMY as usize][0] = 1000;
        while w.time < 410.0 && w.bldg(factory).unwrap().queue.is_empty() {
            w.step();
            w.events.clear();
        }
        assert_eq!(
            w.bldg(factory).unwrap().queued_kinds().next(),
            Some(&UnitKind::Scythe),
            "seed {seed}: the first order after the losses"
        );
    }
}

#[test]
fn the_hard_portal_raises_a_sentry_mast_by_its_natural_as_it_goes_up() {
    // (Dec 10, the Hard Kingdom pass: its early natural stood bare against the Kingdom's Vanguard and Archer company;
    // `Spend::base_towers`, a third mast in all)
    let mut w = against_idle(1, "Portal");
    let (sx, sy) = w.map.bases[ENEMY as usize];
    let start = ((sx as f64 + 2.0) * TILE, (sy as f64 + 2.0) * TILE);
    let natural = |w: &World| {
        w.bldgs
            .iter()
            .find(|b| {
                b.team == ENEMY
                    && b.kind == BldgKind::Conflux
                    && (b.x - start.0).hypot(b.y - start.1) > 8.0 * TILE
            })
            .map(|b| (b.x, b.y))
    };
    while natural(&w).is_none() && w.time < 900.0 {
        w.step();
        w.events.clear();
    }
    let (nx, ny) = natural(&w).expect("its natural by 15:00");
    let placed = w.time;
    let mast = |w: &World| {
        w.bldgs.iter().any(|b| {
            b.team == ENEMY && b.kind == BldgKind::Ward && (b.x - nx).hypot(b.y - ny) < 12.0 * TILE
        })
    };
    while !mast(&w) && w.time < placed + 90.0 {
        w.step();
        w.events.clear();
    }
    assert!(mast(&w), "a mast by its natural within 90 s of {placed:.0}");
    let masts = w
        .bldgs
        .iter()
        .filter(|b| b.team == ENEMY && b.kind == BldgKind::Ward)
        .count();
    assert!(masts <= 3, "its masts: {masts}");
}
