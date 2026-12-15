//! The commander (world/commander/): a seat's plan of typed items, carried out by the runner as ordinary orders, with
//! the player's direct orders taking units from it. Every item kind, `when`, spend order, ownership, refusals, the hands'
//! cap, duties, off, the stream, lockstep and replays.

use super::common::*;
use endfall_sim::world::Command;
use endfall_sim::world::commander::*;

const ME: u8 = PLAYER;

fn edit(w: &mut World, edit: PlanEdit) -> Result<(), String> {
    w.apply(ME, &Command::Plan { owner: ME, edit })
}
fn add(w: &mut World, id: u16, when: Option<When>, body: Body) {
    let at = w.commander_of(ME).unwrap().items.len() as u8;
    edit(
        w,
        PlanEdit::Insert {
            at,
            item: Item { id, when, body },
        },
    )
    .unwrap_or_else(|e| panic!("item #{id}: {e}"));
}
/// A rich world, no opponent moving, the commander on.
fn world(seed: u32) -> World {
    let mut w = rich(seed);
    edit(&mut w, PlanEdit::On).unwrap();
    w
}
fn ticks(w: &mut World, n: u32) {
    for _ in 0..n {
        w.step();
    }
}
fn run_of(w: &World, id: u16) -> Option<&Run> {
    w.commander_of(ME)?.items.iter().find(|r| r.item.id == id)
}
fn state(w: &World, id: u16) -> Option<State> {
    run_of(w, id).map(|r| r.state)
}
/// Whether item `id` ended done (it may have left the queue since).
fn done(w: &World, id: u16) -> bool {
    w.commander_of(ME)
        .unwrap()
        .finished
        .iter()
        .any(|&(i, ok)| i == id && ok)
}
fn run_until(w: &mut World, secs: u32, f: impl Fn(&World) -> bool) -> bool {
    for _ in 0..secs * TPS {
        w.step();
        if f(w) {
            return true;
        }
    }
    false
}
/// A point on open ground near the player's start (the middle of a spot a building could take).
fn ground(w: &World, kind: BldgKind) -> (f64, f64) {
    let (tx, ty) = spot_for(w, ME, kind);
    let d = kind.def();
    (
        (tx as f64 + d.w as f64 / 2.0) * 32.0,
        (ty as f64 + d.h as f64 / 2.0) * 32.0,
    )
}
/// `px` from `p` towards the middle of the map, and `side` px across (a base may lie by an edge).
fn inward(w: &World, p: (f64, f64), px: f64, side: f64) -> (f64, f64) {
    let (mx, my) = (w.map.ww() / 2.0, w.map.wh() / 2.0);
    let d = ((mx - p.0).powi(2) + (my - p.1).powi(2)).sqrt().max(1.0);
    let (ux, uy) = ((mx - p.0) / d, (my - p.1) / d);
    (p.0 + ux * px - uy * side, p.1 + uy * px + ux * side)
}
fn troopers(w: &mut World, n: usize, (x, y): (f64, f64)) -> Vec<Id> {
    (0..n)
        .map(|i| {
            w.make_unit(
                UnitKind::Trooper,
                ME,
                x + (i % 4) as f64 * 20.0,
                y + (i / 4) as f64 * 20.0,
            )
        })
        .collect()
}
fn near(w: &World, id: Id, (x, y): (f64, f64), tiles: f64) -> bool {
    let u = w.unit(id).unwrap();
    ((u.x - x).powi(2) + (u.y - y).powi(2)).sqrt() <= tiles * 32.0
}
fn claims(w: &World) -> Vec<Id> {
    w.commander_of(ME)
        .unwrap()
        .claims
        .iter()
        .map(|c| c.id)
        .collect()
}

// ---------------- every item kind ----------------

#[test]
fn a_build_item_places_its_building_with_the_nearest_free_worker_and_raises_it() {
    for mut w in [world(11), {
        let mut w = rich_vael(11);
        edit(&mut w, PlanEdit::On).unwrap();
        w
    }] {
        let f = w.factions[0];
        let (tx, ty) = spot_for(&w, ME, f.supply);
        add(
            &mut w,
            1,
            None,
            Body::Build {
                kind: f.supply,
                tx,
                ty,
                builder: None,
            },
        );
        assert!(
            run_until(&mut w, 120, |w| done(w, 1)),
            "{}: built ({:?})",
            f.name,
            state(&w, 1)
        );
        let b = w
            .bldgs
            .iter()
            .find(|b| b.kind == f.supply && (b.tx, b.ty) == (tx, ty));
        assert!(b.is_some_and(|b| b.done && b.team == ME));
        // (its builder went back to mining)
        assert!(run_until(&mut w, 5, |w| harvesters(w, ME).iter().all(
            |&h| matches!(w.unit(h).unwrap().task, Task::Gather { .. })
        )));
        assert!(claims(&w).is_empty(), "no item takes a unit");
    }
}

