//! Construction: placing, building, stalling and resuming, cancelling, repairing.

use super::common::*;

/// The worker starts at the back, aligned with the rightmost tile of the site.
fn builder_at_back(people: &'static Faction) -> (World, Id, Id) {
    let mut w = World::with_setup(5, 1, MapKind::Standard, false, [people, people]);
    w.disable_ai();
    flatten(&mut w, 20..40, 20..40);
    let site = w.make_building(people.supply, PLAYER, 30, 30, false);
    let b = w.bldg(site).unwrap();
    let x = (b.tx as f64 + b.w as f64 - 0.5) * TILE;
    let worker = w.make_unit(people.worker, PLAYER, x, 29.5 * TILE);
    assert!(w.start_build(worker, site));
    (w, site, worker)
}

#[test]
fn tech_pays_in_time_each_people_s_three_tech_buildings_cost_less_and_go_up_slower() {
    // Tech pays in time (Stelian's idea, Dec 3; Dec 5): each people's three tech buildings cost less gold and take 1.4
    // times as long to raise, the Kingdom's Blacksmith, Workshop and Stables (300, 300 and 350 gold, 60, 80 and 95 s
    // before) and the Expedition's Lab, Portal and Uplink (200, 350 and 275 gold, 45, 60 and 40 s). A builder at work
    // raises each in its new time.
    use BldgKind::*;
    let rows: [(&Faction, BldgKind, i32, f64); 6] = [
        (&HUMANS, Forge, 210, 84.0),
        (&HUMANS, Factory, 210, 112.0),
        (&HUMANS, Airfield, 250, 133.0),
        (&VAEL, Loom, 140, 63.0),
        (&VAEL, Eclipse, 250, 84.0),
        (&VAEL, Uplink, 190, 56.0),
    ];
    for (people, kind, gold, secs) in rows {
        let d = kind.def();
        assert_eq!(d.cost, [gold, 0], "{}", d.name);
        assert_eq!(d.build, secs, "{}", d.name);
        let mut w = World::with_setup(5, 1, MapKind::Standard, false, [people, people]);
        w.disable_ai();
        flatten(&mut w, 20..40, 20..40);
        let site = w.make_building(kind, PLAYER, 30, 30, false);
        let b = w.bldg(site).unwrap();
        let worker = w.make_unit(
            people.worker,
            PLAYER,
            (b.tx as f64 + 0.5) * TILE,
            (b.ty + b.h) as f64 * TILE + 0.5 * TILE,
        );
        assert!(w.start_build(worker, site), "{}", d.name);
        let (mut from, mut to) = (None, None);
        for _ in 0..200 * TPS {
            w.step();
            let b = w.bldg(site).unwrap();
            if from.is_none() && b.progress > 0.0 {
                from = Some(w.time);
            }
            if b.done {
                to = Some(w.time);
                break;
            }
        }
        let took = to.expect("it stands") - from.expect("it started");
        assert!(
            (took - secs).abs() < 0.1,
            "{}: up in {took:.2} s, not {secs} s",
            d.name
        );
    }
}

#[test]
fn builders_walk_from_the_back_to_the_nearest_free_front_tile_then_wait() {
    for people in [&HUMANS, &VAEL] {
        let (mut w, site, worker) = builder_at_back(people);
        let b = w.bldg(site).unwrap();
        let expected = (b.tx + b.w - 1, b.ty + b.h);
        run(&mut w, people.supply.def().build as u32 + 10);
        assert!(w.bldg(site).unwrap().done);
        let u = w.unit(worker).unwrap();
        assert_eq!(w.map.tile_of(u.x, u.y), expected, "{}", people.name);
        assert_eq!(u.task, Task::Idle);
    }
}

#[test]
fn builders_take_the_nearest_side_when_a_building_blocks_the_front() {
    for people in [&HUMANS, &VAEL] {
        let (mut w, site, worker) = builder_at_back(people);
        let b = w.bldg(site).unwrap();
        let expected = (b.tx + b.w, b.ty);
        w.make_building(people.supply, PLAYER, b.tx, b.ty + b.h, true);
        run(&mut w, people.supply.def().build as u32 + 10);
        assert!(w.bldg(site).unwrap().done);
        let u = w.unit(worker).unwrap();
        assert_eq!(w.map.tile_of(u.x, u.y), expected, "{}", people.name);
        assert_eq!(u.task, Task::Idle);
    }
}

#[test]
fn a_second_build_queued_for_the_next_turn_takes_the_builder_straight_to_work() {
    for race in [0, 1] {
        let mut g = Game::with_setup(5, 1, 0, 0, race, race);
        g.disable_ai();
        g.set_resources(PLAYER, 1000, 0);
        let worker = harvesters(g.world(), PLAYER)[0];
        let kind = g.world().factions[PLAYER as usize].supply;
        let mut place = |builder| {
            let (x, y) = spot(g.world(), kind);
            assert!(
                g.place_building(PLAYER, kind.def().key, x, y, builder)
                    .is_empty()
            );
            g.world().bldgs.last().unwrap().id
        };
        let first = place(worker);
        let second = place(0);

        // Queue the real order in the lockstep outbox while the first site is going up.
        // Deliver it on the first network turn after completion.
        g.start_lockstep();
        g.start_build(worker, second);
        let mut order = g.take_orders();
        assert!(!order.is_empty());
        let mut finished_at = None;
        for turn in 0..1500 {
            let due = if let Some(at) = finished_at.take() {
                let u = g.world().unit(worker).unwrap();
                assert_eq!((u.x, u.y), at, "no step towards the front between orders");
                std::mem::take(&mut order)
            } else {
                Vec::new()
            };
            assert!(g.receive_turn(turn, &[PLAYER], &[due.len() as u32], &due));
            while g.can_step() {
                g.step();
                if g.world().bldg(first).unwrap().done && !order.is_empty() && finished_at.is_none()
                {
                    let u = g.world().unit(worker).unwrap();
                    finished_at = Some((u.x, u.y));
                }
                if !due.is_empty() {
                    assert_eq!(
                        g.world().unit(worker).unwrap().task,
                        Task::Build { b: second }
                    );
                }
            }
            if g.world().bldg(second).unwrap().done {
                break;
            }
        }
        assert!(
            g.world().bldg(second).unwrap().done,
            "the queued site stands"
        );
    }
}

