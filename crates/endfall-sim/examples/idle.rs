//! Easy against an idle opponent (a person who does nothing): does the idle side lose before 30:00? Per people, size.
use endfall_sim::data::*;
use endfall_sim::map::{MapKind, MapSize};
use endfall_sim::world::World;
fn main() {
    let seeds: u32 = std::env::args()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(8);
    for size in [96, 128] {
        for (ai_f, idle_f) in [
            (&HUMANS, &HUMANS),
            (&HUMANS, &VAEL),
            (&VAEL, &HUMANS),
            (&VAEL, &VAEL),
        ] {
            let mut ends = Vec::new();
            for seed in 1..=seeds {
                let mut w = World::with_size(
                    seed,
                    0,
                    MapKind::Standard,
                    MapSize::square(size),
                    0,
                    &[idle_f, ai_f],
                );
                assert!(w.set_ai_seats([false, true]));
                while w.winner < 0 && w.time < 1800.0 {
                    w.step();
                    w.events.clear();
                }
                ends.push(if w.winner == 1 { Some(w.time) } else { None });
            }
            let won: Vec<f64> = ends.iter().flatten().copied().collect();
            let mut s = won.clone();
            s.sort_by(|a, b| a.total_cmp(b));
            let med = if s.is_empty() { 0.0 } else { s[s.len() / 2] };
            println!(
                "{size} Easy {} vs idle {}: idle lost {}/{} median {}:{:02}",
                ai_f.name,
                idle_f.name,
                won.len(),
                ends.len(),
                (med as i32) / 60,
                (med as i32) % 60
            );
        }
    }
}
