//! The Expedition's first eight minutes (`npm run lab -- early`): the report's games (its cells' seeds, both seatings)
//! played to 8:00, each seat's bank, workers, army worth, buildings and gold mined at 2, 4, 6 and 8 minutes, and where
//! the Expedition's bank floats: every half second, its bank counted against what its AI's last turn did with its gold
//! (`SpendNote`: saving, a price held back, its factories busy, short of places, with nothing to train). Read between
//! ticks only.

use crate::batch::{LEVELS, TPS};
use crate::waves::army_of;
use endfall_sim::data::{FACTIONS, VAEL};
use endfall_sim::map::{MapKind, MapSize};
use endfall_sim::world::World;
use std::fmt::Write;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

/// The minutes sampled.
const AT: [u32; 4] = [2, 4, 6, 8];
/// Why a bank floats, in the order a sample is put down to the first that holds.
const WHY: [&str; 9] = [
    "saving",
    "held for a building",
    "held for the gate's elite",
    "short of places",
    "every factory busy",
    "nothing to train",
    "no factory",
    "orders in the hands",
    "other",
];

/// One seat at one minute.
#[derive(Clone, Copy, Default)]
struct At {
    bank: f64,
    workers: f64,
    army: f64,
    bldgs: f64,
    mined: f64,
}

/// One game's record.
struct Game {
    level: usize,
    size: i32,
    opening: &'static str,
    /// [Expedition, Kingdom] at each of `AT`.
    at: [[At; 2]; 4],
    /// The Expedition's bank-seconds by `WHY`, per two-minute window.
    why: [[f64; 9]; 4],
    /// Its first wave's time (s) and its worth then, the Kingdom's army worth then.
    first: Option<(f64, f64, f64)>,
    /// Why its first wave went (`LaunchWhy`, its wave's own `WaveWhy`).
    first_why: String,
}

fn seat_at(w: &World, seat: u8) -> At {
    let mine = |f: &dyn Fn(&endfall_sim::world::Bldg) -> bool| {
        w.bldgs
            .iter()
            .filter(|b| b.team == seat && !b.kind.def().hq && f(b))
            .map(|b| b.kind.def().cost[0] as f64)
            .sum::<f64>()
    };
    At {
        bank: w.res[seat as usize][0] as f64,
        workers: w
            .units
            .iter()
            .filter(|u| u.team == seat && u.kind.def().worker)
            .count() as f64,
        army: army_of(w, |x| x == seat as usize),
        bldgs: mine(&|_| true),
        mined: w.ledger.get(seat as usize).map_or(0, |l| l.mined[0]) as f64,
    }
}

fn why_of(w: &World, seat: u8) -> usize {
    let Some(n) = w.ai_notes(seat).map(|n| n.spend) else {
        return 8;
    };
    if n.saving {
        0
    } else if n.held > 0 && n.gate_hold > 0 {
        2
    } else if n.held > 0 || (n.build_hold > 0 && !n.placed) {
        1
    } else if n.no_room > 0 && n.queued == 0 {
        3
    } else if n.factories > 0 && n.busy + n.nothing == n.factories && n.busy > 0 {
        4
    } else if n.factories > 0 && n.nothing == n.factories {
        5
    } else if n.factories == 0 {
        6
    } else if n.queued > 0 {
        7
    } else {
        8
    }
}

fn play(level: usize, size: i32, seed: u32, exp_seat: u8) -> Game {
    let factions = if exp_seat == 0 {
        [&VAEL, FACTIONS[0]]
    } else {
        [FACTIONS[0], &VAEL]
    };
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::square(size),
        0,
        &factions,
    );
    assert!(w.set_diffs(&[level as u8, level as u8]));
    assert!(w.set_ai_seats([true, true]));
    let k = 1 - exp_seat;
    let mut g = Game {
        level,
        size,
        opening: "-",
        at: [[At::default(); 2]; 4],
        why: [[0.0; 9]; 4],
        first: None,
        first_why: String::new(),
    };
    let end = 8 * 60 * TPS;
    let mut tick = 0;
    while w.winner < 0 && tick < end {
        w.step();
        tick += 1;
        w.events.clear();
        if tick % 15 == 0 {
            let win = ((tick - 1) / (120 * TPS)) as usize;
            let bank = w.res[exp_seat as usize][0] as f64;
            g.why[win.min(3)][why_of(&w, exp_seat)] += bank * 0.5;
        }
        if g.first.is_none() && w.ai_wave_of(exp_seat).is_some() {
            let worth = w.ai_launch_check(exp_seat).map_or(0.0, |c| c.mine);
            g.first = Some((w.time, worth, army_of(&w, |x| x == k as usize)));
            g.first_why = format!(
                "{:?}/{:?}",
                w.ai_launch_check(exp_seat).map(|c| c.why),
                w.ai_notes(exp_seat).and_then(|n| n.left).map(|l| l.0)
            );
        }
        if tick % (120 * TPS) == 0 {
            let i = (tick / (120 * TPS) - 1) as usize;
            g.at[i] = [seat_at(&w, exp_seat), seat_at(&w, k)];
        }
    }
    g.opening = w.ai_opening(exp_seat).unwrap_or("-");
    g
}