#[test]
fn a_crew_avoids_deep_water_and_gives_each_builder_a_free_spot() {
    let (mut w, site, first) = builder_at_back(&HUMANS);
    let second = w.make_unit(HUMANS.worker, PLAYER, 30.5 * TILE, 29.5 * TILE);
    assert!(w.start_build(second, site));
    let b = w.bldg(site).unwrap();
    let front = b.ty + b.h;
    let deep = w.map.idx(b.tx + b.w - 1, front);
    w.map.height[deep] = w.water - 2;
    for _ in 0..TPS * HUMANS.supply.def().build as u32 {
        w.step();
        if w.bldg(site).unwrap().done {
            break;
        }
    }
    assert!(w.bldg(site).unwrap().done);
    run(&mut w, 8);
    for uid in [first, second] {
        let u = w.unit(uid).unwrap();
        assert_eq!(u.task, Task::Idle);
        let (x, y) = w.map.tile_of(u.x, u.y);
        assert!(w.map.passable(w.foot(u.kind), x, y));
        // The two pass each other on the left and can nudge each other down that flank.
        if uid == first {
            assert_eq!((x, y), (30, front));
        } else {
            assert_eq!(x, 29);
        }
    }
}

#[test]
fn an_ai_mining_order_can_interrupt_the_walk_off_a_finished_site() {
    for people in [&HUMANS, &VAEL] {
        let (mut w, site, worker) = builder_at_back(people);
        w.res[PLAYER as usize] = [0, 0];
        assert!(w.set_ai_seats([true, false]));
        // (the walk-off rule: an order within its first `AI_TURN` ticks; with its hands' delay the AI's comes later, and
        // the walk off is under way when it lands)
        w.set_ai_instant(true); // (the scene is about what it decides: its orders carried out at once, its hands are hands.rs')
        w.bldgs.iter_mut().find(|b| b.id == site).unwrap().progress = 1.0 - f64::EPSILON;
        w.step();
        assert!(w.bldg(site).unwrap().done);
        assert_eq!(w.unit(worker).unwrap().task, Task::Idle);
        run(&mut w, 1);
        let u = w.unit(worker).unwrap();
        assert!(matches!(u.task, Task::Gather { .. }), "{}", people.name);
        assert!(u.y < 32.0 * TILE, "the AI assigned its mine before arrival");
    }
}

#[test]
fn construction_stops_without_a_builder_and_resumes_with_one() {
    let mut w = rich(5);
    let h = harvesters(&w, PLAYER);
    let (tx, ty) = spot(&w, BldgKind::Depot);
    let b = w
        .place_building(PLAYER, BldgKind::Depot, tx, ty, Some(h[0]))
        .unwrap();
    run(&mut w, 12);
    let started = w.bldg(b).unwrap().progress;
    assert!(started > 0.0, "builder made progress");
    w.stop_unit(h[0]);
    run(&mut w, 10);
    assert_eq!(
        w.bldg(b).unwrap().progress,
        started,
        "no builder, no progress"
    );
    w.start_build(h[1], b);
    run(&mut w, 40);
    assert!(w.bldg(b).unwrap().done, "a new builder finished it");
}

#[test]
fn a_walled_in_builder_gives_up_instead_of_waiting_forever() {
    let mut w = rich(23);
    flatten(&mut w, 12..21, 18..27); // known open ground for the pocket
    // Wall a harvester into a one-tile pocket at tile (16,22) with four finished depots.
    let h = harvesters(&w, PLAYER)[0];
    for (tx, ty) in [(15, 20), (17, 21), (16, 23), (14, 22)] {
        w.make_building(BldgKind::Depot, PLAYER, tx, ty, true);
    }
    {
        let u = w.units.iter_mut().find(|u| u.id == h).unwrap();
        u.x = 16.0 * TILE + 16.0;
        u.y = 22.0 * TILE + 16.0;
    }
    let (tx, ty) = spot(&w, BldgKind::Barracks);
    let rax = w
        .place_building(PLAYER, BldgKind::Barracks, tx, ty, Some(h))
        .unwrap();
    assert_eq!(w.unit(h).unwrap().task, Task::Build { b: rax });
    run(&mut w, 10);
    assert_ne!(
        w.unit(h).unwrap().task,
        Task::Build { b: rax },
        "the trapped builder gave up"
    );
    assert!(
        w.unit(h).unwrap().no_build_until > w.time,
        "and is not picked again right away"
    );
}

