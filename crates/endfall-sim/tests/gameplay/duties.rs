//! Standing orders through seat commands, in actual playing worlds.
use super::common::*;
use endfall_sim::world::Command;

fn set(w: &mut World, seat: u8, params: DutyParams) {
    w.apply(
        seat,
        &Command::Duty {
            owner: seat,
            order: DutyOrder::Set {
                version: 1,
                params,
                expires: None,
            },
        },
    )
    .unwrap();
}
fn eco(workers: i32, buffer: i32, reserve: i32, expand: bool) -> DutyParams {
    DutyParams::Economy(EconomyDuty {
        workers,
        buffer,
        reserve,
        expand,
    })
}
fn prod(buildings: &[(BldgKind, i32)], units: &[(UnitKind, i32)]) -> DutyParams {
    DutyParams::Production(ProductionDuty {
        buildings: buildings.to_vec(),
        units: units.to_vec(),
    })
}
fn status(w: &World, seat: u8, k: DutyKind) -> DutyStatus {
    w.duties[seat as usize][k as usize].as_ref().unwrap().status
}
fn tick(w: &mut World, n: u32) {
    for _ in 0..n {
        w.step();
    }
}
fn buildings(w: &World, s: u8, k: BldgKind) -> usize {
    w.bldgs
        .iter()
        .filter(|b| b.team == s && b.kind == k)
        .count()
}
fn finish(w: &mut World, seat: u8, k: BldgKind) -> Id {
    let (x, y) = spot_for(w, seat, k);
    w.make_building(k, seat, x, y, true)
}

#[test]
fn crew_reaches_target_replaces_losses_and_mines_after_a_player_move() {
    for mut w in [rich(11), rich_vael(11)] {
        let f = w.factions[0];
        let worker = harvesters(&w, 0)[0];
        w.apply(0, &Command::Hold { unit: worker }).unwrap();
        set(&mut w, 0, eco(7, 0, 0, false));
        run(&mut w, 100);
        assert_eq!(count(&w, 0, f.worker), 7);
        assert_eq!(w.unit(worker).unwrap().task, Task::Hold);
        let u = w.unit(worker).unwrap();
        w.apply(
            0,
            &Command::Move {
                unit: worker,
                x: u.x,
                y: u.y,
            },
        )
        .unwrap();
        run(&mut w, 19);
        assert_eq!(w.unit(worker).unwrap().task, Task::Idle);
        run(&mut w, 2);
        assert!(matches!(w.unit(worker).unwrap().task, Task::Gather { .. }));
        w.damage(worker, 100000., None);
        run(&mut w, 35);
        assert_eq!(count(&w, 0, f.worker), 7);
    }
}

#[test]
fn supply_counts_sites_and_stops_at_each_peoples_maximum() {
    for mut w in [rich(42), rich_vael(42)] {
        let f = w.factions[0];
        let b = w.bldgs[0].clone();
        while w.room(0) > 3 {
            w.make_unit(f.ai.basic, 0, b.x, b.y);
            w.recalc_supply(0);
        }
        set(&mut w, 0, eco(4, 6, 0, false));
        run(&mut w, 8);
        assert_eq!(buildings(&w, 0, f.supply), 1);
        run(&mut w, 45);
        assert!(w.room(0) >= 6);
        // Model a full late-game base, including enough used places to trigger the buffer.
        w.explored[0].fill(1);
        while w.sup(0)[1] < w.sup_max(0) {
            finish(&mut w, 0, f.supply);
        }
        while w.room(0) > 0 {
            w.make_unit(f.worker, 0, b.x, b.y);
            w.recalc_supply(0);
        }
        let before = buildings(&w, 0, f.supply);
        set(&mut w, 0, eco(80, 16, 0, false));
        run(&mut w, 2);
        assert_eq!(buildings(&w, 0, f.supply), before);
        assert_eq!(
            status(&w, 0, DutyKind::Economy),
            DutyStatus::Waiting(Waiting::AtSupplyCap)
        );
    }
}

