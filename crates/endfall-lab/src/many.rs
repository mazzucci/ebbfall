//! Seeded many-seat matches on the named lobby maps. Each idle game has an all-computer control.
use crate::{batch::TPS, plans::play_jobs, trace};
use endfall_sim::{map::MapKind, summary::Summary};
use std::time::Instant;

mod metrics;
mod report;
#[cfg(test)]
mod tests;

use metrics::{Completion, FirstWave, Reinforcements, Responses, Timing, Waves};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Format {
    Ffa8,
    Teams2v2,
    Teams4v4,
    Idle,
}

impl Format {
    pub const ALL: [Self; 4] = [Self::Ffa8, Self::Teams2v2, Self::Teams4v4, Self::Idle];

    pub fn name(self) -> &'static str {
        match self {
            Self::Ffa8 => "ffa8",
            Self::Teams2v2 => "teams2v2",
            Self::Teams4v4 => "teams4v4",
            Self::Idle => "idle",
        }
    }

    fn seats(self) -> usize {
        if self == Self::Teams2v2 { 4 } else { 8 }
    }
}

#[derive(Clone, Copy)]
struct Map {
    name: &'static str,
    seed: u32,
    kind: MapKind,
}

impl Map {
    const fn new(name: &'static str, seed: u32, kind: MapKind) -> Self {
        Self { name, seed, kind }
    }
}

// The fixed map catalogue in src/client/maps.js. Batch seeds vary the game on each layout.
const FOUR: [Map; 3] = [
    Map::new("Dust Quarter", 1291, MapKind::Standard),
    Map::new("Gold Crown", 2940, MapKind::DeepFields),
    Map::new("Long Steppe", 1582, MapKind::OpenPlains),
];
const EIGHT: [Map; 3] = [
    Map::new("Gray Warrens", 2, MapKind::Labyrinth),
    Map::new("Iron Compass", 5, MapKind::Standard),
    Map::new("Sunken Court", 9, MapKind::OpenPlains),
];

pub struct Batch {
    pub formats: Vec<Format>,
    pub levels: Vec<usize>,
    pub mixed: bool,
    pub peoples: Vec<usize>,
    pub seed_start: u32,
    pub seeds: u32,
    pub cap_min: u32,
    pub response_seconds: u32,
}

impl Default for Batch {
    fn default() -> Self {
        Self {
            formats: Format::ALL.to_vec(),
            levels: vec![0, 1, 2],
            mixed: false,
            peoples: vec![0, 1],
            seed_start: 1,
            seeds: 10,
            cap_min: 45,
            response_seconds: 30,
        }
    }
}

#[derive(Clone)]
struct Cell {
    format: Format,
    map: Map,
    levels: Vec<usize>,
    peoples: Vec<usize>,
}

impl Cell {
    fn setup(&self, seed: u32, idle: bool) -> trace::Setup {
        let n = self.format.seats();
        let team_size = if self.format == Format::Ffa8 {
            1
        } else {
            n / 2
        };
        let teams = (0..n).map(|seat| (seat / team_size) as u8).collect();
        let mut mask = vec![true; n];
        let index = seed.saturating_sub(1);
        if idle {
            mask[index as usize % n] = false;
        }
        trace::Setup {
            size: if n == 4 { 96 } else { 128 },
            map: self.map.kind,
            seed: self.map.seed,
            // Rotate the focal seat within the teams every seed, and the teams on the map every circuit.
            side: (index / n as u32) % n as u32,
            teams: Some(teams),
            ai_mask: Some(mask),
            races: self.peoples.iter().copied().cycle().take(n).collect(),
            levels: self.levels.iter().copied().cycle().take(n).collect(),
            plans: vec![],
        }
    }
}

impl Batch {
    fn cells(&self) -> Vec<Cell> {
        let mut formats = self.formats.clone();
        formats.sort();
        formats.dedup();
        let modes = if self.mixed {
            vec![self.levels.clone()]
        } else {
            let mut levels = self.levels.clone();
            levels.sort();
            levels.dedup();
            levels.into_iter().map(|l| vec![l]).collect()
        };
        let mut cells = Vec::new();
        for format in formats {
            for &map in if format.seats() == 4 { &FOUR } else { &EIGHT } {
                for levels in &modes {
                    cells.push(Cell {
                        format,
                        map,
                        levels: levels.clone(),
                        peoples: self.peoples.clone(),
                    });
                }
            }
        }
        cells
    }
}

struct Record {
    seed: u32,
    side: u32,
    idle: bool,
    focus: Option<u8>,
    completion: Completion,
    responses: Responses,
    waves: Waves,
    first: Vec<FirstWave>,
    timing: Timing,
}

fn play(cell: &Cell, seed: u32, idle: bool, cap: u32, window: u32) -> Record {
    let setup = cell.setup(seed, idle);
    let mut w = trace::world(&setup);
    w.set_game_seed(seed).expect("fresh world");
    let focus =
        (cell.format == Format::Idle).then(|| (seed.saturating_sub(1) % w.seats() as u32) as u8);
    let mut first = focus
        .map(|s| FirstWave::opponents(&w, s))
        .unwrap_or_default();
    let mut summary = Summary::new(&w);
    let mut help = Reinforcements::default();
    let mut waves = metrics::WaveTracker::new(w.seats());
    let mut timing = Timing::default();
    while !w.over && w.tick < cap {
        let start = Instant::now();
        w.step();
        timing.step(start.elapsed().as_nanos() as u64, w.tick);
        summary.observe(&w);
        help.observe(&w, window);
        w.events.clear();
        waves.observe(&w, &summary, w.over || w.tick == cap);
    }
    let counts = waves.finish(&mut first);
    Record {
        seed,
        side: setup.side,
        idle,
        focus,
        completion: Completion::new(w.over, w.winner, w.tick),
        responses: help.finish(),
        waves: counts,
        timing,
        first,
    }
}

pub struct Run {
    batch: Batch,
    cells: Vec<Cell>,
    games: Vec<(usize, Record)>,
}

pub fn run(batch: Batch, threads: usize, progress: &(dyn Fn(usize, usize) + Sync)) -> Run {
    let cells = batch.cells();
    let mut jobs = Vec::new();
    for (c, cell) in cells.iter().enumerate() {
        for i in 0..batch.seeds {
            let seed = batch.seed_start + i;
            jobs.push((c, seed, false));
            if cell.format == Format::Idle {
                jobs.push((c, seed, true));
            }
        }
    }
    let games = play_jobs(
        &jobs,
        |&(c, seed, idle)| {
            (
                c,
                play(
                    &cells[c],
                    seed,
                    idle,
                    batch.cap_min * 60 * TPS,
                    batch.response_seconds * TPS,
                ),
            )
        },
        threads.min(jobs.len()),
        progress,
    );
    Run {
        batch,
        cells,
        games,
    }
}