#[test]
fn cancelling_construction_refunds_three_quarters() {
    let mut w = rich(25);
    let h = harvesters(&w, PLAYER);
    let rax = build(&mut w, BldgKind::Barracks, h[0], 120);
    let (tx, ty) = spot(&w, BldgKind::Forge);
    w.res[PLAYER as usize] = [1000, 1000];
    let forge = w
        .place_building(PLAYER, BldgKind::Forge, tx, ty, Some(h[1]))
        .unwrap();
    let price = BldgKind::Forge.def().cost[0];
    assert_eq!(
        w.res[PLAYER as usize],
        [1000 - price, 1000],
        "nothing paid in the second slot"
    );
    assert!(w.cancel_construction(forge));
    assert_eq!(w.res[PLAYER as usize], [1000 - price + price * 3 / 4, 1000]);
    assert!(
        w.bldg(forge).is_none() && w.can_place(BldgKind::Forge, tx, ty, PLAYER),
        "the site is free again"
    );
    assert!(
        !w.cancel_construction(rax),
        "finished buildings cannot be cancelled"
    );
}

#[test]
fn builders_walking_a_long_way_around_do_not_give_up() {
    // Paths that first lead sideways or away from the site (cases a review found being abandoned): on each map,
    // a site whose walk is at least 1.5 times the straight line.
    for seed in [22, 50, 7] {
        let (from, site) = long_way_around(seed)
            .unwrap_or_else(|| panic!("seed {seed}: no long way around found"));
        let (mut w, h, b) = lone_builder(seed, from, site, BldgKind::Barracks);
        builds_within(&mut w, h, b, 150)
            .unwrap_or_else(|e| panic!("seed {seed} {from:?} -> {site:?}: {e}"));
    }
}

#[test]
fn a_builder_jammed_on_a_corner_does_not_wait_forever() {
    let (mut w, h, b) = lone_builder(23, (21, 36), (44, 26), BldgKind::Barracks);
    run(&mut w, 90);
    let done = w.bldg(b).is_some_and(|b| b.done);
    let gave_up = w.unit(h).is_some_and(|u| u.task != (Task::Build { b }));
    assert!(
        done || gave_up,
        "after 90 s the builder either finished or gave up"
    );
}

#[test]
fn builders_reach_every_reachable_site() {
    let trials: u32 = if cfg!(debug_assertions) { 25 } else { 300 };
    let mut r = Mulberry32::new(99);
    let mut tried = 0;
    while tried < trials {
        let seed = r.below(1000);
        let probe = World::new(seed, 1);
        let (mw, mh) = (probe.map.w as u32, probe.map.h as u32);
        let from = (r.below(mw) as i32, r.below(mh) as i32);
        let site = (r.below(mw - 3) as i32, r.below(mh - 3) as i32);
        if probe.map.blocked(from.0, from.1)
            || !probe.can_place(BldgKind::Barracks, site.0, site.1, ENEMY)
        {
            continue;
        }
        let reach = reachable(&probe, from);
        let side_reachable = (site.1 - 1..=site.1 + 3).any(|y| {
            (site.0 - 1..=site.0 + 3).any(|x| {
                (x < site.0 || x > site.0 + 2 || y < site.1 || y > site.1 + 2)
                    && x >= 0
                    && y >= 0
                    && x < probe.map.w
                    && y < probe.map.h
                    && reach[probe.map.idx(x, y)]
            })
        });
        if !side_reachable {
            continue;
        }
        tried += 1;
        let (mut w, h, b) = lone_builder(seed, from, site, BldgKind::Barracks);
        builds_within(&mut w, h, b, 200)
            .unwrap_or_else(|e| panic!("seed {seed} from {from:?} site {site:?}: {e}"));
    }
}

#[test]
fn harvesters_repair_damaged_buildings_for_a_share_of_the_price() {
    let (mut w, depot, h) = damaged_depot(5, 0.2);
    let before = w.res[PLAYER as usize];
    assert!(w.start_repair(h, depot));
    let mut secs = 0.0;
    while w.bldg(depot).unwrap().hp < w.bldg(depot).unwrap().maxhp && secs < 40.0 {
        w.step();
        secs += 1.0 / TPS as f64;
    }
    let b = w.bldg(depot).unwrap();
    assert_eq!(b.hp, b.maxhp, "repaired to full");
    // 80% of the hp at construction speed (22 s build) takes about 17.6 s plus the walk.
    assert!((17.0..30.0).contains(&secs), "repair time {secs:.1} s");
    let spent = before[0] - w.res[PLAYER as usize][0];
    let price = BldgKind::Depot.def().cost[0] as f64 * REPAIR_COST * 0.8;
    assert!(
        (spent as f64 - price).abs() <= 1.0,
        "paid {spent} gold for 80% (expected about {price})"
    );
    run(&mut w, 2);
    assert!(
        matches!(w.unit(h).unwrap().task, Task::Gather { .. }),
        "back to mining afterwards: {:?}",
        w.unit(h).unwrap().task
    );
}

#[test]
fn two_harvesters_repair_twice_as_fast() {
    let (mut w, depot, h) = damaged_depot(5, 0.2);
    let other = harvesters(&w, PLAYER)[2];
    assert!(w.start_repair(h, depot) && w.start_repair(other, depot));
    run(&mut w, 14);
    let b = w.bldg(depot).unwrap();
    assert_eq!(
        b.hp, b.maxhp,
        "two repairers finish 80% in well under the single-repairer time"
    );
}

#[test]
fn repairs_stop_when_the_money_runs_out() {
    let (mut w, depot, h) = damaged_depot(5, 0.2);
    w.res[PLAYER as usize] = [3, 0];
    assert!(w.start_repair(h, depot));
    run(&mut w, 25);
    let b = w.bldg(depot).unwrap();
    assert!(
        b.hp < b.maxhp * 0.5,
        "only a little was repaired: {}/{}",
        b.hp,
        b.maxhp
    );
    assert!(w.res[PLAYER as usize][0] >= 0, "never in debt");
    assert!(
        !matches!(w.unit(h).unwrap().task, Task::Repair { .. }),
        "the harvester gave up"
    );
}

