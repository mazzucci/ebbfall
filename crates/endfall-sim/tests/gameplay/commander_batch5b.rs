//! The commander's batch 5b (world/commander/, summary/stream_header.rs): the enemy estimate's labels (seen now, a
//! partial view), an attack's leash, a raze's minimum into defenses, a wave's cooldown for units pulled back, the
//! idle-home reflex, and a train batch never idling its building while produce takes the gold.

use super::commander::*;
use super::commander_items::{play, stream};
use super::common::*;
use endfall_sim::world::Command;
use endfall_sim::world::commander::*;

fn bought(w: &World, id: u16) -> u16 {
    run_of(w, id).unwrap().count
}
fn raise(w: &mut World, kind: BldgKind, n: usize) -> Vec<Id> {
    (0..n)
        .map(|_| {
            let (tx, ty) = spot_for(w, ME, kind);
            w.make_building(kind, ME, tx, ty, true)
        })
        .collect()
}
fn from(w: &World, u: Id, p: (f64, f64)) -> f64 {
    let u = w.unit(u).unwrap();
    ((u.x - p.0).powi(2) + (u.y - p.1).powi(2)).sqrt() / 32.0
}
/// A held Observer of ours at `at` for `secs` seconds, then gone: what it saw is known.
fn look(w: &mut World, at: (f64, f64), secs: u32) {
    let eye = w.make_unit(UnitKind::Observer, ME, at.0, at.1);
    w.hold_unit(eye);
    run(w, secs);
    w.damage(eye, 1e9, None);
}

// ---------------- the estimate's labels ----------------

#[test]
fn the_army_is_seen_now_only_while_in_sight_and_a_view_without_their_army_buildings_is_partial() {
    let mut w = world(181);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 24.0 * 32.0, 0.0);
    for i in 0..3 {
        let e = w.make_unit(UnitKind::Trooper, ENEMY, far.0 + i as f64 * 16.0, far.1);
        w.hold_unit(e);
    }
    let (tx, ty) = ((far.0 / 32.0) as i32 + 3, (far.1 / 32.0) as i32 + 3);
    w.make_building(BldgKind::Depot, ENEMY, tx, ty, true);
    let eye = w.make_unit(UnitKind::Observer, ME, far.0, far.1 + 64.0);
    w.hold_unit(eye);
    play(&mut w, &mut s, 3 * TPS);
    let header = s.stream_header(&w).unwrap();
    let army = &header[header.find("\"army\":{\"count\"").unwrap()..];
    assert!(army.contains("\"now\":true"), "in sight: {army}");
    assert!(
        army.contains("\"partial\":true"),
        "a Supply Depot, no army building: {army}"
    );
    w.damage(eye, 1e9, None);
    play(&mut w, &mut s, 5 * TPS);
    let header = s.stream_header(&w).unwrap();
    let army = &header[header.find("\"army\":{\"count\"").unwrap()..];
    assert!(army.contains("\"now\":false"), "out of sight: {army}");
    // Their Barracks seen: the view is whole enough.
    w.make_building(BldgKind::Barracks, ENEMY, tx + 4, ty, true);
    look(&mut w, far, 2);
    let header = s.stream_header(&w).unwrap();
    assert!(header.contains("\"partial\":false"), "{header}");
}

// ---------------- an attack's leash ----------------

#[test]
fn an_attack_on_a_fleeing_enemy_stops_12_tiles_out_and_comes_back() {
    let mut w = world(182);
    let at = ground(&w, BldgKind::Depot);
    let start = inward(&w, at, 6.0 * 32.0, 0.0);
    let ours = troopers(&mut w, 3, start);
    let near_by = inward(&w, start, 5.0 * 32.0, 0.0);
    let foe = w.make_unit(UnitKind::Knight, ENEMY, near_by.0, near_by.1);
    add(
        &mut w,
        1,
        None,
        Body::Attack {
            group: Group::Units(ours.clone()),
            target: Target::Unit(foe),
            r: None,
        },
    );
    ticks(&mut w, ACT);
    let given = run_of(&w, 1).unwrap().from.unwrap();
    // (it runs off, away from home, faster than Guards)
    let away = inward(&w, start, 50.0 * 32.0, 0.0);
    w.apply(
        ENEMY,
        &Command::Move {
            unit: foe,
            x: away.0,
            y: away.1,
        },
    )
    .unwrap();
    assert!(
        run_until(&mut w, 60, |w| state(w, 1)
            .is_none_or(|s| s == State::Failed(Why::Fled))),
        "{:?}",
        state(&w, 1)
    );
    assert!(
        ours.iter().all(|&u| from(&w, u, given) <= 3.0),
        "back where the order was given"
    );
}

// ---------------- a raze's minimum ----------------