#[test]
fn a_build_item_with_a_named_builder_uses_it_and_a_refused_spot_fails_the_item() {
    let mut w = world(12);
    let h = harvesters(&w, ME)[2];
    let (tx, ty) = spot_for(&w, ME, BldgKind::Depot);
    add(
        &mut w,
        1,
        None,
        Body::Build {
            kind: BldgKind::Depot,
            tx,
            ty,
            builder: Some(h),
        },
    );
    ticks(&mut w, 11);
    let site = run_of(&w, 1).unwrap().site.unwrap();
    assert_eq!(w.unit(h).unwrap().task, Task::Build { b: site });
    // On the site just placed: refused, and the item fails with the placement's words.
    add(
        &mut w,
        2,
        None,
        Body::Build {
            kind: BldgKind::Depot,
            tx,
            ty,
            builder: None,
        },
    );
    ticks(&mut w, 10);
    assert_eq!(
        state(&w, 2),
        Some(State::Failed(Why::Refused(Refusal::Building)))
    );
}

#[test]
fn a_train_item_queues_its_count_two_deep_at_its_buildings() {
    let mut w = world(13);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let (dx, dy) = spot_for(&w, ME, BldgKind::Depot);
    w.make_building(BldgKind::Depot, ME, dx, dy, true);
    w.recalc_supply(ME);
    let before = count(&w, ME, UnitKind::Trooper);
    add(
        &mut w,
        1,
        None,
        Body::Train {
            kind: UnitKind::Trooper,
            count: 4,
            at: None,
        },
    );
    ticks(&mut w, 40);
    assert_eq!(
        w.bldg(rax).unwrap().queue.len(),
        QUEUE_DEPTH,
        "two deep, no more"
    );
    assert!(run_until(&mut w, 120, |w| done(w, 1)));
    assert!(run_until(&mut w, 120, |w| count(w, ME, UnitKind::Trooper)
        == before + 4));
    run(&mut w, 30);
    assert_eq!(
        count(&w, ME, UnitKind::Trooper),
        before + 4,
        "its count, no more"
    );
}

#[test]
fn a_research_item_researches_the_next_level_at_a_free_building() {
    let mut w = world(14);
    let (lab, up) = HUMANS
        .build_basic
        .iter()
        .chain(HUMANS.build_advanced)
        .find_map(|k| k.def().researches.first().map(|u| (*k, *u)))
        .unwrap();
    if let Some(req) = up.def().req {
        let (tx, ty) = spot_for(&w, ME, req);
        w.make_building(req, ME, tx, ty, true);
    }
    let (tx, ty) = spot_for(&w, ME, lab);
    w.make_building(lab, ME, tx, ty, true);
    add(&mut w, 1, None, Body::Research { up });
    ticks(&mut w, 11);
    assert_eq!(state(&w, 1), Some(State::Active));
    assert!(run_until(&mut w, 300, |w| done(w, 1)));
    assert_eq!(w.upgrades[0][up.index()], 1);
}

#[test]
fn a_move_item_takes_its_group_there_and_is_done() {
    let mut w = world(15);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 3, at);
    let to = ground(&w, BldgKind::Barracks);
    add(
        &mut w,
        1,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: to.0,
            y: to.1,
        },
    );
    assert!(run_until(&mut w, 40, |w| done(w, 1)), "{:?}", state(&w, 1));
    assert!(units.iter().all(|&u| near(&w, u, to, 3.0)));
}