/// The early report for `levels` on `sizes`, seeds `first..first + seeds`, both seatings.
pub fn early(levels: &[usize], sizes: &[i32], first: u32, seeds: u32, threads: usize) -> String {
    let jobs: Vec<(usize, i32, u32, u8)> = levels
        .iter()
        .flat_map(|&l| {
            sizes.iter().flat_map(move |&s| {
                (first..first + seeds).flat_map(move |seed| [0u8, 1].map(|e| (l, s, seed, e)))
            })
        })
        .filter(|&(_, s, seed, _)| crate::measure::feasible(MapKind::Standard, s, seed, 0))
        .collect();
    let slots: Vec<Mutex<Option<Game>>> = jobs.iter().map(|_| Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..threads.max(1) {
            scope.spawn(|| {
                loop {
                    let k = next.fetch_add(1, Ordering::SeqCst);
                    let Some(&(l, s, seed, e)) = jobs.get(k) else {
                        break;
                    };
                    *slots[k].lock().unwrap() = Some(play(l, s, seed, e));
                }
            });
        }
    });
    let games: Vec<Game> = slots
        .into_iter()
        .map(|s| s.into_inner().unwrap().unwrap())
        .collect();
    let mut out = String::new();
    for &l in levels {
        for &s in sizes {
            let mut groups: Vec<&'static str> = vec!["all"];
            for g in games.iter().filter(|g| g.level == l && g.size == s) {
                if !groups.contains(&g.opening) {
                    groups.push(g.opening);
                }
            }
            for name in groups {
                let gs: Vec<&Game> = games
                    .iter()
                    .filter(|g| {
                        g.level == l && g.size == s && (name == "all" || g.opening == name)
                    })
                    .collect();
                if gs.is_empty() {
                    continue;
                }
                let n = gs.len() as f64;
                let _ = writeln!(
                    out,
                    "\n## {} {s}: the Expedition's {name} ({} games)\n",
                    LEVELS[l],
                    gs.len()
                );
                let _ = writeln!(
                    out,
                    "| min | Exp bank | Exp workers | Exp army | Exp bldgs | Exp mined | K bank | K workers | K army | K bldgs | K mined |"
                );
                let _ = writeln!(out, "|---|---|---|---|---|---|---|---|---|---|---|");
                for (i, m) in AT.iter().enumerate() {
                    let mean = |f: &dyn Fn(&At) -> f64, side: usize| {
                        gs.iter().map(|g| f(&g.at[i][side])).sum::<f64>() / n
                    };
                    let row: Vec<String> = (0..2)
                        .flat_map(|side| {
                            [
                                mean(&|a| a.bank, side),
                                mean(&|a| a.workers, side),
                                mean(&|a| a.army, side),
                                mean(&|a| a.bldgs, side),
                                mean(&|a| a.mined, side),
                            ]
                        })
                        .map(|v| format!("{v:.0}"))
                        .collect();
                    let _ = writeln!(out, "| {m}:00 | {} |", row.join(" | "));
                }
                let _ = writeln!(
                    out,
                    "\nThe Expedition's mean bank over each window, by why (gold):\n"
                );
                let _ = writeln!(out, "| why | 0-2 | 2-4 | 4-6 | 6-8 |");
                let _ = writeln!(out, "|---|---|---|---|---|");
                for (j, why) in WHY.iter().enumerate() {
                    let cells: Vec<String> = (0..4)
                        .map(|win| {
                            let v = gs.iter().map(|g| g.why[win][j]).sum::<f64>() / n / 120.0;
                            format!("{v:.0}")
                        })
                        .collect();
                    let _ = writeln!(out, "| {why} | {} |", cells.join(" | "));
                }
                let firsts: Vec<(f64, f64, f64)> = gs.iter().filter_map(|g| g.first).collect();
                if !firsts.is_empty() {
                    let k = firsts.len() as f64;
                    let _ = writeln!(
                        out,
                        "\nFirst wave by 8:00 in {} of {}: mean at {:.0} s, its worth {:.0}, the Kingdom's army then {:.0}",
                        firsts.len(),
                        gs.len(),
                        firsts.iter().map(|f| f.0).sum::<f64>() / k,
                        firsts.iter().map(|f| f.1).sum::<f64>() / k,
                        firsts.iter().map(|f| f.2).sum::<f64>() / k,
                    );
                    let mut whys: Vec<(String, usize)> = Vec::new();
                    for g in gs.iter().filter(|g| g.first.is_some()) {
                        match whys.iter_mut().find(|w| w.0 == g.first_why) {
                            Some(w) => w.1 += 1,
                            None => whys.push((g.first_why.clone(), 1)),
                        }
                    }
                    let whys: Vec<String> = whys.iter().map(|(w, n)| format!("{w} {n}")).collect();
                    let _ = writeln!(out, "Why it went: {}", whys.join(", "));
                }
            }
        }
    }
    out
}
