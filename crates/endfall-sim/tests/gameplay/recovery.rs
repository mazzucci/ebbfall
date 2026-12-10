//! Rest between attacks, paid repairs at arm's length, and the commands that reproduce them.
use super::common::*;
use endfall_sim::world::Command;

fn repair(w: &mut World, worker: Id, target: Id) {
    let _ = w.apply(
        PLAYER,
        &Command::Repair {
            unit: worker,
            bldg: target,
        },
    );
}

#[test]
fn living_roster_heals_after_a_full_quiet_delay_and_stops_at_maximum() {
    for k in UNIT_KINDS {
        let living = matches!(
            k,
            UnitKind::Harvester
                | UnitKind::Trooper
                | UnitKind::Lancer
                | UnitKind::Rider
                | UnitKind::Knight
                | UnitKind::Prism
                | UnitKind::Bruiser
                | UnitKind::Medic
                | UnitKind::Halo
        );
        assert_eq!(k.def().living, living, "{}", k.def().name);
        let mut w = arena(10);
        let id = w.make_unit(k, PLAYER, 900., 1200.);
        w.damage(id, 32., None);
        let hp = w.unit(id).unwrap().hp;
        run(&mut w, RECOVERY_DELAY as u32);
        assert_eq!(w.unit(id).unwrap().hp, hp);
        run(&mut w, 1);
        let u = w.unit(id).unwrap();
        let gain = if living { u.maxhp * RECOVERY_RATE } else { 0. };
        assert!((u.hp - hp - gain).abs() < 1e-9, "{k:?}");
        set_hp(&mut w, id, k.def().hp - 0.001);
        run(&mut w, 1);
        assert_eq!(
            w.unit(id).unwrap().hp,
            if living {
                k.def().hp
            } else {
                k.def().hp - 0.001
            }
        );
    }
}

#[test]
fn taking_damage_or_making_an_attack_restarts_the_delay() {
    let mut w = arena(10);
    let guard = w.make_unit(UnitKind::Trooper, PLAYER, 900., 1200.);
    w.damage(guard, 15., None);
    run(&mut w, 9);
    w.damage(guard, 8., None);
    let hp = w.unit(guard).unwrap().hp;
    run(&mut w, 8);
    assert_eq!(w.unit(guard).unwrap().hp, hp);
    // A blow against an unarmed worker with no return hit.
    let foe = w.make_unit(UnitKind::Harvester, ENEMY, 902., 1200.);
    w.attack_ent(guard, foe);
    w.step();
    assert!(w.unit(foe).unwrap().hp < UnitKind::Harvester.def().hp);
    w.damage(foe, 1000., None);
    run(&mut w, 8);
    assert_eq!(w.unit(guard).unwrap().hp, hp);
    w.step();
    assert!(w.unit(guard).unwrap().hp > hp);
}

#[test]
fn repairs_charge_by_restored_hp_even_across_interruptions_and_stop_when_broke() {
    let mut w = arena(14);
    let h = w.make_unit(UnitKind::Harvester, PLAYER, 900., 1200.);
    let m = w.make_unit(UnitKind::Observer, PLAYER, 925., 1200.);
    set_hp(&mut w, m, 1.);
    w.res[0] = [2, 0];
    for _ in 0..150 {
        repair(&mut w, h, m); // Reissuing the order never clears the machine's fractional debt.
        w.step();
        if !matches!(w.unit(h).unwrap().task, Task::Repair { .. }) {
            break;
        }
    }
    let hp = w.unit(m).unwrap().hp;
    let d = UnitKind::Observer.def();
    assert_eq!(w.res[0][0], 0);
    assert_eq!(
        ((hp - 1.) / d.hp * f64::from(d.cost[0]) * REPAIR_COST).floor(),
        2.
    );
    assert!(!matches!(w.unit(h).unwrap().task, Task::Repair { .. }));
    run(&mut w, 2);
    assert_eq!(w.unit(m).unwrap().hp, hp);
}

#[test]
fn repair_requires_a_different_friendly_parked_damaged_machine_in_reach() {
    let mut w = flat_arena(12);
    let h = w.make_unit(UnitKind::Lumen, PLAYER, 900., 1200.);
    let ally = w.add_seat(&VAEL, (16, 16));
    w.teams[ally as usize] = w.teams[0];
    let m = w.make_unit(UnitKind::Scythe, ally, 922., 1200.);
    let enemy = w.make_unit(UnitKind::Scythe, ENEMY, 925., 1200.);
    let far = w.make_unit(UnitKind::Scythe, PLAYER, 1600., 1600.);
    let guard = w.make_unit(UnitKind::Trooper, PLAYER, 904., 1200.);
    for id in [enemy, far, guard, h] {
        set_hp(&mut w, id, 5.);
    }
    assert!(!w.can_repair(h, m), "the machine is already at full health");
    repair(&mut w, h, m);
    assert_eq!(w.unit(h).unwrap().task, Task::Idle);
    set_hp(&mut w, m, 1.);
    for (worker, target) in [
        (h, h),
        (h, far),
        (h, enemy),
        (h, guard),
        (h, 0),
        (h, u32::MAX),
        (u32::MAX, m),
        (guard, m),
    ] {
        assert!(!w.can_repair(worker, target));
        repair(&mut w, worker, target);
        assert_eq!(w.unit(h).unwrap().task, Task::Idle);
    }
    // Even an ally cannot command this worker on its owner’s behalf.
    let _ = w.apply(ally, &Command::Repair { unit: h, bldg: m });
    assert_eq!(w.unit(h).unwrap().task, Task::Idle);
    w.damage(enemy, 1000., None);
    w.damage(guard, 1000., None);
    w.res[0] = [200, 0];
    let cost = w.unit_cost(ally, UnitKind::Scythe)[0];
    let ally_spent = w.ledger[ally as usize].spent;
    repair(&mut w, h, m);
    run(&mut w, 2);
    let hp = w.unit(m).unwrap().hp;
    assert!(hp > 1.);
    let d = UnitKind::Scythe.def();
    assert!((hp - 1. - 2. * d.hp / d.build).abs() < 1e-8);
    assert_eq!(
        200 - w.res[0][0],
        ((hp - 1.) / d.hp * f64::from(cost) * REPAIR_COST).floor() as i32
    );
    assert_eq!(w.ledger[ally as usize].spent, ally_spent);
    w.apply(
        ally,
        &Command::Move {
            unit: m,
            x: 1500.,
            y: 1200.,
        },
    )
    .unwrap();
    repair(&mut w, h, m);
    w.step();
    assert!(!matches!(w.unit(h).unwrap().task, Task::Repair { .. }));
    assert_eq!(w.unit(m).unwrap().hp, hp);
}