#[test]
fn shared_reserve_is_checked_on_each_purchase_and_player_can_spend_it() {
    let mut w = rich(17);
    let b = finish(&mut w, 0, BldgKind::Barracks);
    w.res[0] = [300, 0];
    set(&mut w, 0, eco(10, 0, 250, false));
    set(&mut w, 0, prod(&[], &[(UnitKind::Trooper, 1)]));
    tick(&mut w, 15);
    assert_eq!(w.res[0][0], 250);
    assert_eq!(
        status(&w, 0, DutyKind::Production),
        DutyStatus::Waiting(Waiting::NeedsGold)
    );
    w.apply(
        0,
        &Command::Queue {
            bldg: b,
            kind: UnitKind::Trooper,
        },
    )
    .unwrap();
    assert_eq!(w.res[0][0], 200);
    let spent = w.ledger[0].spent;
    tick(&mut w, 30);
    assert_eq!(w.ledger[0].spent, spent);
}

#[test]
fn requested_buildings_include_player_sites_and_raise_their_prerequisites() {
    for (mut w, top) in [
        (rich(42), BldgKind::Airfield),
        (rich_vael(42), BldgKind::Eclipse),
    ] {
        let f = w.factions[0];
        let rax = finish(&mut w, 0, f.ai.rax);
        set(&mut w, 0, prod(&[(top, 2), (f.ai.rax, 1)], &[]));
        run(&mut w, 180);
        assert_eq!(buildings(&w, 0, f.ai.rax), 1);
        assert!(w.bldg(rax).unwrap().done);
        assert!(w.has_bldg(0, f.ai.tech));
        assert!(w.has_bldg(0, top));
        assert_eq!(buildings(&w, 0, top), if top.def().single { 1 } else { 2 });
    }
}

#[test]
fn unit_mix_counts_live_and_queued_units_and_leaves_busy_producers_alone() {
    let mut w = rich(9);
    finish(&mut w, 0, BldgKind::Depot); // room for both queues
    let a = finish(&mut w, 0, BldgKind::Barracks);
    let b = finish(&mut w, 0, BldgKind::Barracks);
    let guard = UnitKind::Trooper;
    let archer = UnitKind::Lancer;
    for _ in 0..3 {
        w.apply(
            0,
            &Command::Queue {
                bldg: a,
                kind: archer,
            },
        )
        .unwrap();
    }
    set(
        &mut w,
        0,
        prod(&[(BldgKind::Barracks, 2)], &[(guard, 2), (archer, 1)]),
    );
    tick(&mut w, 15);
    assert_eq!(
        w.bldg(a)
            .unwrap()
            .queued_kinds()
            .copied()
            .collect::<Vec<_>>(),
        vec![archer; 3]
    );
    assert_eq!(
        w.bldg(b)
            .unwrap()
            .queued_kinds()
            .copied()
            .collect::<Vec<_>>(),
        vec![guard]
    );
    run(&mut w, 140);
    let total = |k| {
        count(&w, 0, k) as i32
            + w.bldgs
                .iter()
                .flat_map(|b| b.queued_kinds())
                .filter(|&&q| q == k)
                .count() as i32
    };
    assert!(total(archer) >= 4);
    assert!((total(guard) - 2 * total(archer)).abs() <= 2);
    assert!(w.bldgs.iter().all(|b| b.queue.len() <= 1));
}

#[test]
fn explicit_mining_and_hold_protect_the_crew_until_a_worker_is_free() {
    let mut w = rich(17);
    let crew = harvesters(&w, 0);
    let node = w.unit(crew[0]).unwrap().last_node.unwrap();
    for &unit in &crew {
        w.apply(0, &Command::Gather { unit, node }).unwrap();
    }
    w.apply(0, &Command::Hold { unit: crew[0] }).unwrap();
    set(&mut w, 0, prod(&[(BldgKind::Barracks, 1)], &[]));
    run(&mut w, 20);
    assert_eq!(
        status(&w, 0, DutyKind::Production),
        DutyStatus::Waiting(Waiting::NoBuilderFree)
    );
    assert_eq!(buildings(&w, 0, BldgKind::Barracks), 0);
    w.apply(0, &Command::Stop { unit: crew[0] }).unwrap();
    run(&mut w, 19);
    assert_eq!(buildings(&w, 0, BldgKind::Barracks), 0);
    run(&mut w, 2);
    assert_eq!(buildings(&w, 0, BldgKind::Barracks), 1);
}

