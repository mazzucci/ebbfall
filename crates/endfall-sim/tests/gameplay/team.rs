//! Play beside allies (ai/team.rs): an AI answers an attack on an ally's base and its helpers come home after, every
//! ally plays against the same foe, an AI follows a person's attack it sees, and a game without allies (a duel, a free
//! for all) never reads any of it.

use crate::common::*;
use endfall_sim::world::Task;

/// Two against two on 96x96 (seats 0 and 1 against 2 and 3), the Kingdom everywhere; `ai` marks the AI seats, whose
/// orders are carried out at once (the scene is about what they decide).
fn two_v_two(seed: u32, ai: [bool; 4]) -> World {
    let mut w = World::with_size(
        seed,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS; 4],
    );
    assert!(w.set_ai_seats(ai));
    assert!(w.set_teams(&[0, 0, 1, 1]));
    w.set_ai_instant(true);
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

/// Step `ticks` ticks.
fn run(w: &mut World, ticks: u32) {
    for _ in 0..ticks {
        w.step();
        w.events.clear();
    }
}

/// Seat 0 with eight Troopers at home and seat 1's headquarters under `attackers` Troopers of seat 2 (`at_home` more of
/// them at seat 0's own): the world after two of seat 0's turns, and its Troopers.
fn ally_attacked(attackers: usize, at_home: usize) -> (World, Vec<Id>) {
    let mut w = two_v_two(41, [true; 4]);
    let (x0, y0) = hq(&w, 0);
    let home = troopers(&mut w, 0, 8, (x0 + 120.0, y0 + 120.0));
    let (x1, y1) = hq(&w, 1);
    troopers(&mut w, 2, attackers, (x1 + 90.0, y1 + 90.0));
    troopers(&mut w, 3, at_home, (x0 - 110.0, y0 - 110.0));
    run(&mut w, 40);
    (w, home)
}

#[test]
fn an_ai_answers_an_attack_on_its_allys_base_with_part_of_its_army_at_home() {
    let (w, home) = ally_attacked(5, 0);
    let (ally, helpers) = w.ai_helping(0).expect("seat 0 helps");
    assert_eq!(ally, 1);
    assert!(
        !helpers.is_empty() && helpers.len() < home.len(),
        "some, not all: {helpers:?}"
    );
    let (x1, y1) = hq(&w, 1);
    for id in &helpers {
        let u = w.unit(*id).unwrap();
        assert!(
            matches!(u.task, Task::AMove { x, y, .. } | Task::Move { x, y } if (x - x1).abs() + (y - y1).abs() < 600.0)
                || matches!(u.task, Task::Attack { .. }),
            "a helper on its way to the ally: {:?}",
            u.task
        );
    }
}

#[test]
fn no_help_against_a_lone_poke_nor_while_its_own_base_is_attacked() {
    let (w, _) = ally_attacked(1, 0);
    assert_eq!(w.ai_helping(0), None, "one Trooper: its ally's to meet");
    let (w, _) = ally_attacked(5, 4);
    assert_eq!(w.ai_helping(0), None, "its own base first");
}

#[test]
fn helpers_come_home_once_the_allys_base_is_clear() {
    let (mut w, _) = ally_attacked(5, 0);
    let (_, helpers) = w.ai_helping(0).expect("seat 0 helps");
    let foes: Vec<Id> = w
        .units
        .iter()
        .filter(|u| u.team == 2)
        .map(|u| u.id)
        .collect();
    for id in foes {
        w.damage(id, 1e9, None);
    }
    run(&mut w, 30 * 12);
    assert_eq!(w.ai_helping(0), None, "clear for 10 s: home");
    let (x0, y0) = hq(&w, 0);
    let (x1, y1) = hq(&w, 1);
    let homeward = helpers
        .iter()
        .filter_map(|&id| w.unit(id))
        .filter(|u| match u.task {
            Task::Move { x, y } => (x - x0).hypot(y - y0) < (x - x1).hypot(y - y1),
            _ => (u.x - x0).hypot(u.y - y0) < (u.x - x1).hypot(u.y - y1),
        })
        .count();
    assert!(homeward > 0, "its helpers walk home");
}

#[test]
fn every_ally_plays_against_the_same_foe() {
    let w = two_v_two(43, [true; 4]);
    assert_eq!(w.foe_of(0), w.foe_of(1));
    assert_eq!(w.foe_of(2), w.foe_of(3));
    assert!(w.enemies(0, w.foe_of(0)) && w.enemies(2, w.foe_of(2)));
    for seed in [5, 6] {
        let mut w = World::with_size(
            seed,
            1,
            MapKind::Standard,
            MapSize::square(128),
            0,
            &[&HUMANS; 8],
        );
        w.set_ai_seats([true; 8]);
        assert!(w.set_teams(&[0, 0, 0, 0, 1, 1, 1, 1]));
        let foes: Vec<u8> = (0..8).map(|s| w.foe_of(s)).collect();
        assert!(
            foes[..4].iter().all(|&f| f == foes[0] && f >= 4),
            "{foes:?}"
        );
        assert!(foes[4..].iter().all(|&f| f == foes[4] && f < 4), "{foes:?}");
    }
}

#[test]
fn an_ai_follows_the_attack_it_sees_its_human_ally_make() {
    let mut w = two_v_two(47, [true, false, true, true]);
    let start = w.start_foe(0).unwrap();
    assert_eq!(
        w.foe_of(0),
        start,
        "nobody presses: the team's foe by the starts"
    );
    let other = if start == 2 { 3 } else { 2 };
    let (x, y) = hq(&w, other);
    troopers(&mut w, 1, 6, (x + 100.0, y + 100.0));
    run(&mut w, 2);
    assert_eq!(w.pressed_foe(0), Some(other));
    assert_eq!(w.foe_of(0), other, "it joins its ally's attack");
}

#[test]
fn a_duel_and_a_free_for_all_never_read_the_team_rules() {
    // A duel on a four-start map, and four seats each on its own: no ally, so no help and the nearest foe as ever.
    let mut duel = World::with_size(
        41,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS; 2],
    );
    duel.set_ai_seats([true, true]);
    duel.set_ai_instant(true);
    assert!(!duel.has_ally(0) && !duel.has_ally(1));
    let (x1, y1) = hq(&duel, 1);
    troopers(&mut duel, 0, 6, (x1 + 90.0, y1 + 90.0));
    run(&mut duel, 60);
    assert_eq!((duel.ai_helping(0), duel.ai_helping(1)), (None, None));
    let mut ffa = World::with_size(
        41,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS; 4],
    );
    ffa.set_ai_seats([true; 4]);
    assert!((0..4).all(|s| !ffa.has_ally(s)));
    assert_eq!(
        (0..4).map(|s| ffa.foe_of(s)).collect::<Vec<_>>(),
        [1, 0, 3, 2]
    );
    run(&mut ffa, 600);
    assert!((0..4).all(|s| ffa.ai_helping(s).is_none()));
}
