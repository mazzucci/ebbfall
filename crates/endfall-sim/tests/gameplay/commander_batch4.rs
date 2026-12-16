//! The commander's fourth batch (world/commander/, summary/stream*.rs): the enemy estimate (its age, the largest army
//! seen as a floor, their production) and a wave's strength check not trusting a stale one; produce items taking turns or
//! splitting by shares, and a starved one told; a gather at a mine not seen yet waiting; a defense's leash; a train item
//! buying unit by unit; and a large enemy group near one of ours waking the model.

use super::commander::*;
use super::commander_items::{play, stream};
use super::common::*;
use endfall_sim::world::Command;
use endfall_sim::world::commander::*;

fn item(id: u16, when: Option<When>, body: Body) -> PlanEdit {
    PlanEdit::Insert {
        at: 255,
        item: Item {
            id,
            when,
            body,
            background: false,
        },
    }
}
fn no_income(w: &mut World) {
    for h in harvesters(w, ME) {
        w.stop_unit(h);
    }
}
/// `n` held enemy Guards at `at`, seen for two seconds by an Observer of ours that then falls: seen once.
fn seen_once(w: &mut World, n: usize, at: (f64, f64)) -> Vec<Id> {
    let foes: Vec<Id> = (0..n)
        .map(|i| {
            let e = w.make_unit(
                UnitKind::Trooper,
                ENEMY,
                at.0 + (i % 5) as f64 * 16.0,
                at.1 + (i / 5) as f64 * 16.0,
            );
            w.hold_unit(e);
            e
        })
        .collect();
    let eye = w.make_unit(UnitKind::Observer, ME, at.0, at.1 + 96.0);
    w.hold_unit(eye);
    run(w, 2);
    w.damage(eye, 1e9, None);
    foes
}
fn produce(at: Id, kind: UnitKind, share: Option<u8>) -> Body {
    Body::Produce {
        at: Producers::Ids(vec![at]),
        mix: vec![(kind, 1)],
        supply: false,
        cap: 0,
        rally: None,
        share,
    }
}
/// Two Barracks, out of the miners' way, and a Supply Depot.
fn two_barracks(w: &mut World) -> (Id, Id) {
    let (tx, ty) = spot_for(w, ME, BldgKind::Barracks);
    let a = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let (tx, ty) = spot_for(w, ME, BldgKind::Barracks);
    let b = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    for _ in 0..2 {
        let (dx, dy) = spot_for(w, ME, BldgKind::Depot);
        w.make_building(BldgKind::Depot, ME, dx, dy, true);
    }
    w.recalc_supply(ME);
    (a, b)
}
/// `secs` seconds with `per_5s` gold every 5 s; the lines told meanwhile.
fn trickle(w: &mut World, s: &mut endfall_sim::summary::Summary, secs: u32, per_5s: i32) -> String {
    let mut lines = String::new();
    for _ in 0..secs / 5 {
        w.res[0][0] += per_5s;
        lines += &play(w, s, 5 * TPS);
    }
    lines
}
fn bought(w: &World, id: u16) -> u16 {
    run_of(w, id).unwrap().count
}

// ---------------- the enemy estimate ----------------