#[test]
fn greedy_expands_only_after_saturation_at_an_explored_free_mine() {
    for mut w in [rich(17), rich_vael(17)] {
        let f = w.factions[0];
        w.explored[0].fill(1);
        set(&mut w, 0, eco(4, 0, 0, true));
        run(&mut w, 5);
        assert_eq!(buildings(&w, 0, f.hq), 1);
        set(&mut w, 0, eco(16, 6, 0, true));
        run(&mut w, 240);
        assert_eq!(
            w.bldgs
                .iter()
                .filter(|b| b.team == 0 && b.kind == f.hq && b.done)
                .count(),
            2
        );
    }
}

#[test]
fn pause_edit_resume_clear_and_expiry_only_affect_future_orders() {
    let mut w = rich(7);
    let cmd = |order| Command::Duty { owner: 0, order };
    let kind = DutyKind::Economy;
    set(&mut w, 0, eco(8, 0, 0, false));
    tick(&mut w, 15);
    let hq = w.bldgs[0].id;
    assert_eq!(w.bldg(hq).unwrap().queue.len(), 1);
    w.apply(0, &cmd(DutyOrder::Pause { kind, paused: true }))
        .unwrap();
    set(&mut w, 0, eco(9, 0, 0, false));
    run(&mut w, 35);
    assert_eq!(status(&w, 0, kind), DutyStatus::Paused);
    assert_eq!(count(&w, 0, UnitKind::Harvester), 5);
    w.apply(
        0,
        &cmd(DutyOrder::Pause {
            kind,
            paused: false,
        }),
    )
    .unwrap();
    tick(&mut w, 15);
    w.apply(0, &cmd(DutyOrder::Clear(kind))).unwrap();
    run(&mut w, 40);
    assert_eq!(count(&w, 0, UnitKind::Harvester), 6);
    let end = w.tick + 7;
    w.apply(
        0,
        &cmd(DutyOrder::Set {
            version: 1,
            params: eco(20, 0, 0, false),
            expires: Some(end),
        }),
    )
    .unwrap();
    w.apply(0, &cmd(DutyOrder::Pause { kind, paused: true }))
        .unwrap();
    tick(&mut w, 6);
    assert!(w.duties[0][0].is_some());
    w.step();
    assert!(w.duties[0][0].is_none());
}

#[test]
fn validation_is_atomic_and_checks_the_issuing_seat_people_version_and_wire() {
    let mut w = rich(17);
    let cmd = |owner, params| Command::Duty {
        owner,
        order: DutyOrder::Set {
            version: 1,
            params,
            expires: None,
        },
    };
    let c = cmd(1, eco(2, 60, 3000, false));
    assert!(w.apply(1, &c).is_err()); // computer
    assert!(w.apply(0, &c).is_err()); // someone else's order
    assert!(w.apply(255, &c).is_err());
    w.set_ai_seats([true, false]);
    w.apply(1, &c).unwrap();
    assert_eq!(
        w.duties[1][0].as_ref().unwrap().params,
        eco(4, 16, 2000, false)
    );
    assert!(w.duties[0][0].is_none());
    let params = prod(&[(BldgKind::Barracks, 200)], &[(UnitKind::Lancer, 66)]);
    w.apply(1, &cmd(1, params)).unwrap();
    let canonical = prod(&[(BldgKind::Barracks, 8)], &[(UnitKind::Lancer, 10)]);
    assert_eq!(w.duties[1][1].as_ref().unwrap().params, canonical);
    for bad in [
        prod(&[], &[(UnitKind::Shrike, 0)]),
        prod(&[(BldgKind::Depot, 1)], &[]),
        prod(&[], &[(UnitKind::Lancer, 1); 2]),
    ] {
        assert!(w.apply(1, &cmd(1, bad)).is_err());
    }
    assert_eq!(w.duties[1][1].as_ref().unwrap().params, canonical);
    let mut g = Game::new(11, 1);
    for (v, args) in [
        (1., vec![1., 999., 1., 0.]),
        (1., vec![0., 1., f64::NAN, 4.]),
        (2., vec![0., 0.]),
        (1., vec![0., 0., 100.]),
    ] {
        assert!(!g.set_duty("production", v, &args, -1.).is_empty());
    }
    assert_eq!(g.duty_status("production"), "null");
}

