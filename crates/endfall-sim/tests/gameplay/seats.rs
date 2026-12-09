//! Seats and teams: allies never fight, kills count for the killer's seat, a seat that is out leaves the game to the
//! rest, and the last team standing wins (three seats on a duel's map: the third gets its start from the test,
//! `World::add_seat`, on open ground away from the other two); then AIs four, six and eight to a map, free for all and
//! two against two, on maps with a start for each.

use crate::common::*;
use endfall_sim::world::Command;

/// Open ground for a third headquarters (4x4 and a ring round it), as far as can be from both starts.
fn third_base(w: &World) -> (i32, i32) {
    let mut best: Option<(i32, i32, i32)> = None;
    for ty in 3..w.map.h - 7 {
        for tx in 3..w.map.w - 7 {
            if (ty - 1..ty + 5).any(|y| (tx - 1..tx + 5).any(|x| w.map.blocked(x, y))) {
                continue;
            }
            let far = w.map.bases[..2]
                .iter()
                .map(|b| (b.0 - tx).pow(2) + (b.1 - ty).pow(2))
                .min()
                .unwrap();
            if best.is_none_or(|b| far > b.0) {
                best = Some((far, tx, ty));
            }
        }
    }
    let (_, tx, ty) = best.expect("open ground");
    (tx, ty)
}

/// Three seats, nobody's an AI, with these teams.
fn three(seed: u32, teams: [u8; 3]) -> World {
    let mut w = World::new(seed, 1);
    let base = third_base(&w);
    assert_eq!(w.add_seat(&HUMANS, base), 2);
    assert!(w.set_ai_seats([false; 3]));
    assert!(w.set_teams(&teams));
    w
}

/// Every unit and building of `seat`, destroyed (by nobody: no kill to count).
fn wipe(w: &mut World, seat: u8) {
    let ids: Vec<Id> = w
        .units
        .iter()
        .filter(|u| u.team == seat)
        .map(|u| u.id)
        .chain(w.bldgs.iter().filter(|b| b.team == seat).map(|b| b.id))
        .collect();
    for id in ids {
        w.damage(id, 1e9, None);
    }
}

/// A Trooper of seat 0 and one of seat 2 side by side in the open, idle; their hp after `secs` seconds.
fn neighbours(teams: [u8; 3], secs: u32) -> (World, Id, Id) {
    let mut w = three(21, teams);
    let (bx, by) = w.map.bases[2];
    let (x, y) = ((bx as f64 + 2.0) * TILE, (by as f64 + 6.5) * TILE);
    let a = w.make_unit(UnitKind::Trooper, 0, x - 20.0, y);
    let b = w.make_unit(UnitKind::Trooper, 2, x + 20.0, y);
    run(&mut w, secs);
    (w, a, b)
}

#[test]
fn allied_seats_do_not_fight_and_enemies_do() {
    let (w, a, b) = neighbours([0, 1, 0], 6);
    for id in [a, b] {
        let u = w.unit(id).expect("allies leave each other alone");
        assert_eq!(u.hp, u.maxhp);
        assert_eq!(u.task, Task::Idle, "no ally taken for a target");
    }
    // An order to attack an ally is refused.
    let mut w = w;
    w.attack_ent(a, b);
    assert_eq!(w.unit(a).unwrap().task, Task::Idle);
    // The same two on different teams: they fight.
    let (w, a, b) = neighbours([0, 1, 2], 6);
    let hurt = |id| w.unit(id).is_none_or(|u| u.hp < u.maxhp);
    assert!(hurt(a) || hurt(b), "enemies side by side fight");
}

#[test]
fn a_kill_counts_for_the_seat_that_made_it() {
    let mut w = three(22, [0, 1, 2]);
    let (bx, by) = w.map.bases[2];
    let (x, y) = ((bx as f64 + 2.0) * TILE, (by as f64 + 6.5) * TILE);
    let shooter = w.make_unit(UnitKind::Trooper, 2, x, y);
    let prey = w.make_unit(UnitKind::Harvester, 1, x + 60.0, y);
    w.attack_ent(shooter, prey);
    for _ in 0..30 * TPS {
        if w.unit(prey).is_none() {
            break;
        }
        w.step();
    }
    assert!(w.unit(prey).is_none(), "the harvester falls");
    assert_eq!(w.stats[2].killed, 1, "seat 2's kill");
    assert_eq!(
        w.stats[0].killed, 0,
        "not the seat that happens to be seat 1's old opponent"
    );
    assert_eq!(w.stats[1].lost, 1);
}

#[test]
fn the_last_team_standing_wins() {
    // Seats 0 and 2 against seat 1: seat 2 going down leaves its ally in the game; seat 1 going down ends it.
    let mut w = three(23, [0, 1, 0]);
    wipe(&mut w, 2);
    assert!(w.out[2], "seat 2 is out");
    assert!(!w.over, "its ally still stands: the game goes on");
    run(&mut w, 1);
    wipe(&mut w, 1);
    assert!(w.over);
    assert_eq!(
        w.winner, 0,
        "team 0 (seats 0 and 2) wins, its fallen seat too"
    );
    // Free for all: one seat down, two enemies still in.
    let mut w = three(23, [0, 1, 2]);
    wipe(&mut w, 0);
    assert!(w.out[0] && !w.over, "two enemies left");
    wipe(&mut w, 2);
    assert!(w.over);
    assert_eq!(w.winner, 1);
}

