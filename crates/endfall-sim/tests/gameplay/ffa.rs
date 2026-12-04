//! Finishing a free-for-all (ai/ffa.rs): a wave weighs only its foe's army, a raid calls a wave home only when it
//! outweighs the army at home and the wave is not winning, an AI turns on the last enemy to come at its buildings, and
//! from 25:00 with three seats or fewer in it goes for the weakest enemy it knows. A duel and a team game read none of it.

use crate::common::*;
use endfall_sim::world::WaveEnd;

/// `seats` seats each on its own on a `size` map, the Kingdom everywhere, every seat an AI whose orders are carried out
/// at once (the scene is about what it decides).
fn ffa(seed: u32, seats: usize, size: i32) -> World {
    let mut w = World::with_size(
        seed,
        1,
        MapKind::Standard,
        MapSize::square(size),
        0,
        &vec![&HUMANS; seats],
    );
    assert!(w.set_ai_seats(vec![true; seats]));
    w.set_ai_instant(true);
    assert!(w.free_for_all());
    w
}

/// The center of seat `s`'s headquarters (world px).
fn hq(w: &World, s: u8) -> (f64, f64) {
    let b = w
        .bldgs
        .iter()
        .find(|b| b.team == s && b.kind.def().hq)
        .expect("a headquarters");
    (b.x, b.y)
}

/// `n` Troopers of seat `team` round (x, y).
fn troopers(w: &mut World, team: u8, n: usize, (x, y): (f64, f64)) -> Vec<Id> {
    (0..n)
        .map(|i| {
            let (dx, dy) = ((i % 3) as f64 * 28.0, (i / 3) as f64 * 28.0);
            w.make_unit(UnitKind::Trooper, team, x + dx, y + dy)
        })
        .collect()
}

/// Step until seat `s`'s AI has taken `turns` more turns.
fn turns(w: &mut World, s: u8, turns: u32) {
    let goal = w.ai_turns()[s as usize] + turns;
    for _ in 0..40 * turns {
        if w.ai_turns()[s as usize] >= goal {
            return;
        }
        w.step();
        w.events.clear();
    }
    panic!("seat {s} took no turn");
}

fn kill(w: &mut World, ids: &[Id]) {
    for &id in ids {
        w.damage(id, 1e9, None);
    }
}

fn trooper() -> f64 {
    UnitKind::Trooper.def().cost[0] as f64
}

#[test]
fn in_a_free_for_all_a_wave_weighs_only_its_foes_army() {
    // Four seats round a 96x96 map: seat 0's foe is seat 1. By the map's middle it sees three of seat 1's Troopers and
    // ten of seat 2's passing by: it expects seat 1's three, not the biggest army it saw.
    let mut w = ffa(41, 4, 96);
    assert_eq!(w.foe_of(0), 1);
    let mid = (48.0 * TILE, 48.0 * TILE);
    troopers(&mut w, 0, 2, mid);
    let foes = troopers(&mut w, 1, 3, (mid.0, mid.1 + 150.0));
    troopers(&mut w, 2, 10, (mid.0 + 150.0, mid.1));
    turns(&mut w, 0, 1);
    assert_eq!(w.ai_army_seen(0).unwrap().0, 3.0 * trooper());
    // Its foe's three fall: the ten of the third seat still in sight do not hold its waves back.
    kill(&mut w, &foes);
    turns(&mut w, 0, 1);
    assert_eq!(w.ai_army_seen(0).unwrap().0, 0.0);
}

/// Seat 1's AI with its wave of six Troopers out (at `wave_at`, else by the map's middle), `home` Troopers at home and
/// `raiders` Troopers of seat 3 at its headquarters, after its first turn: whether its wave was called home.
fn called_home(w: &mut World, home: usize, raiders: usize, wave_at: Option<(f64, f64)>) -> bool {
    let (hx, hy) = hq(w, 1);
    let mid = (48.0 * TILE, 48.0 * TILE);
    let wave = troopers(w, 1, 6, wave_at.unwrap_or(mid));
    assert!(w.ai_send_wave(1, &wave));
    troopers(w, 1, home, (hx + 200.0, hy));
    troopers(w, 3, raiders, (hx + 100.0, hy + 60.0));
    turns(w, 1, 1);
    w.ai_wave_of(1).is_none() && w.ai_notes(1).unwrap().ended == Some(WaveEnd::CalledHome)
}

#[test]
fn a_raid_calls_a_free_for_all_wave_home_only_when_it_outweighs_the_army_at_home() {
    // Four raiders against two at home (worth 1.5 times them or more): home.
    assert!(called_home(&mut ffa(17, 4, 96), 2, 4, None));
    // Against three at home: under 1.5 times, the wave stays out (more raiders than the army at home called it home
    // before, and still does in a team game, below).
    assert!(!called_home(&mut ffa(17, 4, 96), 3, 4, None));
    // Nothing at home, but the wave is at a building of seat 2's with nothing to stop it there: it stays to win.
    let mut w = ffa(17, 4, 96);
    let (x2, y2) = hq(&w, 2);
    assert!(!called_home(&mut w, 0, 4, Some((x2 + 80.0, y2 + 80.0))));
    assert!(w.ai_wave_of(1).is_some());
}