#[test]
fn lockstep_drops_existing_outgoing_and_forged_incoming_duties() {
    let mut g = Game::new(11, 1);
    let values = [14., 6., 0., 0.];
    assert_eq!(g.set_duty("economy", 1., &values, -1.), "");
    g.start_lockstep();
    assert_eq!(g.duty_status("economy"), "null");
    assert!(!g.set_duty("economy", 1., &values, -1.).is_empty());
    assert!(g.take_orders().is_empty());
    let c = Command::Duty {
        owner: 0,
        order: DutyOrder::Set {
            version: 1,
            params: eco(14, 6, 0, false),
            expires: None,
        },
    }
    .encode();
    assert!(g.receive_turn(0, &[0], &[c.len() as u32], &c));
    g.step();
    assert_eq!(g.duty_status("economy"), "null");
}

#[test]
fn identical_duty_commands_replay_to_the_same_hash_including_a_nonzero_seat() {
    let game = || Game::with_seats(19, 1, 0, 0, &[0, 1], &[0, 1], &[1, 0], 1, None).unwrap();
    let mut live = game();
    let mut twin = game();
    let mut hashes = Vec::new();
    for tick in 0..1200 {
        for g in [&mut live, &mut twin] {
            match tick {
                0 => {
                    assert_eq!(g.set_duty("economy", 1., &[8., 6., 0., 0.], -1.), "");
                }
                31 => {
                    assert_eq!(
                        g.set_duty(
                            "production",
                            1.,
                            &[
                                1.,
                                BldgKind::Siphon.index() as f64,
                                1.,
                                1.,
                                UnitKind::Prism.index() as f64,
                                1.
                            ],
                            1000.
                        ),
                        ""
                    );
                }
                290 => {
                    assert_eq!(g.pause_duty("economy", true), "");
                }
                350 => {
                    assert_eq!(g.pause_duty("economy", false), "");
                }
                _ => {}
            }
            g.step();
        }
        assert_eq!(live.state_hash(), twin.state_hash());
        hashes.push(live.state_hash());
    }
    assert_eq!(
        live.world().log.as_ref().unwrap().len(),
        4,
        "only player intent is recorded"
    );
    assert!(live.start_replay());
    for hash in hashes {
        live.step();
        assert_eq!(live.state_hash(), hash);
    }
}

#[test]
fn no_legal_build_site_waits_without_spending() {
    let mut w = rich(17);
    let c = core(&w, 0);
    w.stop_unit(harvesters(&w, 0)[0]);
    // Even a revealed site needs valid terrain. Leave the mine, building and workers intact.
    for y in 0..w.map.h {
        for x in 0..w.map.w {
            let i = w.map.idx(x, y);
            if w.map.occ[i] == 0 && (x - c.0).abs().max((y - c.1).abs()) > 3 {
                w.map.rock[i] = 1;
            }
        }
    }
    set(&mut w, 0, prod(&[(BldgKind::Barracks, 1)], &[]));
    tick(&mut w, 15);
    assert_eq!(
        status(&w, 0, DutyKind::Production),
        DutyStatus::Waiting(Waiting::NoSpaceToBuild)
    );
    assert_eq!(w.ledger[0].spent, [0, 0]);
}

#[test]
fn watch_includes_the_last_duty_edit_even_without_another_step() {
    for ticks in [0, 30] {
        let mut g = Game::new(17, 1);
        g.run_to(ticks);
        assert_eq!(g.set_duty("economy", 1., &[17., 6., 0., 0.], -1.), "");
        let hash = g.state_hash();
        assert!(g.start_replay());
        g.run_to(ticks);
        assert_eq!(g.state_hash(), hash);
    }
}

#[test]
fn idle_workers_skip_a_guarded_mine_and_return_when_it_is_safe() {
    let mut w = rich(42);
    let worker = harvesters(&w, 0)[0];
    let near = w.unit(worker).unwrap().last_node.unwrap();
    let mine = w.map.node(near).unwrap().clone();
    // A ground-hitting tower at the mine puts its whole footprint in range.
    let tower = w.make_building(BldgKind::Turret, 1, mine.tx + 2, mine.ty, true);
    w.stop_unit(worker);
    set(&mut w, 0, eco(4, 0, 2000, false));
    tick(&mut w, 15);
    assert!(!matches!(w.unit(worker).unwrap().task,Task::Gather{node,..} if node==near));
    w.damage(tower, 100000., None);
    w.stop_unit(worker);
    tick(&mut w, 15);
    assert!(matches!(w.unit(worker).unwrap().task,Task::Gather{node,..} if node==near));
}

