//! The Data center's area and the signal (data/radio.rs; apart since Nov 27). The area: a finished Data center's
//! (`conflux`) 18 tiles round its center, of its side or an ally, by exact distance; the Expedition's buildings go up
//! only inside it (the Data center and the Uplink anywhere explored). The signal: inside the area, or everywhere while a
//! finished Uplink (`uplink`) of its side or an ally stands. The Expedition's combat machines (the Buggy, the Drone, the
//! Rover, the Android) go anywhere, at `IN_RANGE_SPEED` with the signal and at `OUT_OF_RANGE_SPEED` without; with no
//! source left at all, without it everywhere. The Sentry mast (`ward`) gives nothing. Bots, people and the Kingdom move
//! at their own speed anywhere.
//! Seed 3's Expedition Data center stands at tile (52, 8); the lane at y 40, x 18..46 is at least 31 tiles from it.
//! The scenes about the area's edge use a second Data center as their source (`source`).

use crate::common::*;
use endfall_sim::data::radio::{
    CONFLUX_RANGE, IN_RANGE_SPEED, OUT_OF_RANGE_SPEED, needs_area, needs_range,
};
use endfall_sim::jsmath;
use endfall_sim::world::radio::{UPLINK_OFF, UPLINK_ON};
use endfall_sim::world::{Command, Event};

fn px(t: f64) -> f64 {
    t * 32.0 + 16.0
}

/// The Kingdom in seat 0, the Expedition in seat 1, nobody's AI, no starting units, everything
/// explored, the lane flattened.
fn lane() -> World {
    let mut w = World::with_setup(3, 1, MapKind::Standard, false, [&HUMANS, &VAEL]);
    w.disable_ai();
    w.units.clear();
    flatten(&mut w, 12..52, 30..48);
    for e in &mut w.explored {
        e.fill(1);
    }
    for x in 18..46 {
        assert!(
            !w.has_signal(ENEMY, px(x as f64), px(40.0)),
            "the lane starts out of the area, with no signal"
        );
    }
    w
}

/// A source of area for the Expedition with its 4x4 at tile (tx, ty): a finished Data center, 18 tiles round its
/// center (tx + 2, ty + 2), so an edge falls on the lane.
fn source(w: &mut World, tx: i32, ty: i32) -> Id {
    let b = w.make_building(BldgKind::Conflux, ENEMY, tx, ty, true);
    w.recalc_supply(ENEMY);
    b
}

/// How far (px) a unit of `kind` at (x0, 40), sent to (x1, 40), gets in `secs` seconds.
fn walked_from(w: &mut World, kind: UnitKind, x0: f64, x1: f64, secs: u32) -> f64 {
    let id = w.make_unit(kind, ENEMY, px(x0), px(40.0));
    w.move_to(id, px(x1), px(40.0));
    run(w, secs);
    (w.unit(id).unwrap().x - px(x0)).abs()
}

fn dist_to(w: &World, u: Id, b: Id) -> f64 {
    let (u, b) = (w.unit(u).unwrap(), w.bldg(b).unwrap());
    ((u.x - b.x).powi(2) + (u.y - b.y).powi(2)).sqrt()
}

const MACHINES: [UnitKind; 4] = [
    UnitKind::Scythe,
    UnitKind::Monolith,
    UnitKind::Shrike,
    UnitKind::Umbra,
];

/// The far corner of seed 3's map from the lane, well away from it and from every Data center.
const FAR: (i32, i32) = (1, 1);

/// How far (px) machine `id` goes in one second from now (its order as it is).
fn second_of(w: &mut World, id: Id) -> f64 {
    let (x0, y0) = (w.unit(id).unwrap().x, w.unit(id).unwrap().y);
    run(w, 1);
    let u = w.unit(id).unwrap();
    jsmath::dist(u.x, u.y, x0, y0)
}

#[test]
fn machines_go_anywhere_faster_with_the_signal_and_slower_without() {
    for k in MACHINES {
        assert!(needs_range(k), "{k:?} needs signal");
    }
    for k in [
        UnitKind::Lumen,
        UnitKind::Prism,
        UnitKind::Bruiser,
        UnitKind::Trooper,
    ] {
        assert!(!needs_range(k), "{k:?}: its own speed anywhere");
    }
    // Faster with the signal: an Uplink in the map's far corner, more than 54 tiles off, gives it across the whole map.
    for kind in MACHINES {
        let mut w = lane();
        w.make_building(BldgKind::Uplink, ENEMY, FAR.0, FAR.1, true);
        w.step();
        assert!(!w.in_area(ENEMY, px(20.0), px(40.0)), "no area there");
        let speed = kind.def().speed;
        let d = walked_from(&mut w, kind, 20.0, 45.0, 1);
        assert!(
            (d - speed * IN_RANGE_SPEED).abs() < 8.0,
            "{kind:?} with an Uplink: {d} px in 1 s, {IN_RANGE_SPEED} of {speed} px/s"
        );
    }
    // Slower without it (the Data center's area far off, no Uplink), whichever way it goes: towards it or away.
    for kind in MACHINES {
        let speed = kind.def().speed;
        for to in [45.0, 14.0] {
            let mut w = lane();
            let d = walked_from(&mut w, kind, 30.0, to, 1);
            assert!(
                (d - speed * OUT_OF_RANGE_SPEED).abs() < 8.0,
                "{kind:?} with no signal, towards x {to}: {d} px in 1 s, {OUT_OF_RANGE_SPEED} of {speed} px/s"
            );
        }
    }
    // A Bot and a Sellsword: their own speed with an Uplink and without, anywhere.
    for kind in [UnitKind::Lumen, UnitKind::Prism] {
        for uplink in [false, true] {
            let mut w = lane();
            if uplink {
                w.make_building(BldgKind::Uplink, ENEMY, FAR.0, FAR.1, true);
                w.step();
            }
            let speed = kind.def().speed;
            let d = walked_from(&mut w, kind, 20.0, 45.0, 1);
            assert!(
                (d - speed).abs() < 8.0,
                "{kind:?}: {d} px in 1 s at {speed} px/s"
            );
            let away = walked_from(&mut w, kind, 30.0, 14.0, 1);
            assert!((away - speed).abs() < 8.0, "{kind:?} goes anywhere");
        }
    }
}