#[test]
fn an_attack_item_kills_its_target_or_clears_its_area() {
    let mut w = world(16);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 4, at);
    let there = inward(&w, at, 160.0, 0.0);
    let foe = w.make_unit(UnitKind::Trooper, ENEMY, there.0, there.1);
    set_hp(&mut w, foe, 150.0);
    ticks(&mut w, 1); // (seen)
    add(
        &mut w,
        1,
        None,
        Body::Attack {
            group: Group::Units(units.clone()),
            target: Target::Unit(foe),
        },
    );
    ticks(&mut w, 11);
    assert!(units.iter().any(|&u| w.unit(u).unwrap().task
        == Task::Attack {
            target: foe,
            back: None
        }));
    assert!(run_until(&mut w, 30, |w| done(w, 1)));
    assert!(w.unit(foe).is_none());
    // An area: an attack-move by the plan's army (a selector: every army unit within 10 tiles).
    let to = inward(&w, at, 200.0, 60.0);
    let foe = w.make_unit(UnitKind::Trooper, ENEMY, to.0, to.1);
    add(
        &mut w,
        2,
        None,
        Body::Attack {
            group: Group::Pick {
                kinds: vec![],
                x: at.0,
                y: at.1,
                r: 10.0,
                count: 0,
            },
            target: Target::Area(to.0, to.1),
        },
    );
    assert!(run_until(&mut w, 40, |w| done(w, 2)), "{:?}", state(&w, 2));
    assert!(w.unit(foe).is_none());
}

#[test]
fn a_gather_item_sends_workers_to_its_mine() {
    let mut w = world(17);
    let (cx, cy) = core(&w, ME);
    let mine = w
        .map
        .nodes
        .iter()
        .min_by_key(|n| (n.tx - cx).abs() + (n.ty - cy).abs())
        .unwrap()
        .id;
    let idle: Vec<Id> = harvesters(&w, ME).into_iter().take(2).collect();
    for &h in &idle {
        w.stop_unit(h);
    }
    add(
        &mut w,
        1,
        None,
        Body::Gather {
            group: Group::Units(idle.clone()),
            mine,
        },
    );
    ticks(&mut w, 11);
    assert!(done(&w, 1));
    for h in idle {
        assert!(matches!(w.unit(h).unwrap().task, Task::Gather { node, .. } if node == mine));
    }
}

#[test]
fn a_hold_item_walks_its_group_into_its_area_and_holds_there_until_cancelled() {
    let mut w = world(18);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 3, at);
    let to = ground(&w, BldgKind::Barracks);
    add(
        &mut w,
        1,
        None,
        Body::Hold {
            group: Group::Units(units.clone()),
            x: to.0,
            y: to.1,
            r: 3.0,
        },
    );
    assert!(run_until(&mut w, 40, |w| units.iter().all(|&u| w
        .unit(u)
        .unwrap()
        .task
        == Task::Hold)));
    assert!(units.iter().all(|&u| near(&w, u, to, 4.0)));
    run(&mut w, 10);
    assert_eq!(state(&w, 1), Some(State::Active), "standing");
    edit(&mut w, PlanEdit::Cancel { id: 1 }).unwrap();
    assert!(state(&w, 1).is_none());
}

#[test]
fn a_defend_item_sends_the_free_army_at_enemies_in_its_area() {
    let mut w = world(19);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 4, at);
    let spot = inward(&w, at, 250.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Defend {
            x: spot.0,
            y: spot.1,
            r: 6.0,
        },
    );
    ticks(&mut w, 30);
    assert!(
        units.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle),
        "nothing to answer yet"
    );
    let foe = w.make_unit(UnitKind::Trooper, ENEMY, spot.0, spot.1);
    assert!(run_until(&mut w, 30, |w| w.unit(foe).is_none()), "answered");
    assert_eq!(state(&w, 1), Some(State::Active), "standing");
}

#[test]
fn the_rules_send_hurt_units_home_from_a_fight_and_keep_repairers_at_work() {
    let mut w = world(20);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 2, at);
    let away = inward(&w, at, 300.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Rules {
            focus: None,
            retreat_below: 40,
            repairers: 1,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Attack {
            group: Group::Units(units.clone()),
            target: Target::Area(away.0, away.1),
        },
    );
    let hurt = units[0];
    set_hp(&mut w, hurt, 10.0);
    assert!(run_until(&mut w, 5, |w| w
        .unit(hurt)
        .is_some_and(|u| matches!(u.task, Task::Move { .. }))));
    // A damaged building: one of the plan's workers repairs it.
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == ME && b.kind.def().hq)
        .unwrap()
        .id;
    let hp = w.bldg(hq).unwrap().maxhp * 0.5;
    w.damage(hq, hp, None);
    assert!(run_until(&mut w, 5, |w| w
        .units
        .iter()
        .any(|u| u.team == ME && u.task == Task::Repair { b: hq })));
}

// ---------------- when, and the order of play ----------------

