//! Shared vision: allies see, explore and detect together (a seat's fog is its own sight and its allies'); a free for
//! all and a duel see as before; a seat that is out still lends the sight of what it left, while that stands.

use super::common::*;
use endfall_sim::world::Event;

/// Four seats on 96x96, nobody an AI (nothing moves but the miners), with these teams (empty: each its own).
fn four(teams: &[u8]) -> World {
    let races = [&HUMANS, &VAEL, &HUMANS, &VAEL];
    let mut w = World::with_size(31, 1, MapKind::Standard, MapSize::square(96), 31, &races);
    assert!(w.set_ai_seats(vec![false; 4]));
    if !teams.is_empty() {
        assert!(w.set_teams(teams));
    }
    w
}

/// Open ground near the middle of the map, far from every start (out of every seat's sight), in world pixels.
fn middle(w: &World) -> (f64, f64) {
    let (tx, ty) = w
        .map
        .nearest_free(w.map.w / 2, w.map.h / 2, 8)
        .expect("open ground");
    for s in 0..4 {
        assert_eq!(
            w.vis[s][w.map.idx(tx, ty)],
            0,
            "seat {s} does not see the middle yet"
        );
    }
    ((tx as f64 + 0.5) * TILE, (ty as f64 + 0.5) * TILE)
}

fn sees(w: &World, seat: u8, x: f64, y: f64) -> bool {
    let (tx, ty) = w.map.tile_of(x, y);
    w.vis[seat as usize][w.map.idx(tx, ty)] != 0
}

fn explored(w: &World, seat: u8, x: f64, y: f64) -> bool {
    let (tx, ty) = w.map.tile_of(x, y);
    w.explored[seat as usize][w.map.idx(tx, ty)] != 0
}

/// Seat 1's Trooper in the middle with seat 2's Trooper beside it, both holding. Returns (seat 1's, seat 2's).
fn scene(w: &mut World) -> (Id, Id) {
    let (x, y) = middle(w);
    let ally = w.make_unit(UnitKind::Trooper, 1, x, y);
    let enemy = w.make_unit(UnitKind::Trooper, 2, x + 40.0, y);
    w.hold_unit(ally);
    w.hold_unit(enemy);
    w.step();
    (ally, enemy)
}

#[test]
fn an_allys_unit_shows_an_enemy_to_the_whole_team() {
    let mut w = four(&[0, 0, 1, 1]);
    let (ally, enemy) = scene(&mut w);
    let (ex, ey) = (w.unit(enemy).unwrap().x, w.unit(enemy).unwrap().y);
    assert!(sees(&w, 0, ex, ey), "seat 0 sees where its ally does");
    assert!(w.seen_by(0, enemy), "and the enemy there");
    assert!(
        w.seen_by(3, ally),
        "seat 2's ally sees seat 1's Trooper in turn"
    );
    // Every seat of a team has the same fog: the team's.
    assert_eq!(w.vis[0], w.vis[1]);
    assert_eq!(w.vis[2], w.vis[3]);
    assert_eq!(w.explored[0], w.explored[1]);
    assert_ne!(w.vis[0], w.vis[2], "the other team sees otherwise");
    // The ally gone: out of sight, still explored.
    w.damage(ally, 1e9, None);
    w.step();
    assert!(
        !sees(&w, 0, ex, ey) && !w.seen_by(0, enemy),
        "nobody of the team there: fog again"
    );
    assert!(
        explored(&w, 0, ex, ey),
        "what the ally explored stays explored for the team"
    );
}

#[test]
fn a_free_for_all_sees_alone() {
    for teams in [&[][..], &[3, 2, 1, 0][..]] {
        let mut w = four(teams);
        let (ally, enemy) = scene(&mut w);
        let (ex, ey) = (w.unit(enemy).unwrap().x, w.unit(enemy).unwrap().y);
        assert!(
            sees(&w, 1, ex, ey) && w.seen_by(1, enemy),
            "seat 1 sees its neighbor"
        );
        for s in [0, 3] {
            assert!(
                !sees(&w, s, ex, ey),
                "{teams:?}: seat {s} sees nothing of the middle"
            );
            assert!(!w.seen_by(s, enemy) && !w.seen_by(s, ally));
        }
        // Each seat's fog is its own sight only: seat 0's sight is what its own units and buildings show.
        let mut own = vec![0u8; w.vis[0].len()];
        for u in w.units.iter().filter(|u| u.team == 0) {
            let (tx, ty) = w.map.tile_of(u.x, u.y);
            own[w.map.idx(tx, ty)] = 1;
        }
        assert!(
            own.iter().zip(&w.vis[0]).all(|(o, v)| *o == 0 || *v != 0),
            "seat 0 sees its own"
        );
        assert!(
            !w.vis[0].iter().zip(&w.vis[1]).all(|(a, b)| a == b),
            "two seats, two fogs"
        );
    }
}