#[test]
fn a_seat_that_concedes_is_out_and_its_ally_plays_on() {
    let mut w = three(24, [0, 1, 0]);
    w.concede(0);
    assert!(w.out[0] && !w.over, "seat 2 still stands for team 0");
    assert_eq!(w.conceded, 0);
    w.concede(0); // (once out, again changes nothing)
    assert!(!w.over);
    w.concede(7); // (no such seat)
    assert!(!w.over);
    run(&mut w, 2); // (the game goes on)
    w.concede(2);
    assert!(w.over);
    assert_eq!(w.winner, 1, "team 1 is the last one standing");
    assert_eq!(w.conceded, 2);
}

#[test]
fn teams_are_set_up_once_per_seat_and_need_two_sides() {
    let mut w = World::new(25, 1);
    assert_eq!(w.seats(), 2);
    assert_eq!(w.teams, vec![0, 1], "each seat its own team");
    assert!(w.enemies(0, 1) && w.allies(0, 0));
    assert!(!w.set_teams(&[0, 0]), "one team: nobody to fight");
    assert!(!w.set_teams(&[0, 1, 1]), "a team per seat");
    assert!(!w.set_teams(&[0, 2]), "team ids below the number of seats");
    assert!(w.set_teams(&[1, 0]));
    assert!(w.enemies(0, 1));
}

#[test]
#[should_panic(expected = "5 seats on a map with 4 starts")]
fn a_map_without_a_start_for_every_seat_is_refused() {
    World::with_seats(26, 1, MapKind::Standard, 0, &[&HUMANS; 5]);
}

#[test]
fn the_seat_constructor_checks_its_setup_and_plays_two_seats_as_before() {
    let ok = |f: &[u32], t: &[u8], ai: &[u8], me: u8| {
        Game::with_seats(27, 1, 0, 0, f, t, ai, me, None).is_ok()
    };
    assert!(
        !ok(&[0, 1, 0, 1, 0], &[], &[], 0),
        "more seats than the map has starts"
    );
    assert!(!ok(&[0], &[], &[], 0), "one seat");
    assert!(!ok(&[0, 1], &[0, 0], &[], 0), "one team");
    assert!(!ok(&[0, 1], &[0], &[], 0), "a team list of another length");
    assert!(
        !ok(&[0, 1], &[], &[0, 1, 1], 0),
        "an AI list of another length"
    );
    assert!(!ok(&[0, 1], &[], &[], 2), "no such seat");
    // Two seats, the second an AI: the same game as the two-seat constructor.
    let mut a = Game::with_seats(27, 1, 0, 0, &[1, 0], &[0, 1], &[0, 1], 0, None).unwrap();
    let mut b = Game::with_setup(27, 1, 0, 0, 1, 0);
    for _ in 0..600 {
        a.step();
        b.step();
    }
    assert_eq!(a.state_hash(), b.state_hash());
    assert_eq!(a.world().ai_seats, vec![false, true]);
    // A game for seat 1 takes seat 1's orders, and reads a seat it does not have as nothing.
    let g = Game::with_seats(27, 1, 0, 0, &[0, 0], &[], &[], 1, None).unwrap();
    assert_eq!(g.me(), 1);
    assert!(g.army_log(5).is_empty() && g.vis(5).iter().all(|&v| v == 0));
    assert!(!g.can_afford(5, 0, 0));
    // On larger maps, as many seats as starts: 4 on 96x96, 8 on 128x128.
    let sized = |n: usize, size: u32| {
        Game::with_seats(27, 1, 0, 0, &vec![0; n], &[], &[], 0, Some(size)).is_ok()
    };
    assert!(!sized(2, 64));
    assert!(sized(3, 96) && sized(4, 96) && !sized(5, 96));
    assert!(sized(2, 128) && sized(5, 128) && sized(8, 128) && !sized(9, 128));
    assert!(!sized(2, 80), "96 or 128 tiles across");
    // Two seats on 96x96 by size: the same game as without one.
    let mut a = Game::with_seats(27, 1, 0, 2, &[1, 0], &[], &[0, 1], 0, Some(96)).unwrap();
    let mut b = Game::with_setup(27, 1, 0, 1, 1, 0);
    for _ in 0..300 {
        a.step();
        b.step();
    }
    assert_eq!(a.state_hash(), b.state_hash());
    // Four seats on 96x96, two teams, three of them AIs: each its start, its team and its record.
    let g = Game::with_seats(
        27,
        1,
        0,
        2,
        &[0, 1, 0, 1],
        &[0, 0, 1, 1],
        &[0, 1, 1, 1],
        3,
        Some(96),
    )
    .unwrap();
    let w = g.world();
    assert_eq!((w.seats(), w.map.w, g.me()), (4, 96, 3));
    assert_eq!(w.teams, vec![0, 0, 1, 1]);
    assert_eq!(w.ai_seats, vec![false, true, true, true]);
    assert_eq!(w.factions[1].hq, VAEL.hq);
    for s in 0..4u8 {
        assert_eq!(core(w, s), w.map.bases[s as usize], "seat {s} on its start");
    }
}