#[test]
fn a_waiting_item_never_blocks_unrelated_items_and_starts_once_its_condition_holds() {
    let mut w = world(21);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 2, at);
    let to = ground(&w, BldgKind::Barracks);
    add(
        &mut w,
        1,
        Some(When::Gold(30_000)),
        Body::Train {
            kind: HUMANS.worker,
            count: 1,
            at: None,
        },
    );
    add(
        &mut w,
        2,
        Some(When::Time(30 * 3600)),
        Body::Defend {
            x: at.0,
            y: at.1,
            r: 4.0,
        },
    );
    add(
        &mut w,
        3,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: to.0,
            y: to.1,
        },
    );
    add(
        &mut w,
        4,
        Some(When::Done(3)),
        Body::Move {
            group: Group::Units(units),
            x: at.0,
            y: at.1,
        },
    );
    assert!(run_until(&mut w, 40, |w| done(w, 3)));
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Condition)));
    assert_eq!(state(&w, 2), Some(State::Waiting(Why::Condition)));
    assert!(
        run_until(&mut w, 40, |w| done(w, 4)),
        "after #3: {:?}",
        state(&w, 4)
    );
    w.res[0][0] = 31_000;
    assert!(run_until(&mut w, 2, |w| done(w, 1)), "its gold came");
    // An item waiting on one that failed fails.
    add(
        &mut w,
        5,
        None,
        Body::Build {
            kind: BldgKind::Depot,
            tx: 0,
            ty: 0,
            builder: None,
        },
    );
    add(
        &mut w,
        6,
        Some(When::Done(5)),
        Body::Research { up: Upgrade::Armor },
    );
    ticks(&mut w, 20);
    assert!(matches!(state(&w, 5), Some(State::Failed(_))));
    assert_eq!(state(&w, 6), Some(State::Failed(Why::ItemFailed(5))));
}

#[test]
fn spend_items_keep_their_order_while_moves_go_past_a_build_waiting_for_gold() {
    let mut w = world(22);
    w.res[0] = [60, 0];
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 2, at);
    let to = ground(&w, BldgKind::Barracks);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    add(
        &mut w,
        1,
        None,
        Body::Build {
            kind: BldgKind::Barracks,
            tx,
            ty,
            builder: None,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Train {
            kind: HUMANS.worker,
            count: 1,
            at: None,
        },
    );
    add(
        &mut w,
        3,
        None,
        Body::Move {
            group: Group::Units(units),
            x: to.0,
            y: to.1,
        },
    );
    ticks(&mut w, 11);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Gold)));
    assert_eq!(
        state(&w, 2),
        Some(State::Waiting(Why::After(1))),
        "a worker it could pay for waits its turn"
    );
    assert_eq!(w.res[0][0], 60, "nothing spent");
    assert!(run_until(&mut w, 40, |w| done(w, 3)), "the move went on");
    w.res[0][0] = 1000;
    assert!(run_until(&mut w, 2, |w| run_of(w, 1)
        .is_some_and(|r| r.site.is_some())));
    assert!(run_until(&mut w, 2, |w| done(w, 2)));
}

// ---------------- ownership ----------------

#[test]
fn a_direct_order_takes_a_unit_the_runner_leaves_it_and_a_finished_move_comes_back_after_20_s() {
    let mut w = world(23);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 1, at);
    let u = units[0];
    let theirs = (at.0 + 96.0, at.1);
    let plans = ground(&w, BldgKind::Barracks);
    add(
        &mut w,
        1,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: plans.0,
            y: plans.1,
        },
    );
    w.apply(
        ME,
        &Command::Move {
            unit: u,
            x: theirs.0,
            y: theirs.1,
        },
    )
    .unwrap();
    assert_eq!(claims(&w), vec![u], "the tap took it");
    run(&mut w, 10);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Held)));
    assert!(near(&w, u, theirs, 2.0), "where the player sent it");
    run(&mut w, 9);
    assert_eq!(claims(&w), vec![u], "still the player's before 20 s");
    assert!(
        run_until(&mut w, 2, |w| claims(w).is_empty()),
        "back to the plan, idle 20 s after the order"
    );
    assert!(run_until(&mut w, 30, |w| done(w, 1)));
    assert!(near(&w, u, plans, 2.0));
}