#[test]
fn only_harvesters_repair_and_only_their_own_damaged_finished_buildings() {
    let (mut w, depot, h) = damaged_depot(5, 0.5);
    let core = w
        .bldgs
        .iter()
        .find(|b| b.team == PLAYER && b.kind == BldgKind::Core)
        .unwrap()
        .id;
    assert!(
        !w.start_repair(h, core),
        "a building at full hp needs no repair"
    );
    let foe_core = w.bldgs.iter().find(|b| b.team == ENEMY).unwrap().id;
    w.bldgs.iter_mut().find(|b| b.id == foe_core).unwrap().hp -= 100.0;
    assert!(!w.start_repair(h, foe_core), "not the enemy's");
    let trooper = w.make_unit(UnitKind::Trooper, PLAYER, 600.0, 600.0);
    assert!(!w.start_repair(trooper, depot), "troopers do not repair");
    let (tx, ty) = spot(&w, BldgKind::Depot);
    let site = w
        .place_building(PLAYER, BldgKind::Depot, tx, ty, None)
        .unwrap();
    assert!(
        !w.start_repair(h, site),
        "unfinished buildings are built, not repaired"
    );
    assert!(w.start_repair(h, depot));
}

#[test]
fn an_interrupted_repair_costs_the_same_in_total() {
    let (mut w, depot, h) = damaged_depot(5, 0.2);
    let before = w.res[PLAYER as usize][0];
    assert!(w.start_repair(h, depot));
    run(&mut w, 12); // part of the way
    let hp = w.bldg(depot).unwrap().hp;
    assert!(hp > 100.0 && hp < 340.0, "stopped mid-repair at {hp}");
    w.stop_unit(h);
    run(&mut w, 2);
    assert!(w.start_repair(h, depot));
    for _ in 0..30 * TPS {
        w.step();
        if w.bldg(depot).unwrap().hp >= w.bldg(depot).unwrap().maxhp {
            break;
        }
    }
    let b = w.bldg(depot).unwrap();
    assert_eq!(b.hp, b.maxhp);
    let spent = before - w.res[PLAYER as usize][0];
    assert!(
        (spent - 20).abs() <= 1,
        "two halves cost one repair: {spent} gold"
    );
}

#[test]
fn a_repairer_goes_back_to_mining_if_its_building_is_destroyed() {
    let (mut w, depot, h) = damaged_depot(5, 0.2);
    assert!(w.start_repair(h, depot));
    run(&mut w, 4);
    w.damage(depot, 1e6, None);
    run(&mut w, 2);
    assert!(w.bldg(depot).is_none(), "the depot is gone");
    assert!(
        matches!(w.unit(h).unwrap().task, Task::Gather { .. }),
        "back to mining: {:?}",
        w.unit(h).unwrap().task
    );
}

#[test]
fn the_foundry_takes_two_by_two_tiles() {
    let mut w = rich(9);
    let h = harvesters(&w, PLAYER);
    build(&mut w, BldgKind::Barracks, h[0], 90);
    let f = build(&mut w, BldgKind::Forge, h[1], 120);
    let b = w.bldg(f).unwrap();
    assert_eq!((b.w, b.h), (2, 2));
    let taken = (0..w.map.occ.len())
        .filter(|&i| w.map.occ[i] == f as i32)
        .count();
    assert_eq!(taken, 4, "it blocks four tiles");
    assert_eq!(BldgKind::Forge.def().name, "Blacksmith");
}

#[test]
fn a_lumen_stays_at_its_vael_site_until_it_stands() {
    // PRD: builders who stay (Stelian, 2026-11-06). The Expedition builds as the Kingdom does: the Bot stays on the
    // site while it rises, and waits idle beside it once it stands (Stelian, Nov 12: no going back to the mine by
    // itself).
    let mut w = rich_vael(4242);
    let l = harvesters(&w, PLAYER);
    let (tx, ty) = spot(&w, BldgKind::Substation);
    let site = w
        .place_building(PLAYER, BldgKind::Substation, tx, ty, Some(l[0]))
        .unwrap();
    let mut rose = false;
    for _ in 0..30 * 60 {
        w.step();
        let b = w.bldg(site).unwrap();
        if b.done {
            break;
        }
        if b.progress > 0.0 {
            rose = true;
            assert_eq!(
                w.unit(l[0]).unwrap().task,
                Task::Build { b: site },
                "the Bot stays while it rises (progress {:.2})",
                b.progress
            );
        }
    }
    assert!(rose && w.bldg(site).unwrap().done, "the Substation stands");
    assert!(
        !w.can_build(l[1], site),
        "nothing left to build on a finished one"
    );
    run(&mut w, 8); // Allow the builder to walk around to the front of the completed site.
    assert_eq!(
        w.unit(l[0]).unwrap().task,
        Task::Idle,
        "and the Bot waits beside it: {:?}",
        w.unit(l[0]).unwrap().task
    );
}

#[test]
fn a_vael_site_stalls_without_its_lumen_and_resumes_when_one_returns() {
    // The Kingdom's rule, now both peoples': no builder, no progress; another Bot sent to it finishes it.
    for (mut w, kind) in [
        (rich_vael(4242), BldgKind::Substation),
        (rich(4242), BldgKind::Depot),
    ] {
        let l = harvesters(&w, PLAYER);
        let (tx, ty) = spot(&w, kind);
        let site = w.place_building(PLAYER, kind, tx, ty, Some(l[0])).unwrap();
        run(&mut w, 8);
        let p = w.bldg(site).unwrap().progress;
        assert!(p > 0.0, "{kind:?}: it started rising");
        w.stop_unit(l[0]);
        run(&mut w, 5);
        assert_eq!(
            w.bldg(site).unwrap().progress,
            p,
            "{kind:?}: no builder, no progress"
        );
        assert!(!w.bldg(site).unwrap().done);
        assert!(
            w.can_build(l[1], site),
            "{kind:?}: a site waits for a builder"
        );
        assert!(w.start_build(l[1], site));
        run(&mut w, kind.def().build as u32 + 10);
        assert!(w.bldg(site).unwrap().done, "{kind:?}: resumed and finished");
    }
}

