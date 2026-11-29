//! The game summary (crates/endfall-sim/src/summary/): deterministic, read-only (no state hash moves), each seat's view
//! of its foes from its own sight only, a person's attacks found by where its units go, and small enough to read.

use super::common::*;
use endfall_sim::summary::{self, Summary};

/// The part of the summary for seat 0's view of its foes (its `saw_of_enemies`, up to seat 1's record).
fn seat0_saw(json: &str) -> &str {
    let from = json.find("\"saw_of_enemies\":").expect("seat 0's view");
    let to = json.find("{\"seat\":1,").expect("seat 1's record");
    &json[from..to]
}

/// Two seats on 96x96, nobody an AI: nothing moves unless told.
fn quiet() -> World {
    let mut w = World::with_size(
        5,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, &VAEL],
    );
    assert!(w.set_ai_seats(vec![false; 2]));
    w
}

/// Open ground near the middle of the map, out of seat 0's sight (tiles).
fn middle(w: &World) -> (i32, i32) {
    let (tx, ty) = w
        .map
        .nearest_free(w.map.w / 2, w.map.h / 2, 8)
        .expect("open ground");
    for y in ty..ty + 4 {
        for x in tx..tx + 4 {
            assert_eq!(
                w.vis[0][w.map.idx(x, y)],
                0,
                "seat 0 does not see the middle"
            );
        }
    }
    (tx, ty)
}

#[test]
fn the_same_seed_and_orders_give_the_same_summary() {
    // A person (random orders, including nonsense) against Medium, twice: the same summary, byte for byte.
    let play = || {
        let mut g = Game::with_seats(9, 1, 0, 0, &[0, 1], &[], &[0, 1], 0, Some(96)).unwrap();
        g.record_summary(true);
        let mut r = Mulberry32::new(77);
        for t in 0..6 * 60 * TPS {
            if t % 10 == 0 {
                random_order(&mut g, &mut r);
            }
            g.step();
        }
        (g.summary_json().expect("recorded"), g.state_hash())
    };
    let (a, ha) = play();
    let (b, hb) = play();
    assert_eq!(ha, hb);
    assert_eq!(a, b, "the same summary");
    assert!(a.starts_with("{\"about\":") && a.contains("\"seats\":[{\"seat\":0,"));
    assert!(a.contains("\"how\":\"unfinished\""), "a game still playing");
}

#[test]
fn the_summary_moves_no_state_hash() {
    // Medium against Medium for five minutes, one world summarized and one not: the same hash at every tick.
    let make = || {
        World::with_size(
            4,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS, &VAEL],
        )
    };
    let (mut a, mut b) = (make(), make());
    assert!(a.set_ai_seats(vec![true; 2]) && b.set_ai_seats(vec![true; 2]));
    let mut s = Summary::new(&a);
    for _ in 0..5 * 60 * TPS {
        a.step();
        s.observe(&a);
        let _ = s.json(&a, false); // (reading it too, now and then would do; every tick is the stricter check)
        b.step();
        assert_eq!(a.state_hash(), b.state_hash(), "tick {}", a.tick);
    }
    // and through the Game: recording it on or off (the default), the same hash at every tick; reading it leaves it
    let game = || Game::with_seats(4, 1, 0, 0, &[0, 1], &[], &[1, 1], 0, Some(96)).unwrap();
    let (mut on, mut off) = (game(), game());
    on.record_summary(true);
    for _ in 0..2 * 60 * TPS {
        on.step();
        off.step();
        assert_eq!(on.state_hash(), off.state_hash(), "tick {}", on.tick());
    }
    assert!(off.summary_json().is_none(), "off by default: no summary");
    let h = on.state_hash();
    assert!(
        on.summary_json()
            .is_some_and(|j| j.contains("\"main_fights\":"))
    );
    assert_eq!(on.state_hash(), h);
    on.record_summary(false);
    assert!(on.summary_json().is_none(), "switched off: dropped");
}

