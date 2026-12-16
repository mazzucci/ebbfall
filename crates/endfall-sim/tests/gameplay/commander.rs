//! The commander (world/commander/): a seat's plan of typed items, carried out by the runner as ordinary orders,
//! announced `lead` ticks ahead (by its steps), with one driver at a time. Every item kind, `when`, spend order, the driver, announced
//! actions, refusals, the hands' cap, duties, off, pause, the stream, lockstep and replays.

use super::common::*;
use endfall_sim::world::commander::*;
use endfall_sim::world::{Command, Event};

pub(super) const ME: u8 = PLAYER;
/// A move's lead (two steps: the units, the target).
pub(super) const MOVE_LEAD: u32 = LEAD_BASE + 2 * LEAD_STEP;
/// The longest lead an action has (a build's: four steps).
pub(super) const LONGEST: u32 = LEAD_BASE + 4 * LEAD_STEP;
/// Ticks within which an item inserted now has its first action carried out: a runner's turn, then the longest lead.
pub(super) const ACT: u32 = RUN_EVERY + LONGEST + 1;

pub(super) fn edit(w: &mut World, edit: PlanEdit) -> Result<(), String> {
    w.apply(ME, &Command::Plan { owner: ME, edit })
}
pub(super) fn add(w: &mut World, id: u16, when: Option<When>, body: Body) {
    let at = w.commander_of(ME).unwrap().items.len() as u8;
    edit(
        w,
        PlanEdit::Insert {
            at,
            item: Item {
                id,
                when,
                body,
                background: false,
            },
        },
    )
    .unwrap_or_else(|e| panic!("item #{id}: {e}"));
}
/// A rich world, no opponent moving, the commander on.
pub(super) fn world(seed: u32) -> World {
    let mut w = rich(seed);
    edit(&mut w, PlanEdit::On).unwrap();
    w
}
pub(super) fn ticks(w: &mut World, n: u32) {
    for _ in 0..n {
        w.step();
    }
}
pub(super) fn run_of(w: &World, id: u16) -> Option<&Run> {
    w.commander_of(ME)?.items.iter().find(|r| r.item.id == id)
}
pub(super) fn state(w: &World, id: u16) -> Option<State> {
    run_of(w, id).map(|r| r.state)
}
/// Whether item `id` ended done (it may have left the queue since).
pub(super) fn done(w: &World, id: u16) -> bool {
    w.commander_of(ME)
        .unwrap()
        .finished
        .iter()
        .any(|&(i, ok)| i == id && ok)
}
pub(super) fn run_until(w: &mut World, secs: u32, f: impl Fn(&World) -> bool) -> bool {
    for _ in 0..secs * TPS {
        w.step();
        if f(w) {
            return true;
        }
    }
    false
}
/// A point on open ground near the player's start (the middle of a spot a building could take).
pub(super) fn ground(w: &World, kind: BldgKind) -> (f64, f64) {
    let (tx, ty) = spot_for(w, ME, kind);
    let d = kind.def();
    (
        (tx as f64 + d.w as f64 / 2.0) * 32.0,
        (ty as f64 + d.h as f64 / 2.0) * 32.0,
    )
}
/// `px` from `p` towards the middle of the map, and `side` px across (a base may lie by an edge).
pub(super) fn inward(w: &World, p: (f64, f64), px: f64, side: f64) -> (f64, f64) {
    let (mx, my) = (w.map.ww() / 2.0, w.map.wh() / 2.0);
    let d = ((mx - p.0).powi(2) + (my - p.1).powi(2)).sqrt().max(1.0);
    let (ux, uy) = ((mx - p.0) / d, (my - p.1) / d);
    (p.0 + ux * px - uy * side, p.1 + uy * px + ux * side)
}
pub(super) fn middle_of(w: &World, ids: &[Id]) -> (f64, f64) {
    let n = ids.len() as f64;
    (
        ids.iter().map(|&u| w.unit(u).unwrap().x).sum::<f64>() / n,
        ids.iter().map(|&u| w.unit(u).unwrap().y).sum::<f64>() / n,
    )
}
pub(super) fn troopers(w: &mut World, n: usize, (x, y): (f64, f64)) -> Vec<Id> {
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
pub(super) fn near(w: &World, id: Id, (x, y): (f64, f64), tiles: f64) -> bool {
    let u = w.unit(id).unwrap();
    ((u.x - x).powi(2) + (u.y - y).powi(2)).sqrt() <= tiles * 32.0
}
pub(super) fn player_drives(w: &World) -> bool {
    w.commander_of(ME).unwrap().player_drives
}
/// The commander's announcements this tick, taken out of the world's events.
pub(super) fn announced(w: &mut World) -> Vec<Event> {
    let (mine, rest): (Vec<Event>, Vec<Event>) = std::mem::take(&mut w.events)
        .into_iter()
        .partition(|e| matches!(e, Event::CommanderAction { .. }));
    w.events = rest;
    mine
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
    ticks(&mut w, ACT);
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
    ticks(&mut w, ACT);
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
    // (two trains, one at a time: a runner's turn and a train's lead each)
    ticks(&mut w, 2 * (RUN_EVERY + LEAD_BASE + 2 * LEAD_STEP) + 10);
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
    ticks(&mut w, ACT);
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
            r: None,
        },
    );
    ticks(&mut w, ACT);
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
            r: None,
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
    ticks(&mut w, ACT);
    for &h in &idle {
        assert!(matches!(w.unit(h).unwrap().task, Task::Gather { node, .. } if node == mine));
    }
    assert!(
        run_until(&mut w, 20, |w| done(w, 1)),
        "done once they got there"
    );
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
            min: None,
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
            r: None,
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
    // (a free worker: one walking to its mine with nothing carried; past the start, a mining round at most)
    assert!(run_until(&mut w, 10, |w| w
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
            min: None,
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
    ticks(&mut w, 30);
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
    // (the move's turn and lead: the workers not yet sent to mine, one free to build once there is gold)
    ticks(&mut w, RUN_EVERY + MOVE_LEAD + 1);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Gold)));
    assert_eq!(
        state(&w, 2),
        Some(State::Waiting(Why::After(1))),
        "a worker it could pay for waits its turn"
    );
    assert_eq!(w.res[0][0], 60, "nothing spent");
    assert!(run_until(&mut w, 40, |w| done(w, 3)), "the move went on");
    w.res[0][0] = 1000;
    // (the build's lead: four steps)
    assert!(run_until(&mut w, 3, |w| run_of(w, 1)
        .is_some_and(|r| r.site.is_some())));
    assert!(run_until(&mut w, 2, |w| done(w, 2)));
}

