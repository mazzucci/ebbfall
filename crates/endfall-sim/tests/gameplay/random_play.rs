//! Random orders (stale and nonsense ids too) across many seeds never break the world's invariants.

use super::common::*;

// One test per difficulty, so the three run in parallel.
#[test]
fn random_play_never_breaks_the_world_easy() {
    random_play(0);
}
#[test]
fn random_play_never_breaks_the_world_medium() {
    random_play(1);
}
#[test]
fn random_play_never_breaks_the_world_hard() {
    random_play(2);
}
#[test]
fn random_play_never_breaks_the_world_with_the_expedition() {
    // The Expedition on either side (random orders name every kind of both races).
    let seeds: u32 = if cfg!(debug_assertions) { 3 } else { 12 };
    for seed in 0..seeds {
        // Expedition player v Kingdom AI, Kingdom player v Expedition AI, and Expedition v Expedition, in turn.
        let (me, foe) = [(1, 0), (0, 1), (1, 1)][(seed % 3) as usize];
        let mut g = Game::with_setup(seed * 7919 + 5, 1, 0, seed % 2, me, foe);
        let mut r = Mulberry32::new(seed ^ 0xbeef);
        let mut pools = Vec::new();
        for tick in 0..30 * 60 * 6 {
            if tick % 7 == 0 {
                for _ in 0..1 + r.below(3) {
                    random_order(&mut g, &mut r);
                }
            }
            g.step();
            check_invariants(g.world(), &format!("vael seed {seed} tick {tick}"));
            check_pools(
                &mut pools,
                g.world(),
                &format!("vael seed {seed} tick {tick}"),
            );
            if g.world().over {
                break;
            }
        }
    }
}

fn random_play(diff: u32) {
    let seeds: u32 = if cfg!(debug_assertions) { 6 } else { 24 };
    for seed in 0..seeds {
        {
            let mut g = Game::new(seed * 7919 + 1, diff);
            let mut r = Mulberry32::new(seed ^ 0xabcdef);
            let mut pools = Vec::new();
            // (every other seed, the AI seat plays a random plan, with random deltas through the game; garbage refused)
            let planned = seed % 2 == 1 && {
                let code = random_plan_code(&mut r, false);
                g.set_plan(1, &code).is_empty()
            };
            // (every other seed, the player's seat runs a commander plan under random and nonsense edits, from its own
            // RNG so the orders' stream stays the legacy seeds')
            let mut pr = Mulberry32::new(seed ^ 0xc0aa);
            let commanded = seed % 2 == 0;
            if commanded {
                assert_eq!(g.plan_edit(&[0.]), "", "the commander turns on");
            }
            for tick in 0..30 * 60 * 6 {
                if tick % 7 == 0 {
                    for _ in 0..1 + r.below(3) {
                        random_order(&mut g, &mut r);
                    }
                }
                if commanded && tick % 11 == 0 {
                    random_plan(&mut g, &mut pr);
                }
                if planned && tick % 450 == 0 {
                    let code = random_plan_code(&mut r, true);
                    let _ = g.plan_delta(1, &code);
                }
                g.step();
                check_invariants(g.world(), &format!("seed {seed} diff {diff} tick {tick}"));
                check_pools(
                    &mut pools,
                    g.world(),
                    &format!("seed {seed} diff {diff} tick {tick}"),
                );
                if g.world().over {
                    break;
                }
            }
        }
    }
}