#[test]
fn every_seat_has_its_own_record_in_the_snapshot() {
    use endfall_sim::snapshot::{INFO_FIELDS, SEAT_FIELDS};
    let g = Game::with_setup(28, 1, 0, 0, 1, 0);
    let info = g.info();
    let at = |name: &str| INFO_FIELDS.iter().position(|f| *f == name).unwrap();
    let seat = |s: usize, name: &str| {
        info[INFO_FIELDS.len()
            + s * SEAT_FIELDS.len()
            + SEAT_FIELDS.iter().position(|f| *f == name).unwrap()]
    };
    assert_eq!(info[at("seats")], 2.0);
    assert_eq!(
        info.len(),
        INFO_FIELDS.len() + 2 * (SEAT_FIELDS.len() + UPGRADES.len())
    );
    assert_eq!(
        (seat(0, "faction"), seat(1, "faction")),
        (1.0, 0.0),
        "Expedition, then Kingdom"
    );
    assert_eq!((seat(0, "team"), seat(1, "team")), (0.0, 1.0));
    assert_eq!(seat(1, "shards"), 50.0);
}

/// A game of AIs only, one per seat (the Kingdom and the Expedition by turns), on a map of `n` x `n` tiles with a start
/// for each.
fn ais(seed: u32, n: i32, seats: usize, teams: Option<&[u8]>) -> World {
    let races: Vec<&'static Faction> = (0..seats)
        .map(|s| if s % 2 == 0 { &HUMANS } else { &VAEL })
        .collect();
    let mut w = World::with_size(seed, 1, MapKind::Standard, MapSize::square(n), seed, &races);
    w.set_ai_seats(vec![true; seats]);
    if let Some(t) = teams {
        assert!(w.set_teams(t));
    }
    w
}

/// Count, for each pair of seats, the units of the first with something of the second as their target.
fn note_fights(w: &World, fights: &mut [[u32; MAX_SEATS]; MAX_SEATS]) {
    for u in &w.units {
        if let Task::Attack { target, .. } = u.task
            && let Some(t) = w.team_of(target)
            && t != u.team
        {
            fights[u.team as usize][t as usize] += 1;
        }
    }
}

#[test]
fn four_ais_fight_a_free_for_all_on_four_starts() {
    // M4: four AIs on 96x96, each its own team, for up to 25 minutes (the world's invariants after every tick):
    // each fields an army and fights, partners first (seats 0 and 1, 2 and 3: their waves meet on the way, see
    // `foe`), and the game moves on: a seat is knocked out, or seats across the map from each other (0 and 2, 1 and
    // 3: seats sit round the map in order) fight. (18 minutes until every start mined its field from the near side:
    // with that income the partners' fights last longer, and seed 11's first seat goes out between 18:00 and 21:00, the game over by
    // 24:00.)
    let seeds: &[u32] = if cfg!(debug_assertions) {
        &[13]
    } else {
        &[11, 12, 14] // (three seeds: this is the release suite's longest test)
    };
    for &seed in seeds {
        let mut w = ais(seed, 96, 4, None);
        let mut fights = [[0; MAX_SEATS]; MAX_SEATS];
        // (25 minutes until the conversion's PR 1: under the cap of 40 these games run longer; back to its old cap by
        // the release gate (PRD: the conversion, the timeouts row at 96 and 128); the invariants every tick for those
        // 25, then every tenth)
        for tick in 0..30 * 60 * 90 {
            w.step();
            if tick < 30 * 60 * 25 || tick % 10 == 0 {
                check_invariants(&w, &format!("seed {seed} tick {tick}"));
            }
            if tick % 15 == 0 {
                note_fights(&w, &mut fights);
            }
            // (moved on: over, or a seat out once the 25 minutes are up)
            if w.over || (tick >= 30 * 60 * 25 && w.out.iter().any(|&o| o)) {
                break;
            }
        }
        let armies: Vec<u32> = w
            .army_log
            .iter()
            .map(|l| l.iter().max().copied().unwrap_or(0))
            .collect();
        for s in 0..4 {
            assert!(
                armies[s] >= 600 || w.out[s],
                "seed {seed} seat {s}: an army (or knocked out first): {armies:?}"
            );
            assert!(
                fights[s].iter().sum::<u32>() > 0,
                "seed {seed} seat {s} fought nobody: {fights:?}"
            );
        }
        // (a big army under the cap of 40: about 1,400 gold of it at the cap)
        assert!(
            armies.iter().any(|&a| a >= 1000),
            "seed {seed}: a big army: {armies:?}"
        );
        assert!(
            fights[0][1] > 0 && fights[1][0] > 0 && fights[2][3] > 0 && fights[3][2] > 0,
            "seed {seed}: partners fight: {fights:?}"
        );
        let across = fights[0][2] + fights[2][0] + fights[1][3] + fights[3][1];
        assert!(
            across > 0 || w.out.iter().any(|&o| o),
            "seed {seed}: the seats across the map never met and nobody is out: {fights:?}"
        );
    }
}