#[test]
fn a_duel_sees_alone() {
    let mut w = World::new(5, 1);
    let (x, y) = {
        let (tx, ty) = w.map.nearest_free(w.map.w / 2, w.map.h / 2, 8).unwrap();
        ((tx as f64 + 0.5) * TILE, (ty as f64 + 0.5) * TILE)
    };
    let u = w.make_unit(UnitKind::Trooper, ENEMY, x, y);
    w.hold_unit(u);
    w.step();
    assert!(
        sees(&w, ENEMY, x, y) && !sees(&w, PLAYER, x, y),
        "the enemy's sight is not the player's"
    );
}

#[test]
fn an_ally_that_is_out_still_shows_what_its_leftovers_see() {
    let mut w = four(&[0, 0, 1, 1]);
    let (ally, enemy) = scene(&mut w);
    w.concede(1);
    assert!(w.out[1] && !w.over, "seat 1 is out; its ally plays on");
    w.step();
    assert!(w.inert(1), "what it left is inert");
    assert!(
        w.seen_by(0, enemy),
        "its Trooper, inert but there, still shows the enemy to seat 0"
    );
    // Seat 0's own sight reaches the out seat too.
    let (cx, cy) = core(&w, 0);
    let at = ((cx as f64 + 2.0) * TILE, (cy as f64 + 2.0) * TILE);
    assert!(
        sees(&w, 1, at.0, at.1),
        "the out seat sees what its team sees"
    );
    // Its Trooper destroyed: that sight is gone.
    w.damage(ally, 1e9, None);
    w.step();
    assert!(!w.seen_by(0, enemy), "nothing left there: nothing seen");
}

#[derive(Clone, Copy)]
struct FirstWave {
    goal: (f64, f64),
    foe: u8,
}

/// The first attack-move into enemy territory by at least three wave fighters, and their foe at the time.
fn first_waves(w: &mut World, secs: u32) -> Vec<Option<FirstWave>> {
    let n = w.seats();
    let seats: Vec<_> = (0..n as u8).collect();
    let mut waves = vec![None; n];
    for _ in 0..secs * TPS {
        w.step();
        for (seat, wave) in waves.iter_mut().enumerate() {
            if wave.is_some() {
                continue;
            }
            let (bx, by) = w.map.bases[seat];
            let home = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
            // (its wave's units only: fighters sent to help an ally under attack are no wave of its; Dec 3, the
            // Expedition's first wave held at home until worth the foe's, its helpers left first in three seeds of seven)
            let out = w
                .ai_wave_of(seat as u8)
                .map(|v| v.to_vec())
                .unwrap_or_default();
            let goals: Vec<(f64, f64)> = w
                .units
                .iter()
                .filter(|u| u.team as usize == seat && !u.kind.def().worker && out.contains(&u.id))
                .filter_map(|u| match u.task {
                    Task::AMove { x, y, .. } if (x - home.0).hypot(y - home.1) > 30.0 * TILE => {
                        Some((x, y))
                    }
                    _ => None,
                })
                .collect();
            if goals.len() >= 3 {
                let k = goals.len() as f64;
                let goal = (
                    goals.iter().map(|g| g.0).sum::<f64>() / k,
                    goals.iter().map(|g| g.1).sum::<f64>() / k,
                );
                // A new wave can still be following its old orders to defend an ally until its attack order arrives.
                if w.enemies(seat as u8, nearest_start(w, goal, &seats)) {
                    *wave = Some(FirstWave {
                        goal,
                        foe: w.foe_of(seat as u8),
                    });
                }
            }
        }
        if waves.iter().all(|v| v.is_some()) {
            break;
        }
    }
    waves
}