#[test]
fn a_persons_new_market_or_post_keeps_its_builder_until_it_stands_then_lets_it_wait() {
    // Rule 3: a person's new Market (or Recruiting post) has its builder on it until it stands (it needs no worker
    // after), and the builder then waits idle beside it, as by any building (Stelian, Nov 12).
    for (mut w, ext, rax) in [
        (rich_vael(9), BldgKind::Siphon, BldgKind::Kiln),
        (rich(9), BldgKind::Extractor, BldgKind::Barracks),
    ] {
        let (cx, cy) = core(&w, PLAYER);
        w.make_building(rax, PLAYER, cx - 5, cy, true);
        let h = harvesters(&w, PLAYER)[0];
        let (vx, vy) = spot(&w, ext);
        let b = w
            .place_building(PLAYER, ext, vx, vy, Some(h))
            .unwrap_or_else(|e| panic!("{ext:?}: {e}"));
        for _ in 0..30 * 90 {
            w.step();
            if w.bldg(b).unwrap().done {
                break;
            }
            assert_eq!(
                w.unit(h).unwrap().task,
                Task::Build { b },
                "{ext:?}: its builder stays until it stands"
            );
        }
        assert!(w.bldg(b).unwrap().done, "{ext:?}: built");
        run(&mut w, 8); // Allow the builder to walk around to the front of the completed site.
        assert_eq!(
            w.unit(h).unwrap().task,
            Task::Idle,
            "{ext:?}: its builder waits beside it"
        );
        assert_eq!(
            w.bldg(b).unwrap().earned > 0.0,
            ext.def().pays > 0.0,
            "{ext:?}: the Market earns by itself, the Recruiting post nothing"
        );
    }
}

#[test]
fn expedition_production_needs_no_wind_turbine_near_it() {
    // Roster v2 retired the power field (and its code went with plant-and-leave construction): a Factory goes up on
    // any free ground far from every Wind turbine and the Data center, and with every turbine and the Data center gone
    // it trains, a Sentry mast fires and a Lab researches on.
    let mut w = rich_vael(4242);
    let l = harvesters(&w, PLAYER);
    let (cx, cy) = core(&w, PLAYER);
    build(&mut w, BldgKind::Siphon, l[0], 150); // (the Factory's requirement, the Recruiting post)
    // The first free 3x3 at least 9 tiles from the Data center: no field anywhere near it.
    let (tx, ty) = (9..14)
        .flat_map(|r| (0..24).map(move |a| (r, a)))
        .map(|(r, a)| {
            let ang = a as f64 / 24.0 * std::f64::consts::TAU;
            (
                (cx as f64 + 2.0 + ang.cos() * r as f64) as i32,
                (cy as f64 + 2.0 + ang.sin() * r as f64) as i32,
            )
        })
        .find(|&(tx, ty)| w.can_place(BldgKind::Kiln, tx, ty, PLAYER))
        .expect("a free spot far from the Data center");
    let kiln = w
        .place_building(PLAYER, BldgKind::Kiln, tx, ty, Some(l[1]))
        .unwrap();
    run(&mut w, 60);
    assert!(w.bldg(kiln).unwrap().done);
    let loom = build(&mut w, BldgKind::Loom, l[2], 90);
    let ward = build(&mut w, BldgKind::Ward, l[3], 90);
    // (queued while the Data center still gives supply)
    w.queue_unit(kiln, UnitKind::Scythe).unwrap();
    // Nothing that ever cast a field is left: the Data center falls (with its workers kept: the game goes on).
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == PLAYER && b.kind == BldgKind::Conflux)
        .unwrap()
        .id;
    w.damage(hq, 1e6, None);
    assert!(
        !w.bldgs
            .iter()
            .any(|b| b.team == PLAYER && b.kind == BldgKind::Spire)
    );
    w.start_research(loom, Upgrade::Weapons).unwrap();
    run(&mut w, 1);
    let r = w.bldg(loom).unwrap().research;
    let (x, y) = (
        w.bldg(ward).unwrap().x + 4.0 * TILE,
        w.bldg(ward).unwrap().y,
    );
    let foe = w.make_unit(UnitKind::Medic, ENEMY, x, y); // (unarmed: it does not fight back)
    w.hold_unit(foe);
    let hp = w.unit(foe).unwrap().hp;
    run(&mut w, 5);
    assert!(
        w.unit(foe).is_none_or(|u| u.hp < hp),
        "the Sentry mast fires with no Wind turbine anywhere"
    );
    assert!(
        w.bldg(loom).unwrap().research.map(|r| r.1) > r.map(|r| r.1),
        "the Lab researches on"
    );
    run(&mut w, 30);
    assert_eq!(
        count(&w, PLAYER, UnitKind::Scythe),
        1,
        "and the Buggy comes out"
    );
}

#[test]
fn supply_blocked_names_the_right_building_for_each_race() {
    let mut w = rich_vael(4242);
    w.supply[PLAYER as usize] = [10, 10];
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == PLAYER && b.kind == BldgKind::Conflux)
        .unwrap()
        .id;
    assert_eq!(
        w.queue_unit(hq, UnitKind::Lumen),
        Err("Not enough grid: build a Substation.".to_string())
    );
}

