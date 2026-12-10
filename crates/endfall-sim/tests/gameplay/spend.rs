//! How the AI spends early (Dec 8, `data::Spend`, ai/spend.rs): on Hard and Brutal, another producer of a kind once its
//! own have been kept busy with gold piling up, in place of its schedule's clock (a second Portal); at Medium and Hard,
//! the Expedition's natural at its home field's saturation once its first wave has gone, its workers trained for it.
//! Long-distance mining (surplus workers on a near field until the natural stands, home after it or a raid) and the tech
//! building's hold ramped to all of its price are a plan's (`World::set_ai_plans`): on no level, they cost the Kingdom
//! its games. Easy spends as before.

use super::common::*;

/// Seat 1, an AI of `level` playing `people`, against an idle seat 0 of the other people whose buildings never fall, on
/// a 96x96 or 128x128 Standard map.
fn scene(seed: u32, level: usize, people: &'static Faction, size: i32) -> World {
    let foe: &'static Faction = if std::ptr::eq(people, &HUMANS) {
        &VAEL
    } else {
        &HUMANS
    };
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::square(size),
        0,
        &[foe, people],
    );
    assert!(w.set_ai_seats([false, true]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

fn step(w: &mut World) {
    w.step();
    w.events.clear();
}

fn hqs(w: &World, team: u8, done: bool) -> usize {
    w.bldgs
        .iter()
        .filter(|b| b.team == team && b.kind.def().hq && (b.done || !done))
        .count()
}

fn workers(w: &World, team: u8) -> usize {
    harvesters(w, team).len()
}

/// The workers of `team` gathering at a mine with no finished headquarters of theirs within 12 tiles: mining far.
fn far_miners(w: &World, team: u8) -> Vec<(Id, Id)> {
    let homes: Vec<(f64, f64)> = w
        .bldgs
        .iter()
        .filter(|b| b.team == team && b.kind.def().hq && b.done)
        .map(|b| (b.x, b.y))
        .collect();
    w.units
        .iter()
        .filter(|u| u.team == team && u.kind.def().worker)
        .filter_map(|u| match u.task {
            Task::Gather { node, .. } => w.map.node(node).map(|n| (u.id, n)),
            _ => None,
        })
        .filter(|(_, n)| {
            !homes
                .iter()
                .any(|&(x, y)| (n.x - x).hypot(n.y - y) < 12.0 * TILE)
        })
        .map(|(u, n)| (u, n.id))
        .collect()
}

/// Seat 1's tuning at `level` for its people with a plan's changes (`World::set_ai_plans`, the lab's: the rules a level
/// leaves off).
fn plan_of(level: usize, people: &'static Faction, f: impl Fn(Diff) -> Diff) -> Option<Diff> {
    Some(f(DIFF[level].for_people(people.hq)))
}

#[test]
fn easy_spends_as_before_and_medium_and_hard_spend_early() {
    for f in [&HUMANS, &VAEL] {
        let easy = DIFF[0].for_people(f.hq);
        assert_eq!(easy.spend, SPEND_OFF, "Easy: none of it");
        for level in [1, 2] {
            let d = DIFF[level].for_people(f.hq);
            // (producers when kept busy, both peoples, on Hard alone (and Brutal; Medium's by its clock, the PM, Dec 9);
            // the natural at saturation the Expedition's; no long-distance mining and no tech ramp on any level, each a
            // plan's: both cost the Kingdom its games, data/diff.rs)
            assert_eq!(
                d.spend.busy_share > 0.0,
                level == 2,
                "level {level} {}",
                f.name
            );
            assert_eq!(
                d.spend.natural_crew > 0,
                std::ptr::eq(f, &VAEL),
                "level {level} {}",
                f.name
            );
            assert_eq!(
                (d.spend.far_tiles, d.tech_ramp),
                (0, 0.0),
                "level {level} {}",
                f.name
            );
        }
    }
    // Brutal: its producers kept busy, at Hard's caps, nothing else.
    for f in [&HUMANS, &VAEL] {
        let (brutal, hard) = (DIFF[3].for_people(f.hq).spend, DIFF[2].spend);
        assert!(
            brutal.busy_share > 0.0 && brutal.busy_most == hard.busy_most,
            "{}",
            f.name
        );
        assert_eq!(
            (brutal.natural_crew, brutal.base_crew, brutal.far_tiles),
            (0, 0, 0)
        );
    }
    // A second Portal on Hard (and Brutal) only.
    let portals = |level: usize| {
        DIFF[level]
            .spend
            .busy_most
            .iter()
            .find(|m| m.0 == BldgKind::Eclipse)
            .map_or(1, |m| m.1)
    };
    assert_eq!(
        [portals(0), portals(1), portals(2), portals(3)],
        [1, 1, 2, 2]
    );
}

#[test]
fn the_expedition_takes_its_natural_at_saturation_after_its_first_wave_on_hard_before_it_on_medium()
{
    // Hard's Four sellswords, its first wave between 5:00 and 6:30: its natural right after it, within two and a half
    // minutes, its workers past one field's crew trained for the second while its Data center goes up. (Before its clock,
    // 7:00, and within two minutes of its wave until Dec 10, the Hard Kingdom pass, when its press left between 3:30 and
    // 5:00; it leaves at 5:00 now, and its natural comes some 130 s after it.)
    for seed in [5, 6] {
        let mut w = scene(seed, 2, &VAEL, 96);
        assert!(w.set_ai_openings(&[None, Some("Four sellswords")]));
        let one = w.crew_of(ENEMY, w.tuning(ENEMY).spend.natural_crew);
        let (mut wave, mut placed) = (None, None);
        while w.time < 540.0 && placed.is_none() {
            step(&mut w);
            if wave.is_none() && w.ai_wave_of(ENEMY).is_some() {
                wave = Some(w.time);
            }
            if hqs(&w, ENEMY, false) >= 2 {
                placed = Some((w.time, workers(&w, ENEMY)));
            }
        }
        let tw = wave.unwrap_or_else(|| panic!("seed {seed}: its first wave by 9:00"));
        let (t, n) = placed.unwrap_or_else(|| panic!("seed {seed}: its natural by 9:00"));
        assert!(
            t >= tw && t < tw + 150.0,
            "seed {seed}: its natural at {t:.0} s, its first wave at {tw:.0} s"
        );
        assert!(n >= one, "seed {seed}: {n} workers, a field's crew {one}");
        while hqs(&w, ENEMY, true) < 2 && w.time < t + 150.0 {
            step(&mut w);
        }
        assert!(
            workers(&w, ENEMY) > one + 2,
            "seed {seed}: {} workers as its natural stands, a field's crew {one}",
            workers(&w, ENEMY)
        );
    }
    // Medium's, by its crew before its first wave too (Dec 9, the medium pass: its openings' first waves come late, the
    // Portal's at 10:00, and its natural after them stood at 11:00): placed once a field's crew works, before its clock
    // (7:00) and its first wave.
    for seed in [5, 6, 7] {
        let mut w = scene(seed, 1, &VAEL, 96);
        let one = w.crew_of(ENEMY, w.tuning(ENEMY).spend.natural_crew);
        let (mut wave, mut placed) = (None, None);
        while w.time < 720.0 && placed.is_none() {
            step(&mut w);
            if wave.is_none() && w.ai_wave_of(ENEMY).is_some() {
                wave = Some(w.time);
            }
            if hqs(&w, ENEMY, false) >= 2 {
                placed = Some((w.time, workers(&w, ENEMY)));
            }
        }
        let (t, n) = placed.unwrap_or_else(|| panic!("Medium seed {seed}: its natural by 12:00"));
        assert!(
            wave.is_none() && t < 420.0 && n >= one,
            "Medium seed {seed}: its natural at {t:.0} s with {n} workers (a field's crew {one}), its first wave {wave:?}"
        );
    }
    // Easy keeps to its clock (9:00).
    for f in [&HUMANS, &VAEL] {
        let mut w = scene(5, 0, f, 96);
        while w.time < 530.0 {
            step(&mut w);
            assert!(
                hqs(&w, ENEMY, false) < 2,
                "Easy {}: a natural at {:.0} s",
                f.name,
                w.time
            );
        }
    }
}

/// A Hard Expedition on 128 whose plan mines far (`Spend::far_tiles` 25, no level's), its natural kept from it (its bank
/// under a Data center's price until 4:00): its workers past its home crew go to mine a near field.
fn far_scene(seed: u32) -> World {
    let mut w = scene(seed, 2, &VAEL, 128);
    let plan = plan_of(2, &VAEL, |d| Diff {
        spend: Spend {
            far_tiles: 25,
            ..d.spend
        },
        ..d
    });
    assert!(w.set_ai_plans(&[None, plan]));
    while w.time < 240.0 {
        step(&mut w);
        let hq = VAEL.hq.def().cost[0];
        if hqs(&w, ENEMY, false) < 2 {
            w.res[ENEMY as usize][0] = w.res[ENEMY as usize][0].min(hq - 1);
        }
    }
    w
}

#[test]
fn surplus_workers_mine_a_near_field_until_the_natural_stands_then_come_home() {
    let mut found = false;
    for seed in [101, 102, 2, 3] {
        let mut w = far_scene(seed);
        let far = far_miners(&w, ENEMY);
        if far.is_empty() {
            continue; // (no free field within its reach on this map)
        }
        found = true;
        assert_eq!(hqs(&w, ENEMY, true), 1, "seed {seed}: one base standing");
        // One field, never an enemy's: nearer its own start than the foe's, no headquarters by it.
        let node = far[0].1;
        assert!(
            far.iter().all(|f| f.1 == node),
            "seed {seed}: one far field"
        );
        let n = w.map.node(node).unwrap();
        let d = |s: usize| {
            let (bx, by) = w.map.bases[s];
            ((n.tx - bx - 2) as f64).hypot((n.ty - by - 2) as f64)
        };
        assert!(
            d(ENEMY as usize) < d(PLAYER as usize),
            "seed {seed}: on its own side"
        );
        assert!(d(ENEMY as usize) < 40.0, "seed {seed}: near its main");
        // Its home field keeps its crew.
        let crew = w.crew_of(ENEMY, w.tuning(ENEMY).spend.natural_crew);
        let home = workers(&w, ENEMY) - far.len();
        assert!(
            home + 2 >= crew,
            "seed {seed}: {home} at home, a crew of {crew}"
        );
        // Its natural: once it stands, those mining far come home within half a minute.
        while hqs(&w, ENEMY, true) < 2 && w.time < 600.0 {
            step(&mut w);
        }
        assert_eq!(hqs(&w, ENEMY, true), 2, "seed {seed}: its natural by 10:00");
        let stood = w.time;
        while w.time < stood + 30.0 {
            step(&mut w);
        }
        assert!(
            far_miners(&w, ENEMY).is_empty(),
            "seed {seed}: still mining far 30 s after its natural stood: {:?}",
            far_miners(&w, ENEMY)
        );
    }
    assert!(found, "no seed with a near free field");
}

#[test]
fn a_raid_on_the_far_field_brings_its_miners_home_and_none_goes_back_for_a_minute() {
    for seed in [101, 102, 2, 3] {
        let mut w = far_scene(seed);
        let far = far_miners(&w, ENEMY);
        let Some(&(miner, node)) = far.first() else {
            continue;
        };
        // Three Guards of the foe's at the field, held there.
        let (nx, ny) = w.map.node(node).map(|n| (n.x, n.y)).unwrap();
        let unit = w.unit(miner).map(|u| (u.x, u.y)).unwrap();
        for i in 0..3 {
            let g = w.make_unit(
                UnitKind::Trooper,
                PLAYER,
                (nx + unit.0) / 2.0 + i as f64 * 10.0,
                (ny + unit.1) / 2.0,
            );
            w.hold_unit(g);
        }
        let raid = w.time;
        while w.time < raid + 10.0 {
            step(&mut w);
            w.res[ENEMY as usize][0] = w.res[ENEMY as usize][0].min(VAEL.hq.def().cost[0] - 1);
        }
        let on = |w: &World| far_miners(w, ENEMY).iter().filter(|f| f.1 == node).count();
        assert_eq!(
            on(&w),
            0,
            "seed {seed}: still mining the raided field 10 s on"
        );
        // The raiders gone: none goes back within the minute.
        let guards: Vec<Id> = w
            .units
            .iter()
            .filter(|u| u.team == PLAYER && u.kind == UnitKind::Trooper)
            .map(|u| u.id)
            .collect();
        for g in guards {
            w.damage(g, 1e9, None);
        }
        while w.time < raid + 50.0 {
            step(&mut w);
            w.res[ENEMY as usize][0] = w.res[ENEMY as usize][0].min(VAEL.hq.def().cost[0] - 1);
            assert_eq!(
                on(&w),
                0,
                "seed {seed}: back on the field at {:.0} s",
                w.time - raid
            );
        }
        return;
    }
    panic!("no seed with a near free field");
}

/// Seat 1's Hard Kingdom with three Barracks, two Cottages and a Market standing, eight Guards and no gold at all, on a plan
/// with its first wave at 3:20 and its Blacksmith's hold ramped (`ramp` seconds, `Diff::tech_ramp`; no level's): what its
/// units hold back each turn while its build order wants its Blacksmith, by game time, and when its first wave left.
fn tech_holds(ramp: f64) -> (Vec<(f64, i32)>, Option<f64>) {
    let mut w = scene(7, 2, &HUMANS, 96);
    let plan = plan_of(2, &HUMANS, |d| Diff {
        tech_ramp: ramp,
        first: 200.0,
        wave: 8,
        ..d
    });
    assert!(w.set_ai_plans(&[None, plan]));
    for (k, n) in [
        (BldgKind::Barracks, 3),
        (BldgKind::Depot, 2),
        (BldgKind::Extractor, 1),
    ] {
        for _ in 0..n {
            let (tx, ty) = spot_for(&w, ENEMY, k);
            w.make_building(k, ENEMY, tx, ty, true);
        }
    }
    let (cx, cy) = core(&w, ENEMY);
    for i in 0..8 {
        w.make_unit(
            UnitKind::Trooper,
            ENEMY,
            (cx as f64 + 6.0 + (i % 4) as f64) * TILE,
            (cy as f64 + 6.0 + (i / 4) as f64) * TILE,
        );
    }
    w.recalc_supply(ENEMY);
    let (mut holds, mut wave) = (Vec::new(), None);
    while w.time < 420.0 {
        w.res[ENEMY as usize] = [0, 0];
        step(&mut w);
        if wave.is_none() && w.ai_wave_of(ENEMY).is_some() {
            wave = Some(w.time);
        }
        let n = w.ai_notes(ENEMY).unwrap().spend;
        if n.want == Some(BldgKind::Forge) {
            holds.push((w.time, n.unit_hold));
        }
    }
    (holds, wave)
}

#[test]
fn a_ramped_tech_hold_climbs_from_half_to_all_of_its_price_over_a_minute_once_the_first_wave_has_gone()
 {
    let price = BldgKind::Forge.def().cost[0];
    let (h, wave) = tech_holds(60.0);
    let wave = wave.expect("its first wave");
    assert!(!h.is_empty(), "its Blacksmith wanted");
    // (before its first wave: half, as without a ramp)
    assert!(
        h.iter().filter(|p| p.0 < wave).all(|p| p.1 == price / 2),
        "half before its first wave at {wave:.0} s: {h:?}"
    );
    let after: Vec<_> = h.iter().filter(|p| p.0 >= wave).copied().collect();
    assert!(
        after.windows(2).all(|p| p[1].1 >= p[0].1),
        "never less: {after:?}"
    );
    let t0 = after.first().expect("wanted after its wave").0;
    let full = after.iter().find(|p| p.1 >= price).map(|p| p.0);
    let full = full.unwrap_or_else(|| panic!("never all of it: {after:?}"));
    assert!(
        (50.0..=75.0).contains(&(full - t0)),
        "all of its price {:.0} s on",
        full - t0
    );
    // No ramp (every level's): half, all along.
    let (h, _) = tech_holds(0.0);
    assert!(
        !h.is_empty() && h.iter().all(|p| p.1 == price / 2),
        "no ramp: {h:?}"
    );
}

/// Seat 1, an Expedition at `level` with its Lab and a Portal standing and gold kept piling up (5,000 every tick), against
/// an idle Kingdom: the most Portals it holds by 8:00, and its Portals' busy share as its second was placed.
fn portals(level: usize) -> (usize, Option<f64>) {
    let mut w = scene(11, level, &VAEL, 96);
    for k in [
        BldgKind::Siphon,
        BldgKind::Loom,
        BldgKind::Eclipse,
        BldgKind::Substation,
    ] {
        let (tx, ty) = spot_for(&w, ENEMY, k);
        w.make_building(k, ENEMY, tx, ty, true);
    }
    w.recalc_supply(ENEMY);
    let (mut most, mut share) = (0, None);
    while w.time < 480.0 {
        w.res[ENEMY as usize][0] = 5000;
        step(&mut w);
        let n = w
            .bldgs
            .iter()
            .filter(|b| b.team == ENEMY && b.kind == BldgKind::Eclipse)
            .count();
        if n >= 2 && share.is_none() {
            share = Some(w.busy_share(ENEMY, BldgKind::Eclipse));
        }
        most = most.max(n);
    }
    (most, share)
}

#[test]
fn hard_raises_a_second_portal_once_its_first_is_kept_busy_and_medium_keeps_one() {
    let (most, share) = portals(2);
    assert_eq!(most, 2, "Hard: a second Portal, no third");
    let share = share.unwrap();
    assert!(
        share >= DIFF[2].spend.busy_share,
        "Hard: placed at a busy share of {share:.2}"
    );
    assert_eq!(portals(1).0, 1, "Medium: one Portal");
}

/// Seat 1's Kingdom at `level`, rich all game (5,000 every tick), its fighters capped at `army` (a plan's `army_max`;
/// 0: none) so its Barracks stand idle or not: its Barracks at 10:00.
fn barracks_by_ten(level: usize, army: usize) -> usize {
    let mut w = scene(13, level, &HUMANS, 96);
    let plan = Diff {
        army_max: army,
        ..DIFF[level].for_people(HUMANS.hq)
    };
    assert!(w.set_ai_plans(&[None, Some(plan)]));
    while w.time < 600.0 {
        w.res[ENEMY as usize][0] = 5000;
        step(&mut w);
    }
    w.bldgs
        .iter()
        .filter(|b| b.team == ENEMY && b.kind == BldgKind::Barracks)
        .count()
}

#[test]
fn barracks_come_when_they_are_kept_busy_not_by_the_clock() {
    // (Hard and Brutal; Medium keeps its clock, below)
    for level in [2, 3] {
        let rax = DIFF[level].rax;
        // Idle (its army at a cap of one): no Barracks past its schedule's own, whatever the clock (two more by 9:00
        // before).
        assert_eq!(
            barracks_by_ten(level, 1),
            rax,
            "level {level}: idle Barracks"
        );
        // Kept busy with gold piling up: more, up to its allowance.
        let busy = barracks_by_ten(level, 0);
        assert!(
            busy > rax && busy <= rax + DIFF[level].extra_rax,
            "level {level}: {busy} Barracks kept busy"
        );
    }
    // Medium keeps its clock: its third and fourth whatever their use.
    assert!(barracks_by_ten(1, 1) > DIFF[1].rax, "Medium: the clock");
}