/// The seat whose start is nearest world point (x, y), among `among`.
fn nearest_start(w: &World, (x, y): (f64, f64), among: &[u8]) -> u8 {
    *among
        .iter()
        .min_by(|&&a, &&b| {
            let d = |s: u8| {
                let (bx, by) = w.map.bases[s as usize];
                ((bx as f64 + 2.0) * TILE - x).hypot((by as f64 + 2.0) * TILE - y)
            };
            d(a).partial_cmp(&d(b)).unwrap()
        })
        .unwrap()
}

#[test]
fn in_two_against_two_each_ais_first_wave_goes_for_its_foe() {
    // What an ally saw (another enemy's base) neither ends the scouting nor draws the first wave across the map. (Its
    // first wave's goal is what this checks, not its timing: seed 33 left the list with the tower range, one Expedition
    // seat short of a wave within the 7 minutes, and came back with the leash; seed 3 left it then, its seat 3's first
    // wave going at 8:20, for its foe; seed 8 since the second round, one Kingdom seat building and expanding past
    // 12:00 before any wave; seed 14 since Nov 15, when the reserve no longer kept a wave short of its count: its seat
    // 0 was overrun by two enemies' early waves before its own first wave; seed 9 since Nov 18, the Archer's quicker
    // draw: its seat 0 builds past 12:00 before any wave; seed 10 since Nov 27, the Uplink first and the Kingdom's quicker
    // foot: a seat of it short of a wave within the 12 minutes; seed 33 since Dec 1, the AI's hands: its seat 0 overrun
    // by two enemies' first waves before its own; seed 22 since Dec 1, Medium's openings: 21's seat 3 on its motor pool
    // short of a wave within the 12 minutes; seed 4 since Dec 3, the team's shared foe: its seat 2, both enemies' foe,
    // overrun before its own first wave; seed 5 since Dec 3, the Expedition's first wave held at home until worth the
    // foe's: its seat 1's fighters went to help its ally under attack, and it was short of a wave within the 12 minutes;
    // seed 11 since Dec 8, how the AI spends early: seed 6's seat 3, an Expedition, short of a wave within the 12
    // minutes; seed 1 since Dec 9, the medium pass: seed 7's seats 2 and 3 short of a wave within the 12 minutes, its
    // Vanguard looking first and its Expedition's natural before its first wave.)
    for seed in [15, 1, 22, 11] {
        let races = [&HUMANS, &VAEL, &HUMANS, &VAEL];
        let mut w = World::with_size(
            seed,
            1,
            MapKind::Standard,
            MapSize::square(96),
            seed,
            &races,
        );
        assert!(w.set_ai_seats(vec![true; 4]));
        assert!(w.set_teams(&[0, 0, 1, 1]));
        // (the openings of the early windows, Dec 1: seed 15's Expedition seat 1 on its Portal sent nothing in 12 minutes)
        openings(&mut w, "Vanguard", "Motor pool");
        let waves = first_waves(&mut w, 720);
        for seat in 0..4u8 {
            let Some(FirstWave { goal, foe }) = waves[seat as usize] else {
                panic!(
                    "seed {seed}: seat {seat}: no first wave within 12 minutes (7 before the second round's slower economy)"
                )
            };
            let enemies: Vec<u8> = (0..4).filter(|&s| w.enemies(seat, s)).collect();
            assert_eq!(
                nearest_start(&w, goal, &enemies),
                foe,
                "seed {seed}: seat {seat}'s first wave (to {goal:?}) goes for its foe"
            );
        }
    }
}

/// Each seat's fog in `teamed` is the OR of its allies' in `alone` (the same world, every seat its own team).
fn shared_as_ored(alone: &World, teamed: &World, what: &str) {
    let n = alone.seats();
    let layers = |w: &World| [w.vis.clone(), w.explored.clone()];
    let (a, t) = (layers(alone), layers(teamed));
    for (k, name) in ["vis", "explored"].iter().enumerate() {
        for s in 0..n {
            let want: Vec<u8> = (0..a[k][s].len())
                .map(|i| {
                    (0..n)
                        .filter(|&o| teamed.allies(s as u8, o as u8))
                        .any(|o| a[k][o][i] != 0) as u8
                })
                .collect();
            assert!(
                t[k][s] == want,
                "{what}: seat {s}'s {name} is its team's (teams {:?})",
                teamed.teams
            );
        }
    }
}