#[test]
fn a_waves_strength_check_floors_at_the_largest_army_seen_and_never_trusts_a_stale_estimate() {
    let mut w = world(150);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 26.0 * 32.0, 0.0);
    edit(
        &mut w,
        item(
            1,
            None,
            Body::Wave {
                pool: None,
                n: 3,
                target: Target::Area(far.0, far.1),
                repeat: true,
                extra: Some((100, false)),
            },
        ),
    )
    .unwrap();
    let ours = troopers(&mut w, 3, at);
    play(&mut w, &mut s, 3 * TPS);
    assert_eq!(bought(&w, 1), 0, "nothing seen yet: no wave");
    let status = w.plan_json(ME);
    assert!(
        status.contains("waiting: no estimate yet, scout first"),
        "{status}"
    );
    // Twenty Guards (1000) seen once (then gone); two minutes on, two (100).
    for e in seen_once(&mut w, 20, far) {
        w.damage(e, 1e9, None);
    }
    let lines = play(&mut w, &mut s, 125 * TPS);
    assert!(
        lines.contains("their largest army seen, ~1000 (20 units)")
            && lines.contains("is out of sight: the last 2 min show at most 0"),
        "{lines}"
    );
    let spot = inward(&w, at, 20.0 * 32.0, 8.0 * 32.0);
    let two = seen_once(&mut w, 2, spot);
    play(&mut w, &mut s, TPS);
    assert_eq!(bought(&w, 1), 0, "150 against the floor, 70% of 1000");
    let status = w.plan_json(ME);
    assert!(
        status.contains("waiting: 150 vs their ~700 (14 units)"),
        "{status}"
    );
    let header = s.stream_header(&w).unwrap();
    assert!(
        header.contains("\"peak\":{\"count\":20,\"value\":1000,"),
        "{header}"
    );
    assert!(
        header.contains("\"count\":2,\"value\":100,"),
        "the recent army: {header}"
    );
    // The estimate goes stale; then enough Guards: no wave until the enemy is seen again.
    play(&mut w, &mut s, 62 * TPS);
    let more = troopers(&mut w, 12, at);
    play(&mut w, &mut s, 2 * TPS);
    assert_eq!(bought(&w, 1), 0, "750 against 700, but 1:03 old");
    let status = w.plan_json(ME);
    assert!(
        status.contains("waiting: estimate 1:0") && status.contains("old, scout first"),
        "{status}"
    );
    for e in two {
        w.damage(e, 1e9, None);
    }
    let spot = inward(&w, at, 20.0 * 32.0, -8.0 * 32.0);
    seen_once(&mut w, 2, spot);
    assert!(
        run_until(&mut w, 3, |w| bought(w, 1) == 1),
        "seen again: 750 against 700"
    );
    assert!(
        ours.iter()
            .chain(&more)
            .all(|&u| matches!(w.unit(u).unwrap().task, Task::AMove { .. }))
    );
}

fn wave_vs(w: &mut World, far: (f64, f64)) {
    edit(
        w,
        item(
            1,
            None,
            Body::Wave {
                pool: None,
                n: 3,
                target: Target::Area(far.0, far.1),
                repeat: true,
                extra: Some((100, false)),
            },
        ),
    )
    .unwrap();
}

#[test]
fn an_enemy_building_in_sight_never_keeps_an_old_estimate_fresh() {
    let mut w = world(160);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 26.0 * 32.0, 0.0);
    wave_vs(&mut w, far);
    // Ten Guards seen for 3 s, then gone; an enemy Supply Depot by our base, in sight all along.
    for e in seen_once(&mut w, 10, far) {
        w.damage(e, 1e9, None);
    }
    let by = inward(&w, at, 7.0 * 32.0, 3.0 * 32.0);
    w.make_building(
        BldgKind::Depot,
        ENEMY,
        (by.0 / 32.0) as i32,
        (by.1 / 32.0) as i32,
        true,
    );
    // (fifteen Guards, 750 against 500, once the estimate is past a minute old)
    play(&mut w, &mut s, 70 * TPS);
    troopers(&mut w, 15, at);
    play(&mut w, &mut s, 110 * TPS);
    assert_eq!(bought(&w, 1), 0, "3 minutes on: no wave");
    let status = w.plan_json(ME);
    assert!(status.contains("old, scout first"), "{status}");
    let header = s.stream_header(&w).unwrap();
    let army = &header[header.find("\"army\":{\"count\"").unwrap()..];
    assert!(
        army.contains("\"age\":18"),
        "since the Guards were seen: {army}"
    );
}

#[test]
fn an_empty_look_at_their_army_buildings_lowers_the_recent_army_to_the_floor_but_not_its_age() {
    let mut w = world(159);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 26.0 * 32.0, 0.0);
    wave_vs(&mut w, far);
    // Twenty Guards (1000) seen, then gone; fifteen of ours (750) at home: short of 1000.
    for e in seen_once(&mut w, 20, far) {
        w.damage(e, 1e9, None);
    }
    troopers(&mut w, 15, at);
    run(&mut w, 20);
    assert_eq!(bought(&w, 1), 0, "750 against 1000 seen 20 s ago");
    // Their Barracks seen with no army by it: "seen nothing there", their army ~700 at the floor.
    let (tx, ty) = ((far.0 / 32.0) as i32, (far.1 / 32.0) as i32);
    w.make_building(BldgKind::Barracks, ENEMY, tx, ty, true);
    seen_once(&mut w, 0, far);
    assert!(
        run_until(&mut w, 3, |w| bought(w, 1) == 1),
        "750 against 700: {}",
        w.plan_json(ME)
    );
    // The look did not make the estimate younger: past a minute from the Guards, waves wait to see an army.
    run(&mut w, 45);
    let more = troopers(&mut w, 15, at);
    w.make_building(BldgKind::Barracks, ENEMY, tx + 4, ty, true);
    seen_once(&mut w, 0, far);
    run(&mut w, 2);
    assert!(
        w.plan_json(ME).contains("old, scout first"),
        "{}",
        w.plan_json(ME)
    );
    assert!(more.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle));
}