#[test]
fn two_against_two_allies_never_fight_and_one_team_stands() {
    // M4: a 2v2 of AIs on 96x96, allies on starts side by side (seats 0 and 1, 2 and 3: seats sit round the map in
    // order). Allies never target each other; the game ends with one team's seats all out and the other's winning.
    // (Without debug assertions, three games to the end; with them, one, invariants every tenth tick: seed 14, at
    // 18:09 since the defenses' cut for length. Seeds 11 and 13 left the two Kingdoms to fight it out, 58 minutes and
    // more than 90 behind massed Cannons: long games, not stalls, both armies fighting at the end.)
    let full = !cfg!(debug_assertions);
    // (the debug run's seed 15 since Nov 27, at 21:41: seed 14's game went to 47:59)
    let seeds: &[u32] = if full { &[12, 14, 15] } else { &[15] };
    for &seed in seeds {
        let mut w = ais(seed, 96, 4, Some(&[0, 0, 1, 1]));
        let mut fights = [[0; MAX_SEATS]; MAX_SEATS];
        // (the full run's 40 minutes are 90, and the debug run's 20 were 30, since the conversion's PR 1: under the cap
        // of 40 these games run longer; back to their old caps by the release gate (PRD: the conversion, the timeouts
        // row at 96 and 128))
        // (the debug run's 40 since the one forward Uplink, Nov 13: seed 14's two Expeditions, one a team, trade
        // armies of 3,000 to 5,000 from 20:00 while the winning team's Kingdom rebuilds; it ends at 37:52, a grind)
        let cap = 30 * 60 * if full { 90 } else { 40 };
        for tick in 0..cap {
            w.step();
            if full || tick % 10 == 0 {
                check_invariants(&w, &format!("seed {seed} tick {tick}"));
            }
            if tick % 15 == 0 {
                note_fights(&w, &mut fights);
            }
            if w.over {
                break;
            }
        }
        assert_eq!(
            (fights[0][1], fights[1][0], fights[2][3], fights[3][2]),
            (0, 0, 0, 0),
            "seed {seed}: allies left each other alone"
        );
        assert!(w.over, "seed {seed}: over within the cap");
        // Every seat of the losing team is out; the winners have a seat still in (an ally may have fallen on the way).
        let won = w.winner as u8;
        for s in 0..4 {
            assert!(
                w.teams[s] == won || w.out[s],
                "seed {seed}: seat {s} of the losing team {} is out (team {won} won)",
                w.teams[s]
            );
        }
        assert!(
            (0..4).any(|s| w.teams[s] == won && !w.out[s]),
            "seed {seed}: a winner stands"
        );
        for s in 0..4 {
            assert!(
                w.stats[s].killed > 0 || w.out[s],
                "seed {seed} seat {s} did not fight"
            );
        }
    }
}

#[test]
fn six_and_eight_ais_play_on_eight_starts() {
    // M4: 128x128 with six and with eight AIs (each its own team) under the invariants: every seat builds up from its
    // own start in the first three minutes, and most are fighting by the end.
    // (Medium's first wave goes in its opening's window, its company's from 5:00 and its motor pool's from 5:30 (4:00
    // before Dec 1): a debug build plays to 7:30, a release build to 9:00)
    let mins = if cfg!(debug_assertions) { 7.5 } else { 9.0 };
    for (seed, seats) in [(21u32, 6usize), (22, 8)] {
        let mut w = ais(seed, 128, seats, None);
        openings(&mut w, "Vanguard", "Motor pool");
        let mut fights = [[0; MAX_SEATS]; MAX_SEATS];
        for tick in 0..(30.0 * 60.0 * mins) as i32 {
            w.step();
            check_invariants(&w, &format!("{seats} seats seed {seed} tick {tick}"));
            if tick % 15 == 0 {
                note_fights(&w, &mut fights);
            }
            if tick == 30 * 60 * 3 {
                for s in 0..seats as u8 {
                    let (bx, by) = w.map.bases[s as usize];
                    let near = w
                        .bldgs
                        .iter()
                        .filter(|b| b.team == s && (b.tx - bx).abs().max((b.ty - by).abs()) < 16)
                        .count();
                    let all: Vec<(&str, i32)> = w
                        .bldgs
                        .iter()
                        .filter(|b| b.team == s)
                        .map(|b| (b.kind.def().key, (b.tx - bx).abs().max((b.ty - by).abs())))
                        .collect();
                    // (four by 3:00: since the arc its build order holds a 300-gold Blacksmith back, five before;
                    // a headquarters of its own away from its start counts too: since Dec 9, #509, the PM's
                    // decision, Medium's Expedition takes its natural at saturation, at about 2:10, a Data center
                    // some 22 tiles out in place of a fourth building at home)
                    let hqs_out = w
                        .bldgs
                        .iter()
                        .filter(|b| {
                            b.team == s
                                && b.kind.def().hq
                                && (b.tx - bx).abs().max((b.ty - by).abs()) >= 16
                        })
                        .count();
                    assert!(
                        near + hqs_out >= 4,
                        "{seats} seats seed {seed}: seat {s} built up ({near} near, {hqs_out} out): {all:?}"
                    );
                }
            }
        }
        let fighting = (0..seats)
            .filter(|&s| fights[s].iter().sum::<u32>() > 0)
            .count();
        assert!(fighting * 2 >= seats, "{seats} seats: {fights:?}");
    }
}

