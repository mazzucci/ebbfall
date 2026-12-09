//! Crews at the knee (phase 4, Dec 9, `Spend::mine_crew`, ai/crews.rs): Hard trains its workers for each mine its bases
//! work (11 Villagers or 9 Bots a mine: 448 gold a minute at most, a worker past that adding next to nothing, measured on
//! the menu maps) and spreads them so each mine has its crew; a base at saturation once every mine it works has its crew.
//! Easy and Medium keep their head counts.

use super::common::*;

/// Seat 1, an AI of `level` playing `people`, against an idle seat 0 of the other people whose buildings never fall, on
/// 96x96.
fn scene(seed: u32, level: usize, people: &'static Faction) -> World {
    let foe: &'static Faction = if std::ptr::eq(people, &HUMANS) {
        &VAEL
    } else {
        &HUMANS
    };
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[foe, people],
    );
    assert!(w.set_ai_seats([false, true]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

fn run_to(w: &mut World, t: f64) {
    while w.time < t {
        w.step();
        w.events.clear();
    }
}

/// Workers of `team` gathering each mine within 12 tiles of one of its finished headquarters (map order).
fn crews(w: &World, team: u8) -> Vec<usize> {
    let hqs: Vec<(f64, f64)> = w
        .bldgs
        .iter()
        .filter(|b| b.team == team && b.kind.def().hq && b.done)
        .map(|b| (b.x, b.y))
        .collect();
    w.map
        .nodes
        .iter()
        .filter(|n| {
            n.amount > 0
                && hqs
                    .iter()
                    .any(|&(x, y)| (n.x - x).hypot(n.y - y) < 12.0 * TILE)
        })
        .map(|n| {
            w.units
                .iter()
                .filter(|u| {
                    u.team == team && matches!(u.task, Task::Gather { node, .. } if node == n.id)
                })
                .count()
        })
        .collect()
}

#[test]
fn easy_and_medium_keep_their_head_counts_and_hard_crews_at_the_knee() {
    for level in [0, 1] {
        for f in [&HUMANS, &VAEL] {
            let sp = DIFF[level].for_people(f.hq).spend;
            assert_eq!(
                (sp.mine_crew, sp.base_at_knee, sp.site_mine),
                (0, 0.0, 0.0),
                "{level} {}",
                f.name
            );
        }
    }
    assert_eq!(
        DIFF[2].for_people(HUMANS.hq).spend.mine_crew,
        11,
        "11 Villagers a mine"
    );
    assert_eq!(
        DIFF[2].for_people(VAEL.hq).spend.mine_crew,
        9,
        "9 Bots a mine"
    );
}

#[test]
fn hard_trains_one_mine_s_crew_on_one_base_and_spreads_two_bases_crews() {
    for (f, crew) in [(&HUMANS, 11), (&VAEL, 9)] {
        let mut w = scene(3, 2, f);
        // (one base: its crew and its builder's spare, not the 13 Villagers or 11 Bots of the levels' crews)
        let mut most = 0;
        while w.time < 600.0
            && !w
                .bldgs
                .iter()
                .any(|b| b.team == ENEMY && b.kind.def().hq && b.id > 0 && !b.done && w.time > 0.0)
        {
            w.step();
            w.events.clear();
            most = most.max(harvesters(&w, ENEMY).len());
        }
        assert!(most <= crew + 1, "{}: {most} workers on one base", f.name);
        assert!(most >= crew, "{}: its crew trained ({most})", f.name);
        // (its second base standing, two minutes on: each mine its crew, give or take one on its way)
        let stood = (0..30 * 600)
            .find(|_| {
                w.step();
                w.events.clear();
                w.bldgs
                    .iter()
                    .filter(|b| b.team == ENEMY && b.kind.def().hq && b.done)
                    .count()
                    >= 2
            })
            .map(|_| w.time)
            .unwrap_or_else(|| panic!("{}: a second base by 20:00", f.name));
        run_to(&mut w, stood + 120.0);
        let c = crews(&w, ENEMY);
        assert!(c.len() >= 2, "{}: two mines worked: {c:?}", f.name);
        assert!(
            c.iter().all(|&n| n + 2 >= crew && n <= crew + 1),
            "{}: {c:?}",
            f.name
        );
    }
}

#[test]
fn a_plan_s_workers_keep_their_meaning_over_hard_s_crews() {
    let plan = Plan::parse("1.w14", &HUMANS, PlanAt::Start).unwrap().plan;
    let d = plan.apply(DIFF[2].for_people(HUMANS.hq));
    assert_eq!((d.harv, d.spend.mine_crew), (14, 0), "its own head count");
}