#[test]
fn the_area_is_by_exact_distance_from_the_data_centers_centre() {
    // A Data center's center (a 4x4 at (28, 36): center (30, 38) tiles, on a tile corner); points just inside and just
    // outside its reach, along a diagonal (off every tile center), are in and out of the area, and a Buggy there has the
    // signal or not.
    let mut w = lane();
    let up = source(&mut w, 28, 36);
    let (cx, cy) = (w.bldg(up).unwrap().x, w.bldg(up).unwrap().y);
    assert_eq!((cx, cy), (30.0 * 32.0, 38.0 * 32.0));
    let reach = CONFLUX_RANGE * 32.0;
    for (ax, ay) in [(0.6, 0.8), (-0.8, 0.6), (1.0, 0.0), (0.28, -0.96)] {
        let at = |r: f64| (cx + ax * r, cy + ay * r);
        let (ix, iy) = at(reach - 0.5);
        let (ox, oy) = at(reach + 0.5);
        assert!(w.in_area(ENEMY, ix, iy), "just inside ({ax}, {ay})");
        assert!(!w.in_area(ENEMY, ox, oy), "just outside ({ax}, {ay})");
        let inside = w.make_unit(UnitKind::Scythe, ENEMY, ix, iy);
        let outside = w.make_unit(UnitKind::Scythe, ENEMY, ox, oy);
        assert!(
            w.radio_boosted(inside) && !w.radio_slowed(inside),
            "a Buggy just inside ({ax}, {ay})"
        );
        assert!(
            !w.radio_boosted(outside) && w.radio_slowed(outside),
            "a Buggy just outside ({ax}, {ay})"
        );
    }
}

#[test]
fn a_site_and_a_sentry_mast_give_nothing_and_an_uplink_gives_the_signal_but_no_area() {
    // An Uplink under construction gives nothing; nor does a finished Sentry mast. A finished Uplink gives its own side
    // the signal everywhere, and no area: buildings do not go up by it.
    let mut w = lane();
    w.make_building(BldgKind::Uplink, ENEMY, 19, 37, false);
    w.make_building(BldgKind::Ward, ENEMY, 23, 37, true);
    w.step();
    assert!(!w.signal_everywhere(ENEMY), "a site: no signal");
    assert!(!w.has_signal(ENEMY, px(20.0), px(40.0)));
    assert!(
        !w.in_area(ENEMY, px(24.0), px(38.0)),
        "a Sentry mast: no area"
    );
    let mut w = lane();
    w.make_building(BldgKind::Uplink, ENEMY, 19, 37, true);
    assert!(w.signal_everywhere(ENEMY));
    assert!(w.has_signal(ENEMY, px(20.0), px(40.0)));
    assert!(
        w.has_signal(ENEMY, px(60.0), px(60.0)),
        "the far corner too"
    );
    assert!(!w.in_area(ENEMY, px(20.0), px(40.0)), "no area by it");
    assert!(
        !w.signal_everywhere(PLAYER) && !w.has_signal(PLAYER, px(20.0), px(40.0)),
        "the signal is the side's own"
    );
}

#[test]
fn the_data_centers_area_stays_and_the_uplinks_signal_goes_when_it_falls() {
    let mut w = lane();
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == ENEMY && b.kind == BldgKind::Conflux)
        .map(|b| (b.x, b.y))
        .unwrap();
    // The Data center: 18 tiles round its middle (south of it, on the map).
    assert!(w.in_area(ENEMY, hq.0, hq.1 + (CONFLUX_RANGE - 0.1) * 32.0));
    assert!(!w.in_area(ENEMY, hq.0, hq.1 + (CONFLUX_RANGE + 0.1) * 32.0));
    assert!(
        !w.in_area(PLAYER, hq.0, hq.1),
        "the Kingdom has none of its own"
    );
    // An Uplink: the signal everywhere from the tick it is done, and no circle of its own (the circles are the area);
    // its player is told, the Kingdom's not.
    let told = |w: &World, msg: &str| {
        w.events
            .iter()
            .filter_map(|e| match e {
                Event::Toast { team, msg: m, .. } if m == msg => Some(*team),
                _ => None,
            })
            .collect::<Vec<u8>>()
    };
    w.events.clear();
    let up = w.make_building(BldgKind::Uplink, ENEMY, 29, 39, true);
    assert!(w.signal_everywhere(ENEMY));
    assert_eq!(
        told(&w, UPLINK_ON),
        vec![ENEMY],
        "told once, its own player"
    );
    assert!(w.has_signal(ENEMY, 2.0 * 32.0, 62.0 * 32.0), "anywhere");
    w.step();
    assert_eq!(
        w.radio_circles(ENEMY),
        vec![hq.0, hq.1, CONFLUX_RANGE * 32.0],
        "the Data center's area alone"
    );
    let ver = w.radio_version();
    w.step();
    assert_eq!(w.radio_version(), ver, "nothing changed: not built again");
    w.events.clear();
    w.damage(up, 1e9, None);
    assert!(w.bldg(up).is_none());
    w.step();
    assert_ne!(w.radio_version(), ver, "listed again");
    assert_eq!(told(&w, UPLINK_OFF), vec![ENEMY], "and told when it falls");
    assert!(!w.signal_everywhere(ENEMY), "the Uplink's signal is gone");
    assert!(!w.has_signal(ENEMY, 30.5 * 32.0, 40.5 * 32.0));
    assert!(
        w.has_signal(ENEMY, hq.0, hq.1),
        "the Data center's area keeps it"
    );
    assert_eq!(
        w.radio_circles(ENEMY),
        vec![hq.0, hq.1, CONFLUX_RANGE * 32.0]
    );
    assert!(w.radio_circles(PLAYER).is_empty());
}