#[test]
fn computer_sends_an_idle_worker_to_a_machine_parked_at_its_home_rally() {
    let mut w = World::new(1291, 1);
    let hq = w.bldgs.iter().find(|b| b.team == ENEMY).unwrap();
    let (x, y) = (hq.x, hq.y);
    let (fx, fy) = core(&w, PLAYER);
    let (dx, dy) = ((fx as f64 + 2.) * TILE - x, (fy as f64 + 2.) * TILE - y);
    let length = dx.hypot(dy);
    let m = w.make_unit(
        UnitKind::Observer,
        ENEMY,
        x + dx / length * 9. * TILE,
        y + dy / length * 9. * TILE,
    );
    w.hold_unit(m);
    set_hp(&mut w, m, 5.);
    w.res[1] = [1000, 0];
    let worker = harvesters(&w, ENEMY)[0];
    w.stop_unit(worker);
    for _ in 0..30 * TPS {
        w.step();
        if w.unit(m).unwrap().hp > 5. {
            assert_eq!(w.unit(worker).unwrap().task, Task::Repair { b: m });
            return;
        }
    }
    panic!(
        "machine still damaged, worker {:?}",
        w.unit(worker).unwrap().task
    );
}

#[test]
fn normal_unit_repair_commands_replay_to_the_same_hash() {
    let mut g = Game::with_seats(1291, 1, 0, 0, &[1, 0], &[], &[0, 0], 0, Some(96)).unwrap();
    let bots = harvesters(g.world(), PLAYER);
    // Two parked Bots on the field-facing edge. The other workers keep mining.
    let (worker, m) = (bots[0], bots[2]);
    g.hold_unit(worker);
    g.hold_unit(m);
    let (x, y) = {
        let u = g.world().unit(m).unwrap();
        (u.x, u.y)
    };
    let enemy = harvesters(g.world(), ENEMY)[0];
    let enemy_order = |g: &mut Game, c: Command| g.replay_bot_command(ENEMY, &c.encode()).unwrap();
    enemy_order(&mut g, Command::Move { unit: enemy, x, y });
    let mut hashes = Vec::new();
    let mut repaired = false;
    for _ in 0..180 * TPS {
        let foe = g.world().unit(enemy).unwrap();
        if (foe.x - x).hypot(foe.y - y) < 50. && !matches!(foe.task, Task::Attack { .. }) {
            enemy_order(
                &mut g,
                Command::Attack {
                    unit: enemy,
                    target: m,
                },
            );
        }
        g.step();
        hashes.push(g.state_hash());
        // Let several blows land so the repair reaches its first whole gold charge.
        let patient = g.world().unit(m).unwrap();
        if patient.maxhp - patient.hp < 10. {
            continue;
        }
        if g.can_repair(worker, m) {
            enemy_order(
                &mut g,
                Command::Move {
                    unit: enemy,
                    x: x + 300.,
                    y: y + 300.,
                },
            );
            let hp = g.world().unit(m).unwrap().hp;
            g.repair(worker, m);
            for _ in 0..2 * TPS {
                g.step();
                hashes.push(g.state_hash());
            }
            repaired = g.world().unit(m).unwrap().hp > hp;
            break;
        }
    }
    assert!(repaired, "a real hit followed by a repair");
    assert!(g.world().ledger[0].spent[0] > 0, "the repair cost gold");
    assert!(g.start_replay());
    for hash in hashes {
        g.step();
        assert_eq!(g.state_hash(), hash);
    }
}

#[test]
fn random_worker_repairs_and_interruptions_preserve_world_invariants() {
    for seed in [12, 33, 1291] {
        let mut w = rich_vael(seed);
        let crew = harvesters(&w, PLAYER);
        for &id in &crew {
            w.hold_unit(id);
        }
        let (x, y) = {
            let u = w.unit(crew[0]).unwrap();
            (u.x, u.y)
        };
        let m = w.make_unit(UnitKind::Observer, PLAYER, x, y);
        w.recalc_supply(PLAYER);
        set_hp(&mut w, m, 1.);
        let mut rng = Mulberry32::new(seed);
        let mut paid = false;
        for tick in 0..900 {
            let worker = crew[rng.below(crew.len() as u32) as usize];
            let target = match rng.below(5) {
                0 => u32::MAX,
                1 => worker,
                _ => m,
            };
            if tick % 31 == 0 {
                w.apply(PLAYER, &Command::Hold { unit: worker }).unwrap();
            } else {
                repair(&mut w, worker, target);
            }
            w.step();
            paid |= w.ledger[0].spent[0] > 0;
            check_invariants(&w, "random machine repairs");
        }
        assert!(paid);
    }
}
