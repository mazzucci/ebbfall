//! Hard's judgment of what it sees (`data::Wits`, Hard reacts, step 3, Dec 8): a Cavalry and siege that sees a greedy
//! natural switches to its natural timing; a wave turns back before a fight it has seen it would lose; a wave goes for
//! the undefended headquarters before the towered one. Easy and Medium judge none of it.

use super::common::*;

/// Seat 1, a Hard AI of the Kingdom playing `opening`, against an idle Expedition at seat 0 whose buildings never fall,
/// on 96x96.
fn scene(seed: u32, opening: &str) -> World {
    let mut w = World::with_size(
        seed,
        2,
        MapKind::Standard,
        MapSize::square(96),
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

fn run_to(w: &mut World, t: f64) {
    while w.time < t {
        w.step();
        w.events.clear();
    }
}

/// The idle foe's start (its headquarters' middle, in tiles).
fn foe_start(w: &World) -> (f64, f64) {
    let b = w
        .bldgs
        .iter()
        .find(|b| b.team == PLAYER && b.kind.def().hq)
        .unwrap();
    (b.x / 32.0, b.y / 32.0)
}

/// Give the foe a finished, unbreakable headquarters at the expansion nearest its start that is at least 18 tiles off
/// it, and show it to seat 1 with a Balloon of its above it (seen, then known).
fn greedy_natural(w: &mut World) -> Id {
    let (fx, fy) = foe_start(w);
    let (ex, ey) = w
        .map
        .expansions
        .iter()
        .copied()
        .filter(|p| (p.0 - fx).hypot(p.1 - fy) > 18.0)
        .min_by(|p, q| {
            (p.0 - fx)
                .hypot(p.1 - fy)
                .total_cmp(&(q.0 - fx).hypot(q.1 - fy))
        })
        .unwrap();
    let id = w.make_building(VAEL.hq, PLAYER, ex as i32, ey as i32, true);
    if let Some(b) = w.bldgs.iter_mut().find(|b| b.id == id) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w.make_unit(
        UnitKind::Observer,
        ENEMY,
        ex * 32.0 + 32.0,
        ey * 32.0 + 32.0,
    );
    id
}

#[test]
fn easy_and_medium_judge_nothing_and_hard_does() {
    for level in [0, 1] {
        for f in [&HUMANS, &VAEL] {
            let w = DIFF[level].for_people(f.hq).wits;
            assert_eq!(
                (
                    w.soft_within,
                    w.turn_back,
                    w.gate_seen,
                    w.home_floor,
                    w.hold_coming,
                    w.worker_scout
                ),
                (0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
                "level {level}, {}",
                f.name
            );
            assert!(w.switch.is_empty());
        }
    }
    for level in [2, 3] {
        let w = DIFF[level].wits;
        assert!(
            w.soft_within > 0.0 && w.turn_back > 0.0 && w.home_floor > 0.0,
            "level {level}"
        );
    }
}

#[test]
fn hard_no_longer_switches_to_its_natural_timing() {
    // (off since Dec 9, phase 4, until the Hard Kingdom pass: the timing won 0 of 13 games against Hard's Expedition)
    for level in [2, 3] {
        assert!(
            DIFF[level]
                .wits
                .switch
                .iter()
                .all(|s| s.to != "Natural timing")
        );
    }
}

#[test]
#[ignore = "Natural timing switch off until the Hard Kingdom pass (Dec 9)"]
fn a_cavalry_and_siege_that_sees_a_greedy_natural_switches_to_its_natural_timing() {
    let mut plain = scene(1, "Cavalry and siege");
    let mut greedy = scene(1, "Cavalry and siege");
    run_to(&mut plain, 240.0);
    run_to(&mut greedy, 240.0);
    greedy_natural(&mut greedy);
    run_to(&mut plain, 300.0);
    run_to(&mut greedy, 300.0);
    assert_eq!(plain.ai_opening(ENEMY), Some("Cavalry and siege"));
    assert_eq!(greedy.ai_opening(ENEMY), Some("Natural timing"));
    let d = greedy.tuning(ENEMY);
    assert!(d.first >= 450.0 && d.first_by <= 570.0, "out 7:30-9:30");
    assert_eq!(d.tech_at, NEVER, "no tech before it");
    // (and its first wave in that window)
    let mut out = None;
    while greedy.time < 600.0 && out.is_none() {
        greedy.step();
        greedy.events.clear();
        if greedy.ai_wave_of(ENEMY).is_some() {
            out = Some(greedy.time);
        }
    }
    let t = out.expect("its timing out by 10:00");
    assert!((450.0..=571.0).contains(&t), "out at {t:.0}");
}

#[test]
fn a_wave_turns_back_before_a_fight_it_has_seen_it_would_lose() {
    let mut w = scene(2, "Vanguard");
    while w.time < 420.0 && w.ai_wave_of(ENEMY).is_none() {
        w.step();
        w.events.clear();
    }
    let wave = w.ai_wave_of(ENEMY).expect("its Vanguard out").to_vec();
    let t = w.time + 8.0;
    run_to(&mut w, t);
    // (a big company of the foe's just short of contact, ahead of its wave, in sight of a Balloon of its)
    let (fx, fy) = foe_start(&w);
    let at: Vec<(f64, f64)> = wave
        .iter()
        .filter_map(|&id| w.unit(id))
        .map(|u| (u.x, u.y))
        .collect();
    assert!(!at.is_empty());
    let n = at.len() as f64;
    let (mx, my) = at
        .iter()
        .fold((0.0, 0.0), |(x, y), p| (x + p.0 / n, y + p.1 / n));
    let (dx, dy) = (fx * 32.0 - mx, fy * 32.0 - my);
    let len = dx.hypot(dy);
    // (7 tiles past its front-most unit along its way: outside contact, within its reach of its middle)
    let front = at
        .iter()
        .map(|p| ((p.0 - mx) * dx + (p.1 - my) * dy) / len)
        .fold(0.0, f64::max);
    let ahead = front + 7.0 * 32.0;
    let (sx, sy) = (mx + dx / len * ahead, my + dy / len * ahead);
    for i in 0..24 {
        w.make_unit(
            UnitKind::Prism,
            PLAYER,
            sx + (i % 6) as f64 * 20.0,
            sy + (i / 6) as f64 * 20.0,
        );
    }
    w.make_unit(UnitKind::Observer, ENEMY, sx, sy);
    let until = w.time + 3.0;
    run_to(&mut w, until);
    assert!(w.ai_wave_of(ENEMY).is_none(), "its wave turned back");
    assert_eq!(
        w.ai_notes(ENEMY).and_then(|n| n.ended),
        Some(endfall_sim::world::WaveEnd::Outmatched)
    );
}

/// Seat 1, Hard's Expedition (playing `opening` when forced, else its own draw), against an idle Kingdom at seat 0
/// whose buildings never fall, on 96x96.
fn hard_expedition(seed: u32, opening: Option<&str>) -> World {
    let mut w = World::with_size(
        seed,
        2,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, &VAEL],
    );
    assert!(w.set_ai_seats([false, true]));
    if let Some(o) = opening {
        assert!(w.set_ai_openings(&[None, Some(o)]));
    }
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

/// `hard_expedition` whose idle Kingdom took its natural at 3:00: the world at 3:00.
fn greedy_natural_at_three(seed: u32, opening: Option<&str>) -> World {
    let mut w = hard_expedition(seed, opening);
    run_to(&mut w, 180.0);
    let (fx, fy) = foe_start(&w);
    let (ex, ey) = w
        .map
        .expansions
        .iter()
        .copied()
        .filter(|p| (p.0 - fx).hypot(p.1 - fy) > 18.0)
        .min_by(|p, q| {
            (p.0 - fx)
                .hypot(p.1 - fy)
                .total_cmp(&(q.0 - fx).hypot(q.1 - fy))
        })
        .unwrap();
    let id = w.make_building(HUMANS.hq, PLAYER, ex as i32, ey as i32, true);
    if let Some(b) = w.bldgs.iter_mut().find(|b| b.id == id) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

#[test]
fn a_motor_pool_whose_drone_sees_a_greedy_natural_switches_to_its_buggy_timing() {
    // Seat 1, Hard's Expedition playing its motor pool, against an idle Kingdom at seat 0 that took its natural at 3:00:
    // its own Drone looks at the natural (no worker sent), it switches to its Buggy timing, and goes between 8:00 and
    // 9:00 with Buggies only, Factories three.
    let mut w = greedy_natural_at_three(1, Some("Motor pool"));
    let far_worker = |w: &World| {
        let (hx, hy) = w
            .bldgs
            .iter()
            .find(|b| b.team == ENEMY && b.kind.def().hq)
            .map(|b| (b.x, b.y))
            .unwrap();
        w.units.iter().any(|u| {
            u.team == ENEMY && u.kind.def().worker && (u.x - hx).hypot(u.y - hy) > 40.0 * 32.0
        })
    };
    let mut wandered = false;
    while w.time < 360.0 {
        w.step();
        w.events.clear();
        // (past its early scout's trip, no worker away looking)
        wandered |= w.time > 150.0 && far_worker(&w);
    }
    assert!(!wandered, "no worker sent to look before its first wave");
    assert_eq!(w.ai_opening(ENEMY), Some("Buggy timing"));
    let mut wave = None;
    while w.time < 600.0 && wave.is_none() {
        w.step();
        w.events.clear();
        if let Some(v) = w.ai_wave_of(ENEMY) {
            let kinds: Vec<UnitKind> = v
                .iter()
                .filter_map(|&id| w.unit(id))
                .map(|u| u.kind)
                .collect();
            wave = Some((w.time, kinds));
        }
    }
    let (t, kinds) = wave.expect("its Buggies out by 10:00");
    assert!((480.0..=541.0).contains(&t), "out at {t:.0}");
    let buggies = kinds.iter().filter(|&&k| k == UnitKind::Scythe).count();
    assert!(buggies >= 10, "{kinds:?}");
    assert!(
        !kinds.contains(&UnitKind::Shrike) || buggies * 2 > kinds.len(),
        "{kinds:?}"
    );
    let factories = w
        .bldgs
        .iter()
        .filter(|b| b.team == ENEMY && b.kind == BldgKind::Kiln)
        .count();
    assert!(factories >= 2, "Factories: {factories}");
}

#[test]
fn the_opening_drawn_at_the_start_replays_a_switch_by_itself() {
    // A recorded game names the opening each AI seat drew at its first turn (`Game::aiOpenings`), not the one it ended on:
    // forced at the start of a replay (`setAiOpening`), it plays the same game, the switch again by itself.
    let drew_motor_pool = |seed| {
        let mut w = hard_expedition(seed, None);
        run_to(&mut w, 2.0);
        w.ai_drawn_opening(ENEMY) == Some("Motor pool")
    };
    // (cheap: the seat's draw at its first turn, from the match's seeds alone)
    let seeds: Vec<u32> = (1..=40).filter(|&s| drew_motor_pool(s)).take(3).collect();
    assert!(
        !seeds.is_empty(),
        "a seed whose Hard Expedition draws its motor pool"
    );
    let mut switched = 0;
    for seed in seeds {
        let mut drawn = greedy_natural_at_three(seed, None);
        run_to(&mut drawn, 360.0);
        assert_eq!(
            drawn.ai_drawn_opening(ENEMY),
            Some("Motor pool"),
            "seed {seed}"
        );
        let mut forced = greedy_natural_at_three(seed, drawn.ai_drawn_opening(ENEMY));
        run_to(&mut forced, 360.0);
        assert_eq!(forced.state_hash(), drawn.state_hash(), "seed {seed}");
        assert_eq!(
            forced.ai_opening(ENEMY),
            drawn.ai_opening(ENEMY),
            "seed {seed}"
        );
        assert_eq!(
            forced.ai_drawn_opening(ENEMY),
            Some("Motor pool"),
            "seed {seed}"
        );
        if drawn.ai_opening(ENEMY) == Some("Buggy timing") {
            switched += 1;
        }
    }
    assert!(
        switched > 0,
        "a drawn motor pool switched to its Buggy timing"
    );
}