#[test]
fn an_allys_area_and_uplink_count_and_the_enemys_do_not() {
    // Two Expedition seats on one team against two Kingdom seats, 96x96.
    let mut w = World::with_size(
        5,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&VAEL, &VAEL, &HUMANS, &HUMANS],
    );
    assert!(w.set_teams(&[0, 0, 1, 1]));
    w.disable_ai();
    w.units.clear();
    let (tx, ty) = (4..92)
        .flat_map(|y| (4..92).map(move |x| (x, y)))
        .find(|&(x, y)| {
            !w.in_area_by(0, px(x as f64), px(y as f64), 6.0)
                && w.can_place(BldgKind::Uplink, x, y, 1)
                && (0..5).all(|dx| w.map.rock[w.map.idx(x + 3 + dx, y + 1)] == 0)
        })
        .expect("a spot out of the area");
    let (cx, cy) = ((tx as f64 + 1.5) * 32.0, (ty as f64 + 1.5) * 32.0);
    assert!(!w.has_signal(0, cx, cy));
    // Seat 1's Data center's area counts for seat 0's placing too (an ally's, as ever).
    let ally_hq = w
        .bldgs
        .iter()
        .find(|b| b.team == 1 && b.kind == BldgKind::Conflux)
        .map(|b| (b.x, b.y))
        .unwrap();
    assert!(w.in_area(0, ally_hq.0, ally_hq.1) && !w.in_area(2, ally_hq.0, ally_hq.1));
    let circles = w.radio_circles(0);
    w.make_building(BldgKind::Uplink, 1, tx, ty, true);
    assert!(w.signal_everywhere(0), "the ally's Uplink");
    assert!(w.signal_everywhere(1), "its own");
    assert!(
        !w.signal_everywhere(2) && !w.signal_everywhere(3),
        "not the enemy's"
    );
    w.step();
    assert_eq!(w.radio_circles(0), circles, "an Uplink adds no circle");
    // Seat 0's Buggy beside it, with no signal of its own seat, moves faster with its ally's.
    let (bx, by) = (px(tx as f64 + 3.0), px(ty as f64 + 1.0));
    let buggy = w.make_unit(UnitKind::Scythe, 0, bx, by);
    let speed = UnitKind::Scythe.def().speed;
    w.move_to(buggy, bx + 4.0 * 32.0, by);
    for _ in 0..15 {
        w.step();
    }
    let d = (w.unit(buggy).unwrap().x - bx) * 2.0; // (px a second, over half a second)
    assert!(
        d > speed * 1.2,
        "a Buggy with its ally's signal: {d} px in 1 s at {speed} px/s"
    );
}

#[test]
fn a_machine_ordered_out_of_the_area_goes_there_slower_fights_there_and_is_quick_again_back_inside()
{
    for kind in [UnitKind::Scythe, UnitKind::Shrike] {
        let speed = kind.def().speed;
        let mut w = lane();
        let up = source(&mut w, 19, 37);
        let edge = CONFLUX_RANGE * 32.0;
        // Sent far east, out past the edge: it goes all the way there, and stops there.
        let s = w.make_unit(kind, ENEMY, px(21.0), px(40.0));
        w.move_to(s, px(48.0), px(40.0));
        for _ in 0..30 * TPS {
            w.step();
            if w.unit(s).unwrap().task == Task::Idle {
                break;
            }
        }
        let u = w.unit(s).unwrap();
        assert!(
            (u.x - px(48.0)).abs() < 8.0 && (u.y - px(40.0)).abs() < 8.0 && u.task == Task::Idle,
            "{kind:?} got there: ({:.0}, {:.0}) {:?}",
            u.x,
            u.y,
            u.task
        );
        assert!(
            dist_to(&w, s, up) > edge + 4.0 * 32.0,
            "{kind:?}: well outside"
        );
        assert!(w.radio_slowed(s) && !w.radio_boosted(s), "{kind:?} slowed");
        // Out there, slower: on to the lane's end, still outside.
        w.move_to(s, px(48.0), px(33.0));
        let d = second_of(&mut w, s);
        assert!(
            (d - speed * OUT_OF_RANGE_SPEED).abs() < 8.0,
            "{kind:?} outside: {d} px in 1 s, {OUT_OF_RANGE_SPEED} of {speed} px/s"
        );
        // Told to attack a building out there, farther from the area still: it goes and hits it.
        let depot = w.make_building(BldgKind::Depot, PLAYER, 42, 44, true);
        let b = w.bldg(depot).unwrap();
        assert!(!w.in_area(ENEMY, b.x, b.y), "the Depot out of the area");
        assert_eq!(
            w.apply(
                ENEMY,
                &Command::Attack {
                    unit: s,
                    target: depot
                }
            ),
            Ok(())
        );
        run(&mut w, 8);
        let b = w.bldg(depot).unwrap();
        assert!(b.hp < b.maxhp, "{kind:?} strikes the Depot out there");
        // Back inside: its speed with the bonus again.
        w.move_to(s, px(14.0), px(40.0));
        for _ in 0..30 * TPS {
            w.step();
            let u = w.unit(s).unwrap();
            if w.in_area_by(ENEMY, u.x, u.y, -3.0) {
                break;
            }
        }
        assert!(w.radio_boosted(s), "{kind:?} back inside");
        let d = second_of(&mut w, s);
        assert!(
            (d - speed * IN_RANGE_SPEED).abs() < 8.0,
            "{kind:?} back inside: {d} px in 1 s, {IN_RANGE_SPEED} of {speed} px/s"
        );
    }
}