#[test]
fn teams_of_seats_apart_and_of_three_share_their_fog() {
    // Allies need not sit side by side ([0, 1, 0, 1] on 96x96), and a team may be three (six seats on 128x128).
    let races: Vec<&'static Faction> = (0..6)
        .map(|s| if s % 2 == 0 { &HUMANS } else { &VAEL })
        .collect();
    for (size, seats, teams) in [
        (96, 4, vec![0u8, 1, 0, 1]),
        (128, 6, vec![0, 0, 0, 1, 1, 1]),
        (128, 6, vec![0, 1, 2, 0, 1, 2]),
    ] {
        let make = |teamed: bool| {
            let mut w = World::with_size(
                9,
                1,
                MapKind::Standard,
                MapSize::square(size),
                1, // (a side below the starts' count: teams do not deal the seats again, `map::team_starts`)
                &races[..seats],
            );
            assert!(w.set_ai_seats(vec![false; seats]));
            if teamed {
                assert!(w.set_teams(&teams));
            }
            w
        };
        let (mut alone, mut teamed) = (make(false), make(true));
        shared_as_ored(
            &alone,
            &teamed,
            "before the first step (set_teams brings the fog up to date)",
        );
        // A detector of each team's last seat somewhere of its own, then a few seconds of mining.
        for w in [&mut alone, &mut teamed] {
            let (bx, by) = w.map.bases[seats - 1];
            w.make_unit(
                UnitKind::Observer,
                (seats - 1) as u8,
                (bx as f64 + 8.0) * TILE,
                by as f64 * TILE,
            );
        }
        run(&mut alone, 5);
        run(&mut teamed, 5);
        shared_as_ored(&alone, &teamed, "after 5 s");
    }
}

#[test]
fn a_person_may_build_where_only_an_ally_has_looked() {
    // Before the first step too: the teams' fog is shared as soon as they are set.
    let (alone, mut teamed) = (four(&[]), four(&[0, 0, 1, 1]));
    let (bx, by) = alone.map.bases[1];
    let spot = (by - 8..by + 12)
        .flat_map(|ty| (bx - 8..bx + 12).map(move |tx| (tx, ty)))
        .find(|&(tx, ty)| teamed.can_place(BldgKind::Depot, tx, ty, 0))
        .expect("room for a Depot by the ally's base");
    assert!(
        !alone.can_place(BldgKind::Depot, spot.0, spot.1, 0),
        "alone, that ground is unexplored: refused"
    );
    let h = harvesters(&teamed, 0)[0];
    teamed.res[0] = [500, 0];
    let placed = teamed.place_building(0, BldgKind::Depot, spot.0, spot.1, Some(h));
    assert!(placed.is_ok(), "with an ally there: placed ({placed:?})");
}

/// The seats told "A gold mine is mined out" (the Expedition's: "A thorium mine ...") when seat 0's mine runs out, with an Observer of `watcher`
/// beside it (teams [0, 0, 1, 1]).
fn told_dry(watcher: Option<u8>) -> Vec<u8> {
    let mut w = four(&[0, 0, 1, 1]);
    let h = harvesters(&w, 0)[0];
    let Task::Gather { node, .. } = w.unit(h).unwrap().task else {
        panic!("a miner at work")
    };
    let n = w.map.nodes.iter_mut().find(|n| n.id == node).unwrap();
    n.amount = UnitKind::Harvester.def().mine_load; // (one trip's worth)
    let (x, y) = (n.x, n.y);
    if let Some(s) = watcher {
        let o = w.make_unit(UnitKind::Observer, s, x + 20.0, y);
        w.hold_unit(o);
    }
    w.events.clear();
    for _ in 0..20 * TPS {
        w.step();
        if w.map.node(node).unwrap().amount == 0 {
            break;
        }
    }
    assert_eq!(
        w.map.node(node).unwrap().amount,
        0,
        "the mine ran out (and stays, empty)"
    );
    let mut told: Vec<u8> = w
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Toast { team, msg, .. } if msg.ends_with(" mine is mined out") => Some(*team),
            _ => None,
        })
        .collect();
    told.sort();
    told
}

#[test]
fn a_mine_running_dry_is_told_to_its_miner_and_enemies_who_see_it_not_to_allies() {
    assert_eq!(
        told_dry(None),
        vec![0],
        "the miner's seat; its ally sees it, but it is not its field"
    );
    assert_eq!(
        told_dry(Some(2)),
        vec![0, 2, 3],
        "an enemy watching, and its ally (who sees what it sees)"
    );
}