#[test]
fn a_free_for_all_ai_turns_on_the_last_enemy_to_come_at_its_buildings() {
    // Four seats on 96x96: seat 0's nearest enemy is seat 1; four of seat 2's Troopers come at its headquarters, and
    // seat 2's start lies less than 1.5 times as far: seat 2 is its foe for two minutes.
    let mut w = ffa(23, 4, 96);
    assert_eq!(w.foe_of(0), 1);
    let (x0, y0) = hq(&w, 0);
    let raid = troopers(&mut w, 2, 4, (x0 + 100.0, y0 + 60.0));
    turns(&mut w, 0, 1);
    assert_eq!(w.ai_hit_by(0).map(|h| h.0), Some(2));
    assert_eq!(w.foe_of(0), 2, "the enemy that came at it");
    kill(&mut w, &raid);
    let at = w.ai_hit_by(0).unwrap().1;
    w.time = at + 120.0;
    assert_eq!(w.foe_of(0), 2, "for two minutes");
    w.time = at + 121.0;
    assert_eq!(w.foe_of(0), 1, "then the nearest again");
    // A lone Trooper is no attack to turn on.
    let mut w = ffa(23, 4, 96);
    troopers(&mut w, 2, 1, (x0 + 100.0, y0 + 60.0));
    turns(&mut w, 0, 1);
    assert_eq!(w.ai_hit_by(0), None);
    assert_eq!(w.foe_of(0), 1);
    // Eight seats on 128x128: the seat across the map is more than 1.5 times as far as the nearest; its raid is noted,
    // and the nearest stays the foe.
    let mut w = ffa(23, 8, 128);
    let near = w.foe_of(0);
    let d2 = |w: &World, s: u8| {
        let (a, b) = (w.map.bases[0], w.map.bases[s as usize]);
        (((a.0 - b.0).pow(2) + (a.1 - b.1).pow(2)) as f64).sqrt()
    };
    let far = (1..8u8)
        .max_by(|&p, &q| d2(&w, p).total_cmp(&d2(&w, q)))
        .unwrap();
    assert!(d2(&w, far) > 1.5 * d2(&w, near));
    let (x0, y0) = hq(&w, 0);
    troopers(&mut w, far, 4, (x0 + 100.0, y0 + 60.0));
    turns(&mut w, 0, 1);
    assert_eq!(w.ai_hit_by(0).map(|h| h.0), Some(far));
    assert_eq!(w.foe_of(0), near, "too far to turn on");
}

#[test]
fn a_free_for_alls_endgame_from_25_minutes_goes_for_the_weakest_enemy_it_knows() {
    // Four seats on 96x96, seat 3 out: seat 0 sees the headquarters of seats 1 and 2, and an army of seat 1's.
    let mut w = ffa(29, 4, 96);
    let gone: Vec<Id> = w
        .units
        .iter()
        .filter(|u| u.team == 3)
        .map(|u| u.id)
        .chain(w.bldgs.iter().filter(|b| b.team == 3).map(|b| b.id))
        .collect();
    kill(&mut w, &gone);
    w.step();
    assert!(w.out[3], "seat 3 is out");
    for s in [1, 2] {
        let (x, y) = hq(&w, s);
        troopers(&mut w, 0, 1, (x - 200.0, y - 200.0));
    }
    let (x1, y1) = hq(&w, 1);
    troopers(&mut w, 1, 6, (x1 - 150.0, y1 - 150.0));
    turns(&mut w, 0, 1);
    assert_eq!(w.foe_of(0), 1, "before 25:00: the nearest");
    assert!(!w.ffa_endgame(0));
    w.time = 25.0 * 60.0;
    assert!(w.ffa_endgame(0));
    turns(&mut w, 0, 1);
    assert_eq!(
        w.foe_of(0),
        2,
        "from 25:00 with three seats in: the one it knows as many buildings of, with no army seen"
    );
    // With four seats in it is not the endgame yet.
    let mut w = ffa(29, 4, 96);
    w.time = 25.0 * 60.0;
    assert!(!w.ffa_endgame(0));
}

#[test]
fn a_duel_and_a_team_game_read_none_of_the_free_for_all_rules() {
    // A duel on a four-start map: one enemy, nothing to choose.
    let mut duel = World::with_size(
        17,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS; 2],
    );
    assert!(!duel.free_for_all());
    duel.set_ai_seats([true, true]);
    duel.set_ai_instant(true);
    let (x0, y0) = hq(&duel, 0);
    troopers(&mut duel, 1, 4, (x0 + 100.0, y0 + 60.0));
    duel.time = 25.0 * 60.0;
    turns(&mut duel, 0, 1);
    assert_eq!((duel.ai_hit_by(0), duel.ffa_endgame(0)), (None, false));
    // Two against two: the raid rule as before (four raiders, three at home: home), and a wave weighs every enemy's
    // army it sees.
    let team = |w: &mut World| assert!(w.set_teams(&[0, 0, 1, 1]));
    let mut w = ffa(17, 4, 96);
    team(&mut w);
    assert!(!w.free_for_all());
    assert!(called_home(&mut w, 3, 4, None));
    assert_eq!(w.ai_hit_by(1), None);
    let mut w = ffa(41, 4, 96);
    team(&mut w);
    let mid = (48.0 * TILE, 48.0 * TILE);
    troopers(&mut w, 0, 2, mid);
    troopers(&mut w, 2, 3, (mid.0, mid.1 + 150.0));
    troopers(&mut w, 3, 4, (mid.0 + 150.0, mid.1));
    turns(&mut w, 0, 1);
    assert_eq!(w.ai_army_seen(0).unwrap().0, 7.0 * trooper());
    // Nor once a seat's allies are out: a team game stays one.
    let mut w = ffa(17, 4, 96);
    team(&mut w);
    w.out[0] = true;
    w.time = 25.0 * 60.0;
    assert!(!w.free_for_all() && !w.ffa_endgame(1) && w.ffa_foe_of(1).is_none());
}