#[test]
fn with_an_uplink_machines_have_the_bonus_anywhere_and_when_it_falls_are_slow_outside_the_area_again()
 {
    // An Uplink in the far corner; a Buggy and a Drone far out in the lane, out of every Data center's area: the bonus
    // there. The Uplink falls: they stay where they stood (no walk back), slower now, and fight what comes at them there;
    // inside a Data center's area they keep the bonus.
    let mut w = lane();
    let up = w.make_building(BldgKind::Uplink, ENEMY, FAR.0, FAR.1, true);
    let home = source(&mut w, 13, 37);
    let near = w.make_unit(UnitKind::Scythe, ENEMY, px(17.0), px(40.0));
    for kind in [UnitKind::Scythe, UnitKind::Shrike] {
        let speed = kind.def().speed;
        let s = w.make_unit(kind, ENEMY, px(46.0), px(40.0));
        run(&mut w, 1);
        assert!(!w.in_area(ENEMY, px(46.0), px(40.0)));
        assert!(w.radio_boosted(s), "{kind:?}: the bonus out there");
        w.move_to(s, px(18.0), px(40.0));
        let d = second_of(&mut w, s);
        assert!(
            (d - speed * IN_RANGE_SPEED).abs() < 8.0,
            "{kind:?} with an Uplink: {d} px in 1 s, {IN_RANGE_SPEED} of {speed} px/s"
        );
        w.move_to(s, px(46.0), px(40.0));
        run(&mut w, 4);
    }
    w.damage(up, 1e9, None);
    w.step();
    assert!(w.radio_boosted(near), "inside the area: the bonus still");
    assert!(w.bldg(home).is_some());
    let movers: Vec<Id> = w
        .units
        .iter()
        .filter(|u| u.team == ENEMY && u.id != near)
        .map(|u| u.id)
        .collect();
    for &s in &movers {
        assert!(w.radio_slowed(s), "out there: slowed now");
    }
    let s = movers[0];
    let (x0, y0) = (w.unit(s).unwrap().x, w.unit(s).unwrap().y);
    run(&mut w, 20);
    let u = w.unit(s).unwrap();
    assert!(
        jsmath::dist(u.x, u.y, x0, y0) < 8.0 && u.task == Task::Idle,
        "it stays where it stood: ({:.0}, {:.0}) {:?}",
        u.x,
        u.y,
        u.task
    );
    let speed = UnitKind::Scythe.def().speed;
    w.move_to(s, px(46.0), px(33.0));
    let d = second_of(&mut w, s);
    assert!(
        (d - speed * OUT_OF_RANGE_SPEED).abs() < 8.0,
        "slow again: {d} px in 1 s, {OUT_OF_RANGE_SPEED} of {speed} px/s"
    );
    w.move_to(s, px(46.0), px(40.0));
    run(&mut w, 3);
    let foe = w.make_unit(UnitKind::Trooper, PLAYER, px(48.0), px(40.0));
    w.hold_unit(foe);
    run(&mut w, 3);
    let f = w.unit(foe).unwrap();
    assert!(f.hp < f.maxhp, "it fights where it stands");
}