#[test]
fn every_ai_thinks_every_half_second_on_a_tick_of_its_own() {
    // M4 step 2e: each AI brain takes its turn every 16 ticks, the k-th of m (in seat order) k * 16 / m ticks after the
    // first, so no two think on the same tick (eight thinking together were a 128x128 game's worst tick); a lone AI
    // (single player's duel) first thinks on tick 16, as it always did. A person's seat never thinks.
    for (n, seats, all_ai) in [
        (96, 2, false),
        (96, 2, true),
        (96, 3, true),
        (96, 4, false),
        (128, 5, true),
        (128, 6, false),
        (128, 7, true),
        (128, 8, true),
        (128, 8, false),
    ] {
        let races: Vec<&'static Faction> = (0..seats)
            .map(|s| if s % 2 == 0 { &HUMANS } else { &VAEL })
            .collect();
        let mut w = World::with_size(7, 1, MapKind::Standard, MapSize::square(n), 0, &races);
        if all_ai {
            w.set_ai_seats(vec![true; seats]);
        }
        let ctx = format!("{seats} seats on {n}x{n}, all AI {all_ai}");
        let m = (0..seats).filter(|&s| w.ai_seats[s]).count() as u32;
        let mut first: Vec<Option<u32>> = vec![None; seats];
        let mut last: Vec<Option<u32>> = vec![None; seats];
        let mut before = w.ai_turns();
        for _ in 0..16 * 12 {
            w.step();
            let now = w.ai_turns();
            let thinking: Vec<usize> = (0..seats).filter(|&s| now[s] > before[s]).collect();
            assert!(
                thinking.len() <= 1,
                "{ctx}: at tick {} {thinking:?} thought together",
                w.tick
            );
            for s in thinking {
                assert_eq!(now[s], before[s] + 1, "{ctx}");
                if let Some(l) = last[s] {
                    assert_eq!(w.tick - l, 16, "{ctx}: seat {s} thinks every 16 ticks");
                }
                first[s] = first[s].or(Some(w.tick));
                last[s] = Some(w.tick);
            }
            before = now;
        }
        let ai: Vec<usize> = (0..seats).filter(|&s| w.ai_seats[s]).collect();
        assert_eq!(
            first[ai[0]],
            Some(16),
            "{ctx}: the first AI first thinks on tick 16"
        );
        for (k, &s) in ai.iter().enumerate() {
            assert_eq!(
                first[s],
                Some(16 + k as u32 * 16 / m),
                "{ctx}: the AI of seat {s} on its own tick"
            );
            assert!(w.ai_turns()[s] >= 11, "{ctx}: seat {s} thought all along");
        }
        for s in (0..seats).filter(|&s| !w.ai_seats[s]) {
            assert_eq!(w.ai_turns()[s], 0, "{ctx}: a person's seat");
        }
    }
}

#[test]
fn a_seat_that_is_out_gives_no_orders_and_what_it_leaves_is_inert() {
    // Seats 0 and 2 against seat 1. Seat 0 concedes while its ally plays on: its orders are refused (it cannot fight
    // on for its ally), its units stop where they are (a miner lets go of its crystal) and do nothing more, its
    // buildings train nothing; an enemy can still destroy them. The same game twice is the same game.
    let play = || {
        let mut w = three(31, [0, 1, 0]);
        w.res[0] = [1000, 0];
        let core0 = w
            .bldgs
            .iter()
            .find(|b| b.team == 0 && b.kind.def().hq)
            .unwrap()
            .id;
        w.queue_unit(core0, UnitKind::Harvester).unwrap();
        run(&mut w, 2);
        let (bx, by) = w.map.bases[0];
        let (x, y) = ((bx as f64 + 2.0) * TILE, (by as f64 + 8.5) * TILE);
        let guard = w.make_unit(UnitKind::Trooper, 0, x, y);
        let raider = w.make_unit(UnitKind::Trooper, 1, x + 200.0, y);
        let miner = harvesters(&w, 0)[0];
        assert!(matches!(w.unit(miner).unwrap().task, Task::Gather { .. }));
        let mined: i32 = w.map.nodes.iter().map(|n| n.miners).sum();
        w.concede(0);
        assert!(w.out[0] && !w.over, "its ally plays on");
        assert!(w.inert(0) && !w.inert(2));
        // Its orders are refused, whatever they are.
        let before = (w.unit(guard).unwrap().x, w.unit(guard).unwrap().y);
        assert!(
            w.apply(
                0,
                &Command::Move {
                    unit: guard,
                    x: 100.0,
                    y: 100.0
                }
            )
            .is_err()
        );
        assert!(
            w.apply(
                0,
                &Command::Queue {
                    bldg: core0,
                    kind: UnitKind::Harvester
                }
            )
            .is_err()
        );
        // Its units stopped; its miner let go of its crystal.
        assert!(
            w.units
                .iter()
                .filter(|u| u.team == 0)
                .all(|u| u.task == Task::Idle),
            "every unit of the seat out stopped"
        );
        assert!(
            w.map.nodes.iter().map(|n| n.miners).sum::<i32>() < mined,
            "the miner let go"
        );
        let (shards, queue, prog) = {
            let c = w.bldg(core0).unwrap();
            (w.res[0][0], c.queue.len(), c.prog)
        };
        // An enemy trooper walks up to its trooper: it does not fire back (nor move), and falls.
        w.attack_ent(raider, guard);
        run(&mut w, 20);
        assert!(w.unit(guard).is_none(), "an inert unit can be destroyed");
        assert_eq!(
            w.unit(raider).unwrap().hp,
            w.unit(raider).unwrap().maxhp,
            "it never fired back"
        );
        let u = w.unit(miner).unwrap();
        assert_eq!(u.task, Task::Idle, "the miner stays idle");
        let c = w.bldg(core0).unwrap();
        assert_eq!(
            (w.res[0][0], c.queue.len(), c.prog),
            (shards, queue, prog),
            "nothing mined, nothing trained"
        );
        assert_ne!(before, (100.0, 100.0));
        w.state_hash()
    };
    assert_eq!(play(), play(), "deterministic");
}

