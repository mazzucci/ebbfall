// Observe the real queue after each tick.
use endfall_sim::data::{BldgKind, HUMANS, UnitKind, VAEL};
use endfall_sim::map::{MapKind, MapSize};
use endfall_sim::world::World;

pub fn run() {
    for seed in 1..=3 {
        if !endfall_lab::measure::feasible(MapKind::Standard, 96, seed, 0) {
            continue;
        }
        let mut w = World::with_size(
            seed,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS, &VAEL],
        );
        assert!(w.set_ai_seats([false, true]));
        assert!(w.set_ai_openings(&[None, Some("Portal")]));
        // A Rover can lead the first wave. Keep the idle opponent's HQ standing
        // so that a quick win cannot end observation before the next purchase.
        for hq in w
            .bldgs
            .iter_mut()
            .filter(|b| b.team == 0 && b.kind.def().hq)
        {
            (hq.hp, hq.maxhp) = (1e9, 1e9);
        }
        let mut finished = None;
        let mut queued = None;
        while w.winner < 0 && w.time < 25.0 * 60.0 && queued.is_none() {
            w.step();
            w.events.clear();
            for b in &w.bldgs {
                if b.team == 1 && b.kind == BldgKind::Eclipse && b.done {
                    finished.get_or_insert(w.time as u32);
                    if b.queued_kinds().any(|q| *q == UnitKind::Umbra) {
                        queued = Some(w.time as u32);
                    }
                }
            }
        }
        let finished =
            finished.unwrap_or_else(|| panic!("seed {seed}: no finished Portal by 25:00"));
        let queued = queued.unwrap_or_else(|| panic!("seed {seed}: no Android queued by 25:00"));
        println!("seed {seed}: Portal finished at {finished} s, Android queued at {queued} s");
    }
}