#[test]
fn hold_and_stop_keep_a_unit_the_players_until_a_release_edit() {
    for standing in [Command::Hold { unit: 0 }, Command::Stop { unit: 0 }] {
        let mut w = world(24);
        let at = ground(&w, BldgKind::Depot);
        let u = troopers(&mut w, 1, at)[0];
        let to = ground(&w, BldgKind::Barracks);
        let cmd = match standing {
            Command::Hold { .. } => Command::Hold { unit: u },
            _ => Command::Stop { unit: u },
        };
        w.apply(ME, &cmd).unwrap();
        add(
            &mut w,
            1,
            None,
            Body::Move {
                group: Group::Units(vec![u]),
                x: to.0,
                y: to.1,
            },
        );
        run(&mut w, 45);
        assert_eq!(claims(&w), vec![u], "{cmd:?}: no release by time");
        assert_eq!(state(&w, 1), Some(State::Waiting(Why::Held)));
        assert!(near(&w, u, at, 1.0));
        edit(&mut w, PlanEdit::Release { units: vec![u] }).unwrap();
        assert!(claims(&w).is_empty());
        assert!(run_until(&mut w, 30, |w| done(w, 1)), "{cmd:?}");
    }
}

#[test]
fn plan_items_never_take_units_whoever_wrote_them_and_a_mixed_group_uses_its_plan_members() {
    let mut w = world(25);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 3, at);
    let to = ground(&w, BldgKind::Barracks);
    // (the player's: a hold)
    w.apply(ME, &Command::Hold { unit: units[0] }).unwrap();
    add(
        &mut w,
        1,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: to.0,
            y: to.1,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Hold {
            group: Group::Units(vec![units[1]]),
            x: to.0,
            y: to.1,
            r: 2.0,
        },
    );
    assert_eq!(claims(&w), vec![units[0]], "an item takes nothing");
    ticks(&mut w, 11);
    assert_eq!(
        run_of(&w, 1).unwrap().given,
        vec![units[2]],
        "the hold took #2's member; the player's was never given"
    );
    run(&mut w, 30);
    assert_eq!(claims(&w), vec![units[0]]);
    assert_eq!(
        w.unit(units[0]).unwrap().task,
        Task::Hold,
        "the runner left it"
    );
    assert!(near(&w, units[0], at, 1.0));
    assert!(
        near(&w, units[1], to, 3.0) && near(&w, units[2], to, 3.0),
        "its plan members went"
    );
    assert!(done(&w, 1));
}

// ---------------- refusals ----------------

#[test]
fn a_refused_edit_changes_nothing_and_says_why() {
    let mut w = Game::new(26, 1); // (seat 1 an AI)
    let armor = Upgrade::Armor.index() as f64;
    let research = |at: f64, id: f64| vec![2., at, id, 0., 2., armor];
    assert_eq!(w.plan_edit(&research(0., 1.)), "The commander is off");
    assert_eq!(w.plan_edit(&[0.]), "");
    let to_x = 900.0;
    let mine = w.world().units.iter().find(|u| u.team == ME).unwrap().id;
    let foe = w.world().units.iter().find(|u| u.team == ENEMY).unwrap().id;
    let bldg = w.world().bldgs[0].id;
    let node = w.world().map.nodes[0].id;
    let mv = |ids: &[f64]| {
        let mut e = vec![2., 0., 2., 0., 3., 0., ids.len() as f64];
        e.extend(ids);
        e.extend([to_x, 900.]);
        e
    };
    let mut first = mv(&[mine as f64]);
    first[2] = 1.;
    assert_eq!(w.plan_edit(&first), "");
    let hash = w.world().state_hash();
    let status = w.plan_status();
    let refused: Vec<(Vec<f64>, &str)> = vec![
        (mv(&[foe as f64]), "Not your unit"),
        (mv(&[bldg as f64]), "Unknown unit"),
        (mv(&[node as f64]), "Unknown unit"),
        (mv(&[99_999.]), "Unknown unit"),
        (mv(&[mine as f64, mine as f64]), "Duplicate unit"),
        (mv(&[]), "Name 1 to 255 units"),
        (
            vec![2., 0., 2., 0., 3., 0., 1., mine as f64, -5., 9.],
            "Point off the map",
        ),
        (
            vec![2., 0., 2., 0., 3., 0., 1., mine as f64, 1e9, 9.],
            "Point off the map",
        ),
        (research(0., 0.), "Item ids start at 1"),
        (research(9., 2.), "No such place in the plan"),
        (research(0., 1.), "Item #1 is in the plan already"),
        (
            vec![2., 0., 2., 0., 4., 0., 1., mine as f64, 0., foe as f64],
            "Enemy outside sight",
        ),
        (
            vec![2., 0., 2., 0., 5., 0., 1., mine as f64, bldg as f64],
            "Unknown mine",
        ),
        (
            vec![2., 0., 2., 0., 1., HUMANS.worker.index() as f64, 0., 0.],
            "Train 1 to 50",
        ),
        (
            vec![2., 0., 2., 0., 8., 0., 100., 0.],
            "Retreat below 0 to 99, repairers 0 to 16",
        ),
        (
            vec![2., 0., 2., 0., 7., 100., 100., 500.],
            "Radius 0 to 128 tiles",
        ),
        (vec![4., 7.], "No item #7"),
        (vec![5., 1., 3.], "No such place in the plan"),
        (vec![3., 7., 7., 0., 2., armor], "No item #7"),
        (vec![9., 1., foe as f64], "Not your unit"),
        (vec![2., 0.], "Malformed plan edit"),
        (vec![42.], "Malformed plan edit"),
        (vec![0., 0.], "Malformed plan edit"),
    ];
    for (e, why) in refused {
        assert_eq!(w.plan_edit(&e), why, "{e:?}");
        assert_eq!(w.world().state_hash(), hash, "{e:?} changed nothing");
        assert_eq!(w.plan_status(), status, "{e:?}");
    }
    // A kind of the other people.
    let vael_hq = VAEL.hq.index() as f64;
    assert_eq!(
        w.plan_edit(&[2., 0., 2., 0., 0., vael_hq, 10., 10., 0.]),
        "Not one of your buildings"
    );
    // The queue is full at 32.
    for id in 2..=32 {
        assert_eq!(w.plan_edit(&research(0., id as f64)), "", "#{id}");
    }
    assert_eq!(
        w.plan_edit(&research(0., 33.)),
        "The plan is full (32 items)"
    );
    // An AI seat, another seat's owner, a seat out of range: refused by the world.
    let mut wd = World::new(26, 1);
    for (seat, owner) in [(1, 1), (0, 1), (9, 9)] {
        assert!(
            wd.apply(
                seat,
                &Command::Plan {
                    owner,
                    edit: PlanEdit::On
                }
            )
            .is_err()
        );
    }
    assert!(!wd.commander_on(0) && !wd.commander_on(1));
}