#[test]
fn the_header_names_the_enemy_production_seen_and_the_estimates_age() {
    let mut w = world(151);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 24.0 * 32.0, 0.0);
    let (tx, ty) = (((far.0 / 32.0) as i32), ((far.1 / 32.0) as i32));
    w.make_building(BldgKind::Barracks, ENEMY, tx, ty, true);
    w.make_building(BldgKind::Barracks, ENEMY, tx + 4, ty, true);
    seen_once(&mut w, 3, (far.0, far.1 + 5.0 * 32.0));
    play(&mut w, &mut s, 10 * TPS);
    let header = s.stream_header(&w).unwrap();
    let army = &header[header.find("\"army\":{\"count\"").unwrap()..];
    assert!(army.contains("\"count\":3,\"value\":150,"), "{army}");
    assert!(army.contains("\"age\":1"), "seen 10 s ago or so: {army}");
    assert!(
        army.contains("\"production\":{\"Barracks\":2}"),
        "the enemy's production known: {army}"
    );
    assert!(
        !header.contains("income\":") || header.matches("income").count() == 1,
        "only ours"
    );
}

// ---------------- produce, fair ----------------

#[test]
fn two_produce_items_take_turns_a_unit_each_instead_of_the_first_taking_all() {
    let mut w = world(152);
    let mut s = stream(&w);
    no_income(&mut w);
    w.res[0] = [0, 0];
    let (a, b) = two_barracks(&mut w);
    edit(&mut w, item(1, None, produce(a, UnitKind::Trooper, None))).unwrap();
    edit(&mut w, item(2, None, produce(b, UnitKind::Lancer, None))).unwrap();
    trickle(&mut w, &mut s, 180, 20);
    let (guards, archers) = (bought(&w, 1), bought(&w, 2));
    assert!(
        archers >= 4 && guards.abs_diff(archers) <= 1,
        "a unit each in turn: {guards} Guards, {archers} Archers"
    );
}

#[test]
fn produce_shares_split_the_spending_and_a_starved_item_is_told() {
    let mut w = world(153);
    let mut s = stream(&w);
    no_income(&mut w);
    w.res[0] = [0, 0];
    let (a, b) = two_barracks(&mut w);
    edit(
        &mut w,
        item(1, None, produce(a, UnitKind::Trooper, Some(75))),
    )
    .unwrap();
    edit(
        &mut w,
        item(2, None, produce(b, UnitKind::Lancer, Some(25))),
    )
    .unwrap();
    trickle(&mut w, &mut s, 240, 20);
    let guards = bought(&w, 1) as f64 * 50.0;
    let archers = bought(&w, 2) as f64 * 75.0;
    let part = guards / (guards + archers);
    assert!(
        (0.62..=0.88).contains(&part),
        "75% for Guards: {guards} gold of Guards, {archers} of Archers"
    );
    // 95 against 5: the Archers wait their turn, and that is told.
    let mut w = world(153);
    let mut s = stream(&w);
    no_income(&mut w);
    w.res[0] = [0, 0];
    let (a, b) = two_barracks(&mut w);
    edit(
        &mut w,
        item(1, None, produce(a, UnitKind::Trooper, Some(95))),
    )
    .unwrap();
    edit(&mut w, item(2, None, produce(b, UnitKind::Lancer, Some(5)))).unwrap();
    let lines = trickle(&mut w, &mut s, 120, 20);
    assert!(
        lines.contains("! #2 produce Archer (5% share) bought nothing in 4")
            && lines.contains(" while #1 produce Guard (95% share) bought"),
        "{lines}"
    );
}