#[test]
fn a_requested_site_gets_a_replacement_when_its_builder_is_lost() {
    let mut w = rich(17);
    let kind = BldgKind::Barracks;
    set(&mut w, 0, prod(&[(kind, 1)], &[]));
    run(&mut w, 8);
    let builder = w
        .units
        .iter()
        .find(|u| u.team == 0 && matches!(u.task, Task::Build { .. }))
        .unwrap()
        .id;
    w.damage(builder, 100000., None);
    run(&mut w, 85);
    assert!(w.has_bldg(0, kind));
    assert_eq!(buildings(&w, 0, kind), 1);
}

#[test]
fn per_headquarters_limits_leave_room_for_later_targets() {
    let mut w = rich(17);
    finish(&mut w, 0, BldgKind::Barracks);
    finish(&mut w, 0, BldgKind::Extractor);
    set(
        &mut w,
        0,
        prod(&[(BldgKind::Extractor, 2), (BldgKind::Barracks, 2)], &[]),
    );
    let DutyParams::Production(p) = &w.duties[0][1].as_ref().unwrap().params else {
        unreachable!()
    };
    assert!(p.buildings.contains(&(BldgKind::Extractor, 1)));
    run(&mut w, 55);
    assert_eq!(buildings(&w, 0, BldgKind::Barracks), 2);
    assert_eq!(buildings(&w, 0, BldgKind::Extractor), 1);

    w.explored[0].fill(1);
    let second_base = finish(&mut w, 0, BldgKind::Core);
    set(
        &mut w,
        0,
        prod(&[(BldgKind::Extractor, 2), (BldgKind::Barracks, 3)], &[]),
    );
    w.damage(second_base, 100000., None);
    run(&mut w, 55);
    assert_eq!(buildings(&w, 0, BldgKind::Barracks), 3);
    assert_eq!(buildings(&w, 0, BldgKind::Extractor), 1);

    let mut w = rich_vael(17);
    finish(&mut w, 0, BldgKind::Siphon);
    set(&mut w, 0, prod(&[(BldgKind::Spire, 8)], &[]));
    assert_eq!(
        w.duties[0][1].as_ref().unwrap().params,
        prod(&[(BldgKind::Spire, 5)], &[])
    );
    run(&mut w, 30);
    assert!(w.has_bldg(0, BldgKind::Spire));
}

#[test]
fn player_queues_and_unfinished_headquarters_report_their_blocker() {
    let mut w = rich(17);
    let factory = finish(&mut w, 0, BldgKind::Barracks);
    let hq = w.bldgs[0].id;
    w.queue_unit(factory, UnitKind::Lancer).unwrap();
    w.queue_unit(hq, UnitKind::Harvester).unwrap();
    set(&mut w, 0, eco(10, 0, 0, false));
    set(&mut w, 0, prod(&[], &[(UnitKind::Trooper, 1)]));
    tick(&mut w, 15);
    for k in [DutyKind::Economy, DutyKind::Production] {
        assert_eq!(
            status(&w, 0, k),
            DutyStatus::Waiting(Waiting::ProducersBusy)
        );
    }
    w.bldgs.iter_mut().find(|b| b.id == hq).unwrap().done = false;
    tick(&mut w, 15);
    assert_eq!(
        status(&w, 0, DutyKind::Economy),
        DutyStatus::Waiting(Waiting::NeedsPrerequisite)
    );
}

#[test]
fn build_refusals_explain_the_missing_worker_or_site() {
    let mut w = rich(17);
    let hq = w.bldgs[0].id;
    let worker = harvesters(&w, 0)[0];
    let guard = w.make_unit(UnitKind::Trooper, 0, 500., 500.);
    assert_eq!(
        w.apply(
            0,
            &Command::Build {
                unit: guard,
                bldg: hq
            }
        )
        .unwrap_err(),
        "Worker required"
    );
    assert_eq!(
        w.apply(
            0,
            &Command::Build {
                unit: worker,
                bldg: hq
            }
        )
        .unwrap_err(),
        "Needs an unfinished friendly site"
    );
}

#[test]
fn past_or_current_expiry_preserves_the_existing_order() {
    let mut g = Game::new(9, 1);
    g.run_to(30);
    assert_eq!(g.set_duty("economy", 1., &[10., 3., 100., 0.], -1.), "");
    let before = g.duty_status("economy");
    for expiry in [29., 30.] {
        assert!(
            !g.set_duty("economy", 1., &[30., 6., 0., 1.], expiry)
                .is_empty()
        );
        assert_eq!(g.duty_status("economy"), before);
    }
}

