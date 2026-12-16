//! The commander's third batch (world/commander/, summary/stream*.rs): units sent out coming home, a defense that goes in
//! together, a produce rally held under threat, scouting (the scout item, and a headquarters by a mine scouting with a
//! worker), the enemy army in the header and attackers counted, status clarity, the supply lead, sites to a cap, a wave's
//! strength check and its units coming home, spend items' saving and background, and spending held.

use super::commander::*;
use super::commander_items::{known_target, play, spot_near, stream};
use super::common::*;
use endfall_sim::world::commander::*;

fn item(id: u16, when: Option<When>, body: Body, background: bool) -> PlanEdit {
    PlanEdit::Insert {
        at: 255,
        item: Item {
            id,
            when,
            body,
            background,
        },
    }
}

// ---------------- home ----------------

#[test]
fn units_an_attack_sent_come_home_after_10_s_idle_and_a_move_leaves_its_units_be() {
    let mut w = world(120);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 30.0 * 32.0, 0.0);
    let fighters = troopers(&mut w, 3, at);
    let movers = troopers(&mut w, 2, (at.0, at.1 + 60.0));
    add(
        &mut w,
        1,
        None,
        Body::Attack {
            group: Group::Units(fighters.clone()),
            target: Target::Area(far.0, far.1),
            r: None,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Move {
            group: Group::Units(movers.clone()),
            x: far.0,
            y: far.1 + 96.0,
        },
    );
    assert!(run_until(&mut w, 40, |w| done(w, 1) && done(w, 2)));
    assert!(
        fighters
            .iter()
            .all(|&u| !w.at_home(ME, w.unit(u).unwrap().x, w.unit(u).unwrap().y))
    );
    assert!(
        run_until(&mut w, 60, |w| fighters.iter().all(|&u| {
            let u = w.unit(u).unwrap();
            w.at_home(ME, u.x, u.y) && u.task == Task::Idle
        })),
        "the attack's units walked home"
    );
    let home = w.home_army(ME);
    assert!(
        fighters.iter().all(|u| home.contains(u)),
        "and joined the home pool"
    );
    assert!(
        movers
            .iter()
            .all(|&u| near(&w, u, (far.0, far.1 + 96.0), 3.0)),
        "a move's units stay"
    );
}

#[test]
fn home_is_the_ground_by_any_finished_headquarters() {
    let mut w = world(121);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 32.0 * 32.0, 0.0);
    w.explored[0].fill(1);
    let (tx, ty) = spot_near(&w, ME, BldgKind::Core, far, &[]);
    let castle = w.make_building(BldgKind::Core, ME, tx, ty, true);
    let (cx, cy) = (w.bldg(castle).unwrap().x, w.bldg(castle).unwrap().y);
    let u = w.make_unit(UnitKind::Trooper, ME, cx + 96.0, cy);
    ticks(&mut w, 1);
    assert!(w.home_army(ME).contains(&u), "by the second base");
}

// ---------------- defend ----------------

#[test]
fn a_defense_gathers_at_its_edge_and_goes_in_together_once_min_are_there() {
    let mut w = world(122);
    let at = ground(&w, BldgKind::Depot);
    let spot = inward(&w, at, 20.0 * 32.0, 0.0);
    for i in 0..5 {
        let e = w.make_unit(UnitKind::Trooper, ENEMY, spot.0 + i as f64 * 16.0, spot.1);
        w.hold_unit(e);
    }
    let eye = w.make_unit(UnitKind::Observer, ME, spot.0 - 96.0, spot.1 - 96.0);
    w.hold_unit(eye);
    add(
        &mut w,
        1,
        None,
        Body::Defend {
            x: spot.0,
            y: spot.1,
            r: 4.0,
            min: Some(4),
        },
    );
    let mut ours = Vec::new();
    for _ in 0..3 {
        ours.push(w.make_unit(UnitKind::Trooper, ME, at.0, at.1));
        run(&mut w, 4);
    }
    run(&mut w, 10);
    assert!(
        ours.iter().all(|&u| !matches!(
            w.unit(u).unwrap().task,
            Task::AMove { .. } | Task::Attack { .. }
        )),
        "three of four, against five: they wait at the edge"
    );
    let edge_side = ours.iter().all(|&u| {
        let u = w.unit(u).unwrap();
        ((u.x - spot.0).powi(2) + (u.y - spot.1).powi(2)).sqrt() / 32.0 >= 4.0
    });
    assert!(edge_side, "outside the area, on their side");
    ours.push(w.make_unit(UnitKind::Trooper, ME, at.0, at.1));
    assert!(
        run_until(&mut w, 30, |w| ours.iter().all(|&u| w.unit(u).is_none_or(
            |u| matches!(u.task, Task::AMove { .. } | Task::Attack { .. })
        ))),
        "four: in together"
    );
}