#[test]
fn a_seat_with_no_source_left_has_its_machines_slowed_everywhere() {
    // Its Data center gone (a Factory and a Bot left, so the seat plays on) and no Uplink: no signal anywhere, and its
    // machines move at `OUT_OF_RANGE_SPEED` wherever they are: by its old base as in the lane. A Bot keeps its speed.
    let mut w = lane();
    let (hx, hy) = w
        .bldgs
        .iter()
        .find(|b| b.team == ENEMY && b.kind == BldgKind::Conflux)
        .map(|b| (b.x, b.y))
        .unwrap();
    w.make_building(BldgKind::Kiln, ENEMY, 30, 33, true);
    w.make_unit(UnitKind::Lumen, ENEMY, px(20.0), px(34.0));
    let hq: Vec<Id> = w
        .bldgs
        .iter()
        .filter(|b| b.team == ENEMY && b.kind == BldgKind::Conflux)
        .map(|b| b.id)
        .collect();
    for b in hq {
        w.damage(b, 1e9, None);
    }
    w.step();
    assert!(!w.over, "the seat plays on");
    assert!(w.radio_circles(ENEMY).is_empty(), "no source left");
    assert!(!w.has_signal(ENEMY, hx, hy));
    for kind in MACHINES {
        let speed = kind.def().speed;
        let d = walked_from(&mut w, kind, 30.0, 45.0, 1);
        assert!(
            (d - speed * OUT_OF_RANGE_SPEED).abs() < 8.0,
            "{kind:?} with no source: {d} px in 1 s"
        );
        let id = w.make_unit(kind, ENEMY, hx, hy + 3.0 * 32.0);
        w.move_to(id, hx, hy + 9.0 * 32.0);
        let d = second_of(&mut w, id);
        assert!(
            (d - speed * OUT_OF_RANGE_SPEED).abs() < 8.0,
            "{kind:?} by its old base: {d} px in 1 s"
        );
    }
    let speed = UnitKind::Lumen.def().speed;
    let d = walked_from(&mut w, UnitKind::Lumen, 30.0, 45.0, 1);
    assert!((d - speed).abs() < 8.0, "a Bot at its own speed: {d}");
}

/// Two Data centers of the Expedition overlapping in a narrow waist on open ground: their centers (px), and the waist's
/// half height (tiles), about seven. Nobody's AI: orders are a player's.
fn waist() -> (World, (f64, f64), (f64, f64)) {
    let mut w = lane();
    flatten(&mut w, 6..58, 22..54);
    assert!(w.set_ai_seats([false, false]));
    let a = source(&mut w, 11, 37);
    let b = source(&mut w, 44, 37);
    let (a, b) = (w.bldg(a).unwrap(), w.bldg(b).unwrap());
    let (a, b) = ((a.x, a.y), (b.x, b.y));
    w.step();
    let half = ((b.0 - a.0) / 2.0 / 32.0).powi(2);
    let waist = (CONFLUX_RANGE * CONFLUX_RANGE - half).sqrt();
    assert!(
        waist > 4.0 && waist < 8.0,
        "a narrow waist: {waist:.1} tiles"
    );
    (w, a, b)
}

#[test]
fn a_machine_takes_the_straight_way_out_of_the_area_and_nobody_is_told() {
    // Eight tiles off the line between the centers the straight way crosses the waist outside the area: a Buggy sent
    // across takes it (no way round inside, as before Nov 27), slowed where it is outside, and arrives; orders out of
    // the area, one machine's or a group's, say nothing.
    let (mut w, a, b) = waist();
    let (y, from, to) = (a.1 + 8.0 * 32.0, a.0 + 4.0 * 32.0, b.0 - 4.0 * 32.0);
    assert!(
        !w.in_area(ENEMY, (a.0 + b.0) / 2.0, y),
        "the straight way leaves the area"
    );
    let s = w.make_unit(UnitKind::Scythe, ENEMY, from, y);
    w.events.clear();
    assert_eq!(w.apply(ENEMY, &Command::Move { unit: s, x: to, y }), Ok(()));
    let (mut out, mut farthest) = (false, 0.0f64);
    for _ in 0..30 * TPS {
        w.step();
        let u = w.unit(s).unwrap();
        out |= w.radio_slowed(s);
        farthest = farthest.max((u.y - y).abs());
    }
    let u = w.unit(s).unwrap();
    assert!(out, "it went out of the area on the way");
    assert!(
        farthest < 32.0,
        "straight across: {farthest:.0} px off the line"
    );
    assert!(
        jsmath::dist(u.x, u.y, to, y) < 40.0,
        "arrived: at ({:.0}, {:.0}), wanted ({to:.0}, {y:.0})",
        u.x,
        u.y
    );
    // A group sent far out of the area, as a formation and as an attack-move: no word from the sim.
    let ks: Vec<Id> = (0..3)
        .map(|i| w.make_unit(UnitKind::Scythe, ENEMY, from, a.1 + i as f64 * 24.0))
        .collect();
    let far = ((a.0 + b.0) / 2.0, a.1 + 20.0 * 32.0);
    assert!(!w.in_area(ENEMY, far.0, far.1));
    for cmd in [
        Command::Formation {
            units: ks.clone(),
            x: far.0,
            y: far.1,
        },
        Command::GroupAttackMove {
            units: ks.clone(),
            x: far.0,
            y: far.1,
        },
    ] {
        assert_eq!(w.apply(ENEMY, &cmd), Ok(()));
    }
    run(&mut w, 25);
    assert!(
        !w.events
            .iter()
            .any(|e| matches!(e, Event::Toast { team, .. } if *team == ENEMY)),
        "nothing said: {:?}",
        w.events
    );
    for &k in &ks {
        let u = w.unit(k).unwrap();
        assert!(
            jsmath::dist(u.x, u.y, far.0, far.1) < 3.0 * 32.0,
            "the group got there: ({:.0}, {:.0})",
            u.x,
            u.y
        );
    }
}