// ---------------- the driver, and announced actions ----------------

#[test]
fn the_commander_drives_once_on_and_any_ordinary_order_takes_control_failing_the_items_under_way() {
    let orders: [fn(&World) -> Command; 5] = [
        |w| Command::Move {
            unit: harvesters(w, ME)[0],
            x: 500.0,
            y: 500.0,
        },
        |w| Command::Hold {
            unit: harvesters(w, ME)[1],
        },
        |w| Command::Rally {
            bldg: w.bldgs.iter().find(|b| b.team == ME).unwrap().id,
            x: 600.0,
            y: 600.0,
            node: None,
        },
        |w| Command::Queue {
            bldg: w.bldgs.iter().find(|b| b.team == ME).unwrap().id,
            kind: UnitKind::Knight, // (refused: a Castle trains Villagers; a refused order takes control all the same)
        },
        |_| Command::Stop { unit: 99_999 }, // (no such unit: ignored, and still the player's hand on the controls)
    ];
    for order in orders {
        let mut w = world(40);
        assert!(!player_drives(&w), "the commander drives once on");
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
        add(
            &mut w,
            2,
            Some(When::Time(30 * 3600)),
            Body::Research { up: Upgrade::Armor },
        );
        add(
            &mut w,
            3,
            None,
            Body::Rules {
                focus: None,
                retreat_below: 30,
                repairers: 0,
            },
        );
        ticks(&mut w, ACT);
        assert_eq!(state(&w, 1), Some(State::Active));
        // A plan edit is not an order: the commander still drives.
        add(
            &mut w,
            4,
            Some(When::Time(30 * 3600)),
            Body::Research {
                up: Upgrade::Weapons,
            },
        );
        assert!(!player_drives(&w));
        let cmd = order(&w);
        let _ = w.apply(ME, &cmd);
        assert!(player_drives(&w), "{cmd:?} took control");
        assert_eq!(
            state(&w, 1),
            Some(State::Failed(Why::ControlTaken)),
            "{cmd:?}"
        );
        assert_eq!(
            state(&w, 2),
            Some(State::Waiting(Why::Condition)),
            "waiting items stay"
        );
        assert_eq!(state(&w, 3), Some(State::Active), "standing rules stay");
        assert!(
            units
                .iter()
                .all(|&u| matches!(w.unit(u).unwrap().task, Task::Move { .. })),
            "nothing stopped: units keep their orders"
        );
    }
    // The tide's retreat setting is a setting, not an order; conceding gives up the game, not the controls.
    let mut w = world(41);
    w.apply(ME, &Command::SetRetreat { on: false }).unwrap();
    assert!(!player_drives(&w), "a setting keeps the commander driving");
    w.apply(ME, &Command::Concede).unwrap();
    assert!(!player_drives(&w));
}

/// The first action announced for item 1 in `w`: its kind, and its lead (ticks from the announcement to `at`).
fn first_lead(w: &mut World) -> (&'static str, u32) {
    for _ in 0..90 {
        w.step();
        for e in announced(w) {
            if let Event::CommanderAction {
                item: 1, kind, at, ..
            } = e
            {
                return (kind, at - w.tick);
            }
        }
    }
    panic!("nothing announced in 3 s");
}