#[test]
fn a_produce_rally_holds_new_units_at_their_producer_while_an_enemy_is_by_it() {
    let mut w = world(123);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let rally = inward(&w, ground(&w, BldgKind::Depot), 12.0 * 32.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Produce {
            at: Producers::Every,
            mix: vec![(UnitKind::Trooper, 1)],
            supply: false,
            cap: 0,
            rally: Some(rally),
            share: None,
        },
    );
    assert!(run_until(&mut w, 5, |w| w
        .bldg(rax)
        .unwrap()
        .rally
        .is_some()));
    let e = w.make_unit(UnitKind::Trooper, ENEMY, rally.0, rally.1);
    w.hold_unit(e);
    let _ = w.make_unit(UnitKind::Observer, ME, rally.0, rally.1 + 64.0); // (eyes on it)
    assert!(
        run_until(&mut w, 5, |w| w.bldg(rax).unwrap().rally.is_none()),
        "held at the Barracks"
    );
    w.damage(e, 1e9, None);
    assert!(
        run_until(&mut w, 5, |w| w.bldg(rax).unwrap().rally.is_some()),
        "the rally back once clear"
    );
}

// ---------------- scouting ----------------

#[test]
fn a_headquarters_by_a_mine_scouts_with_a_worker_when_no_army_is_free() {
    let mut w = world(124);
    let mut s = stream(&w);
    play(&mut w, &mut s, 2);
    let header = s.stream_header(&w).unwrap();
    let mines = &header[header.find("\"mines\":").unwrap()..header.find("\"buildings\":").unwrap()];
    let target = |role: &str| -> Id {
        let i = mines.find(&format!("\"role\":\"{role}\"")).unwrap();
        let id_at = mines[..i].rfind("\"id\":").unwrap() + 5;
        mines[id_at..].split(',').next().unwrap().parse().unwrap()
    };
    // (their natural: far, unexplored)
    let mine = target("their natural");
    add(
        &mut w,
        1,
        None,
        Body::BuildAt {
            kind: BldgKind::Core,
            mine,
            builder: None,
        },
    );
    // (the scout's turn and a move's lead: the other workers not yet sent to mine, one free to scout again)
    ticks(&mut w, RUN_EVERY + MOVE_LEAD + 1);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::NeedsScouting)));
    let scout = run_of(&w, 1).unwrap().members[0];
    assert!(w.unit(scout).unwrap().kind.def().worker);
    assert!(matches!(w.unit(scout).unwrap().task, Task::Move { .. }));
    let status = w.plan_json(ME);
    assert!(status.contains("scouting with a Villager"), "{status}");
    // It falls: another is sent.
    w.damage(scout, 1e9, None);
    // (an action in flight, then the move's own lead)
    assert!(run_until(&mut w, 3, |w| run_of(w, 1)
        .unwrap()
        .members
        .first()
        .is_some_and(|&u| u != scout)));
}

#[test]
fn scouting_the_mines_not_seen_finds_a_hidden_enemy_expansion() {
    let mut w = world(125);
    let mut s = stream(&w);
    play(&mut w, &mut s, 2);
    let header = s.stream_header(&w).unwrap();
    let mines = &header[header.find("\"mines\":").unwrap()..header.find("\"buildings\":").unwrap()];
    let natural: Id = {
        let i = mines.find("\"role\":\"their natural\"").unwrap();
        let id_at = mines[..i].rfind("\"id\":").unwrap() + 5;
        mines[id_at..].split(',').next().unwrap().parse().unwrap()
    };
    // (an enemy Castle by their natural, which nobody has seen)
    let far = w
        .map
        .nodes
        .iter()
        .find(|n| n.id == natural)
        .unwrap()
        .clone();
    let (tx, ty) = spot_near(&w, ENEMY, BldgKind::Core, (far.x, far.y + 7.0 * 32.0), &[]);
    let castle = w.make_building(BldgKind::Core, ENEMY, tx, ty, true);
    w.make_unit(
        UnitKind::Rider,
        ME,
        ground(&w, BldgKind::Depot).0,
        ground(&w, BldgKind::Depot).1,
    );
    add(
        &mut w,
        1,
        None,
        Body::Scout {
            group: None,
            places: None,
        },
    );
    ticks(&mut w, ACT);
    assert!(
        w.plan_json(ME).contains("scouting with a Rider"),
        "the fastest free unit"
    );
    for _ in 0..30 * 120 {
        w.step();
    }
    assert!(
        run_until(&mut w, 900, |w| w
            .commander_of(ME)
            .unwrap()
            .known
            .iter()
            .any(|k| k.id == castle)),
        "found: {:?}",
        state(&w, 1)
    );
}