// ---------------- the hands ----------------

#[test]
fn the_runner_is_held_to_the_master_hands_a_group_order_one_action_the_player_never_charged() {
    let mut w = world(27);
    let at = ground(&w, BldgKind::Depot);
    let to = ground(&w, BldgKind::Barracks);
    let units = troopers(&mut w, 32, at);
    for (i, &u) in units.iter().enumerate() {
        add(
            &mut w,
            i as u16 + 1,
            None,
            Body::Move {
                group: Group::Units(vec![u]),
                x: to.0,
                y: to.1,
            },
        );
    }
    // (items given their order, those done since included: a done item leaves the queue)
    let given = |w: &World| {
        let c = w.commander_of(ME).unwrap();
        let out = c
            .items
            .iter()
            .filter(|r| !r.given.is_empty() && !r.state.ended())
            .count();
        out + c.finished.len()
    };
    let mut most = (0, 0);
    for tick in 1..=30 * 15 {
        w.step();
        let (m, s) = w.commander_of(ME).unwrap().recent_actions(w.tick);
        most = (most.0.max(m), most.1.max(s));
        if tick == 30 {
            assert!(
                given(&w) <= 3,
                "three orders a second at most ({})",
                given(&w)
            );
        }
        // (the player's own orders, as many as wanted, are never charged)
        if tick % 2 == 0 {
            let h = harvesters(&w, ME)[0];
            w.apply(ME, &Command::Stop { unit: h }).unwrap();
        }
    }
    assert!(most.1 <= 3 && most.0 <= 150, "{most:?}");
    assert_eq!(given(&w), 32, "all given within 15 s");
    // A group order is one action: 30 units sent by one item.
    let mut w = world(28);
    let units = troopers(&mut w, 30, at);
    add(
        &mut w,
        1,
        None,
        Body::Move {
            group: Group::Units(units),
            x: to.0,
            y: to.1,
        },
    );
    ticks(&mut w, 11);
    assert_eq!(w.commander_of(ME).unwrap().recent_actions(w.tick), (1, 1));
}

// ---------------- duties, off, pause ----------------