#[test]
fn each_action_s_lead_is_its_steps_of_visible_play_a_produce_repeat_one() {
    let barracks = |w: &mut World| {
        let (tx, ty) = spot_for(w, ME, BldgKind::Barracks);
        w.make_building(BldgKind::Barracks, ME, tx, ty, true);
        let (dx, dy) = spot_for(w, ME, BldgKind::Depot);
        w.make_building(BldgKind::Depot, ME, dx, dy, true);
        w.recalc_supply(ME);
    };
    let two = LEAD_BASE + 2 * LEAD_STEP;
    // a move: the units, the target
    let mut w = world(61);
    let home = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 2, home);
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
    assert_eq!(first_lead(&mut w), ("move", two));
    // an attack: the units, Attack, the target
    let mut w = world(62);
    let home = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 2, home);
    let to = ground(&w, BldgKind::Barracks);
    add(
        &mut w,
        1,
        None,
        Body::Attack {
            group: Group::Units(units),
            target: Target::Area(to.0, to.1),
            r: None,
        },
    );
    assert_eq!(first_lead(&mut w), ("attack", LEAD_BASE + 3 * LEAD_STEP));
    // a build: the worker, Build, the building's button, its tile
    let mut w = world(63);
    w.res[0][0] = 2000;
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
    assert_eq!(first_lead(&mut w), ("build", LEAD_BASE + 4 * LEAD_STEP));
    assert_eq!(LEAD_BASE + 4 * LEAD_STEP, LONGEST);
    // a train: the building, the unit's button
    let mut w = world(64);
    barracks(&mut w);
    add(
        &mut w,
        1,
        None,
        Body::Train {
            kind: UnitKind::Trooper,
            count: 1,
            at: None,
        },
    );
    assert_eq!(first_lead(&mut w), ("train", two));
    // standing production: the button pressed again
    let mut w = world(65);
    barracks(&mut w);
    add(
        &mut w,
        1,
        None,
        Body::Produce {
            at: Producers::Kind(BldgKind::Barracks),
            mix: vec![(UnitKind::Trooper, 1)],
            supply: false,
            cap: 0,
            rally: None,
            share: None,
        },
    );
    assert_eq!(first_lead(&mut w), ("train", REPEAT_LEAD));
    assert_eq!(REPEAT_LEAD, LEAD_BASE + LEAD_STEP);
    // a research: the building, its button
    let mut w = world(66);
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
    assert_eq!(first_lead(&mut w), ("research", two));
    // the hands: one action charged, whatever its steps
    assert_eq!(w.commander_of(ME).unwrap().recent_actions(w.tick).0, 1);
}

#[test]
fn an_announced_action_is_carried_out_exactly_lead_ticks_later() {
    let mut w = world(42);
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
    let mut seen = Vec::new();
    while seen.is_empty() {
        w.step();
        seen = announced(&mut w);
        assert!(w.tick < 60, "announced within a turn");
    }
    let t = w.tick;
    match &seen[..] {
        [
            Event::CommanderAction {
                team,
                item,
                kind,
                units: us,
                x,
                y,
                tile,
                at,
                ..
            },
        ] => {
            assert_eq!(
                (*team, *item, *kind, *tile, *at),
                (ME, 1, "move", None, t + MOVE_LEAD)
            );
            assert_eq!((*x, *y), to);
            let mut us = us.clone();
            us.sort();
            assert_eq!(us, units);
        }
        e => panic!("{e:?}"),
    }
    assert_eq!(
        w.commander_of(ME).unwrap().recent_actions(w.tick).0,
        1,
        "charged when announced"
    );
    for _ in 1..MOVE_LEAD {
        w.step();
        assert!(
            units.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle),
            "not before tick {}",
            t + MOVE_LEAD
        );
    }
    w.step();
    assert_eq!(w.tick, t + MOVE_LEAD);
    assert!(
        units
            .iter()
            .all(|&u| matches!(w.unit(u).unwrap().task, Task::Move { .. }))
    );
    // A build's announcement names its kind and tile, and its worker.
    let (tx, ty) = spot_for(&w, ME, BldgKind::Depot);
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
    let mut seen = Vec::new();
    while seen.is_empty() {
        w.step();
        seen = announced(&mut w);
    }
    assert!(
        matches!(&seen[0], Event::CommanderAction { kind: "build", key: "depot", tile: Some(p), units, .. }
        if *p == (tx, ty) && units.len() == 1)
    );
}