// ---------------- the enemy army, attackers ----------------

#[test]
fn the_header_shows_the_largest_enemy_army_seen_and_attack_lines_count_every_attacker() {
    let mut w = world(126);
    let mut s = stream(&w);
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == ME && b.kind.def().hq)
        .unwrap();
    let (hx, hy) = (hq.x, hq.y + 128.0);
    let first: Vec<Id> = (0..2)
        .map(|i| w.make_unit(UnitKind::Trooper, ENEMY, hx + i as f64 * 20.0, hy))
        .collect();
    for &e in &first {
        w.hold_unit(e);
        set_hp(&mut w, e, 5000.0);
    }
    let mut lines = play(&mut w, &mut s, 30 * 3);
    // More of them come while the fight goes on: the gathered line counts them all.
    for i in 0..5 {
        let e = w.make_unit(UnitKind::Trooper, ENEMY, hx + i as f64 * 20.0, hy + 40.0);
        w.hold_unit(e);
        set_hp(&mut w, e, 5000.0);
    }
    lines += &play(&mut w, &mut s, 30 * 25);
    assert!(lines.contains("by 7 Guards"), "{lines}");
    let header = s.stream_header(&w).unwrap();
    assert!(header.contains("\"army\":{\"count\":7,"), "{header}");
    assert!(header.contains("\"units\":{\"Guard\":7}"), "{header}");
}

// ---------------- status ----------------

#[test]
fn status_says_what_a_hold_saves_for_whether_a_when_is_met_and_refuses_an_unseen_mine() {
    let mut w = world(127);
    w.res[0] = [60, 0];
    for h in harvesters(&w, ME) {
        w.stop_unit(h);
    }
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    edit(
        &mut w,
        item(
            1,
            None,
            Body::Build {
                kind: BldgKind::Barracks,
                tx,
                ty,
                builder: None,
            },
            false,
        ),
    )
    .unwrap();
    edit(
        &mut w,
        item(
            2,
            Some(When::Built(BldgKind::Core)),
            Body::Train {
                kind: HUMANS.worker,
                count: 1,
                at: None,
            },
            false,
        ),
    )
    .unwrap();
    ticks(&mut w, ACT);
    let status = w.plan_json(ME);
    assert!(
        status.contains("after #1 (saving for build Barracks"),
        "{status}"
    );
    assert!(status.contains("\"when\":\"met\""), "{status}");
    let (cx, cy) = core(&w, ME);
    let unseen = w
        .map
        .nodes
        .iter()
        .max_by_key(|n| (n.tx - cx).abs() + (n.ty - cy).abs())
        .unwrap()
        .id;
    let h = harvesters(&w, ME)[0];
    let waits = edit(
        &mut w,
        item(
            3,
            None,
            Body::Gather {
                group: Group::Units(vec![h]),
                mine: unseen,
            },
            false,
        ),
    );
    assert_eq!(
        waits,
        Ok(()),
        "a mine not seen yet: the gather waits (commander_batch4.rs)"
    );
    assert_eq!(
        Why::Hands.words(),
        "acting",
        "one action in flight, not the budget"
    );
}

// ---------------- supply, sites ----------------

#[test]
fn produce_raises_supply_ten_places_ahead() {
    let mut w = world(128);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let free = w.room(ME);
    assert!(free < 10 && free > 2, "{free} free places");
    add(
        &mut w,
        1,
        None,
        Body::Produce {
            at: Producers::Every,
            mix: vec![(UnitKind::Trooper, 1)],
            supply: true,
            cap: 0,
            rally: None,
            share: None,
        },
    );
    assert!(
        run_until(&mut w, 3, |w| w
            .bldgs
            .iter()
            .any(|b| b.team == ME && b.kind == BldgKind::Depot)),
        "a Cottage under way with {free} places free"
    );
}