#[test]
fn turning_the_commander_on_clears_the_duties_and_refuses_them_while_it_is_on() {
    let mut w = rich(29);
    let duty = Command::Duty {
        owner: ME,
        order: DutyOrder::Set {
            version: 1,
            params: duty_preset(&HUMANS, false)[0].clone(),
            expires: None,
        },
    };
    w.apply(ME, &duty).unwrap();
    assert!(w.duties[0][0].is_some());
    edit(&mut w, PlanEdit::On).unwrap();
    assert!(w.duties[0].iter().all(Option::is_none), "cleared");
    assert!(w.apply(ME, &duty).is_err(), "refused while on");
    edit(&mut w, PlanEdit::Off).unwrap();
    assert!(w.apply(ME, &duty).is_ok(), "allowed again once off");
}

#[test]
fn off_runs_nothing_and_hashes_as_a_game_that_never_had_a_commander() {
    let mut a = World::new(30, 1);
    let mut b = World::new(30, 1);
    let at = ground(&b, BldgKind::Depot);
    edit(&mut b, PlanEdit::On).unwrap();
    let units: Vec<Id> = harvesters(&b, ME);
    add(
        &mut b,
        1,
        None,
        Body::Move {
            group: Group::Units(units),
            x: at.0,
            y: at.1,
        },
    );
    assert_ne!(a.state_hash(), b.state_hash(), "a plan is hashed while on");
    edit(&mut b, PlanEdit::Off).unwrap();
    assert_eq!(a.state_hash(), b.state_hash());
    for _ in 0..30 * 60 {
        a.step();
        b.step();
    }
    assert_eq!(a.state_hash(), b.state_hash(), "nothing ran");
}

#[test]
fn pause_stops_the_plans_moving_units_and_resume_sends_them_on() {
    let mut w = world(31);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 3, at);
    let far = (w.map.ww() / 2.0, w.map.wh() / 2.0);
    add(
        &mut w,
        1,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: far.0,
            y: far.1,
        },
    );
    run(&mut w, 2);
    assert!(
        units
            .iter()
            .all(|&u| matches!(w.unit(u).unwrap().task, Task::Move { .. }))
    );
    edit(&mut w, PlanEdit::Pause).unwrap();
    assert!(
        units.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle),
        "stopped at once"
    );
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Paused)));
    run(&mut w, 3);
    assert!(
        units.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle),
        "nothing given while paused"
    );
    assert!(claims(&w).is_empty(), "the plan's units stay the plan's");
    edit(&mut w, PlanEdit::Resume).unwrap();
    ticks(&mut w, 11);
    assert!(
        units
            .iter()
            .all(|&u| matches!(w.unit(u).unwrap().task, Task::Move { .. }))
    );
}

// ---------------- replays, lockstep, the stream ----------------

#[test]
fn the_same_plan_edits_and_orders_give_the_same_game_and_its_log_replays_it() {
    for seed in [3u32, 77] {
        let mut g = Game::new(seed, 1);
        let mut r = Mulberry32::new(seed ^ 0x5eed);
        let mut pr = Mulberry32::new(seed ^ 0xc0aa);
        assert_eq!(g.plan_edit(&[0.]), "");
        // (a plan that does things: a depot, workers, the army out)
        let f = g.world().factions[0];
        let (tx, ty) = spot_for(g.world(), ME, f.supply);
        let build = [
            2.,
            0.,
            1.,
            0.,
            0.,
            f.supply.index() as f64,
            tx as f64,
            ty as f64,
            0.,
        ];
        assert_eq!(g.plan_edit(&build), "");
        let workers = [2., 1., 2., 1., 300., 1., f.worker.index() as f64, 3., 0.];
        assert_eq!(g.plan_edit(&workers), "");
        let mut hashes = Vec::new();
        for tick in 0..30 * 150 {
            if tick % 9 == 0 {
                random_order_with(&mut g, &mut r, false);
            }
            if tick % 13 == 0 {
                random_plan(&mut g, &mut pr);
            }
            g.step();
            hashes.push(g.world().state_hash());
        }
        let log = g.world().log.clone().unwrap();
        assert!(
            log.iter()
                .any(|(_, _, c)| matches!(c, Command::Plan { .. }))
        );
        let mut w = World::new(seed, 1);
        let mut next = 0;
        for (i, want) in hashes.iter().enumerate() {
            while next < log.len() && log[next].0 == w.tick {
                let _ = w.apply(log[next].1, &log[next].2);
                next += 1;
            }
            w.step();
            assert_eq!(
                w.state_hash(),
                *want,
                "seed {seed}: diverged at tick {}",
                i + 1
            );
        }
        assert!(g.start_replay());
        assert_eq!(g.plan_edit(&[0.]), "Watching a replay");
        for (i, want) in hashes.iter().enumerate() {
            g.step();
            assert_eq!(
                g.world().state_hash(),
                *want,
                "seed {seed}: watched again, diverged at {}",
                i + 1
            );
        }
    }
}