#[test]
fn a_raze_never_sends_fewer_than_its_minimum_where_defenses_are_known() {
    let mut w = world(183);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 26.0 * 32.0, 0.0);
    let (tx, ty) = ((far.0 / 32.0) as i32, (far.1 / 32.0) as i32);
    w.make_building(BldgKind::Turret, ENEMY, tx, ty, true);
    w.make_building(BldgKind::Depot, ENEMY, tx + 4, ty, true);
    look(&mut w, (far.0, far.1 + 5.0 * 32.0), 2);
    troopers(&mut w, 4, at);
    add(
        &mut w,
        1,
        None,
        Body::Raze {
            group: None,
            x: far.0,
            y: far.1,
            r: 8.0,
            min: None,
        },
    );
    run(&mut w, 3);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Fewer(6))));
    assert!(
        w.plan_json(ME).contains("needs 6 units, defenses there"),
        "{}",
        w.plan_json(ME)
    );
    troopers(&mut w, 2, at);
    assert!(
        run_until(&mut w, 3, |w| run_of(w, 1).unwrap().members.len() == 6),
        "six: it goes"
    );
    // A minimum of its own; refused out of range.
    let refused = edit(
        &mut w,
        PlanEdit::Insert {
            at: 255,
            item: Item {
                id: 2,
                when: None,
                body: Body::Raze {
                    group: None,
                    x: far.0,
                    y: far.1,
                    r: 8.0,
                    min: Some(0),
                },
                background: false,
            },
        },
    );
    assert_eq!(refused, Err("Raze min 1 to 50 units".into()));
}

// ---------------- a wave's cooldown ----------------

#[test]
fn units_pulled_back_from_a_wave_sit_out_its_pool_for_a_minute() {
    let mut w = world(184);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 26.0 * 32.0, 0.0);
    let wave = || Body::Wave {
        pool: None,
        n: 3,
        target: Target::Area(far.0, far.1),
        repeat: true,
        extra: None,
    };
    add(&mut w, 1, None, wave());
    let first = troopers(&mut w, 3, at);
    assert!(run_until(&mut w, 3, |w| bought(w, 1) == 1), "out");
    run(&mut w, 5);
    // The player calls one back, and hands back.
    w.apply(
        ME,
        &Command::Move {
            unit: first[0],
            x: at.0,
            y: at.1,
        },
    )
    .unwrap();
    edit(&mut w, PlanEdit::Drive { commander: true }).unwrap();
    assert!(run_until(&mut w, 20, |w| near(w, first[0], at, 2.0)
        && w.unit(first[0]).unwrap().task == Task::Idle));
    add(&mut w, 2, None, wave());
    troopers(&mut w, 2, at);
    run(&mut w, 20);
    assert_eq!(
        bought(&w, 2),
        0,
        "the one called back sits out: two of three"
    );
    assert!(
        run_until(&mut w, 45, |w| bought(w, 2) == 1),
        "a minute on, it counts again"
    );
}

// ---------------- the idle-home reflex ----------------

#[test]
fn idle_units_at_home_answer_an_enemy_by_their_building_and_go_back_to_their_spot() {
    let mut w = world(185);
    let rax = raise(&mut w, BldgKind::Barracks, 1)[0];
    let (bx, by) = (w.bldg(rax).unwrap().x, w.bldg(rax).unwrap().y);
    // (three Guards beside the Barracks on one side; an enemy Guard 5 tiles past its other side)
    let toward = inward(&w, (bx, by), 3.0 * 32.0, 0.0);
    let spot = (2.0 * bx - toward.0, 2.0 * by - toward.1);
    let ours = troopers(&mut w, 3, spot);
    run(&mut w, 3);
    let spots: Vec<(f64, f64)> = ours
        .iter()
        .map(|&u| (w.unit(u).unwrap().x, w.unit(u).unwrap().y))
        .collect();
    let beyond = inward(&w, (bx, by), 5.0 * 32.0, 0.0);
    let foe = w.make_unit(UnitKind::Trooper, ENEMY, beyond.0, beyond.1);
    w.hold_unit(foe);
    assert!(
        run_until(&mut w, 15, |w| w.unit(foe).is_none()),
        "answered: {:?}",
        ours.iter()
            .map(|&u| w.unit(u).unwrap().task)
            .collect::<Vec<_>>()
    );
    assert!(
        run_until(&mut w, 20, |w| ours.iter().zip(&spots).all(|(&u, &p)| {
            w.unit(u)
                .is_none_or(|u| u.task == Task::Idle && from(w, u.id, p) <= 1.5)
        })),
        "back on their spots"
    );
    // An enemy 12 tiles off: nobody goes.
    let off = inward(&w, (bx, by), 13.0 * 32.0, 0.0);
    let far_foe = w.make_unit(UnitKind::Trooper, ENEMY, off.0, off.1);
    w.hold_unit(far_foe);
    let eye = w.make_unit(UnitKind::Observer, ME, off.0, off.1 + 64.0);
    w.hold_unit(eye);
    run(&mut w, 5);
    assert!(
        ours.iter()
            .all(|&u| w.unit(u).is_none_or(|u| u.task == Task::Idle)),
        "too far for the reflex"
    );
}