#[test]
fn a_bad_share_is_refused_and_a_share_goes_on_the_wire() {
    let mut w = world(154);
    let (a, _) = two_barracks(&mut w);
    for share in [0, 101] {
        assert_eq!(
            edit(
                &mut w,
                item(1, None, produce(a, UnitKind::Trooper, Some(share)))
            ),
            Err("Share 1 to 100 (percent)".into())
        );
    }
    // (`[21, owner, 2 insert, at, id, 0 no when, 16 produce with a share, ..., share]`)
    let cmd = Command::Plan {
        owner: ME,
        edit: item(1, None, produce(a, UnitKind::Trooper, Some(40))),
    };
    let wire = cmd.encode();
    assert_eq!(wire[6], 16.0, "{wire:?}");
    assert_eq!(*wire.last().unwrap(), 40.0, "{wire:?}");
    assert_eq!(Command::decode(&wire).map(|d| d.0), Some(cmd));
}

// ---------------- a gather at a mine not seen yet ----------------

#[test]
fn a_gather_at_a_mine_not_seen_yet_waits_scouting_it_unless_a_base_is_planned_by_it() {
    for planned in [false, true] {
        let mut w = world(155);
        let (cx, cy) = core(&w, ME);
        let (ex, ey) = core(&w, ENEMY);
        // (the unexplored mine nearest home, away from the enemy's start)
        let mine = w
            .map
            .nodes
            .iter()
            .filter(|n| {
                (0..n.s).all(|y| {
                    (0..n.s).all(|x| {
                        !w.map.in_map(n.tx + x, n.ty + y)
                            || w.explored[0][w.map.idx(n.tx + x, n.ty + y)] == 0
                    })
                })
            })
            .filter(|n| (n.tx - ex).abs() + (n.ty - ey).abs() > 30)
            .min_by_key(|n| ((n.tx - cx).abs() + (n.ty - cy).abs(), n.id))
            .unwrap()
            .clone();
        let at = ground(&w, BldgKind::Depot);
        let rider = w.make_unit(UnitKind::Rider, ME, at.0, at.1);
        if planned {
            let hq = w.factions[0].hq;
            edit(
                &mut w,
                item(
                    9,
                    Some(When::Time(30 * 3600)),
                    Body::BuildAt {
                        kind: hq,
                        mine: mine.id,
                        builder: None,
                    },
                ),
            )
            .unwrap();
        }
        let h = harvesters(&w, ME)[0];
        edit(
            &mut w,
            item(
                1,
                None,
                Body::Gather {
                    group: Group::Units(vec![h]),
                    mine: mine.id,
                },
            ),
        )
        .unwrap();
        ticks(&mut w, ACT + RUN_EVERY); // (past its scout's action on the way)
        assert_eq!(state(&w, 1), Some(State::Waiting(Why::Unseen(mine.id))));
        assert!(
            w.plan_json(ME)
                .contains(&format!("mine #{} not seen yet", mine.id)),
            "{}",
            w.plan_json(ME)
        );
        if planned {
            run(&mut w, 10);
            assert_eq!(
                w.unit(rider).unwrap().task,
                Task::Idle,
                "a base planned by it shows it: no scout"
            );
            assert_eq!(state(&w, 1), Some(State::Waiting(Why::Unseen(mine.id))));
            continue;
        }
        assert!(
            matches!(w.unit(rider).unwrap().task, Task::Move { .. }),
            "a scout to look"
        );
        assert!(
            run_until(&mut w, 120, |w| matches!(
                w.unit(h).unwrap().task,
                Task::Gather { node, .. } if node == mine.id
            )),
            "seen: the worker goes: {:?}",
            state(&w, 1)
        );
        assert!(!run_of(&w, 1).is_some_and(|r| r.members.contains(&rider)));
    }
}

// ---------------- a defense's leash ----------------

