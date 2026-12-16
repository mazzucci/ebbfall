//! The review of the commander's third batch (world/commander/): a defense's gathering is never walked home, the saving
//! clock only runs while its item saves, taking control forgets the units sent out, the gathering point stands on open
//! ground, a background item's floor, and a new order's first action ahead of the standing items' upkeep.

use super::commander::*;
use super::common::*;
use endfall_sim::world::commander::*;
use endfall_sim::world::{Command, Event};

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
/// `n` ticks; the actions announced for the runner's own walks home (item 0) meanwhile.
fn walks_home(w: &mut World, n: u32) -> usize {
    let mut walks = 0;
    for _ in 0..n {
        w.step();
        walks += announced(w)
            .iter()
            .filter(|e| matches!(e, Event::CommanderAction { item: 0, .. }))
            .count();
    }
    walks
}
/// Five held enemy Guards at `spot`, and a held Observer of ours seeing them.
fn foes_at(w: &mut World, spot: (f64, f64)) {
    for i in 0..5 {
        let e = w.make_unit(UnitKind::Trooper, ENEMY, spot.0 + i as f64 * 16.0, spot.1);
        w.hold_unit(e);
    }
    let eye = w.make_unit(UnitKind::Observer, ME, spot.0 - 96.0, spot.1 - 96.0);
    w.hold_unit(eye);
}
fn defend(spot: (f64, f64), min: u16) -> Body {
    Body::Defend {
        x: spot.0,
        y: spot.1,
        r: 4.0,
        min: Some(min),
    }
}
/// No income: the starting crew stopped.
fn no_income(w: &mut World) {
    for h in harvesters(w, ME) {
        w.stop_unit(h);
    }
}

// ---------------- a defense's gathering ----------------

#[test]
fn a_defense_short_of_its_min_keeps_its_gathered_units_and_the_walk_home_leaves_them_be() {
    let mut w = world(140);
    let at = ground(&w, BldgKind::Depot);
    let spot = inward(&w, at, 34.0 * 32.0, 0.0);
    let gather = w.defend_gather(ME, (spot.0, spot.1, 4.0));
    // (sent out first by an attack on the gathering point: on the walk home's list)
    let ours = troopers(&mut w, 3, at);
    add(
        &mut w,
        1,
        None,
        Body::Attack {
            group: Group::Units(ours.clone()),
            target: Target::Area(gather.0, gather.1),
            r: None,
        },
    );
    assert!(run_until(&mut w, 40, |w| done(w, 1)));
    assert!(
        !w.commander_of(ME).unwrap().sent.is_empty(),
        "the attack's units are out"
    );
    foes_at(&mut w, spot);
    add(&mut w, 2, None, defend(spot, 4));
    assert!(
        run_until(&mut w, 20, |w| ours.iter().all(|&u| near(
            w, u, gather, 5.0
        ) && w
            .unit(u)
            .unwrap()
            .task
            == Task::Idle)),
        "three of four gathered, waiting"
    );
    assert_eq!(
        walks_home(&mut w, 30 * 40),
        0,
        "the walk home leaves the defense's units be"
    );
    assert!(
        ours.iter().all(|&u| near(&w, u, gather, 5.0)),
        "still gathered: no walking home and back"
    );
    assert_eq!(state(&w, 2), Some(State::Active));
}

#[test]
fn a_defenses_gathering_point_stands_on_ground_its_army_can_stand_on() {
    let mut w = world(143);
    let at = ground(&w, BldgKind::Depot);
    let spot = inward(&w, at, 30.0 * 32.0, 0.0);
    let first = w.defend_gather(ME, (spot.0, spot.1, 4.0));
    // (a Supply Depot of ours on the very point)
    let (tx, ty) = w.map.tile_of(first.0, first.1);
    w.make_building(BldgKind::Depot, ME, tx, ty, true);
    let gather = w.defend_gather(ME, (spot.0, spot.1, 4.0));
    assert_ne!(gather, first);
    let (gx, gy) = w.map.tile_of(gather.0, gather.1);
    assert!(
        w.map.passable(w.foot(UnitKind::Trooper), gx, gy),
        "off the Depot"
    );
    assert!(
        ((gather.0 - first.0).powi(2) + (gather.1 - first.1).powi(2)).sqrt() <= 4.0 * 32.0,
        "beside it"
    );
    foes_at(&mut w, spot);
    add(&mut w, 1, None, defend(spot, 4));
    let ours = troopers(&mut w, 3, at);
    assert!(
        run_until(&mut w, 40, |w| ours.iter().all(|&u| near(
            w, u, gather, 5.0
        ) && w
            .unit(u)
            .unwrap()
            .task
            == Task::Idle)),
        "gathered by the Depot"
    );
}