#[test]
fn saving_for_supply_blocks_production_spending() {
    let mut w = rich(42);
    let factory = finish(&mut w, 0, BldgKind::Barracks);
    let cost = BldgKind::Depot.def().cost[0];
    let hq = w.bldgs[0].clone();
    while w.room(0) >= 16 {
        w.make_unit(UnitKind::Trooper, 0, hq.x, hq.y);
        w.recalc_supply(0);
    }
    // The reserve leaves exactly one Guard's price, short of the Cottage.
    w.res[0][0] = cost + 50;
    set(&mut w, 0, eco(4, 16, cost, false));
    set(&mut w, 0, prod(&[], &[(UnitKind::Trooper, 1)]));
    tick(&mut w, 15);
    assert_eq!(
        status(&w, 0, DutyKind::Economy),
        DutyStatus::Waiting(Waiting::NeedsGold)
    );
    assert_eq!(
        status(&w, 0, DutyKind::Production),
        DutyStatus::Waiting(Waiting::NeedsGold)
    );
    assert!(w.bldg(factory).unwrap().queue.is_empty());
    assert_eq!(w.ledger[0].spent[0], 0);
}

#[test]
fn cliff_pocket_cannot_take_a_site_and_cut_off_duty_sites_refund() {
    let mut w = rich(17);
    let kind = BldgKind::Barracks;
    set(&mut w, 0, prod(&[(kind, 1)], &[]));
    tick(&mut w, 15);
    let site = w
        .bldgs
        .iter()
        .find(|b| b.kind == kind && b.team == 0)
        .unwrap()
        .clone();
    // Leave its legal footprint and walkway open but put a solid cliff between it and every builder.
    w.map.rock.fill(1);
    for y in site.ty - 1..=site.ty + site.h {
        for x in site.tx - 1..=site.tx + site.w {
            let i = w.map.idx(x, y);
            w.map.rock[i] = 0;
        }
    }
    let (x, y) = core(&w, 0);
    let i = w.map.idx(x - 2, y);
    w.map.rock[i] = 0;
    for id in harvesters(&w, 0) {
        w.stop_unit(id);
        let u = w.units.iter_mut().find(|u| u.id == id).unwrap();
        u.x = (x as f64 - 1.5) * TILE;
        u.y = (y as f64 + 0.5) * TILE;
    }
    w.res[0][0] = 0;
    tick(&mut w, 15);
    assert!(w.bldg(site.id).is_none());
    assert_eq!(w.res[0][0], kind.def().cost[0] * 3 / 4);
    assert!(w.can_place(kind, site.tx, site.ty, 0));
    w.res[0][0] = 1000;
    tick(&mut w, 15);
    assert_eq!(
        status(&w, 0, DutyKind::Production),
        DutyStatus::Waiting(Waiting::NoSpaceToBuild)
    );
    assert_eq!(w.res[0][0], 1000);
}

#[test]
fn third_seat_owns_its_crew_and_inactive_seats_freeze_until_expiry() {
    let mut g = Game::with_seats(12, 1, 0, 0, &[0, 0, 1, 0], &[], &[0; 4], 2, Some(96)).unwrap();
    assert_eq!(g.set_duty("economy", 1., &[6., 0., 0., 0.], 60.), "");
    g.run_to(15);
    assert!(g.world().map.bases.len() > 2);
    assert_eq!(g.world().duties[2][0].as_ref().unwrap().owner, 2);
    assert!(
        g.world()
            .bldgs
            .iter()
            .any(|b| b.team == 2 && !b.queue.is_empty())
    );
    for ended in [false, true] {
        let mut w = rich(17);
        w.apply(
            0,
            &Command::Duty {
                owner: 0,
                order: DutyOrder::Set {
                    version: 1,
                    params: eco(10, 0, 0, false),
                    expires: Some(45),
                },
            },
        )
        .unwrap();
        w.res[0][0] = 0;
        tick(&mut w, 15);
        w.over = ended;
        w.out[0] = !ended;
        w.res[0][0] = 2000;
        tick(&mut w, 29);
        assert_eq!(
            status(&w, 0, DutyKind::Economy),
            DutyStatus::Waiting(Waiting::NeedsGold)
        );
        w.step();
        assert!(w.duties[0][0].is_none());
    }
}