// ---------------- no Expedition warp-in ----------------

/// An Expedition Factory (`Kiln`) at (20,30) with a Wind turbine (`Spire`) beside it, and a forward one at (40,30), on
/// open ground.
fn kiln_and_forward_spire() -> (World, Id, (f64, f64)) {
    let mut w = rich_vael(5);
    flatten(&mut w, 12..52, 12..52);
    w.make_building(BldgKind::Loom, PLAYER, 14, 14, true); // (the Buggy's requirement since Nov 27)
    w.make_building(BldgKind::Spire, PLAYER, 20, 26, true);
    let kiln = w.make_building(BldgKind::Kiln, PLAYER, 20, 30, true);
    let fwd = w.make_building(BldgKind::Spire, PLAYER, 40, 30, true);
    let at = w.bldg(fwd).map(|f| (f.x + 64.0, f.y)).unwrap();
    (w, kiln, at)
}

/// Runs until `kind` appears for the player; returns it.
fn trained(w: &mut World, kind: UnitKind) -> Id {
    let before: Vec<Id> = w.units.iter().map(|u| u.id).collect();
    for _ in 0..30 * 60 {
        w.step();
        if let Some(u) = w
            .units
            .iter()
            .find(|u| u.kind == kind && u.team == PLAYER && !before.contains(&u.id))
        {
            return u.id;
        }
    }
    panic!("no {kind:?} trained");
}

#[test]
fn an_expedition_unit_steps_out_at_its_factory_even_with_a_rally_by_a_wind_turbine() {
    // Before Roster v2 a unit warped in at a rally point inside a power field; there are no fields now: it comes out
    // beside its Factory, at once able to act, and walks to the rally.
    let (mut w, kiln, at) = kiln_and_forward_spire();
    w.set_rally(kiln, at.0, at.1, None);
    w.queue_unit(kiln, UnitKind::Scythe).unwrap();
    w.queue_unit(kiln, UnitKind::Scythe).unwrap();
    let s = trained(&mut w, UnitKind::Scythe);
    let (k, u) = (w.bldg(kiln).unwrap(), w.unit(s).unwrap());
    assert!(
        ((u.x - k.x).powi(2) + (u.y - k.y).powi(2)).sqrt() < 4.0 * 32.0,
        "beside the Factory, not at the forward Wind turbine: ({}, {})",
        u.x,
        u.y
    );
    let d0 = ((u.x - at.0).powi(2) + (u.y - at.1).powi(2)).sqrt();
    run(&mut w, 15);
    let u = w.unit(s).unwrap();
    let d = ((u.x - at.0).powi(2) + (u.y - at.1).powi(2)).sqrt();
    assert!(
        d < 3.0 * 32.0 || d < d0 - 3.0 * 32.0,
        "it walked towards its rally: ({}, {})",
        u.x,
        u.y
    );
    let b = trained(&mut w, UnitKind::Scythe);
    let (k, u) = (w.bldg(kiln).unwrap(), w.unit(b).unwrap());
    assert!(
        ((u.x - k.x).powi(2) + (u.y - k.y).powi(2)).sqrt() < 4.0 * 32.0,
        "nor the next one"
    );
}

#[test]
fn units_step_out_beside_the_factory_otherwise() {
    // A rally far off: the unit comes out beside the Kiln, no warp.
    let (mut w, kiln, at) = kiln_and_forward_spire();
    w.set_rally(kiln, at.0 + 12.0 * 32.0, at.1, None);
    w.queue_unit(kiln, UnitKind::Scythe).unwrap();
    let s = trained(&mut w, UnitKind::Scythe);
    let (k, u) = (w.bldg(kiln).unwrap(), w.unit(s).unwrap());
    assert!(((u.x - k.x).powi(2) + (u.y - k.y).powi(2)).sqrt() < 4.0 * 32.0);
    // Nor do the headquarters' workers.
    let core = w
        .bldgs
        .iter()
        .find(|b| b.team == PLAYER && b.kind.def().hq)
        .unwrap()
        .id;
    let c = w.bldg(core).unwrap();
    let (cx, cy) = (c.x + 3.0 * 32.0, c.y);
    w.set_rally(core, cx, cy, None);
    w.queue_unit(core, UnitKind::Lumen).unwrap();
    let l = trained(&mut w, UnitKind::Lumen);
    let (k, u) = (w.bldg(core).unwrap(), w.unit(l).unwrap());
    assert!(((u.x - k.x).powi(2) + (u.y - k.y).powi(2)).sqrt() < 4.0 * 32.0);
    // Nor do the Kingdom's units.
    let mut h = rich(5);
    flatten(&mut h, 12..52, 12..52);
    let rax = h.make_building(BldgKind::Barracks, PLAYER, 20, 30, true);
    let r = h.bldg(rax).unwrap();
    let (rx, ry) = (r.x + 8.0 * 32.0, r.y);
    h.set_rally(rax, rx, ry, None);
    h.queue_unit(rax, UnitKind::Trooper).unwrap();
    let t = trained(&mut h, UnitKind::Trooper);
    let (k, u) = (h.bldg(rax).unwrap(), h.unit(t).unwrap());
    assert!(((u.x - k.x).powi(2) + (u.y - k.y).powi(2)).sqrt() < 4.0 * 32.0);
}