#[test]
fn a_seat_sees_of_its_foe_only_what_its_sight_showed() {
    // Seat 1 raises a Factory and a Data center (an expansion) in the middle, out of seat 0's sight: the summary's
    // seat 0 never saw them, and `seen` does not list them, until a Guard of seat 0 walks up.
    let mut w = quiet();
    let (tx, ty) = middle(&w);
    let mut s = Summary::new(&w);
    let kind = BLDG_KINDS
        .into_iter()
        .find(|k| k.def().name == "Factory")
        .unwrap();
    let factory = w.make_building(kind, 1, tx, ty, true);
    let (hx, hy) = (tx + 6, ty);
    let hq = w.make_building(VAEL.hq, 1, hx, hy, true);
    for _ in 0..10 * TPS {
        w.step();
        s.observe(&w);
    }
    assert!(!w.seen(0).contains(&factory) && !w.seen(0).contains(&hq));
    let json = s.json(&w, false);
    let saw = seat0_saw(&json);
    assert!(
        !saw.contains("\"Factory\"") && !saw.contains("\"Data center\""),
        "{saw}"
    );
    assert!(saw.contains("\"expansions_seen\":[]"), "{saw}");
    // (seat 1 knows its own: its record lists them as built)
    assert!(
        json.contains(
            "\"buildings_completed\":{\"Data center\":[\"0:00\"],\"Factory\":[\"0:00\"]}"
        ),
        "{json}"
    );
    // a Guard of seat 0 comes in sight of them
    let guard = w.make_unit(
        UnitKind::Trooper,
        0,
        (tx as f64 + 5.0) * TILE,
        (ty as f64 + 5.5) * TILE,
    );
    w.hold_unit(guard);
    for _ in 0..2 * TPS {
        w.step();
        s.observe(&w);
    }
    assert!(w.seen(0).contains(&factory) && w.seen(0).contains(&hq));
    let json = s.json(&w, false);
    let saw = seat0_saw(&json);
    assert!(
        saw.contains("\"Factory\":\"0:1") && saw.contains("\"Data center\":\"0:1"),
        "{saw}"
    );
    assert!(
        saw.contains("\"expansions_seen\":[{\"first_seen\":\"0:1")
            && saw.contains("\"where\":\"open ground ")
            && saw.contains(" of seat 1's main base\""),
        "the expansion seen: {saw}"
    );
}

#[test]
fn a_persons_attack_is_its_units_come_to_the_enemys_buildings() {
    // Four Guards of seat 0 (a person's) are set down by seat 1's headquarters: an attack on seat 1, with its four.
    let mut w = quiet();
    let core = w
        .bldgs
        .iter()
        .find(|b| b.team == 1 && b.kind.def().hq)
        .map(|b| (b.x, b.y))
        .unwrap();
    let mut s = Summary::new(&w);
    for i in 0..4 {
        let g = w.make_unit(
            UnitKind::Trooper,
            0,
            core.0 - 6.0 * TILE,
            core.1 + i as f64 * 20.0,
        );
        w.attack_move(g, core.0, core.1);
    }
    for _ in 0..20 * TPS {
        w.step();
        s.observe(&w);
    }
    let json = s.json(&w, false);
    let seat0 = &json[..json.find("{\"seat\":1,").unwrap()];
    assert!(
        seat0.contains("\"attacks\":[{\"left\":\"0:00\",\"units\":4,\"composition\":{\"Guard\":4}"),
        "{seat0}"
    );
    assert!(
        seat0.contains("\"target_seat\":1,\"where\":\"seat 1's main base"),
        "{seat0}"
    );
    assert!(seat0.contains("\"attacks_are\":\"its fighting units coming near enemy buildings\""));
}