#[test]
fn an_online_game_carries_no_plan_edits() {
    let mut g = Game::new(32, 1);
    assert_eq!(g.plan_edit(&[0.]), "");
    g.start_lockstep();
    assert!(!g.world().commander_on(ME), "cleared on going online");
    assert_eq!(g.plan_edit(&[0.]), "The commander is single player only");
    assert!(g.take_orders().is_empty(), "nothing sent");
    // One arriving in a turn is dropped.
    let wire = Command::Plan {
        owner: ME,
        edit: PlanEdit::On,
    }
    .encode();
    assert!(g.receive_turn(0, &[ME], &[wire.len() as u32], &wire));
    g.step();
    assert!(!g.world().commander_on(ME));
}

#[test]
fn the_stream_tells_what_happened_in_the_seats_own_words_and_the_header_names_places_groups_and_sites()
 {
    let mut g = Game::new(33, 1);
    g.disable_ai();
    assert_eq!(g.commander_stream(), "[]");
    assert_eq!(g.commander_header(), "null");
    assert_eq!(g.plan_edit(&[0.]), "");
    let f = g.world().factions[0];
    let (tx, ty) = spot_for(g.world(), ME, f.supply);
    let build = [
        2.,
        0.,
        1.,
        0.,
        0.,
        f.supply.index() as f64,
        tx as f64,
        ty as f64,
        0.,
    ];
    assert_eq!(g.plan_edit(&build), "");
    // A refused edit is told at once, as a wake.
    assert_eq!(g.plan_edit(&build), "Item #1 is in the plan already");
    let lines = g.commander_stream();
    assert!(lines.contains("!! refused: insert #1 build"), "{lines}");
    assert!(g.commander_wake());
    let mut all = String::new();
    for _ in 0..30 * 90 {
        g.step();
    }
    all += &g.commander_stream();
    assert!(!g.commander_wake() || all.contains("!!"));
    let name = f.supply.def().name;
    assert!(
        all.contains(&format!("! done: {name} {tx},{ty} at your main base")),
        "{all}"
    );
    assert!(
        all.contains(&format!("! done: #1 build {name} {tx},{ty}")),
        "{all}"
    );
    assert!(all.contains(". gold "), "a state line: {all}");
    assert!(!all.contains("seat 0"), "its own words: {all}");
    // An item that fails wakes the model.
    let bad = [
        2.,
        0.,
        2.,
        0.,
        0.,
        f.supply.index() as f64,
        tx as f64,
        ty as f64,
        0.,
    ];
    assert_eq!(g.plan_edit(&bad), "");
    for _ in 0..20 {
        g.step();
    }
    let lines = g.commander_stream();
    assert!(lines.contains("!! failed: #2 build"), "{lines}");
    assert!(g.commander_wake());
    // The header: its main base, the mines it knows, its idle army as groups, and sites for what it can build.
    let header = g.commander_header();
    for part in [
        "\"landmarks\":[{\"name\":\"your main base\"",
        "\"mines\":[{\"id\":",
        "\"sites\":{",
        "\"plan\":{\"on\":true",
    ] {
        assert!(header.contains(part), "{part} in {header}");
    }
    assert!(
        header.contains(&format!("\"{}\":[{{\"tx\":", f.supply.def().key)),
        "{header}"
    );
}

#[test]
fn idle_army_is_told_with_a_group_name_and_its_ids() {
    let mut g = Game::new(34, 1);
    g.disable_ai();
    assert_eq!(g.plan_edit(&[0.]), "");
    let (cx, cy) = core(g.world(), ME);
    let ids: Vec<u32> = (0..3)
        .map(|i| {
            g.debug_spawn(
                ME,
                "trooper",
                (cx as f64 + 6.0) * 32.0 + i as f64 * 20.0,
                (cy as f64 + 6.0) * 32.0,
            )
        })
        .collect();
    for _ in 0..30 * 3 {
        g.step();
    }
    let lines = g.commander_stream();
    let what = counted(UnitKind::Trooper.def().name, 3);
    assert!(
        lines.contains(&format!("! idle: g1 {what} at your main base")),
        "{lines}"
    );
    let named = format!("\"groups\":{{\"g1\":[{},{},{}]}}", ids[0], ids[1], ids[2]);
    assert!(lines.contains(&named), "{lines}");
}