#[test]
fn ordinary_terminal_orders_keep_the_original_playback_boundary() {
    for ticks in [0, 30] {
        let mut g = Game::new(17, 1);
        g.run_to(ticks);
        let before = g.state_hash();
        let hq = g
            .world()
            .bldgs
            .iter()
            .find(|b| b.team == 0 && b.kind.def().hq)
            .unwrap()
            .id;
        assert_eq!(g.queue_unit(hq, "harvester"), "");
        assert_ne!(g.state_hash(), before);
        assert!(g.start_replay());
        g.run_to(ticks);
        assert_eq!(g.state_hash(), before);
        g.step();
        assert_eq!(
            g.world()
                .bldg(hq)
                .unwrap()
                .queued_kinds()
                .copied()
                .collect::<Vec<_>>(),
            vec![UnitKind::Harvester]
        );
    }
}

#[test]
fn replay_bot_refuses_a_well_formed_duty_edit() {
    let mut g = Game::new(17, 1);
    let wire = Command::Duty {
        owner: 0,
        order: DutyOrder::Set {
            version: 1,
            params: eco(8, 0, 0, false),
            expires: None,
        },
    }
    .encode();
    assert!(g.replay_bot_command(0, &wire).is_err());
    assert_eq!(g.duty_status("economy"), "null");
}

#[test]
fn ordinary_random_play_keeps_its_original_seed_stream() {
    let mut g = Game::new(17, 1);
    let mut ordinary = Mulberry32::new(0x5eed);
    let mut duties = Mulberry32::new(0xd071);
    for _ in 0..64 {
        random_order_with(&mut g, &mut ordinary, false);
        random_duty(&mut g, &mut duties);
        g.step();
    }
    // Position of the original 20-way order generator after these 64 draws.
    assert_eq!(ordinary.state(), 0x1784_ca94);
}

#[test]
fn a_missing_unit_technology_names_its_building() {
    let mut w = rich(17);
    finish(&mut w, 0, BldgKind::Factory);
    set(&mut w, 0, prod(&[], &[(UnitKind::SiegeTank, 1)]));
    tick(&mut w, 15);
    assert_eq!(
        status(&w, 0, DutyKind::Production),
        DutyStatus::Waiting(Waiting::NeedsBuilding(BldgKind::Forge))
    );
}

#[test]
fn an_automatic_miner_can_build_after_its_manual_field_runs_dry() {
    let mut w = rich(1);
    let crew = harvesters(&w, 0);
    let worker = crew[0];
    let mine = w.unit(worker).unwrap().last_node.unwrap();
    for &unit in &crew[1..] {
        w.damage(unit, 100000., None);
    }
    w.apply(
        0,
        &Command::Gather {
            unit: worker,
            node: mine,
        },
    )
    .unwrap();
    run(&mut w, 21);
    set(&mut w, 0, prod(&[(BldgKind::Barracks, 1)], &[]));
    tick(&mut w, 15);
    assert_eq!(buildings(&w, 0, BldgKind::Barracks), 0);
    // Empty the mine while the worker is inside, so it walks to the next field without a load.
    for _ in 0..30 * TPS {
        if w.unit(worker).unwrap().inside() {
            break;
        }
        w.step();
    }
    assert!(w.unit(worker).unwrap().inside());
    w.map.node_mut(mine).unwrap().amount = 0;
    run(&mut w, 25);
    assert_eq!(
        buildings(&w, 0, BldgKind::Barracks),
        1,
        "worker {:?}, duty {:?}",
        w.unit(worker),
        status(&w, 0, DutyKind::Production)
    );
}

#[test]
fn training_an_ahead_kind_does_not_hide_the_wanted_factory_blocker() {
    let mut w = rich(17);
    finish(&mut w, 0, BldgKind::Barracks);
    finish(&mut w, 0, BldgKind::Forge);
    let factory = finish(&mut w, 0, BldgKind::Factory);
    w.queue_unit(factory, UnitKind::Observer).unwrap();
    set(&mut w, 0, prod(&[], &[(UnitKind::Trooper, 1)]));
    tick(&mut w, 15);
    set(
        &mut w,
        0,
        prod(&[], &[(UnitKind::Trooper, 1), (UnitKind::SiegeTank, 1)]),
    );
    tick(&mut w, 15);
    assert_eq!(
        status(&w, 0, DutyKind::Production),
        DutyStatus::Waiting(Waiting::ProducersBusy)
    );
}