#[test]
fn a_defenses_units_turn_back_six_tiles_past_its_area() {
    let mut w = world(156);
    let at = ground(&w, BldgKind::Depot);
    let spot = inward(&w, at, 16.0 * 32.0, 0.0);
    let r = 4.0;
    // (a trail of single Guards from the area outward, one every 4 tiles: each draws them on to the next)
    for k in 0..9 {
        let p = inward(&w, spot, k as f64 * 4.0 * 32.0, 0.0);
        let e = w.make_unit(UnitKind::Trooper, ENEMY, p.0, p.1);
        w.hold_unit(e);
    }
    let eye = w.make_unit(UnitKind::Observer, ME, spot.0, spot.1 - 64.0);
    w.hold_unit(eye);
    add(
        &mut w,
        1,
        None,
        Body::Defend {
            x: spot.0,
            y: spot.1,
            r,
            min: Some(1),
        },
    );
    let gather = w.defend_gather(ME, (spot.0, spot.1, r));
    let ours = troopers(&mut w, 6, gather);
    let from = |w: &World, u: Id| {
        w.unit(u).map_or(0.0, |u| {
            ((u.x - spot.0).powi(2) + (u.y - spot.1).powi(2)).sqrt() / 32.0
        })
    };
    // (how far any got fighting: its gathering point, r + 10 tiles out, is on the way in, not a chase; without the
    // leash the trail draws them 22 tiles out)
    let mut furthest: f64 = 0.0;
    for _ in 0..60 * TPS {
        w.step();
        for &u in &ours {
            if w.unit(u)
                .is_some_and(|u| matches!(u.task, Task::Attack { .. }))
            {
                furthest = furthest.max(from(&w, u));
            }
        }
    }
    assert!(
        furthest > r,
        "they fought past the area: {furthest:.1} tiles"
    );
    assert!(
        furthest <= r + 7.0,
        "never past the leash, 6 tiles past the area: {furthest:.1} tiles"
    );
}

// ---------------- train ----------------

#[test]
fn a_train_item_buys_each_unit_as_soon_as_it_is_affordable() {
    let mut w = world(157);
    no_income(&mut w);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    w.res[0] = [50, 0];
    add(
        &mut w,
        1,
        None,
        Body::Train {
            kind: UnitKind::Trooper,
            count: 4,
            at: Some(rax),
        },
    );
    ticks(&mut w, ACT + RUN_EVERY);
    assert_eq!(bought(&w, 1), 1, "one Guard's gold: one Guard at once");
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Gold)));
    for n in 2..=4 {
        w.res[0][0] += 50;
        assert!(
            run_until(&mut w, 25, |w| bought(w, 1) == n),
            "unit {n}: {:?}",
            state(&w, 1)
        );
    }
    assert!(
        run_until(&mut w, 2, |w| done(w, 1)),
        "done once all are queued"
    );
}

// ---------------- a large enemy group near ours ----------------

#[test]
fn a_large_enemy_group_near_a_group_out_wakes_the_model_once_a_minute() {
    let mut w = world(158);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let out = inward(&w, at, 26.0 * 32.0, 0.0);
    let ours = troopers(&mut w, 4, out);
    for &u in &ours {
        w.hold_unit(u);
    }
    play(&mut w, &mut s, 3 * TPS);
    // Three Guards near them (150 against 200): under 80%, nothing.
    let near = (out.0, out.1 + 7.0 * 32.0);
    let first: Vec<Id> = (0..3)
        .map(|i| {
            let e = w.make_unit(UnitKind::Trooper, ENEMY, near.0 + i as f64 * 16.0, near.1);
            w.hold_unit(e);
            e
        })
        .collect();
    let lines = play(&mut w, &mut s, 3 * TPS);
    assert!(!lines.contains("enemy units ("), "{lines}");
    // Six (300): a wake, once.
    for i in 0..3 {
        let e = w.make_unit(
            UnitKind::Trooper,
            ENEMY,
            near.0 + i as f64 * 16.0,
            near.1 + 16.0,
        );
        w.hold_unit(e);
    }
    let lines = play(&mut w, &mut s, 3 * TPS);
    assert!(
        lines.contains("!! 6 enemy units (300) near g") && lines.contains(" at "),
        "{lines}"
    );
    let lines = play(&mut w, &mut s, 50 * TPS);
    assert!(!lines.contains("enemy units ("), "once a minute: {lines}");
    let lines = play(&mut w, &mut s, 15 * TPS);
    assert!(lines.contains("!! 6 enemy units (300) near g"), "{lines}");
    let _ = first;
}