#[test]
fn a_refused_spot_says_why_and_the_order_says_the_same() {
    // Every refusal names its rule, the order's error says it in the same words, and `can_place` is exactly "no
    // refusal" over a whole sweep of the map.
    let mut w = World::new(7, 1);
    w.disable_ai();
    let (cx, cy) = core(&w, PLAYER);
    let why = |w: &World, tx, ty| w.place_refusal(BldgKind::Depot, tx, ty, PLAYER);
    assert_eq!(why(&w, cx, cy), Some(Refusal::Building), "on the Castle");
    assert_eq!(why(&w, -1, 5), Some(Refusal::OffMap));
    assert_eq!(
        w.place_refusal(BldgKind::Conflux, cx + 6, cy + 6, PLAYER),
        Some(Refusal::OtherPeople)
    );
    // Far across the map: unexplored, said before anything that lies there (nothing given away under the black).
    let far = w.map.bases[ENEMY as usize];
    assert_eq!(why(&w, far.0, far.1), Some(Refusal::Unexplored));
    assert_eq!(
        w.place_refusal(BldgKind::Depot, far.0, far.1, ENEMY),
        Some(Refusal::Building),
        "the AI builds on unexplored ground: its own Castle is what stands there"
    );
    // A mine: on it, and right against it.
    let m = w.map.nodes.iter().find(|n| !n.vent).unwrap().clone();
    w.explored[PLAYER as usize].fill(1);
    assert_eq!(why(&w, m.tx, m.ty), Some(Refusal::Mine));
    let d = BldgKind::Depot.def();
    let ring = [
        (m.tx - d.w, m.ty),
        (m.tx + m.s, m.ty),
        (m.tx, m.ty - d.h),
        (m.tx, m.ty + m.s),
    ];
    assert!(
        ring.iter()
            .any(|&(x, y)| why(&w, x, y) == Some(Refusal::NearMine)),
        "right against the mine: too close"
    );
    // Rock somewhere on the map.
    let rock = (0..w.map.h)
        .flat_map(|y| (0..w.map.w).map(move |x| (x, y)))
        .find(|&(x, y)| {
            w.map.rock[w.map.idx(x, y)] != 0 && x + d.w <= w.map.w && y + d.h <= w.map.h
        })
        .expect("rock on the map");
    assert_eq!(why(&w, rock.0, rock.1), Some(Refusal::Rock));
    // The order's error is the refusal's words; the sweep agrees with can_place everywhere.
    let h = harvesters(&w, PLAYER)[0];
    assert_eq!(
        w.place_building(PLAYER, BldgKind::Depot, cx, cy, Some(h)),
        Err("Blocked by a building".to_string())
    );
    for ty in -1..w.map.h {
        for tx in -1..w.map.w {
            assert_eq!(
                w.can_place(BldgKind::Depot, tx, ty, PLAYER),
                why(&w, tx, ty).is_none()
            );
        }
    }
}

#[test]
fn deep_water_is_refused_as_water() {
    let mut w = World::new(1, 1);
    w.disable_ai();
    w.explored[PLAYER as usize].fill(1);
    let deep = spot(&w, BldgKind::Depot);
    let tile = w.map.idx(deep.0, deep.1);
    w.map.height[tile] = -3;
    assert_eq!(
        w.place_refusal(BldgKind::Depot, deep.0, deep.1, PLAYER),
        Some(Refusal::Water)
    );
}

#[test]
fn a_headquarters_keeps_its_distance_from_its_seats_own_others_but_not_from_an_allys() {
    // Stelian, Nov 14: a Castle or a Data center not within `HQ_SPACING` of its seat's own headquarters, standing or going
    // up (so stacked headquarters never multiply the one-Market-a-Castle and five-turbines-a-Data-center caps);
    // anywhere else it may go, no mine needed. An ally's do not count; a destroyed one blocks nothing.
    let mut w = World::with_size(
        5,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, &VAEL, &HUMANS, &VAEL],
    );
    assert!(w.set_teams(&[0, 0, 1, 1]));
    w.disable_ai();
    for e in &mut w.explored {
        e.fill(1);
    }
    w.res[0] = [20_000, 0];
    let main = w
        .bldgs
        .iter()
        .find(|b| b.team == 0 && b.kind == BldgKind::Core)
        .unwrap()
        .id;
    let (mx, my) = core(&w, 0);
    // Round its main: free ground refused in the rule's words, and nothing else wrong with it.
    let ring = |r0: i32, r1: i32| {
        (r0..r1).flat_map(move |r| {
            (0..32).map(move |a| {
                let a = a as f64 / 32.0 * std::f64::consts::TAU;
                (
                    mx + (a.cos() * r as f64).round() as i32,
                    my + (a.sin() * r as f64).round() as i32,
                )
            })
        })
    };
    let near = ring(5, 11)
        .find(|&(x, y)| w.place_refusal(BldgKind::Core, x, y, 0) == Some(Refusal::NearBase))
        .expect("free ground near the main");
    assert_eq!(
        w.place_building(0, BldgKind::Core, near.0, near.1, None),
        Err("Too close to your other base.".to_string())
    );
    // Any other building goes there.
    assert!(w.can_place(BldgKind::Depot, near.0, near.1, 0));
    // Farther out, anywhere (no mine needed): allowed, and a site going up counts like a standing one.
    // (and far from `near` too, so the site leaves that spot to the last check)
    let far = ring(13, 30)
        .find(|&(x, y)| {
            ((x - near.0) as f64).hypot((y - near.1) as f64) > HQ_SPACING + 1.0
                && w.can_place(BldgKind::Core, x, y, 0)
        })
        .expect("room farther out");
    let site = w
        .place_building(0, BldgKind::Core, far.0, far.1, None)
        .unwrap();
    assert!(!w.bldg(site).unwrap().done);
    let by_site = ring(13, 30)
        .find(|&(x, y)| {
            let d = ((x - far.0) as f64).hypot((y - far.1) as f64);
            d < HQ_SPACING - 1.0
                && w.place_refusal(BldgKind::Core, x, y, 0) == Some(Refusal::NearBase)
        })
        .expect("ground by the site");
    assert!(
        !w.can_place(BldgKind::Core, by_site.0, by_site.1, 0),
        "a site counts"
    );
    // An ally's headquarters is no reason: seat 1 (the same team) may build its own by seat 0's main.
    assert!(w.allies(0, 1));
    let ally = ring(5, 11)
        .find(|&(x, y)| w.can_place(BldgKind::Conflux, x, y, 1))
        .expect("an ally may build by seat 0's main");
    assert_ne!(
        w.place_refusal(BldgKind::Conflux, ally.0, ally.1, 1),
        Some(Refusal::NearBase)
    );
    // Its main destroyed: the old spot's neighbor is free again.
    w.damage(main, 1e9, None);
    assert!(w.bldg(main).is_none());
    assert_eq!(
        w.place_refusal(BldgKind::Core, near.0, near.1, 0),
        None,
        "a destroyed headquarters blocks nothing"
    );
    assert!(
        w.place_building(0, BldgKind::Core, near.0, near.1, None)
            .is_ok()
    );
}