#[test]
fn taking_control_drops_the_announced_action_and_the_runner_then_gives_no_orders() {
    let mut w = world(43);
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
    while announced(&mut w).is_empty() {
        w.step();
    }
    ticks(&mut w, 3);
    let h = harvesters(&w, ME)[0];
    w.apply(ME, &Command::Stop { unit: h }).unwrap();
    assert!(w.commander_of(ME).unwrap().pending.is_none(), "dropped");
    assert_eq!(state(&w, 1), Some(State::Failed(Why::ControlTaken)));
    // While the player drives: edits are taken, nothing is announced, charged or given.
    let charged = w.commander_of(ME).unwrap().acts.len();
    add(
        &mut w,
        2,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: to.0,
            y: to.1,
        },
    );
    edit(&mut w, PlanEdit::Reorder { id: 2, to: 0 }).unwrap();
    edit(
        &mut w,
        PlanEdit::Replace {
            id: 2,
            item: Item {
                id: 3,
                when: None,
                body: Body::Move {
                    group: Group::Units(units.clone()),
                    x: to.0,
                    y: to.1,
                },
                background: false,
            },
        },
    )
    .unwrap();
    for _ in 0..30 * 10 {
        w.step();
        assert!(announced(&mut w).is_empty());
    }
    assert!(
        units.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle),
        "no orders given"
    );
    assert!(
        w.commander_of(ME).unwrap().acts.len() <= charged,
        "nothing charged"
    );
    assert_eq!(state(&w, 3), Some(State::Waiting(Why::Condition)));
    // Handed back: the queue runs from where things stand.
    edit(&mut w, PlanEdit::Drive { commander: true }).unwrap();
    assert!(run_until(&mut w, 30, |w| done(w, 3)));
    assert!(units.iter().all(|&u| near(&w, u, to, 3.0)));
    // A selection's drive edit takes control as an order does.
    add(
        &mut w,
        4,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: at.0,
            y: at.1,
        },
    );
    // (announced, in flight: a runner's turn, not yet its lead)
    ticks(&mut w, RUN_EVERY + 2);
    edit(&mut w, PlanEdit::Drive { commander: false }).unwrap();
    assert!(player_drives(&w));
    assert_eq!(state(&w, 4), Some(State::Failed(Why::ControlTaken)));
}

#[test]
fn an_action_no_longer_valid_when_due_drops_harmlessly() {
    // A build whose gold went before it was due: nothing placed, nothing spent; it goes up once paid for.
    let mut w = world(44);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Depot);
    add(
        &mut w,
        1,
        None,
        Body::Build {
            kind: BldgKind::Depot,
            tx,
            ty,
            builder: None,
        },
    );
    while announced(&mut w).is_empty() {
        w.step();
    }
    w.res[0] = [0, 0];
    let spent = w.ledger[0].spent;
    // (past the build's lead: due, and dropped)
    ticks(&mut w, LONGEST + 1);
    assert!(
        !w.bldgs.iter().any(|b| b.kind == BldgKind::Depot),
        "not placed"
    );
    assert_eq!(w.ledger[0].spent, spent);
    assert!(!matches!(state(&w, 1), Some(State::Failed(_))));
    w.res[0] = [1000, 0];
    assert!(run_until(&mut w, 60, |w| done(w, 1)));
    // A move whose units all fell before it was due.
    let at = ground(&w, BldgKind::Barracks);
    let units = troopers(&mut w, 2, at);
    add(
        &mut w,
        2,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: at.0 + 64.0,
            y: at.1,
        },
    );
    while announced(&mut w).is_empty() {
        w.step();
    }
    for &u in &units {
        w.damage(u, 1e9, None);
    }
    ticks(&mut w, MOVE_LEAD + RUN_EVERY);
    assert_eq!(state(&w, 2), Some(State::Failed(Why::Lost)));
    // An item cancelled before its action was due.
    let units = troopers(&mut w, 2, at);
    add(
        &mut w,
        3,
        None,
        Body::Move {
            group: Group::Units(units.clone()),
            x: at.0 + 64.0,
            y: at.1,
        },
    );
    while announced(&mut w).is_empty() {
        w.step();
    }
    edit(&mut w, PlanEdit::Cancel { id: 3 }).unwrap();
    assert!(w.commander_of(ME).unwrap().pending.is_none());
    ticks(&mut w, MOVE_LEAD + 1);
    assert!(units.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle));
}

#[test]
fn handing_back_wakes_the_model_and_taking_control_is_news() {
    let mut g = Game::new(45, 1);
    g.disable_ai();
    assert_eq!(g.plan_edit(&[0.]), "");
    assert_eq!(
        g.plan_edit(&[10., 0.]),
        "",
        "a selection: the player drives"
    );
    g.set_resources(ME, 1000, 0);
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
    assert_eq!(g.plan_edit(&build), "", "an edit while the player drives");
    for _ in 0..30 * 5 {
        g.step();
    }
    let lines = g.commander_stream();
    assert!(lines.contains("! you drive"), "{lines}");
    assert!(!g.commander_wake());
    assert!(
        !g.world()
            .bldgs
            .iter()
            .any(|b| b.kind == f.supply && !b.done),
        "nothing placed"
    );
    assert_eq!(g.plan_edit(&[10., 1.]), "");
    let lines = g.commander_stream();
    assert!(
        lines.contains("!! your turn: the commander drives"),
        "{lines}"
    );
    assert!(g.commander_wake());
    for _ in 0..30 * 15 {
        if g.world().bldgs.iter().any(|b| b.kind == f.supply) {
            break;
        }
        g.step();
    }
    assert!(
        g.world()
            .bldgs
            .iter()
            .any(|b| b.kind == f.supply && (b.tx, b.ty) == (tx, ty)),
        "the queue ran"
    );
    // A player's tap takes control: the item under way fails as news, not a wake.
    let h = harvesters(g.world(), ME)[0];
    g.move_to(h, 900.0, 900.0);
    for _ in 0..3 {
        g.step();
    }
    let lines = g.commander_stream();
    assert!(
        lines.contains("! you drive") && lines.contains(": control taken"),
        "{lines}"
    );
    assert!(!lines.contains("!! failed"), "{lines}");
    assert!(!g.commander_wake());
}

