//! The gathering round never freezes: workers stopped on their way, units holding along a headquarters' side (the
//! seat's own, an ally's, deployed Cannons) or an idle crowd there never keep the others from their mine and drop-off
//! (`World::reach_work`, `WORK_PATIENCE`); a headquarters ringed by buildings is reached through the gap.

use super::common::*;

/// The gold `seat` banks from 20 s to 80 s from now.
fn minute(w: &mut World, seat: u8) -> i32 {
    run(w, 20);
    let before = w.res[seat as usize][0];
    run(w, 60);
    w.res[seat as usize][0] - before
}

/// The side of `seat`'s headquarters its starting workers' mine faces: the point of it nearest the mine, the way out
/// from there toward the mine (a unit vector) and whether the point lies on a side running along x (top or bottom).
fn facing_side(w: &World, seat: u8) -> ((f64, f64), (f64, f64), bool) {
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == seat && b.kind.def().hq)
        .expect("a headquarters");
    let node = harvesters(w, seat)
        .into_iter()
        .find_map(|h| gather_node(w, h))
        .expect("a worker on its round");
    let n = w.map.node(node).unwrap();
    let aim = hq.geo().aim_point(n.x, n.y);
    let (dx, dy) = (n.x - aim.0, n.y - aim.1);
    let d = dx.hypot(dy);
    let along_x = aim.0 > hq.tx as f64 * TILE && aim.0 < (hq.tx + hq.kind.def().w) as f64 * TILE;
    (aim, (dx / d, dy / d), along_x)
}

/// `rows` rows of `2 n + 1` units of `kind` for `team` along `seat`'s headquarters' side facing its mine, the first
/// just clear of the wall, `gap` px apart; holding with `hold`.
fn line_along(
    w: &mut World,
    seat: u8,
    team: u8,
    kind: UnitKind,
    (rows, n, gap): (usize, i32, f64),
    hold: bool,
) {
    let (aim, (ux, uy), along_x) = facing_side(w, seat);
    for row in 0..rows {
        let out = kind.def().r + 2.0 + row as f64 * gap;
        let (bx, by) = (aim.0 + ux * out, aim.1 + uy * out);
        for k in -n..=n {
            let off = k as f64 * gap + if row % 2 == 1 { gap / 2.0 } else { 0.0 };
            let (x, y) = if along_x {
                (bx + off, by)
            } else {
                (bx, by + off)
            };
            let id = w.make_unit(kind, team, x, y);
            if hold {
                w.hold_unit(id);
            }
        }
    }
    w.recalc_supply(team);
}

/// Two against two on 96x96 (seats 0 and 1 against 2 and 3), the Kingdom everywhere, nobody playing.
fn allies(seed: u32) -> World {
    let mut w = World::with_size(
        seed,
        1,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS; 4],
    );
    assert!(w.set_teams(&[0, 0, 1, 1]));
    w.disable_ai();
    w
}