#[test]
fn a_fifteen_minute_game_summarizes_in_under_ten_kilobytes() {
    // Medium against Medium on 96x96, the Kingdom against the Expedition, fifteen minutes (or its end).
    let mut w = World::with_size(
        3,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, &VAEL],
    );
    assert!(w.set_ai_seats(vec![true; 2]));
    let s = summary::play(&mut w, 15 * 60 * TPS);
    let json = s.json(&w, w.winner < 0);
    // (10 KB since the play-against-Claude summary: why each wave went and ended, its strength at contact, spending and
    // trades; 8 KB with the 30 s lists before)
    assert!(json.len() < 10 * 1024, "{} bytes", json.len());
    for key in [
        "\"result\":",
        "\"economy\":",
        "\"workers\":[",
        "\"income_per_min\":[",
        "\"spent\":{\"in_all\":{\"workers\":",
        "\"trades\":{",
        "\"style\":",
        "\"went\":\"",
        "\"why_ended\":\"",
        "\"units_trained\":",
        "\"buildings_completed\":",
        "\"attacks\":[{",
        "\"main_fights\":[{",
        "\"saw_of_enemies\":[{",
    ] {
        assert!(json.contains(key), "{key}");
    }
    // every unit type a people trains is counted, the zeros too
    for k in UNIT_KINDS {
        let trains = |f: &Faction| {
            std::iter::once(f.hq)
                .chain(f.build_basic.iter().copied())
                .chain(f.build_advanced.iter().copied())
                .any(|b| b.def().trains.contains(&k))
        };
        if trains(&HUMANS) || trains(&VAEL) {
            assert!(
                json.contains(&format!("\"{}\":", k.def().name)),
                "{}",
                k.def().name
            );
        }
    }
}

/// Not a test: what the summary costs a tick against the step itself, eight Medium seats on 128x128 from 10:00 to 11:00
/// (`cargo test --release --test gameplay summary_cost_probe -- --ignored --nocapture`; the PR's figure).
#[test]
#[ignore]
fn summary_cost_probe() {
    use std::time::{Duration, Instant};
    let races = [
        &HUMANS, &VAEL, &HUMANS, &VAEL, &HUMANS, &VAEL, &HUMANS, &VAEL,
    ];
    let mut w = World::with_size(6, 1, MapKind::Standard, MapSize::square(128), 0, &races);
    assert!(w.set_ai_seats(vec![true; 8]));
    let mut s = Summary::new(&w);
    let (mut step, mut observe) = (Duration::ZERO, Duration::ZERO);
    let ticks = 11 * 60 * TPS;
    for t in 0..ticks {
        let a = Instant::now();
        w.step();
        let b = Instant::now();
        s.observe(&w);
        if t >= 10 * 60 * TPS {
            step += b - a;
            observe += b.elapsed();
        }
    }
    let n = (ticks - 10 * 60 * TPS) as f64;
    let (st, ob) = (
        step.as_secs_f64() * 1e6 / n,
        observe.as_secs_f64() * 1e6 / n,
    );
    let a = Instant::now();
    let json = s.json(&w, false);
    let read = a.elapsed().as_secs_f64() * 1e6;
    println!(
        "8 seats, 128x128, 10:00-11:00 ({} units, {} buildings): step {st:.1} us/tick, observe {ob:.1} us/tick ({:.1}%); json {read:.0} us, {} bytes",
        w.units.len(),
        w.bldgs.len(),
        100.0 * ob / st,
        json.len()
    );
}

#[test]
fn live_digests_cannot_identify_an_unseen_expansion() {
    // A remote site of ours falls at the edge of a hidden HQ's landmark radius. Even the
    // wording of this event must be identical until our scout sees the HQ.
    fn run(expansion: bool) -> Vec<String> {
        let mut w = quiet();
        let (x, y) = middle(&w);
        let site = w.make_building(HUMANS.supply, 0, x - 12, y, false);
        let mut s = Summary::new(&w);
        s.check_in_for(Some(0));
        let mut result = vec![s.decision_digest(&w).unwrap()];
        if expansion {
            w.make_building(VAEL.hq, 1, x, y, true);
        }
        for tick in 1..=90 {
            if tick == 10 {
                w.damage(site, 99999., None);
            }
            if tick == 61 {
                w.make_unit(UnitKind::Trooper, 0, (x + 4) as f64 * TILE, y as f64 * TILE);
            }
            w.step();
            s.observe(&w);
            if tick % 30 == 0 {
                assert!(s.take_check_in().is_none(), "no intermediate event flush");
                result.push(s.decision_digest(&w).unwrap());
            }
        }
        result
    }
    let plain = run(false);
    let hidden = run(true);
    assert_eq!(plain[..3], hidden[..3]);
    assert!(hidden[1].contains("fell at open ground"), "{}", hidden[1]);
    assert!(
        hidden[3].contains("\"kind\":\"expansion\"") && hidden[3].contains("\"last_seen_tick\":90")
    );
    assert_ne!(plain[3], hidden[3]);
}