#[test]
fn teams_are_in_the_state_hash_only_when_not_each_its_own() {
    // The goldens (each seat its own team) hash as before; alliances are part of the world every client must agree on.
    let a = World::new(41, 1);
    let mut b = World::new(41, 1);
    assert!(b.set_teams(&[0, 1]));
    assert_eq!(a.state_hash(), b.state_hash(), "the default: not hashed");
    assert!(b.set_teams(&[1, 0]));
    assert_ne!(a.state_hash(), b.state_hash(), "other teams: hashed");
    let four = |teams: Option<&[u8]>| {
        let mut w = ais(42, 96, 4, teams);
        w.step();
        w.state_hash()
    };
    assert_eq!(four(None), four(Some(&[0, 1, 2, 3])));
    assert_ne!(four(None), four(Some(&[0, 0, 1, 1])));
    assert_ne!(four(Some(&[0, 0, 1, 1])), four(Some(&[0, 1, 1, 0])));
}

/// A game through the WASM surface's constructor (as the menus start one), run to its end (or `mins` minutes): the
/// seats out, and the winner.
fn to_the_end(seed: u32, factions: &[u32], teams: &[u8], ai: &[u8], mins: u32) -> Game {
    on_map(seed, 0, 96, seed, factions, teams, ai, mins)
}

/// The same on map `seed` of character `kind` at `size` tiles across, the seats turned by `side` (a menu's fixed map).
#[allow(clippy::too_many_arguments)]
fn on_map(
    seed: u32,
    kind: u32,
    size: u32,
    side: u32,
    factions: &[u32],
    teams: &[u8],
    ai: &[u8],
    mins: u32,
) -> Game {
    let mut g = Game::with_seats(seed, 1, kind, side, factions, teams, ai, 0, Some(size)).unwrap();
    for tick in 0..30 * 60 * mins {
        g.step();
        if tick % 30 == 0 {
            check_invariants(g.world(), &format!("seed {seed} tick {tick}"));
        }
        if g.world().over {
            break;
        }
    }
    g
}

/// The game is over, every seat not on the winning team is out, and a seat of the winning team stands.
fn ended_well(g: &Game, what: &str) {
    let w = g.world();
    assert!(w.over, "{what}: over");
    let won = w.winner;
    assert!(won >= 0, "{what}: a winner");
    for s in 0..w.seats() {
        assert!(
            w.teams[s] as i32 == won || w.out[s],
            "{what}: seat {s} lost and is out"
        );
    }
    assert!(
        (0..w.seats()).any(|s| w.teams[s] as i32 == won && !w.out[s]),
        "{what}: a winner stands"
    );
}

#[test]
fn three_and_four_seat_games_and_two_against_two_end_through_the_menus_constructor() {
    // M4 step 2c: what the menus start, through `Game.withSeats` on 96x96. Three seats (a person who gives no order,
    // and two AIs: the person is out first, and inert, and the AIs fight on to one standing); four AIs free for all;
    // and a person with an AI ally against two AIs. Each ends with one team standing.
    // (the free for all of seed 52 lasts 53 minutes since Nov 13: its two Kingdoms, left after 20, fight it out)
    let mins = 60;
    let g = to_the_end(51, &[0, 1, 0], &[], &[0, 1, 1], mins);
    ended_well(&g, "three seats");
    assert!(g.world().out[0], "the idle person is out");
    let g = to_the_end(52, &[0, 1, 0, 1], &[], &[1, 1, 1, 1], mins);
    ended_well(&g, "four free for all");
    assert_eq!(
        g.world().out.iter().filter(|&&o| o).count(),
        3,
        "three out, one standing"
    );
    let g = to_the_end(53, &[0, 1, 0, 1], &[0, 0, 1, 1], &[0, 1, 1, 1], mins);
    ended_well(&g, "two against two");
}

#[test]
fn six_and_eight_seat_games_end_on_fixed_128x128_maps() {
    // M4 step 2e: what the menus start for five to eight, on their 128x128 maps (src/client/maps.js) at Medium: a person
    // who gives no order with two AI allies against three AIs (the person is out early, inert, and the allies fight
    // on); eight AIs free for all; eight AIs in four pairs. Each ends with one team standing. (Release builds only:
    // eight AIs to the end are some 40,000 ticks.)
    if cfg!(debug_assertions) {
        return;
    }
    // (45 minutes until the conversion's PR 1: under the cap of 40 these games run longer; back to its old cap by the
    // release gate (PRD: the conversion, the timeouts row at 96 and 128))
    let mins = 90;
    let g = on_map(
        IRON_COMPASS.0,
        IRON_COMPASS.1,
        128,
        5,
        &[0, 1, 0, 1, 0, 1],
        &[0, 0, 0, 1, 1, 1],
        &[0, 1, 1, 1, 1, 1],
        mins,
    );
    ended_well(&g, "three against three");
    // (out, or its allies won before the foes came for it)
    let w = g.world();
    assert!(
        w.out[0] || w.teams[0] as i32 == w.winner,
        "the idle person is out, or its team won"
    );
    let g = on_map(
        GRAY_WARRENS.0,
        GRAY_WARRENS.1,
        128,
        2,
        &[0, 1, 0, 1, 0, 1, 0, 1],
        &[],
        &[1; 8],
        mins,
    );
    ended_well(&g, "eight free for all");
    assert_eq!(
        g.world().out.iter().filter(|&&o| o).count(),
        7,
        "seven out, one standing"
    );
    let g = on_map(
        SUNKEN_COURT.0,
        SUNKEN_COURT.1,
        128,
        7,
        &[0, 1, 0, 1, 0, 1, 0, 1],
        &[0, 0, 1, 1, 2, 2, 3, 3],
        &[1; 8],
        mins,
    );
    ended_well(&g, "four pairs");
}