#[test]
fn a_headquarters_keeps_four_tiles_of_ground_from_every_mine_and_nothing_else_does() {
    // Stelian, Nov 15: no Castle or Data center within `HQ_MINE_GAP` (4) tiles of ground of any gold mine, footprint to
    // footprint, in its own words; every other building, the Uplink included, keeps the one-tile ring. The same check
    // the AI places by (`can_place`).
    let mut w = World::with_size(
        5,
        1,
        MapKind::Standard,
        MapSize::DEFAULT,
        0,
        &[&HUMANS, &VAEL],
    );
    w.disable_ai();
    for e in &mut w.explored {
        e.fill(1);
    }
    w.res = vec![[20_000, 0]; 2];
    for (seat, hq) in [(0u8, BldgKind::Core), (1u8, BldgKind::Conflux)] {
        let d = hq.def();
        // A mine with free ground on one side for a headquarters `gap` tiles off it, square to that side: (left,
        // right, above, below) of the mine, its top-left tile.
        let at = |m: &endfall_sim::map::Node, side: usize, gap: i32| match side {
            0 => (m.tx - d.w - gap, m.ty),
            1 => (m.tx + m.s + gap, m.ty),
            2 => (m.tx, m.ty - d.h - gap),
            _ => (m.tx, m.ty + m.s + gap),
        };
        let (m, side) = w
            .map
            .nodes
            .iter()
            .flat_map(|m| (0..4).map(move |side| (m.clone(), side)))
            .find(|(m, side)| {
                let (x, y) = at(m, *side, HQ_MINE_GAP);
                let (x3, y3) = at(m, *side, HQ_MINE_GAP - 1);
                w.place_refusal(hq, x, y, seat).is_none()
                    && w.place_refusal(hq, x3, y3, seat) == Some(Refusal::NearMineHq)
            })
            .expect("a mine with room for a headquarters beside it");
        let ctx = format!("{} by the mine at {},{}", d.name, m.tx, m.ty);
        for gap in 1..HQ_MINE_GAP {
            let (x, y) = at(&m, side, gap);
            if w.place_refusal(hq, x, y, seat) != Some(Refusal::NearMineHq) {
                // (nearer the mine, some other rule may come first: rock or a building on those tiles)
                let refusal = w.place_refusal(hq, x, y, seat);
                assert!(
                    matches!(
                        refusal,
                        Some(Refusal::Rock | Refusal::Building | Refusal::Mine)
                    ),
                    "{ctx}: {gap} tiles off: {refusal:?}"
                );
            }
        }
        let (x3, y3) = at(&m, side, HQ_MINE_GAP - 1);
        assert_eq!(
            w.place_building(seat, hq, x3, y3, None),
            Err("Too close to a mine for a headquarters".to_string()),
            "{ctx}: three tiles of ground"
        );
        // The same spot for any other building: the one-tile ring only (a Depot or a Barracks, the Uplink).
        let other = if seat == 0 {
            BldgKind::Depot
        } else {
            BldgKind::Uplink
        };
        let od = other.def();
        let (ox, oy) = match side {
            0 => (m.tx - od.w - 1, m.ty),
            1 => (m.tx + m.s + 1, m.ty),
            2 => (m.tx, m.ty - od.h - 1),
            _ => (m.tx, m.ty + m.s + 1),
        };
        let near = w.place_refusal(other, ox, oy, seat);
        assert!(
            near.is_none() || near == Some(Refusal::Area),
            "{ctx}: a {} a tile off the mine: {near:?}",
            od.name
        );
        let (ax, ay) = match side {
            0 => (m.tx - od.w, m.ty),
            1 => (m.tx + m.s, m.ty),
            2 => (m.tx, m.ty - od.h),
            _ => (m.tx, m.ty + m.s),
        };
        assert_eq!(
            w.place_refusal(other, ax, ay, seat),
            Some(Refusal::NearMine),
            "{ctx}: a {} right against the mine",
            od.name
        );
        // Four tiles of ground: allowed, and it goes up.
        let (x, y) = at(&m, side, HQ_MINE_GAP);
        assert!(
            w.place_building(seat, hq, x, y, None).is_ok(),
            "{ctx}: four tiles of ground"
        );
    }
}