// ---------------- shared units, holds, targets, mines, rules ----------------

#[test]
fn the_newest_item_takes_its_units_for_good_and_an_emptied_one_fails() {
    let mut w = world(50);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 3, at);
    let a = inward(&w, at, 128.0, 0.0);
    let b = inward(&w, at, 128.0, 96.0);
    for (id, (x, y)) in [(1, a), (2, b)] {
        add(
            &mut w,
            id,
            None,
            Body::Hold {
                group: Group::Units(units.clone()),
                x,
                y,
                r: 2.0,
            },
        );
    }
    run(&mut w, 2);
    assert_eq!(
        state(&w, 1),
        Some(State::Failed(Why::Taken(2))),
        "the newest word wins"
    );
    run(&mut w, 15);
    let spots: Vec<(f64, f64)> = units
        .iter()
        .map(|&u| (w.unit(u).unwrap().x, w.unit(u).unwrap().y))
        .collect();
    let acts = w.commander_of(ME).unwrap().acts.len();
    run(&mut w, 15);
    assert!(
        units.iter().all(|&u| w.unit(u).unwrap().task == Task::Hold),
        "held where #2 wants them"
    );
    let still: Vec<(f64, f64)> = units
        .iter()
        .map(|&u| (w.unit(u).unwrap().x, w.unit(u).unwrap().y))
        .collect();
    assert_eq!(spots, still, "no walking back and forth");
    assert!(
        w.commander_of(ME).unwrap().acts.len() <= acts,
        "no more hands spent"
    );
    // A selector never falls back to units another item holds.
    add(
        &mut w,
        3,
        None,
        Body::Move {
            group: Group::Pick {
                kinds: vec![],
                x: b.0,
                y: b.1,
                r: 10.0,
                count: 0,
            },
            x: at.0,
            y: at.1,
        },
    );
    run(&mut w, 2);
    assert_eq!(state(&w, 3), Some(State::Waiting(Why::NoUnits)));
    assert!(units.iter().all(|&u| w.unit(u).unwrap().task == Task::Hold));
}

#[test]
fn a_small_hold_settles_and_spends_no_more_hands() {
    let mut w = world(51);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 3, at);
    let to = inward(&w, at, 160.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Hold {
            group: Group::Units(units.clone()),
            x: to.0,
            y: to.1,
            r: 0.0,
        },
    );
    run(&mut w, 20);
    assert!(units.iter().all(|&u| w.unit(u).unwrap().task == Task::Hold));
    let acts = w.commander_of(ME).unwrap().acts.len();
    run(&mut w, 60);
    let c = w.commander_of(ME).unwrap();
    assert_eq!(
        c.recent_actions(w.tick).0,
        0,
        "a settled hold gives no orders (charged {acts} before)"
    );
    assert!(units.iter().all(|&u| w.unit(u).unwrap().task == Task::Hold));
}

#[test]
fn an_attack_on_a_unit_is_done_only_for_a_death_the_seat_saw() {
    for unseen in [false, true] {
        let mut w = world(52);
        let at = ground(&w, BldgKind::Depot);
        let units = troopers(&mut w, 4, at);
        let there = inward(&w, at, 160.0, 0.0);
        let foe = w.make_unit(UnitKind::Trooper, ENEMY, there.0, there.1);
        ticks(&mut w, 1);
        add(
            &mut w,
            1,
            None,
            Body::Attack {
                group: Group::Units(units.clone()),
                target: Target::Unit(foe),
                r: None,
            },
        );
        if unseen {
            // (it slips out of sight before the order goes out, and falls there)
            let far = (w.map.ww() - at.0, w.map.wh() - at.1);
            let f = w.units.iter_mut().find(|u| u.id == foe).unwrap();
            (f.x, f.y) = far;
            ticks(&mut w, ACT);
            w.damage(foe, 1e9, None);
        }
        assert!(run_until(&mut w, 30, |w| state(w, 1).is_none_or(|s| s.ended())));
        if unseen {
            assert_eq!(
                state(&w, 1),
                Some(State::Failed(Why::TargetGone)),
                "a death it did not see"
            );
        } else {
            assert!(done(&w, 1), "a death it saw");
        }
    }
}