#[test]
fn a_recorded_game_replays_to_the_same_state() {
    // Random orders through the Game API (stale and nonsense ids too) are logged with their tick; the log applied
    // to a fresh world gives the same state hash on every tick: the basis of lockstep multiplayer and replays.
    use endfall_sim::world::Command;
    for seed in [3u32, 11, 4242] {
        let mut g = Game::new(seed, 1);
        g.record(true);
        let mut r = Mulberry32::new(seed ^ 0x5eed);
        let mut hashes = Vec::new();
        for tick in 0..30 * 120 {
            if tick % 5 == 0 {
                for _ in 0..1 + r.below(3) {
                    random_order_with(&mut g, &mut r, false);
                }
            }
            // Conceding ends the game, so it is not a random order: once, late (the world still steps after it).
            if tick == 30 * 100 {
                g.concede();
            }
            g.step();
            hashes.push(g.world().state_hash());
        }
        let log = g.world().log.clone().expect("recording");
        assert!(
            log.len() > 50,
            "seed {seed}: orders were logged ({})",
            log.len()
        );
        // Random play issues every kind of order (a new Command without a random_order arm would go untested).
        let mut seen = [false; Command::KINDS as usize];
        for (_, _, c) in &log {
            seen[c.code() as usize] = true;
        }
        let mut duty_game = Game::new(seed, 1);
        let mut duty_rng = Mulberry32::new(seed ^ 0xd071);
        for _ in 0..120 {
            random_duty(&mut duty_game, &mut duty_rng);
            duty_game.step();
        }
        for (_, _, c) in duty_game.world().log.iter().flatten() {
            seen[c.code() as usize] = true;
        }
        let mut plan_game = Game::new(seed, 1);
        let mut plan_rng = Mulberry32::new(seed ^ 0xc0aa);
        plan_game.plan_edit(&[0.]);
        for _ in 0..120 {
            random_plan(&mut plan_game, &mut plan_rng);
            plan_game.step();
        }
        for (_, _, c) in plan_game.world().log.iter().flatten() {
            seen[c.code() as usize] = true;
        }
        let missing: Vec<usize> = (0..seen.len()).filter(|&k| !seen[k]).collect();
        assert!(
            missing.is_empty(),
            "seed {seed}: no orders of kinds {missing:?}"
        );
        let mut w = World::new(seed, 1);
        let mut next = 0;
        for (i, want) in hashes.iter().enumerate() {
            while next < log.len() && log[next].0 == w.tick {
                let (_, seat, ref cmd) = log[next];
                let _ = w.apply(seat, cmd);
                next += 1;
            }
            w.step();
            assert_eq!(
                w.state_hash(),
                *want,
                "seed {seed}: the replay diverged at tick {}",
                i + 1
            );
        }
        // A seat cannot order the other seat's units.
        let foe = w.units.iter().find(|u| u.team == ENEMY).map(|u| u.id);
        if let Some(id) = foe {
            // (its own AI may be moving it: the order changes nothing)
            let before = w.unit(id).unwrap().task;
            let _ = w.apply(
                PLAYER,
                &Command::Move {
                    unit: id,
                    x: 100.0,
                    y: 100.0,
                },
            );
            assert_eq!(
                w.unit(id).unwrap().task,
                before,
                "an order for the other side is ignored"
            );
        }
    }
}

#[test]
fn a_finished_game_can_be_watched_again() {
    // Every Game logs its orders: Watch rebuilds the same setup and replays them on their ticks, tick for tick the
    // same world (the AI replays itself), with no orders taken meanwhile; and again from the start if asked twice.
    for seed in [5u32, 4242] {
        let mut g = Game::with_setup(seed, 1, 0, 1, 0, 1); // (an Expedition opponent, the other base)
        let mut r = Mulberry32::new(seed ^ 0xbeef);
        let mut hashes = Vec::new();
        for tick in 0..30 * 90 {
            if tick % 7 == 0 {
                random_order_with(&mut g, &mut r, false);
            }
            if tick == 30 * 80 {
                g.concede();
            }
            g.step();
            hashes.push(g.world().state_hash());
        }
        assert_eq!(g.replay_end(), 0, "not watching yet");
        for pass in 0..2 {
            assert!(g.start_replay(), "seed {seed}: watchable");
            assert_eq!(g.replay_end(), 30 * 90);
            assert_eq!(g.world().tick, 0, "from the first tick");
            for (i, want) in hashes.iter().enumerate() {
                if i == 100 {
                    let u = g
                        .world()
                        .units
                        .iter()
                        .find(|u| u.team == PLAYER)
                        .unwrap()
                        .id;
                    g.move_to(u, 10.0, 10.0); // (refused: the log is the game)
                    assert_eq!(
                        g.queue_unit(1, "trooper"),
                        "Watching a replay",
                        "no orders during a replay"
                    );
                }
                g.step();
                assert_eq!(
                    g.world().state_hash(),
                    *want,
                    "seed {seed} pass {pass}: the replay diverged at tick {}",
                    i + 1
                );
            }
        }
    }
    // A game with a knob outside the log (a debug setter, the guided game's hold) cannot be watched.
    let mut g = Game::new(5, 1);
    g.debug_spawn(PLAYER, "trooper", 400.0, 400.0);
    assert!(!g.start_replay(), "a spawned unit is not in the log");
    let mut g = Game::new(5, 1);
    g.hold_waves(true);
    assert!(!g.start_replay(), "nor is the guided game's hold");
}