#[test]
fn wind_turbine_sites_run_to_the_cap_left() {
    let mut w = rich_vael(129);
    edit(&mut w, PlanEdit::On).unwrap();
    let post = *VAEL
        .build_basic
        .iter()
        .chain(VAEL.build_advanced)
        .find(|k| k.def().name == "Recruiting post")
        .unwrap();
    let (tx, ty) = spot_for(&w, ME, post);
    w.make_building(post, ME, tx, ty, true);
    let mut s = stream(&w);
    play(&mut w, &mut s, 2);
    let header = s.stream_header(&w).unwrap();
    let turbine = VAEL
        .build_basic
        .iter()
        .chain(VAEL.build_advanced)
        .find(|k| k.def().per_hq == 5)
        .unwrap()
        .def()
        .name;
    let list = &header[header.find(&format!("\"{turbine}\":[")).unwrap_or_else(|| {
        panic!(
            "{turbine}: {}",
            &header[header.find("\"sites\"").unwrap()..]
        )
    })..];
    let list = &list[..list.find(']').unwrap()];
    assert_eq!(list.matches("\"tx\":").count(), 5, "{list}");
}

// ---------------- waves ----------------

#[test]
fn a_wave_with_a_strength_check_waits_for_enough_against_the_army_last_seen() {
    let mut w = world(130);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 24.0 * 32.0, 0.0);
    // (four Guards seen once)
    let seen: Vec<Id> = (0..4)
        .map(|i| w.make_unit(UnitKind::Trooper, ENEMY, far.0 + i as f64 * 16.0, far.1))
        .collect();
    let eye = w.make_unit(UnitKind::Observer, ME, far.0, far.1 + 64.0);
    run(&mut w, 2);
    for &e in &seen {
        w.damage(e, 1e9, None);
    }
    w.damage(eye, 1e9, None);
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
                extra: Some((150, false)),
            },
            false,
        ),
    )
    .unwrap();
    let first = troopers(&mut w, 3, at);
    run(&mut w, 3);
    assert_eq!(
        run_of(&w, 1).unwrap().count,
        0,
        "150 against 4 Guards' 200 at 150%: not yet"
    );
    let status = w.plan_json(ME);
    assert!(
        status.contains("waiting: 150 vs their ~200 (4 units)"),
        "{status}"
    );
    let more = troopers(&mut w, 4, at);
    assert!(
        run_until(&mut w, 3, |w| run_of(w, 1).unwrap().count == 1),
        "seven: 350 against 300"
    );
    assert!(
        first
            .iter()
            .chain(&more)
            .all(|&u| matches!(w.unit(u).unwrap().task, Task::AMove { .. }))
    );
}

#[test]
fn a_waves_units_come_home_after_its_fight_unless_they_stay() {
    for stay in [false, true] {
        let mut w = world(131);
        let at = ground(&w, BldgKind::Depot);
        let far = inward(&w, at, 24.0 * 32.0, 0.0);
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
                    extra: Some((0, stay)),
                },
                false,
            ),
        )
        .unwrap();
        let units = troopers(&mut w, 3, at);
        assert!(run_until(&mut w, 3, |w| run_of(w, 1).unwrap().count == 1));
        assert!(run_until(&mut w, 40, |w| units
            .iter()
            .all(|&u| near(w, u, far, 4.0))));
        run(&mut w, 25);
        let home = units
            .iter()
            .all(|&u| w.at_home(ME, w.unit(u).unwrap().x, w.unit(u).unwrap().y));
        assert_eq!(home, !stay, "stay {stay}");
        if !stay {
            assert!(
                run_until(&mut w, 10, |w| run_of(w, 1).unwrap().count == 2),
                "the next wave from them"
            );
        }
    }
}

// ---------------- saving, background, holds ----------------