// ---------------- the saving clock ----------------

#[test]
fn produce_yields_only_while_the_saver_waits_for_gold_and_its_clock_starts_again_after() {
    let mut w = world(141);
    no_income(&mut w);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let (fx, fy) = spot_for(&w, ME, BldgKind::Forge);
    w.make_building(BldgKind::Forge, ME, fx, fy, true);
    let (sx, sy) = spot_for(&w, ME, BldgKind::Airfield);
    let stables = w.make_building(BldgKind::Airfield, ME, sx, sy, true);
    w.res[0] = [0, 0];
    add(
        &mut w,
        1,
        None,
        Body::Train {
            kind: UnitKind::Knight,
            count: 1,
            at: None,
        },
    );
    add(
        &mut w,
        2,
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
    run(&mut w, 22);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Gold)));
    assert_eq!(state(&w, 2), Some(State::Waiting(Why::Saving(1))));
    // The Stables falls: the Knight waits for one, saving nothing; production goes on.
    w.damage(stables, 1e9, None);
    run(&mut w, 1);
    assert!(
        matches!(
            state(&w, 1),
            Some(State::Waiting(Why::Needs(_) | Why::NeedsChain(..)))
        ),
        "{:?}",
        state(&w, 1)
    );
    let trooper = w.unit_cost(ME, UnitKind::Trooper)[0];
    w.res[0] = [trooper, 0];
    assert!(
        run_until(&mut w, 3, |w| !w.bldg(rax).unwrap().queue.is_empty()),
        "production again: {:?}",
        state(&w, 2)
    );
    // A Stables again: the Knight saves anew, from the start of its new wait.
    w.res[0] = [0, 0];
    let (sx, sy) = spot_for(&w, ME, BldgKind::Airfield);
    w.make_building(BldgKind::Airfield, ME, sx, sy, true);
    run(&mut w, 10);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Gold)));
    assert_ne!(
        state(&w, 2),
        Some(State::Waiting(Why::Saving(1))),
        "10 s of saving: not yet"
    );
    run(&mut w, 12);
    assert_eq!(state(&w, 2), Some(State::Waiting(Why::Saving(1))));
}

// ---------------- the background floor ----------------

#[test]
fn produce_yields_to_a_background_item_waiting_over_90_s() {
    let mut w = world(144);
    no_income(&mut w);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let (fx, fy) = spot_for(&w, ME, BldgKind::Forge);
    w.make_building(BldgKind::Forge, ME, fx, fy, true);
    let (dx, dy) = spot_for(&w, ME, BldgKind::Depot);
    w.make_building(BldgKind::Depot, ME, dx, dy, true);
    w.recalc_supply(ME);
    w.res[0] = [0, 0];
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
    // (a trickle: a Guard's worth every 20 s, spent as it comes)
    let trooper = w.unit_cost(ME, UnitKind::Trooper)[0];
    let research = Upgrade::Weapons.cost(1)[0];
    assert!(research > trooper);
    let made = |w: &World| {
        w.units
            .iter()
            .filter(|u| u.team == ME && u.kind == UnitKind::Trooper)
            .count()
            + w.bldg(rax).unwrap().queue.len()
    };
    for _ in 0..4 {
        w.res[0][0] += trooper;
        run(&mut w, 20);
    }
    assert!(made(&w) >= 3, "production while under 90 s: {}", made(&w));
    assert_ne!(state(&w, 2), Some(State::Waiting(Why::Saving(1))));
    run(&mut w, 12);
    assert_eq!(
        state(&w, 2),
        Some(State::Waiting(Why::Saving(1))),
        "past 90 s: produce yields"
    );
    let before = made(&w);
    w.res[0][0] = research;
    assert!(
        run_until(&mut w, 5, |w| run_of(w, 1)
            .is_some_and(|r| r.site.is_some())),
        "researched with the gold saved: {:?}",
        state(&w, 1)
    );
    assert_eq!(made(&w), before, "and no Guard meanwhile");
}

// ---------------- taking control, handing back ----------------