// ---------------- a train batch beside produce ----------------

#[test]
fn a_villager_batch_beside_produce_buys_each_villager_as_soon_as_its_gold_is_there() {
    // (`{"train":"Villager","n":4}` from the adapter: four, at any able building, while produce spends the income)
    let mut w = world(180);
    raise(&mut w, BldgKind::Barracks, 3);
    raise(&mut w, BldgKind::Depot, 3);
    w.recalc_supply(ME);
    w.res[0] = [0, 0];
    let castle = w
        .bldgs
        .iter()
        .find(|b| b.team == ME && b.kind == BldgKind::Core)
        .unwrap()
        .id;
    add(
        &mut w,
        1,
        None,
        Body::Produce {
            at: Producers::Every,
            mix: vec![(UnitKind::Trooper, 1)],
            supply: false,
            cap: 0,
            rally: None,
            share: None,
        },
    );
    run(&mut w, 20);
    add(
        &mut w,
        2,
        None,
        Body::Train {
            kind: UnitKind::Harvester,
            count: 4,
            at: None,
        },
    );
    let (mut idle, mut secs) = (0, 0);
    while !done(&w, 2) && secs < 120 {
        run(&mut w, 1);
        secs += 1;
        if w.bldg(castle).unwrap().queue.is_empty() && !done(&w, 2) {
            idle += 1;
        }
    }
    // (before: each Villager after the first waited 20 s of saving while produce took the gold; 72 s, 31 idle)
    assert!(secs <= 56, "four Villagers in {secs} s");
    assert!(idle <= 12, "the Castle idle {idle} s");
}

// ---------------- wakes at home and out ----------------

fn wakes(lines: &str) -> usize {
    lines.matches("\"rank\":\"!!\"").count()
}

#[test]
fn a_three_guard_raid_on_the_main_base_wakes_at_most_once() {
    let mut w = world(186);
    let mut s = stream(&w);
    let (cx, cy) = core(&w, ME);
    let castle = ((cx as f64 + 1.5) * 32.0, (cy as f64 + 1.5) * 32.0);
    troopers(&mut w, 4, castle);
    play(&mut w, &mut s, 5 * TPS);
    // (an Easy raid: three Guards walk in by the Castle, the home Guards and the reflex answer)
    for i in 0..3 {
        w.make_unit(
            UnitKind::Trooper,
            ENEMY,
            castle.0 + 160.0 + i as f64 * 16.0,
            castle.1 + 96.0,
        );
    }
    let lines = play(&mut w, &mut s, 60 * TPS);
    assert!(wakes(&lines) <= 1, "{lines}");
    assert!(
        !lines.contains("enemy units ("),
        "no 'near' at home: {lines}"
    );
}

#[test]
fn a_group_out_meeting_an_equal_force_still_wakes() {
    let mut w = world(187);
    let mut s = stream(&w);
    let out = inward(&w, ground(&w, BldgKind::Depot), 26.0 * 32.0, 0.0);
    for u in troopers(&mut w, 4, out) {
        w.hold_unit(u);
    }
    play(&mut w, &mut s, 3 * TPS);
    for i in 0..4 {
        let e = w.make_unit(
            UnitKind::Trooper,
            ENEMY,
            out.0 + i as f64 * 16.0,
            out.1 + 7.0 * 32.0,
        );
        w.hold_unit(e);
    }
    let lines = play(&mut w, &mut s, 3 * TPS);
    assert!(lines.contains("!! 4 enemy units (200) near g"), "{lines}");
}

// ---------------- a big raze spreads ----------------

#[test]
fn a_big_raze_group_spreads_over_the_nearest_buildings() {
    let mut w = world(188);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 30.0 * 32.0, 0.0);
    let (tx, ty) = ((far.0 / 32.0) as i32, (far.1 / 32.0) as i32);
    for (dx, dy) in [(-6, -6), (6, -6), (-6, 6), (6, 6)] {
        w.make_building(BldgKind::Depot, ENEMY, tx + dx, ty + dy, true);
    }
    look(&mut w, far, 2);
    let army = troopers(&mut w, 20, at);
    add(
        &mut w,
        1,
        None,
        Body::Raze {
            group: None,
            x: far.0,
            y: far.1,
            r: 12.0,
            min: None,
        },
    );
    ticks(&mut w, ACT + RUN_EVERY);
    let mut aims: Vec<(i32, i32)> = army
        .iter()
        .filter_map(|&u| match w.unit(u).unwrap().task {
            Task::AMove { x, y, .. } => Some(((x / 32.0) as i32, (y / 32.0) as i32)),
            _ => None,
        })
        .collect();
    aims.sort();
    aims.dedup();
    assert!(aims.len() >= 2, "two squads or more: {aims:?}");
    assert!(
        run_until(&mut w, 120, |w| done(w, 1)),
        "all four razed: {:?}",
        state(&w, 1)
    );
}