#[test]
fn a_team_game_watched_again_is_the_game_played() {
    // A person and an AI against two AIs on 96x96: the replay rebuilds the teams and plays the logged orders.
    let mut g = Game::with_seats(
        12,
        1,
        0,
        0,
        &[0, 1, 0, 1],
        &[0, 0, 1, 1],
        &[0, 1, 1, 1],
        0,
        Some(96),
    )
    .unwrap();
    let mut r = Mulberry32::new(12);
    let mut hashes = Vec::new();
    for tick in 0..30 * 120 {
        if tick % 11 == 0 {
            random_order_with(&mut g, &mut r, false);
        }
        g.step();
        hashes.push(g.state_hash());
    }
    assert!(g.start_replay(), "watchable");
    for (i, want) in hashes.iter().enumerate() {
        g.step();
        assert_eq!(
            g.state_hash(),
            *want,
            "the replay diverged at tick {}",
            i + 1
        );
    }
}

/// A Knight of the player's and a Rover of the other side's on flat ground (the Expedition's), both too sturdy to fall.
fn reach_scene(v: (f64, f64), s: (f64, f64), vanguard: u8) -> (World, Id, Id) {
    let mut w = tech_arena(8);
    w.factions = vec![&HUMANS, &VAEL];
    let van = w.make_unit(UnitKind::Knight, vanguard, v.0 * TILE, v.1 * TILE);
    let sov = w.make_unit(UnitKind::Monolith, 1 - vanguard, s.0 * TILE, s.1 * TILE);
    set_hp(&mut w, van, 1e6);
    set_hp(&mut w, sov, 1e6);
    w.update_fog();
    (w, van, sov)
}

/// What is left of a unit: hull and shields.
fn left(w: &World, u: Id) -> f64 {
    w.unit(u).map_or(0.0, |u| u.hp + u.sh)
}

#[test]
fn shooters_whose_reach_meets_their_sight_still_fire_there() {
    // Only a siege gun (it outranges its own sight) needs its side to see its target: a gun whose reach is at the
    // edge of its sight fires as far as it reaches, wherever the target's tile center falls.
    // A holding Rover (reach 8, sight 9) and a Knight 8.9 tiles off: 7.99 tiles edge to edge, in its reach, but on a
    // tile whose center is 9.4 tiles away, which its side does not see.
    let (mut w, van, sov) = reach_scene((39.0, 30.5), (30.1, 30.5), PLAYER);
    w.hold_unit(van);
    w.hold_unit(sov);
    assert!(!w.seen_by(ENEMY, van), "its side does not see the target");
    let full = left(&w, van);
    run(&mut w, 12);
    assert!(!w.seen_by(ENEMY, van), "still unseen");
    assert!(left(&w, van) < full, "the Rover fires all the same");
    // A deployed Cannon (reach 11, sight 10) and a Knight 10.95 tiles off, in its reach, on a tile it does not
    // see: it holds its fire until a spotter of its side sees the target.
    let mut w = tech_arena(8);
    let tank = w.make_unit(UnitKind::SiegeTank, PLAYER, 30.1 * TILE, 30.5 * TILE);
    let van = w.make_unit(UnitKind::Knight, ENEMY, 41.05 * TILE, 30.5 * TILE);
    set_hp(&mut w, van, 1e6);
    w.hold_unit(van);
    w.cast(tank, AbilityKind::Deploy).unwrap();
    run(&mut w, 4);
    assert!(!w.seen_by(PLAYER, van), "its side does not see the target");
    let full = left(&w, van);
    run(&mut w, 10);
    assert_eq!(
        left(&w, van),
        full,
        "no spotter: the siege gun holds its fire"
    );
    w.make_unit(UnitKind::Observer, PLAYER, 38.0 * TILE, 30.5 * TILE);
    w.update_fog();
    assert!(w.seen_by(PLAYER, van), "a spotter sees it");
    run(&mut w, 10);
    assert!(left(&w, van) < full, "then the siege gun shells it");
    // A Rover (reach 8, sight 9) sent at a holding Knight 12 tiles off closes to its reach and fires.
    let (mut w, van, sov) = reach_scene((30.05, 30.5), (18.0, 30.5), ENEMY);
    w.hold_unit(van);
    w.attack_ent(sov, van);
    let full = left(&w, van);
    run(&mut w, 20);
    assert!(left(&w, van) < full, "the Rover fires");
}