/// Fixed scenarios use permanent layouts, including Gray Warrens (ID 10, Labyrinth seed 2).
const IRON_COMPASS: (u32, u32) = (5, 0);
const SUNKEN_COURT: (u32, u32) = (9, 3);
const GRAY_WARRENS: (u32, u32) = (2, 4);

#[test]
fn allies_in_consecutive_seats_start_side_by_side_whatever_the_draw() {
    // M4 step 2e: the menus' teams are consecutive seats (2v2, 3v3, 4v4, 2v2v2v2), which must start as neighbors
    // round the ring of starts for every `side` the menus and the relay draw: each ally's start is about as near the next
    // ally's as the nearest two starts on the map (the eight starts are 44 tiles from the next on their side and about
    // as far round the corner); six seats on eight starts used to split a team round a free start when the draw turned
    // the pattern among the seats.
    // Five and six seats on eight starts used to split 2v2v2, 4v2, 3v2 and 1v4 round a free start whatever the draw:
    // the free starts now go between teams (`map::team_starts`).
    for (size, teams) in [
        (96u32, vec![0u8, 0, 1, 1]),
        (96, vec![0, 0, 1]),
        (96, vec![0, 1, 1]),
        (128, vec![0, 0, 0, 1, 1, 1]),
        (128, vec![0, 0, 1, 1, 2, 2]),
        (128, vec![0, 0, 0, 0, 1, 1]),
        (128, vec![0, 1, 1, 1, 1, 1]),
        (128, vec![0, 0, 0, 1, 1]),
        (128, vec![0, 0, 1, 1, 2]),
        (128, vec![0, 1, 1, 1, 1]),
        (128, vec![0, 0, 1, 1, 2, 2, 3]),
        (128, vec![0, 1, 1, 1, 1, 1, 1]),
        (128, vec![0, 0, 0, 0, 1, 1, 1, 1]),
        (128, vec![0, 0, 1, 1, 2, 2, 3, 3]),
    ] {
        let n = teams.len();
        let draws = if cfg!(debug_assertions) { 16 } else { 64 };
        for side in 0..draws {
            let g = Game::with_seats(
                9,
                1,
                0,
                side * 7 + 1,
                &vec![0; n],
                &teams,
                &[],
                0,
                Some(size),
            )
            .unwrap();
            let w = g.world();
            let d = |a: (i32, i32), b: (i32, i32)| {
                (((a.0 - b.0).pow(2) + (a.1 - b.1).pow(2)) as f64).sqrt()
            };
            let near = (0..n)
                .flat_map(|a| (0..n).filter(move |&b| b != a).map(move |b| (a, b)))
                .map(|(a, b)| d(w.map.bases[a], w.map.bases[b]))
                .fold(f64::MAX, f64::min);
            for s in 1..n {
                if teams[s] == teams[s - 1] {
                    let apart = d(w.map.bases[s - 1], w.map.bases[s]);
                    assert!(
                        apart <= near * 1.05,
                        "{n} seats {teams:?} side {}: seats {} and {s} are neighbors ({apart:.0} tiles apart)",
                        side * 7 + 1,
                        s - 1
                    );
                }
            }
        }
    }
}