#[test]
fn headquarters_status_changes_only_on_observation() {
    let mut w = quiet();
    let (x, y) = middle(&w);
    let hq = w.make_building(VAEL.hq, 1, x, y, false);
    let mut s = Summary::new(&w);
    s.check_in_for(Some(0));
    let look = |w: &mut World, s: &mut Summary, visible| {
        w.tick += 1;
        let tile = w.map.idx(x, y);
        w.vis[0][tile] = visible;
        s.observe(w);
        s.decision_digest(w).unwrap()
    };
    assert!(look(&mut w, &mut s, 1).contains("\"last_seen_tick\":1,\"status\":\"site\""));
    let i = w.bi(hq).unwrap();
    w.bldgs[i].done = true;
    assert!(look(&mut w, &mut s, 0).contains("\"last_seen_tick\":1,\"status\":\"site\""));
    assert!(look(&mut w, &mut s, 1).contains("\"last_seen_tick\":3,\"status\":\"finished\""));
    w.damage(hq, 99999., None);
    assert!(look(&mut w, &mut s, 0).contains("\"last_seen_tick\":3,\"status\":\"finished\""));
    assert!(look(&mut w, &mut s, 1).contains("\"last_seen_tick\":5,\"status\":\"gone\""));
}

#[test]
fn sparring_collects_visible_contact_losses_and_expansion_until_frozen() {
    let mut w = quiet();
    let (x, y) = middle(&w);
    let mut s = Summary::new(&w);
    s.check_in_for(Some(0));
    s.decision_digest(&w);
    let (tx, ty) = w.map.bases[0];
    let us: Vec<_> = w
        .units
        .iter()
        .filter(|u| u.team == 0)
        .map(|u| u.id)
        .collect();
    let enemy = w.make_unit(UnitKind::Trooper, 1, tx as f64 * TILE, ty as f64 * TILE);
    let hq = w.make_building(VAEL.hq, 1, x, y, true);
    w.tick += 1;
    let index = w.ui(enemy).unwrap();
    w.units[index].cd = 0.5; // the visible attacker has fired on a worker
    w.units[index].task = Task::Attack {
        target: us[0],
        back: None,
    };
    s.observe(&w);
    assert!(s.decision_event());
    let first = s.decision_digest(&w).unwrap();
    for why in [
        "first enemy army seen",
        "an enemy attack reached",
        "enemy raid on your workers seen",
    ] {
        assert!(first.contains(why), "{first}");
    }
    assert!(!first.contains("new enemy base seen"));
    assert!(!s.decision_event());

    let survivor = *us.last().unwrap();
    for id in us.into_iter().filter(|id| *id != survivor).take(3) {
        w.damage(id, 99999., None);
    }
    let site = w.make_building(HUMANS.supply, 0, x + 8, y, false);
    w.make_building(HUMANS.hq, 0, x + 12, y, true);
    w.tick += 1;
    let tile = w.map.idx(x, y);
    w.vis[0][tile] = 1;
    s.observe(&w);
    w.damage(site, 99999., None);
    w.tick += 1;
    s.observe(&w);
    let second = s.decision_digest(&w).unwrap();
    assert!(w.bldg(hq).is_some());
    for why in [
        "new enemy base seen",
        "your expansion finished",
        "heavy losses",
        "fell at",
    ] {
        assert!(second.contains(why), "{why}: {second}");
    }
    assert!(!second.contains("first enemy army seen"));
    assert!(!s.decision_event());
}