#[test]
fn mines_are_known_as_last_seen_and_a_gather_at_one_that_ran_out_unseen_fails_once_seen() {
    let mut w = world(53);
    let mut s = endfall_sim::summary::Summary::new(&w);
    s.stream_for(&w, Some(ME));
    let (cx, cy) = core(&w, ME);
    // A far mine, explored but out of sight.
    let far = w
        .map
        .nodes
        .iter()
        .max_by_key(|n| (n.tx - cx).abs() + (n.ty - cy).abs())
        .unwrap()
        .clone();
    for y in 0..far.s {
        for x in 0..far.s {
            let i = w.map.idx(far.tx + x, far.ty + y);
            w.explored[0][i] = 1;
        }
    }
    let step = |w: &mut World, s: &mut endfall_sim::summary::Summary, n: u32| {
        for _ in 0..n {
            w.step();
            s.observe(w);
        }
    };
    let mine_in = |h: &str| h.contains(&format!("\"id\":{},", far.id));
    step(&mut w, &mut s, 2);
    let header = s.stream_header(&w).unwrap();
    assert!(mine_in(&header), "{header}");
    assert!(
        header.contains("\"gold\":null"),
        "never seen since: unknown, {header}"
    );
    // Seen once, then run dry out of sight: the header keeps what it saw, and a gather there is taken.
    let scout = w.make_unit(UnitKind::Trooper, ME, far.x + 48.0, far.y);
    step(&mut w, &mut s, 20);
    let had = w.map.nodes.iter().find(|n| n.id == far.id).unwrap().amount;
    w.damage(scout, 1e9, None);
    step(&mut w, &mut s, 2);
    w.map
        .nodes
        .iter_mut()
        .find(|n| n.id == far.id)
        .unwrap()
        .amount = 0;
    step(&mut w, &mut s, 20);
    let header = s.stream_header(&w).unwrap();
    assert!(
        header.contains(&format!("\"gold\":{had}")),
        "as last seen: {header}"
    );
    let worker = harvesters(&w, ME)[0];
    add(
        &mut w,
        1,
        None,
        Body::Gather {
            group: Group::Units(vec![worker]),
            mine: far.id,
        },
    );
    // Once seen empty: the item fails, the header drops the mine, a new gather there is refused.
    w.make_unit(UnitKind::Trooper, ME, far.x + 48.0, far.y);
    step(&mut w, &mut s, 20);
    assert_eq!(state(&w, 1), Some(State::Failed(Why::MineEmpty)));
    assert!(!mine_in(&s.stream_header(&w).unwrap()));
    let refused = edit(
        &mut w,
        PlanEdit::Insert {
            at: 0,
            item: Item {
                id: 2,
                when: None,
                body: Body::Gather {
                    group: Group::Units(vec![worker]),
                    mine: far.id,
                },
                background: false,
            },
        },
    );
    assert_eq!(refused, Err("That mine is empty".into()));
}

#[test]
fn the_standing_rules_hold_for_items_queued_ahead_of_them() {
    let mut w = world(54);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 3, at);
    let hurt = units[0];
    let maxhp = w.unit(hurt).unwrap().maxhp;
    w.units.iter_mut().find(|u| u.id == hurt).unwrap().hp = maxhp * 0.3;
    let spot = inward(&w, at, 250.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Defend {
            x: spot.0,
            y: spot.1,
            r: 6.0,
            min: None,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Rules {
            focus: None,
            retreat_below: 50,
            repairers: 0,
        },
    );
    let e = w.make_unit(UnitKind::Trooper, ENEMY, spot.0, spot.1);
    w.hold_unit(e); // (it stays in the area: nothing walks up to the hurt one)
    // (the defense gathers its healthy two at the area's edge, then goes in: as many as the enemy there)
    assert!(run_until(&mut w, 20, |w| units[1..].iter().all(|&u| w
        .unit(u)
        .is_none_or(|u| matches!(
            u.task,
            Task::AMove { .. } | Task::Attack { .. }
        )))));
    assert_eq!(
        w.unit(hurt).unwrap().task,
        Task::Idle,
        "the hurt one is not sent, though #1 runs before #2"
    );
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
        (vec![3., 7., 7., 0., 2., armor], "No item #7"),
        (vec![9., 1., mine as f64], "Malformed plan edit"),
        (vec![10., 2.], "Malformed plan edit"),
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
fn the_runner_is_held_to_the_master_hands_one_action_in_flight_a_group_order_one_action() {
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
    // (32 moves one at a time, each a runner's turn and a move's lead: some 27 s)
    for tick in 1..=30 * 30 {
        w.step();
        let (m, s) = w.commander_of(ME).unwrap().recent_actions(w.tick);
        most = (most.0.max(m), most.1.max(s));
        if tick == 30 {
            assert!(given(&w) <= 2, "one in flight at a time ({})", given(&w));
        }
    }
    assert!(most.1 <= 3 && most.0 <= 150, "{most:?}");
    assert_eq!(given(&w), 32, "all given within 30 s");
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
    // (announced: charged once, its last second counted while it is in flight)
    ticks(&mut w, RUN_EVERY + 2);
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
    edit(&mut w, PlanEdit::Resume).unwrap();
    ticks(&mut w, ACT);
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
    // A refused edit's reason goes back to the caller only: no line in the stream.
    assert_eq!(g.plan_edit(&build), "Item #1 is in the plan already");
    let lines = g.commander_stream();
    assert!(
        !lines.contains("refused") && !lines.contains("!!"),
        "{lines}"
    );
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
        header.contains(&format!("\"{}\":[{{\"tx\":", f.supply.def().name)),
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
        lines.contains(&format!("! idle: home {what} at your main base")),
        "the home pool's standing label: {lines}"
    );
    let named = format!("\"groups\":{{\"home\":[{},{},{}]}}", ids[0], ids[1], ids[2]);
    assert!(lines.contains(&named), "{lines}");
}