#[test]
fn every_team_split_of_three_to_eight_seats_takes_one_arc_of_the_ring() {
    // Every way to cut three to eight seats into teams of consecutive seats (each its own too), on the starts its map
    // has, for every turn of the ring: each team's starts are one unbroken arc (no other team's start, no free start
    // inside it), every start is taken once, and free for all keeps the layout it always had.
    use endfall_sim::map::{max_starts, seat_starts, team_starts};
    for n in 3..=8usize {
        let k = max_starts(MapSize::square(if n <= 4 { 96 } else { 128 }));
        for cuts in 0..1u32 << (n - 1) {
            let mut teams = vec![0u8; n];
            for s in 1..n {
                teams[s] = teams[s - 1] + (cuts >> (s - 1) & 1) as u8;
            }
            for side in 0..(k * n) as u32 {
                let at = team_starts(k, &teams, side);
                let mut all = at.clone();
                all.sort();
                assert_eq!(
                    all,
                    (0..k).collect::<Vec<_>>(),
                    "{teams:?} side {side}: every start once"
                );
                if teams[n - 1] as usize == n - 1 {
                    assert_eq!(at, seat_starts(k, n, side), "free for all as before");
                }
                // A start for every seat, and three against three: as before for the side the menus' constructor
                // passes a teamed game (`side % k`), so those games are dealt as they always were.
                if n == k || teams == [0, 0, 0, 1, 1, 1] {
                    let turned = side % k as u32;
                    assert_eq!(
                        team_starts(k, &teams, turned),
                        seat_starts(k, n, turned),
                        "{teams:?} side {side}: as before"
                    );
                }
                for t in 0..=teams[n - 1] {
                    let mine: Vec<usize> =
                        (0..n).filter(|&s| teams[s] == t).map(|s| at[s]).collect();
                    let arc = mine
                        .iter()
                        .any(|&p| (0..mine.len()).all(|i| mine.contains(&((p + i) % k))));
                    assert!(
                        arc,
                        "{n} seats on {k} starts, teams {teams:?}, side {side}: team {t} on {mine:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn each_ai_seat_plays_at_its_own_difficulty() {
    // Single player's seat list: an AI's difficulty per seat (`withSeats`' `diffs`; empty: every AI at the game's).
    let setup = |diffs: Option<Vec<u8>>| {
        Game::with_seat_diffs(
            43,
            1,
            0,
            0,
            &[0, 0, 1, 0],
            &[0, 1, 1, 1],
            &[0, 1, 1, 1],
            0,
            Some(96),
            diffs,
        )
    };
    assert!(
        setup(Some(vec![0, 0, 3])).is_err(),
        "a difficulty per seat, or none"
    );
    let mut g = setup(Some(vec![2, 0, 3, 9])).unwrap();
    let w = g.world();
    assert_eq!(
        (0..4).map(|s| w.diff_of(s)).collect::<Vec<_>>(),
        [2, 0, 3, 3],
        "each its own (9: the hardest there is)"
    );
    // Left out: every AI at the game's difficulty (the goldens' games), the same game as each given that one; one AI at
    // another difficulty plays another game.
    let mut games = [None, Some(vec![1; 4]), Some(vec![1, 1, 3, 1])].map(|d| setup(d).unwrap());
    for _ in 0..30 * 60 {
        games.iter_mut().for_each(|g| g.step());
    }
    assert_eq!(games[0].world().diff_of(2), 1);
    assert_eq!(
        games[0].state_hash(),
        games[1].state_hash(),
        "the same game"
    );
    assert_ne!(
        games[0].state_hash(),
        games[2].state_hash(),
        "Brutal on seat 2: another game"
    );
    // Each plays its own: Easy keeps fewer workers than Brutal (Easy's 7 a crew, Brutal's 12, in each people's workers:
    // eight Villagers and nine Bots), and Brutal gathers 30% more on the same fields.
    let mut hashes = Vec::new();
    for _ in 0..30 * 240 {
        g.step();
        hashes.push(g.state_hash());
    }
    let w = g.world();
    let (easy, brutal) = (harvesters(w, 1).len(), harvesters(w, 2).len());
    let (te, tb) = (w.harv_target_of(1, 1), w.harv_target_of(2, 1));
    assert!(
        te < tb && easy <= te + 1 && brutal + 1 >= tb,
        "Easy {easy} harvesters, Brutal {brutal}"
    );
    assert!(
        w.stats[2].built > w.stats[1].built,
        "Brutal trains more than Easy"
    );
    // Watching it again: the same game, each AI at its own difficulty.
    assert!(g.start_replay());
    assert_eq!(g.world().diff_of(1), 0);
    for (i, want) in hashes.iter().enumerate() {
        g.step();
        assert_eq!(g.state_hash(), *want, "replay tick {i}");
    }
}

#[test]
fn a_game_dealt_again_for_its_teams_replays_exactly() {
    // 2v2v2 on eight starts: `set_teams` deals the world again (the free starts between teams); watching it again
    // builds the same world the same way, tick for tick.
    let mut g = Game::with_seats(
        11,
        1,
        0,
        3,
        &[0, 1, 0, 1, 0, 1],
        &[0, 0, 1, 1, 2, 2],
        &[0, 1, 1, 1, 1, 1],
        0,
        Some(128),
    )
    .unwrap();
    let mut hashes = Vec::new();
    for _ in 0..30 * 60 {
        g.step();
        hashes.push(g.state_hash());
    }
    assert!(g.start_replay());
    for (i, want) in hashes.iter().enumerate() {
        g.step();
        assert_eq!(g.state_hash(), *want, "replay tick {i}");
    }
}

#[test]
fn teams_deal_the_seats_again_only_before_the_first_tick_and_keep_the_ai_seats_and_their_levels() {
    let races: Vec<&'static Faction> = (0..6)
        .map(|s| if s % 2 == 0 { &HUMANS } else { &VAEL })
        .collect();
    let world = || World::with_size(12, 1, MapKind::Standard, MapSize::square(128), 2, &races);
    // Before the first tick: dealt again (2v2v2 does not sit as six alone do), the AI seats and their levels kept.
    let mut w = world();
    let before = w.map.bases.clone();
    assert!(w.set_ai_seats([false, true, true, false, true, true]));
    assert!(w.set_diffs(&[0, 3, 0, 0, 2, 1]));
    assert!(w.set_teams(&[0, 0, 1, 1, 2, 2]));
    assert_ne!(
        w.map.bases, before,
        "dealt again: the free starts between teams"
    );
    assert_eq!(w.ai_seats, [false, true, true, false, true, true]);
    assert_eq!(
        (0..6).map(|s| w.diff_of(s)).collect::<Vec<_>>(),
        [0, 3, 0, 0, 2, 1]
    );
    for _ in 0..40 {
        w.step();
    }
    assert_eq!(
        w.ai_turns().iter().map(|&t| t > 0).collect::<Vec<_>>(),
        [false, true, true, false, true, true],
        "the AI seats think, the people's do not"
    );
    // After it: the world stays as it is (only the alliances change).
    let mut w = world();
    w.step();
    let (bases, units, tick) = (w.map.bases.clone(), w.units.len(), w.tick);
    assert!(w.set_teams(&[0, 0, 1, 1, 2, 2]));
    assert_eq!(
        (w.map.bases.clone(), w.units.len(), w.tick),
        (bases, units, tick),
        "not dealt again"
    );
}