/// The Expedition's Medium AI against the Kingdom's on a 96x96 two-player map, both seats played by the AI, its foe's
/// buildings made to last.
fn uplink_game(seed: u32) -> World {
    let mut w = World::with_size(
        seed,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, &VAEL],
    );
    assert!(w.set_ai_seats([true, true]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

/// The ids of seat `team`'s buildings, sites included.
fn bldg_ids(w: &World, team: u8) -> Vec<Id> {
    w.bldgs
        .iter()
        .filter(|b| b.team == team)
        .map(|b| b.id)
        .collect()
}

/// Step `w` until seat ENEMY places a building it did not have (by 15:00 at the latest): its kind.
fn next_placed(w: &mut World) -> Option<BldgKind> {
    let had = bldg_ids(w, ENEMY);
    while w.time < 900.0 && !w.over {
        w.step();
        if let Some(b) = w
            .bldgs
            .iter()
            .find(|b| b.team == ENEMY && !had.contains(&b.id))
        {
            return Some(b.kind);
        }
    }
    None
}

#[test]
fn once_its_lab_stands_the_expedition_ai_s_next_building_is_its_uplink_and_again_when_it_falls() {
    // Stelian, Nov 27: "once its Lab stands, its next build is its Uplink, top priority", with no machine needed (four,
    // or its Portal placed, before), ahead of its supply, its factories, its towers and its natural; and when its Uplink
    // falls, raising it again comes first once more.
    for seed in [1, 2, 3, 4] {
        let mut w = uplink_game(seed);
        w.set_ai_instant(true); // Check the next decision, without a placement order waiting from before the loss.
        while w.time < 600.0 && !w.has_bldg(ENEMY, BldgKind::Loom) {
            w.step();
        }
        assert!(
            w.has_bldg(ENEMY, BldgKind::Loom),
            "seed {seed}: a Lab by 10:00"
        );
        let lab = w.time;
        assert_eq!(
            next_placed(&mut w),
            Some(BldgKind::Uplink),
            "seed {seed}: the next building after its Lab ({lab:.0} s)"
        );
        // (its Uplink up, then knocked down: the next building is an Uplink again)
        while w.time < 900.0 && !w.has_bldg(ENEMY, BldgKind::Uplink) {
            w.step();
        }
        let up = w
            .bldgs
            .iter()
            .find(|b| b.team == ENEMY && b.kind == BldgKind::Uplink && b.done)
            .map(|b| b.id)
            .unwrap_or_else(|| panic!("seed {seed}: its Uplink stands by 15:00"));
        run(&mut w, 30);
        w.damage(up, 1e9, None);
        assert!(w.bldg(up).is_none(), "seed {seed}: its Uplink fell");
        let fell = w.time;
        assert_eq!(
            next_placed(&mut w),
            Some(BldgKind::Uplink),
            "seed {seed}: the next building after its Uplink fell ({fell:.0} s)"
        );
    }
}

#[test]
fn the_expedition_ai_keeps_its_machines_home_until_its_uplink_stands_then_sends_them_with_a_wave() {
    // Stelian, Nov 27: until its Uplink stands, the AI keeps its machines inside its Data centers' areas (defense and
    // staging only: no wave takes them, they chase nothing out of it); its hired people go out as ever; once its Uplink
    // stands, its machines go with its waves. Four Rovers from the start, and no Lab let stand until 7:00 (so no Uplink):
    // until then no machine is in a wave or more than its weapon's reach and two tiles past its area, while its hired
    // people go out; after, by 15:00 a machine of a wave is out of the area, with the signal (its Uplink stands).
    for seed in [1, 2, 3] {
        let mut w = uplink_game(seed);
        // (the Expedition's level's own plan, no opening: an opening's first wave waits for its machine or its Rover,
        // which need the Lab this scene razes, Dec 1; the Kingdom's Castle watch, whose first push comes at 7:00)
        assert!(w.set_ai_openings(&[Some("Castle watch"), None]));
        assert!(w.set_ai_plans(&[None, Some(DIFF[1].for_people(VAEL.hq))]));
        let hq = w
            .bldgs
            .iter()
            .find(|b| b.team == ENEMY && b.kind == BldgKind::Conflux)
            .map(|b| (b.x, b.y))
            .unwrap();
        for k in 0..4 {
            w.make_unit(
                UnitKind::Monolith,
                ENEMY,
                hq.0 + 96.0,
                hq.1 + 32.0 * k as f64,
            );
        }
        w.recalc_supply(ENEMY);
        w.res[ENEMY as usize][0] += 1000;
        let mut hired_out = false;
        while w.time < 420.0 && !w.over {
            w.step();
            // (no Lab: none it starts is let stand)
            let labs: Vec<Id> = w
                .bldgs
                .iter()
                .filter(|b| b.team == ENEMY && b.kind == BldgKind::Loom)
                .map(|b| b.id)
                .collect();
            for b in labs {
                w.damage(b, 1e9, None);
            }
            if w.tick.is_multiple_of(15) {
                let wave = w.ai_wave_of(ENEMY).unwrap_or(&[]).to_vec();
                for u in w.units.iter().filter(|u| u.team == ENEMY) {
                    if needs_range(u.kind) {
                        assert!(
                            !wave.contains(&u.id),
                            "seed {seed}: a {:?} in a wave at {:.0} s with no Uplink",
                            u.kind,
                            w.time
                        );
                        let reach = u.kind.def().weapon.map_or(0.0, |w| w.range) + 2.0;
                        assert!(
                            w.in_area_by(ENEMY, u.x, u.y, reach),
                            "seed {seed}: a {:?} out of its area at {:.0} s with no Uplink",
                            u.kind,
                            w.time
                        );
                    } else if wave.contains(&u.id) && !w.in_area(ENEMY, u.x, u.y) {
                        hired_out = true;
                    }
                }
            }
        }
        assert!(
            hired_out,
            "seed {seed}: its hired people went out with a wave meanwhile"
        );
        let mut out = None;
        while w.time < 900.0 && !w.over && out.is_none() {
            w.step();
            if w.tick.is_multiple_of(30) {
                let wave = w.ai_wave_of(ENEMY).unwrap_or(&[]).to_vec();
                // (a wave of hired people alone falls at the foe's lasting buildings, where it would fight for ever)
                if !wave
                    .iter()
                    .any(|&id| w.unit(id).is_some_and(|u| needs_range(u.kind)))
                {
                    for &id in &wave {
                        w.damage(id, 1e9, None);
                    }
                    continue;
                }
                out = wave
                    .iter()
                    .filter_map(|&id| w.unit(id))
                    .find(|u| needs_range(u.kind) && !w.in_area(ENEMY, u.x, u.y))
                    .map(|u| (u.kind, w.time, w.has_signal(ENEMY, u.x, u.y)));
            }
        }
        let (kind, at, signal) =
            out.unwrap_or_else(|| panic!("seed {seed}: no machine of a wave out by 15:00"));
        assert!(
            signal,
            "seed {seed}: its {kind:?} out at {at:.0} s with the signal (its Uplink)"
        );
    }
}

#[test]
fn the_expedition_ai_keeps_one_uplink_at_home() {
    // One Uplink, in its base (Nov 27: the signal across the whole map; it raised forward ones by the foe before): the
    // Expedition's AI against the Kingdom's on 96x96, four Rovers and a Lab from the start, its foe's buildings made to
    // last. Within ten minutes an Uplink of its own stands, inside its Data centers' area, and it never has two.
    for seed in [1, 2, 3, 5, 6] {
        let mut w = World::with_size(
            seed,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS, &VAEL],
        );
        assert!(w.set_ai_seats([true, true]));
        let hq = w
            .bldgs
            .iter()
            .find(|b| b.team == ENEMY && b.kind == BldgKind::Conflux)
            .map(|b| (b.x, b.y))
            .unwrap();
        for k in 0..4 {
            w.make_unit(
                UnitKind::Monolith,
                ENEMY,
                hq.0 + 96.0,
                hq.1 + 32.0 * k as f64,
            );
        }
        w.recalc_supply(ENEMY);
        w.res[ENEMY as usize][0] += 1000;
        let (lx, ly) = spot_for(&w, ENEMY, BldgKind::Loom);
        w.make_building(BldgKind::Loom, ENEMY, lx, ly, true); // (the Uplink's requirement)
        for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
            (b.hp, b.maxhp) = (1e9, 1e9);
        }
        let mut home = None;
        while w.time < 600.0 && !w.over && home.is_none() {
            w.step();
            let ups: Vec<&endfall_sim::world::Bldg> = w
                .bldgs
                .iter()
                .filter(|b| b.team == ENEMY && b.kind == BldgKind::Uplink)
                .collect();
            assert!(ups.len() <= 1, "seed {seed}: one Uplink at a time");
            home = ups
                .first()
                .filter(|b| b.done)
                .map(|b| (b.x, b.y, w.in_area(ENEMY, b.x, b.y)));
        }
        let (x, y, inside) =
            home.unwrap_or_else(|| panic!("seed {seed}: no Uplink in ten minutes"));
        assert!(
            inside,
            "seed {seed}: its Uplink at home, in its area ({x}, {y})"
        );
        w.step();
        assert!(
            w.signal_everywhere(ENEMY),
            "seed {seed}: the signal everywhere"
        );
    }
}