// ---------------- the model's view: names, sites, clamp, fights, labels, reasons, recent ----------------

#[test]
fn an_insert_past_the_end_goes_last_and_a_reorder_past_it_too() {
    let mut w = world(60);
    for id in 1..=3 {
        edit(
            &mut w,
            PlanEdit::Insert {
                at: 200,
                item: Item {
                    id,
                    when: Some(When::Time(30 * 3600)),
                    body: Body::Research { up: Upgrade::Armor },
                    background: false,
                },
            },
        )
        .unwrap();
    }
    edit(&mut w, PlanEdit::Reorder { id: 1, to: 99 }).unwrap();
    let order: Vec<u16> = w
        .commander_of(ME)
        .unwrap()
        .items
        .iter()
        .map(|r| r.item.id)
        .collect();
    assert_eq!(order, vec![2, 3, 1]);
}

#[test]
fn header_sites_skip_each_other_and_the_builds_planned() {
    let mut g = Game::new(61, 1);
    g.disable_ai();
    assert_eq!(g.plan_edit(&[0.]), "");
    g.set_resources(ME, 5000, 0);
    let rect = |s: &str| -> Vec<(i32, i32)> {
        // every "tx":..,"ty":.. pair in the sites object
        let sites = &s[s.find("\"sites\":").unwrap()..s.find("\"plan\":").unwrap()];
        sites
            .split("\"tx\":")
            .skip(1)
            .map(|p| {
                let tx: i32 = p.split(',').next().unwrap().parse().unwrap();
                let ty: i32 = p
                    .split("\"ty\":")
                    .nth(1)
                    .unwrap()
                    .split(',')
                    .next()
                    .unwrap()
                    .parse()
                    .unwrap();
                (tx, ty)
            })
            .collect()
    };
    let header = g.commander_header();
    let spots = rect(&header);
    assert!(spots.len() >= 4, "{header}");
    for (i, a) in spots.iter().enumerate() {
        for b in &spots[i + 1..] {
            assert!(
                (a.0 - b.0).abs() > 2 || (a.1 - b.1).abs() > 2,
                "{a:?} and {b:?} overlap: {header}"
            );
        }
    }
    // A build planned at the first site: no candidate on it any more.
    let f = g.world().factions[0];
    let (tx, ty) = spots[0];
    assert_eq!(
        g.plan_edit(&[
            2.,
            0.,
            1.,
            5.,
            30. * 3600.,
            0.,
            f.supply.index() as f64,
            tx as f64,
            ty as f64,
            0.
        ]),
        ""
    );
    let spots = rect(&g.commander_header());
    assert!(
        spots
            .iter()
            .all(|s| (s.0 - tx).abs() > 2 || (s.1 - ty).abs() > 2),
        "{spots:?}"
    );
    assert!(
        header.contains(&format!("\"{}\":[", f.supply.def().name)),
        "named for the player: {header}"
    );
}

#[test]
fn a_fights_first_loss_wakes_at_once_and_the_rest_is_gathered_every_20_s() {
    let mut w = world(62);
    let mut s = endfall_sim::summary::Summary::new(&w);
    s.stream_for(&w, Some(ME));
    let at = ground(&w, BldgKind::Depot);
    let mut lines = String::new();
    let mut ticks_seen = Vec::new();
    let mut doomed: Vec<Id> = Vec::new();
    for t in 0..30 * 45 {
        // (three Guards a second, each falling the tick after it stands: a long fight, a wake's worth of losses)
        for u in doomed.drain(..) {
            w.damage(u, 1e9, None);
        }
        if t % 30 == 0 && t < 30 * 40 {
            doomed = (0..3)
                .map(|_| w.make_unit(UnitKind::Trooper, ME, at.0, at.1))
                .collect();
        }
        w.step();
        s.observe(&w);
        let drained = s.take_stream();
        if drained.contains("!! lost:") {
            ticks_seen.push(w.tick);
        }
        lines += &drained;
    }
    assert!(ticks_seen.len() >= 2, "{lines}");
    assert!(
        ticks_seen[0] <= 2,
        "the first loss wakes at once: {ticks_seen:?}"
    );
    for pair in ticks_seen.windows(2) {
        assert!(
            pair[1] - pair[0] >= 20 * 30,
            "gathered every 20 s: {ticks_seen:?}"
        );
    }
    assert!(lines.contains("Guards at"), "{lines}");
}