#[test]
fn two_workers_stopped_on_their_way_never_freeze_the_others_round() {
    // The report (Dec 15): on seed 132 the mine lies straight north of the Castle, and the four starting workers walk
    // one line to it. Two stopped on their way stood in it; the other two, coming home loaded, pushed them straight
    // back (never aside) against the Castle's wall and stood a body short of it for good, carrying gold that never
    // came in. Seed 5 has its mine straight west. Any two stopped, either people: the other two keep bringing gold.
    for seed in [132, 5] {
        for vael in [false, true] {
            let fresh = || if vael { rich_vael(seed) } else { rich(seed) };
            let hs = harvesters(&fresh(), PLAYER);
            assert_eq!(hs.len(), 4);
            for a in 0..4 {
                for b in a + 1..4 {
                    let mut w = fresh();
                    for _ in 0..30 {
                        w.step(); // (a second on their way)
                    }
                    w.stop_unit(hs[a]);
                    w.stop_unit(hs[b]);
                    let got = minute(&mut w, PLAYER);
                    // (two workers bring about 84 gold a minute on the Kingdom, 108 energy on the Expedition)
                    let least = if vael { 90 } else { 70 };
                    let who =
                        format!("seed {seed}, Expedition {vael}, workers {a} and {b} stopped");
                    assert!(got >= least, "{who}: {got} in a minute, at least {least}");
                    for h in [hs[a], hs[b]] {
                        assert_eq!(
                            w.unit(h).unwrap().task,
                            Task::Idle,
                            "{who}: the stopped stay idle"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn units_holding_along_the_headquarters_never_freeze_the_round() {
    // A line on hold along the side the workers come home to (the seat's own, an ally's) or a few Cannons set up
    // there: firm, never pushed, and a worker at its work does not pass them. Workers held up that close deliver from
    // where they stand; a slower round, never a stopped one (before Dec 15, all four stood there loaded for good).
    for seed in [1, 8, 13] {
        let base = minute(&mut rich(seed), PLAYER);
        let mut own = rich(seed);
        line_along(
            &mut own,
            PLAYER,
            PLAYER,
            UnitKind::Trooper,
            (1, 3, 22.0),
            true,
        );
        let mut cannons = rich(seed);
        line_along(
            &mut cannons,
            PLAYER,
            PLAYER,
            UnitKind::SiegeTank,
            (1, 2, 30.0),
            false,
        );
        let mut ally = allies(seed);
        let ally_base = minute(&mut allies(seed), PLAYER);
        line_along(&mut ally, PLAYER, 1, UnitKind::Trooper, (1, 3, 22.0), true);
        let mut vael = rich_vael(seed);
        let vael_base = minute(&mut rich_vael(seed), PLAYER);
        line_along(
            &mut vael,
            PLAYER,
            PLAYER,
            UnitKind::Prism,
            (1, 3, 24.0),
            true,
        );
        for (what, mut w, base) in [
            ("its own Troopers", own, base),
            ("its own Cannons", cannons, base),
            ("an ally's Troopers", ally, ally_base),
            ("its own Sellswords, the Expedition", vael, vael_base),
        ] {
            let got = minute(&mut w, PLAYER);
            assert!(
                got * 5 >= base * 4,
                "seed {seed}, {what} along the side: {got} in a minute, {base} without them"
            );
        }
    }
}

#[test]
fn an_idle_crowd_by_the_headquarters_never_freezes_the_round() {
    // Twenty-one idle Troopers packed against the side the workers come home to: pushed aside, they cost nothing.
    for seed in [1, 8, 132] {
        let base = minute(&mut rich(seed), PLAYER);
        let mut w = rich(seed);
        line_along(
            &mut w,
            PLAYER,
            PLAYER,
            UnitKind::Trooper,
            (3, 3, 24.0),
            false,
        );
        let got = minute(&mut w, PLAYER);
        assert!(
            got * 10 >= base * 9,
            "seed {seed}: {got} in a minute, {base} without the crowd"
        );
    }
}

#[test]
fn a_headquarters_ringed_by_buildings_is_reached_through_the_gap() {
    // Cottages wall the Castle in on every side but a two-tile gap on the side away from the mine: the workers walk
    // round to it, a longer round, never a stopped one.
    let cottage = BldgKind::Depot;
    assert_eq!((cottage.def().w, cottage.def().h), (2, 2));
    for seed in [1, 2, 9] {
        let base = minute(&mut rich(seed), PLAYER);
        let mut w = rich(seed);
        let (_, (ux, uy), along_x) = facing_side(&w, PLAYER);
        let (tx, ty) = core(&w, PLAYER);
        let hq = BldgKind::Core.def();
        let (cw, ch) = (hq.w, hq.h);
        // the gap: the third and fourth tiles of the side opposite the mine
        let gap = |x: i32, y: i32| {
            if along_x {
                let far_y = if uy < 0.0 { ty + ch } else { ty - 2 };
                y == far_y && x == tx + 2
            } else {
                let far_x = if ux < 0.0 { tx + cw } else { tx - 2 };
                x == far_x && y == ty + 2
            }
        };
        let mut ring = Vec::new();
        for x in (tx - 2..=tx + cw).step_by(2) {
            ring.push((x, ty - 2));
            ring.push((x, ty + ch));
        }
        for y in (ty..ty + ch).step_by(2) {
            ring.push((tx - 2, y));
            ring.push((tx + cw, y));
        }
        for (x, y) in ring.into_iter().filter(|&(x, y)| !gap(x, y)) {
            w.make_building(cottage, PLAYER, x, y, true);
        }
        let got = minute(&mut w, PLAYER);
        assert!(
            got * 4 >= base,
            "seed {seed}: {got} in a minute, {base} with no ring"
        );
    }
}

/// The seat's Castle walled in by a ring one tile wide flush against it (rock, or with `deep` deep water at high
/// tide), its workers stopped, and one of them, loaded, set down 10 px outside the ring on the side away from the
/// mine and sent home: whether it banked its load within 15 s.
fn banks_through_a_ring(seed: u32, deep: bool) -> bool {
    let mut w = rich(seed);
    let (_, (ux, uy), along_x) = facing_side(&w, PLAYER);
    let node = harvesters(&w, PLAYER)
        .into_iter()
        .find_map(|h| gather_node(&w, h))
        .unwrap();
    let hs = harvesters(&w, PLAYER);
    for &h in &hs {
        w.stop_unit(h);
    }
    let (tx, ty) = core(&w, PLAYER);
    let hq = BldgKind::Core.def();
    for y in ty - 1..=ty + hq.h {
        for x in tx - 1..=tx + hq.w {
            if (tx..tx + hq.w).contains(&x) && (ty..ty + hq.h).contains(&y) {
                continue;
            }
            let i = w.map.idx(x, y);
            if deep {
                w.map.height[i] = WATER_HIGH - 2;
            } else {
                w.map.rock[i] = 1;
            }
        }
    }
    assert_eq!(w.water, WATER_HIGH, "high water");
    let foot = w.foot(UnitKind::Harvester);
    assert!(!w.map.passable(foot, tx - 1, ty - 1), "the ring is a wall");
    // 10 px out from the ring's outer edge, in the middle of the side away from the mine
    let (cx, cy) = (
        (tx as f64 + hq.w as f64 / 2.0) * TILE,
        (ty as f64 + hq.h as f64 / 2.0) * TILE,
    );
    let (x, y) = if along_x {
        let half = hq.h as f64 / 2.0 * TILE + TILE + 10.0;
        (cx, cy - uy.signum() * half)
    } else {
        let half = hq.w as f64 / 2.0 * TILE + TILE + 10.0;
        (cx - ux.signum() * half, cy)
    };
    let v = hs[0];
    {
        let u = w.units.iter_mut().find(|u| u.id == v).unwrap();
        (u.x, u.y, u.carry) = (x, y, 7);
    }
    assert!(w.start_gather(v, node));
    let bank = w.res[PLAYER as usize][0];
    run(&mut w, 15);
    w.res[PLAYER as usize][0] != bank
}

#[test]
fn a_worker_never_banks_through_ground_it_may_not_walk() {
    // A worker held up near its drop-off delivers from where it stands only when units hold it up: a sliver of rock or
    // a strip of deep water at high tide between it and the wall is no crowd (the review of Dec 15: on seed 1 a loaded
    // Villager 10 px outside a one-tile rock ring round its Castle banked its load within 10 s).
    for seed in [1, 2] {
        assert!(
            !banks_through_a_ring(seed, false),
            "seed {seed}: through a ring of rock"
        );
        assert!(
            !banks_through_a_ring(seed, true),
            "seed {seed}: through deep water at high tide"
        );
    }
}