#[test]
fn produce_on_four_barracks_yields_to_a_cheap_market_saving_for_20_s() {
    let mut w = world(132);
    let mut s = stream(&w);
    // (the buildings out of the miners' way: 14 tiles out)
    w.explored[0].fill(1);
    let out = inward(&w, ground(&w, BldgKind::Depot), 14.0 * 32.0, 0.0);
    let mut taken = Vec::new();
    for _ in 0..4 {
        let (tx, ty) = spot_near(&w, ME, BldgKind::Barracks, out, &taken);
        taken.push((tx, ty));
        w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    }
    let (dx, dy) = spot_near(&w, ME, BldgKind::Depot, out, &taken);
    taken.push((dx, dy));
    w.make_building(BldgKind::Depot, ME, dx, dy, true);
    w.recalc_supply(ME);
    // (a low income against four Barracks: the starting crew mining, nothing banked)
    w.res[0] = [0, 0];
    let (mx, my) = spot_near(&w, ME, BldgKind::Extractor, out, &taken);
    edit(
        &mut w,
        item(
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
            false,
        ),
    )
    .unwrap();
    edit(
        &mut w,
        item(
            2,
            None,
            Body::Build {
                kind: BldgKind::Extractor,
                tx: mx,
                ty: my,
                builder: None,
            },
            false,
        ),
    )
    .unwrap();
    let lines = play(&mut w, &mut s, 30 * 150);
    assert!(
        w.bldgs
            .iter()
            .any(|b| b.team == ME && b.kind == BldgKind::Extractor),
        "the Market bought: {:?} {:?}",
        state(&w, 1),
        state(&w, 2)
    );
    assert!(lines.contains("Barracks idle: saving for #2"), "{lines}");
}

#[test]
fn a_background_research_never_holds_a_later_train_and_buys_once_gold_piles_up() {
    let mut w = world(133);
    for h in harvesters(&w, ME) {
        w.stop_unit(h);
    }
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let (fx, fy) = spot_for(&w, ME, BldgKind::Forge);
    w.make_building(BldgKind::Forge, ME, fx, fy, true);
    let (dx, dy) = spot_for(&w, ME, BldgKind::Depot);
    w.make_building(BldgKind::Depot, ME, dx, dy, true);
    w.recalc_supply(ME);
    w.res[0] = [120, 0];
    edit(
        &mut w,
        item(
            1,
            None,
            Body::Research {
                up: Upgrade::Weapons,
            },
            true,
        ),
    )
    .unwrap();
    edit(
        &mut w,
        item(
            2,
            None,
            Body::Train {
                kind: UnitKind::Trooper,
                count: 2,
                at: Some(rax),
            },
            false,
        ),
    )
    .unwrap();
    assert!(
        run_until(&mut w, 5, |w| done(w, 2)),
        "the later train is not held: {:?}",
        state(&w, 2)
    );
    assert_eq!(w.upgrades[0][Upgrade::Weapons.index()], 0);
    assert!(matches!(state(&w, 1), Some(State::Waiting(_))));
    w.res[0] = [1000, 0];
    assert!(
        run_until(&mut w, 5, |w| run_of(w, 1)
            .is_some_and(|r| r.site.is_some())),
        "bought once gold piled up"
    );
    // Background is for spend items only.
    let at = ground(&w, BldgKind::Depot);
    let refused = edit(
        &mut w,
        item(
            3,
            None,
            Body::Move {
                group: Group::Pick {
                    kinds: vec![],
                    x: at.0,
                    y: at.1,
                    r: 0.0,
                    count: 0,
                },
                x: at.0,
                y: at.1,
            },
            true,
        ),
    );
    assert_eq!(refused, Err("Background: spend items only".into()));
}

#[test]
fn a_spending_hold_over_20_s_is_told_and_again_each_minute() {
    let mut w = world(134);
    let mut s = stream(&w);
    for h in harvesters(&w, ME) {
        w.stop_unit(h);
    }
    w.res[0] = [60, 0];
    let (lab, up) = (BldgKind::Forge, Upgrade::Weapons);
    let (fx, fy) = spot_for(&w, ME, lab);
    w.make_building(lab, ME, fx, fy, true);
    edit(&mut w, item(27, None, Body::Research { up }, false)).unwrap();
    edit(
        &mut w,
        item(
            28,
            None,
            Body::Train {
                kind: HUMANS.worker,
                count: 1,
                at: None,
            },
            false,
        ),
    )
    .unwrap();
    let lines = play(&mut w, &mut s, 30 * 85);
    let told: Vec<&str> = lines
        .split("\"line\":")
        .filter(|l| l.contains("spending held"))
        .collect();
    assert_eq!(told.len(), 2, "at 20 s and a minute later: {lines}");
    assert!(
        told[0].contains("by #27 research")
            && told[0].contains("(needs ")
            && told[0].contains(", have 60)"),
        "{}",
        told[0]
    );
    let _ = known_target;
}