#[test]
fn group_labels_stay_with_their_groups_across_headers_and_new_groups_get_new_numbers() {
    let mut g = Game::new(63, 1);
    g.disable_ai();
    assert_eq!(g.plan_edit(&[0.]), "");
    let (cx, cy) = core(g.world(), ME);
    // (away from home: the home pool keeps its own label)
    let away = inward(
        g.world(),
        ((cx as f64 + 2.0) * 32.0, (cy as f64 + 2.0) * 32.0),
        22.0 * 32.0,
        0.0,
    );
    let a: Vec<u32> = (0..3)
        .map(|i| g.debug_spawn(ME, "trooper", away.0 + i as f64 * 20.0, away.1))
        .collect();
    for _ in 0..30 * 3 {
        g.step();
    }
    let lines = g.commander_stream();
    assert!(lines.contains("idle: g1 "), "{lines}");
    let header = g.commander_header();
    assert!(
        header.contains(&format!("\"g1\":{{\"units\":[{},{},{}]", a[0], a[1], a[2])),
        "{header}"
    );
    // Far off, a second army: a new number; the first keeps g1, header after header.
    let far = inward(g.world(), away, 20.0 * 32.0, 0.0);
    let b = g.debug_spawn(ME, "trooper", far.0, far.1);
    for _ in 0..3 {
        let header = g.commander_header();
        assert!(
            header.contains(&format!("\"g1\":{{\"units\":[{},{},{}]", a[0], a[1], a[2])),
            "{header}"
        );
        assert!(
            header.contains(&format!("\"g2\":{{\"units\":[{b}]")),
            "{header}"
        );
    }
}

#[test]
fn a_unit_waits_for_its_missing_producer_first_and_status_keeps_recent_ends() {
    let mut w = world(64);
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
    ticks(&mut w, ACT);
    let maker = HUMANS
        .build_basic
        .iter()
        .chain(HUMANS.build_advanced)
        .find(|k| k.def().trains.contains(&UnitKind::Knight))
        .unwrap();
    let words = match state(&w, 1) {
        Some(State::Waiting(why)) => why.words(),
        s => panic!("{s:?}"),
    };
    assert!(
        words.starts_with(&format!("needs a {}", maker.def().name)),
        "{words}"
    );
    // An item that ended stays in the status after it leaves the queue.
    add(
        &mut w,
        2,
        None,
        Body::Build {
            kind: BldgKind::Depot,
            tx: 0,
            ty: 0,
            builder: None,
        },
    );
    run(&mut w, 5);
    assert!(state(&w, 2).is_none(), "left the queue");
    let status = w.plan_json(ME);
    assert!(status.contains("\"recent\":[{\"id\":2,"), "{status}");
    assert!(status.contains("\"state\":\"failed\""), "{status}");
}

// ---------------- the re-review's nits ----------------

#[test]
fn a_holds_slack_is_only_for_units_already_sent_and_others_walk_in() {
    let mut w = world(70);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 10, at);
    // (the area for ten: 1 + sqrt(10), some 4.2 tiles; the group stands 5.5 tiles off, inside the old slack)
    let to = inward(&w, middle_of(&w, &units), 5.5 * 32.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Hold {
            group: Group::Units(units.clone()),
            x: to.0,
            y: to.1,
            r: 0.0,
        },
    );
    run(&mut w, 15);
    let area = 1.0 + 10f64.sqrt();
    for &u in &units {
        assert!(
            near(&w, u, to, area + 2.0),
            "walked in, not left 5.5 tiles off"
        );
        assert_eq!(w.unit(u).unwrap().task, Task::Hold);
    }
}

#[test]
fn a_target_that_falls_in_sight_while_the_order_is_on_its_way_is_done() {
    let mut w = world(71);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 4, at);
    let there = inward(&w, at, 128.0, 0.0);
    let foe = w.make_unit(UnitKind::Trooper, ENEMY, there.0, there.1);
    ticks(&mut w, 1);
    add(
        &mut w,
        1,
        None,
        Body::Attack {
            group: Group::Units(units),
            target: Target::Unit(foe),
            r: None,
        },
    );
    while announced(&mut w).is_empty() {
        w.step();
    }
    w.step();
    w.damage(foe, 1e9, None); // (in sight, while its order waits out its lead)
    assert!(run_until(&mut w, 5, |w| state(w, 1).is_none_or(|s| s.ended())));
    assert!(done(&w, 1), "{:?}", state(&w, 1));
}

#[test]
fn a_hand_back_while_the_commander_drives_says_nothing() {
    let mut g = Game::new(72, 1);
    g.disable_ai();
    assert_eq!(g.plan_edit(&[0.]), "");
    g.step();
    let _ = g.commander_stream();
    assert_eq!(g.plan_edit(&[10., 1.]), "");
    g.step();
    let lines = g.commander_stream();
    assert!(!lines.contains("your turn"), "{lines}");
    assert!(!g.commander_wake());
    // (a real hand-back still wakes)
    assert_eq!(g.plan_edit(&[10., 0.]), "");
    assert_eq!(g.plan_edit(&[10., 1.]), "");
    let lines = g.commander_stream();
    assert_eq!(lines.matches("your turn").count(), 1, "{lines}");
}