#[test]
fn taking_control_forgets_the_units_sent_out_and_a_hand_back_leaves_them_where_they_are() {
    let mut w = world(142);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 24.0 * 32.0, 0.0);
    let fighters = troopers(&mut w, 3, at);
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
    assert!(run_until(&mut w, 40, |w| done(w, 1)));
    run(&mut w, 4);
    assert!(!w.commander_of(ME).unwrap().sent.is_empty());
    let _ = w.apply(ME, &Command::Stop { unit: 99_999 });
    assert!(player_drives(&w));
    assert!(
        w.commander_of(ME).unwrap().sent.is_empty(),
        "the player's now: forgotten"
    );
    edit(&mut w, PlanEdit::Drive { commander: true }).unwrap();
    assert!(!player_drives(&w));
    assert_eq!(walks_home(&mut w, 30 * 20), 0, "nobody marched home");
    assert!(fighters.iter().all(|&u| near(&w, u, far, 5.0)));
}

// ---------------- a new order first ----------------

#[test]
fn a_new_order_goes_out_within_one_runner_turn_while_standing_items_keep_busy() {
    let mut w = world(145);
    let at = ground(&w, BldgKind::Depot);
    let out = inward(&w, at, 10.0 * 32.0, 0.0);
    for _ in 0..6 {
        let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
        w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    }
    let (dx, dy) = spot_for(&w, ME, BldgKind::Depot);
    w.make_building(BldgKind::Depot, ME, dx, dy, true);
    w.recalc_supply(ME);
    add(
        &mut w,
        1,
        None,
        Body::Produce {
            at: Producers::Every,
            mix: vec![(UnitKind::Trooper, 1)],
            supply: true,
            cap: 0,
            rally: Some(out),
            share: None,
        },
    );
    let far = inward(&w, at, 26.0 * 32.0, 0.0);
    add(
        &mut w,
        2,
        None,
        Body::Wave {
            pool: None,
            n: 3,
            target: Target::Area(far.0, far.1),
            repeat: true,
            extra: None,
        },
    );
    let spot = inward(&w, at, 30.0 * 32.0, 14.0 * 32.0);
    foes_at(&mut w, spot);
    add(&mut w, 3, None, defend(spot, 6));
    w.make_unit(UnitKind::Rider, ME, at.0, at.1);
    add(
        &mut w,
        4,
        None,
        Body::Scout {
            group: None,
            places: None,
        },
    );
    troopers(&mut w, 4, at);
    run(&mut w, 10);
    let mover = w.make_unit(UnitKind::Observer, ME, at.0, at.1 + 64.0);
    let ends = [
        inward(&w, at, 4.0 * 32.0, 6.0 * 32.0),
        inward(&w, at, 4.0 * 32.0, -6.0 * 32.0),
    ];
    // (contested: another item's action follows the move's at the next chance, so it was bidding on the same turn)
    let mut contested = 0;
    for k in 0..12u16 {
        // (three Guards home: a wave to launch, a defense to gather; the Barracks busy)
        troopers(&mut w, 3, at);
        let t0 = w.tick;
        let left = w
            .commander_of(ME)
            .unwrap()
            .pending
            .as_ref()
            .map_or(0, |p| p.at - t0);
        let (x, y) = ends[k as usize % 2];
        let id = 10 + k;
        add(
            &mut w,
            id,
            None,
            Body::Move {
                group: Group::Units(vec![mover]),
                x,
                y,
            },
        );
        let mut seen = None;
        for _ in 0..RUN_EVERY + LONGEST + 10 {
            w.step();
            if announced(&mut w)
                .iter()
                .any(|e| matches!(e, Event::CommanderAction { item, .. } if *item == id))
            {
                seen = Some(w.tick - t0);
                break;
            }
        }
        assert!(
            seen.is_some_and(|d| d <= RUN_EVERY + left),
            "move #{id}: announced after {seen:?} ticks, {left} left on the action in flight"
        );
        let next = (0..LONGEST + RUN_EVERY)
            .find(|_| {
                w.step();
                !announced(&mut w).is_empty()
            })
            .is_some();
        contested += next as u32;
        // (a while for the standing items)
        run(&mut w, 1 + k as u32 % 3);
        announced(&mut w);
    }
    assert!(
        contested >= 8,
        "the standing items kept bidding: {contested} of 12"
    );
}
