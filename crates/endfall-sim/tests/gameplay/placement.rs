//! The AI places its buildings clear of its own crowds (`Diff::clear_crowds`, Hard): a site with three or more of its own
//! ground units on it or its walkway ring is passed over. Since Dec 2 Hard's Expedition draws an opening, and at seed 17
//! its Four sellswords placed a Wind turbine under nine queueing Bots at 3:56: they jammed, reversing for seconds.

use super::common::*;

/// Its own ground units on a site's footprint or its walkway ring (one tile round it) as the site appears.
fn crowd_on(w: &World, team: u8, tx: i32, ty: i32, bw: i32, bh: i32) -> usize {
    let (x0, y0) = ((tx - 1) as f64 * TILE, (ty - 1) as f64 * TILE);
    let (x1, y1) = ((tx + bw + 1) as f64 * TILE, (ty + bh + 1) as f64 * TILE);
    w.units
        .iter()
        .filter(|u| u.team == team && !u.kind.def().air)
        .filter(|u| u.x >= x0 && u.x < x1 && u.y >= y0 && u.y < y1)
        .count()
}

/// Seat 1, the Expedition at `level` (its drawn opening), against an idle Kingdom player for its first eight minutes:
/// the most of its own ground units any site of its stood on as it was placed (the builder walking there aside: the
/// site is seen the tick it is placed).
fn most_on_a_site(seed: u32, level: usize) -> usize {
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::DEFAULT,
        0,
        &[&HUMANS, &VAEL],
    );
    let mut seen: Vec<Id> = w.bldgs.iter().map(|b| b.id).collect();
    let mut most = 0;
    while w.time < 480.0 && w.winner < 0 {
        w.step();
        w.events.clear();
        for b in w
            .bldgs
            .iter()
            .filter(|b| b.team == ENEMY && !seen.contains(&b.id))
        {
            most = most.max(crowd_on(&w, ENEMY, b.tx, b.ty, b.w, b.h));
        }
        seen = w.bldgs.iter().map(|b| b.id).collect();
    }
    most
}

#[test]
fn hard_places_no_building_on_a_crowd_of_its_own_units() {
    assert!(DIFF[2].clear_crowds, "Hard keeps clear of its crowds");
    assert!(
        !DIFF[0].clear_crowds && !DIFF[1].clear_crowds,
        "Easy and Medium place as before"
    );
    // (seed 17: the Four sellswords' turbine under nine Bots before the fix)
    for seed in [3, 17] {
        let most = most_on_a_site(seed, 2);
        assert!(
            most < 3,
            "seed {seed}: a site placed on {most} of its own units"
        );
    }
}