/// A building's top-left tile.
struct Tile {
    tx: i32,
    ty: i32,
}

#[test]
fn expedition_buildings_go_up_only_inside_a_data_centers_area_even_with_an_uplink_and_never_go_offline()
 {
    // Stelian, Nov 15: every Expedition building but the Data center (its headquarters spacing only) and the Uplink
    // (anywhere explored) is placed only with its center inside its side's area; the Kingdom's anywhere. Since Nov 27
    // the area is the Data centers' alone: an Uplink standing places nothing. Placing only: a building whose area is lost
    // afterwards stands and works.
    for k in BLDG_KINDS {
        let free = k == BldgKind::Conflux || k == BldgKind::Uplink;
        assert_eq!(needs_area(VAEL.hq, k), !free, "{k:?}");
        assert!(
            !needs_area(HUMANS.hq, k),
            "{k:?}: the Kingdom's go anywhere"
        );
    }
    let mut w = lane();
    w.res[ENEMY as usize] = [20_000, 0];
    w.res[PLAYER as usize] = [20_000, 0];
    // Outside: in the lane, 31 tiles and more from the Data center, every one of them refused, and the order says so.
    let within = [
        BldgKind::Siphon,
        BldgKind::Substation,
        BldgKind::Spire,
        BldgKind::Kiln,
        BldgKind::Loom,
        BldgKind::Ward,
        BldgKind::Eclipse,
    ];
    for k in within {
        assert_eq!(
            w.place_refusal(k, 30, 38, ENEMY),
            Some(Refusal::Area),
            "{k:?} out of the area"
        );
    }
    let bot = w.make_unit(UnitKind::Lumen, ENEMY, px(30.0), px(44.0));
    assert_eq!(
        w.place_building(ENEMY, BldgKind::Substation, 30, 38, Some(bot)),
        Err("Build near a Data center".to_string())
    );
    assert_eq!(Refusal::Area.message(), "Build near a Data center");
    // The Kingdom's there: no such rule.
    assert_eq!(w.place_refusal(BldgKind::Depot, 30, 38, PLAYER), None);
    // Inside: by the Data center.
    let (tx, ty) = spot_for(&w, ENEMY, BldgKind::Substation);
    assert_eq!(w.place_refusal(BldgKind::Substation, tx, ty, ENEMY), None);
    // By its center, by exact distance: a 2x2 just inside the Data center's edge goes up, one a tile further out not.
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == ENEMY && b.kind == BldgKind::Conflux)
        .map(|b| (b.tx, b.ty))
        .map(|(tx, ty)| Tile { tx, ty })
        .unwrap();
    let edge = |w: &World, kind: BldgKind, tx: i32, ty: i32| {
        let d = kind.def();
        let (cx, cy) = (
            (tx as f64 + d.w as f64 / 2.0) * 32.0,
            (ty as f64 + d.h as f64 / 2.0) * 32.0,
        );
        w.in_area(ENEMY, cx, cy)
    };
    let mut ty_in = hq.ty;
    while edge(&w, BldgKind::Substation, hq.tx, ty_in + 1) {
        ty_in += 1;
    }
    assert!(
        edge(&w, BldgKind::Substation, hq.tx, ty_in)
            && !edge(&w, BldgKind::Substation, hq.tx, ty_in + 1)
    );
    for (y, ok) in [(ty_in, true), (ty_in + 1, false)] {
        let why = w.place_refusal(BldgKind::Substation, hq.tx, y, ENEMY);
        if ok {
            assert_ne!(why, Some(Refusal::Area), "just inside, at row {y}");
        } else {
            assert_eq!(why, Some(Refusal::Area), "just outside, at row {y}");
        }
    }
    // The Data center and the Uplink outside the area: allowed (anywhere explored).
    assert_eq!(w.place_refusal(BldgKind::Conflux, 22, 38, ENEMY), None);
    assert_eq!(w.place_refusal(BldgKind::Uplink, 20, 38, ENEMY), None);
    // An Uplink goes up out there and stands: still nothing else goes up by it, or anywhere out of the area.
    w.make_building(BldgKind::Loom, ENEMY, hq.tx - 4, hq.ty + 6, true);
    let up = w
        .place_building(ENEMY, BldgKind::Uplink, 20, 38, Some(bot))
        .expect("the Uplink out of the area");
    for _ in 0..90 * TPS {
        w.step();
        if w.bldg(up).is_some_and(|b| b.done) {
            break;
        }
    }
    assert!(w.bldg(up).unwrap().done, "the Uplink stands");
    w.step();
    assert!(w.signal_everywhere(ENEMY));
    for k in within {
        assert_eq!(
            w.place_refusal(k, 30, 38, ENEMY),
            Some(Refusal::Area),
            "{k:?}: refused even with an Uplink up"
        );
        assert_eq!(
            w.place_refusal(k, 23, 38, ENEMY),
            Some(Refusal::Area),
            "{k:?}: not by the Uplink either"
        );
    }
    // A new Data center out there brings its own area: buildings go up by it once it stands.
    let dc = w
        .place_building(ENEMY, BldgKind::Conflux, 30, 33, Some(bot))
        .expect("a Data center out of the area");
    assert_eq!(
        w.place_refusal(BldgKind::Siphon, 30, 38, ENEMY),
        Some(Refusal::Area),
        "a site gives no area"
    );
    for _ in 0..200 * TPS {
        w.step();
        if w.bldg(dc).is_some_and(|b| b.done) {
            break;
        }
    }
    assert!(w.bldg(dc).unwrap().done, "the new Data center stands");
    w.step();
    let post = w
        .place_building(ENEMY, BldgKind::Siphon, 30, 38, Some(bot))
        .expect("a Recruiting post in the new Data center's area");
    w.make_building(BldgKind::Substation, ENEMY, 26, 44, true);
    w.recalc_supply(ENEMY);
    for _ in 0..90 * TPS {
        w.step();
        if w.bldg(post).is_some_and(|b| b.done) {
            break;
        }
    }
    assert!(w.bldg(post).unwrap().done, "the post stands");
    let turbine = w
        .place_building(ENEMY, BldgKind::Spire, 34, 40, None)
        .expect("a Wind turbine in its area");
    // That Data center falls: the post and the turbine site stay, the post still hires, the turbine is still built and
    // pays.
    w.damage(dc, 1e9, None);
    w.step();
    assert!(
        !w.in_area(ENEMY, px(31.0), px(39.0)),
        "the post is out of the area now"
    );
    assert_eq!(
        w.place_refusal(BldgKind::Siphon, 26, 38, ENEMY),
        Some(Refusal::Area)
    );
    let bot2 = w.make_unit(UnitKind::Lumen, ENEMY, px(34.0), px(43.0));
    w.start_build(bot2, turbine);
    let before = count(&w, ENEMY, UnitKind::Prism);
    w.queue_unit(post, UnitKind::Prism)
        .expect("the post hires out of the area");
    run(&mut w, 60);
    assert!(w.bldg(post).is_some(), "the post stands");
    assert_eq!(
        count(&w, ENEMY, UnitKind::Prism),
        before + 1,
        "and hired its Sellsword"
    );
    assert!(
        w.bldg(turbine).is_some_and(|b| b.done),
        "the turbine site was finished out of the area"
    );
    let e0 = w.res[ENEMY as usize][0];
    run(&mut w, 60);
    assert!(w.res[ENEMY as usize][0] > e0, "and it pays");
}
