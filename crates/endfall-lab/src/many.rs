//! Seeded many-seat matches on generated or fixed lobby layouts.
use crate::{batch::TPS, json::Json, plans::play_jobs, trace};
use endfall_sim::{map::MapKind, summary::Summary};
use std::{sync::LazyLock, time::Instant};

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

    fn team_size(self) -> usize {
        if self == Self::Ffa8 {
            1
        } else {
            self.seats() / 2
        }
    }

    fn size(self) -> i32 {
        if self.seats() == 4 { 96 } else { 128 }
    }

    // The generated-terrain comparison keeps its original kinds and order.
    fn generated_kinds(self) -> [MapKind; 3] {
        use MapKind::*;
        if self.seats() == 4 {
            [Standard, DeepFields, OpenPlains]
        } else {
            [Labyrinth, Standard, OpenPlains]
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TeamPeoples {
    Mixed,
    Split,
    FfaSplit,
}

impl TeamPeoples {
    pub fn name(self) -> &'static str {
        match self {
            Self::Mixed => "mixed",
            Self::Split => "split",
            Self::FfaSplit => "ffa-split",
        }
    }

    fn supports(self, format: Format) -> bool {
        match self {
            Self::Mixed => true,
            Self::Split => format != Format::Ffa8,
            Self::FfaSplit => format == Format::Ffa8,
        }
    }

    fn assignments(self, format: Format, peoples: &[usize]) -> Vec<Vec<usize>> {
        let n = format.seats();
        match self {
            Self::Mixed => vec![peoples.iter().copied().cycle().take(n).collect()],
            // Team ids are consecutive; in ffa8 each seat around the ring is its own team.
            Self::Split | Self::FfaSplit => (0..2)
                .map(|shift| {
                    (0..n)
                        .map(|seat| (seat / format.team_size() + shift) % 2)
                        .collect()
                })
                .collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MenuMap {
    id: u32,
    name: String,
    seed: u32,
    kind: MapKind,
    size: i32,
    offered: bool,
}

// Read the same permanent IDs and terrain as the client. Random slots have no fixed seed.
static FIXED_MAPS: LazyLock<Vec<MenuMap>> = LazyLock::new(|| {
    let catalog = Json::parse(include_str!("../../endfall-sim/menu-maps.json")).unwrap();
    catalog
        .arr()
        .iter()
        .filter(|m| m.get("random").is_none())
        .map(|m| MenuMap {
            id: m.f("id") as u32,
            name: m.get("name").unwrap().str().unwrap().to_owned(),
            seed: m.f("seed") as u32,
            kind: MapKind::from_index(m.f("kind") as u32),
            size: m.f("size") as i32,
            offered: m.get("replacement").is_none(),
        })
        .collect()
});

impl MenuMap {
    pub fn lookup(value: &str) -> Result<Self, String> {
        let value = value.trim();
        let id = value.strip_prefix("id:").and_then(|v| v.parse().ok());
        let seed = value.parse::<u32>().ok();
        FIXED_MAPS
            .iter()
            .find(|m| {
                Some(m.id) == id
                    || (m.offered && (m.name.eq_ignore_ascii_case(value) || Some(m.seed) == seed))
            })
            .cloned()
            .ok_or_else(|| format!("unknown many map '{value}'"))
    }
}

pub struct Batch {
    pub formats: Vec<Format>,
    pub levels: Vec<usize>,
    pub mixed: bool,
    pub peoples: Vec<usize>,
    pub team_peoples: TeamPeoples,
    pub maps: Vec<MenuMap>,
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
            team_peoples: TeamPeoples::Mixed,
            maps: vec![],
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
    map_name: String,
    map_seed: Option<u32>, // None generates the terrain with the game seed.
    kind: MapKind,
    levels: Vec<usize>,
    peoples: Vec<usize>,
}

impl Cell {
    fn setup(&self, seed: u32, idle: bool) -> trace::Setup {
        let n = self.format.seats();
        let team_size = self.format.team_size();
        let teams = (0..n).map(|seat| (seat / team_size) as u8).collect();
        let mut mask = vec![true; n];
        let index = seed.saturating_sub(1);
        if idle {
            mask[index as usize % n] = false;
        }
        trace::Setup {
            size: self.format.size(),
            map: self.kind,
            seed: self.map_seed.unwrap_or(seed),
            // Rotate the focal seat within the teams every seed, and the teams on the map every circuit.
            side: (index / n as u32) % n as u32,
            teams: Some(teams),
            ai_mask: Some(mask),
            races: self.peoples.clone(),
            levels: self.levels.iter().copied().cycle().take(n).collect(),
            plans: vec![],
        }
    }
}

impl Batch {
    /// Infer compatible formats when omitted and diagnose incompatible explicit selections.
    pub fn select_formats(&mut self, requested: Option<Vec<Format>>) -> Result<(), String> {
        let has_map =
            |f: Format| self.maps.is_empty() || self.maps.iter().any(|m| m.size == f.size());
        let formats = requested.unwrap_or_else(|| {
            Format::ALL
                .into_iter()
                .filter(|&f| self.team_peoples.supports(f) && has_map(f))
                .collect()
        });
        for &f in &formats {
            if !self.team_peoples.supports(f) {
                return Err(format!(
                    "--team-peoples {} is incompatible with {}",
                    self.team_peoples.name(),
                    f.name()
                ));
            }
            if !has_map(f) {
                return Err(format!("no selected map fits {}", f.name()));
            }
        }
        for m in &self.maps {
            if !formats.iter().any(|f| m.size == f.size()) {
                return Err(format!("no selected format fits {}", m.name));
            }
        }
        self.formats = formats;
        Ok(())
    }

    fn cells(&self) -> Vec<Cell> {
        let mut formats = self.formats.clone();
        formats.retain(|&f| self.team_peoples.supports(f));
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
        let fixed = !self.maps.is_empty();
        for format in formats {
            let assignments = self.team_peoples.assignments(format, &self.peoples);
            let layouts: Vec<_> = if fixed {
                FIXED_MAPS
                    .iter()
                    .filter(|m| m.size == format.size() && self.maps.contains(m))
                    .map(|m| (m.name.clone(), Some(m.seed), m.kind))
                    .collect()
            } else {
                format
                    .generated_kinds()
                    .into_iter()
                    .map(|kind| (format!("{kind:?}"), None, kind))
                    .collect()
            };
            for (name, seed, kind) in layouts {
                for levels in &modes {
                    for peoples in &assignments {
                        cells.push(Cell {
                            format,
                            map_name: name.clone(),
                            map_seed: seed,
                            kind,
                            levels: levels.clone(),
                            peoples: peoples.clone(),
                        });
                    }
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
    let mut help = Reinforcements::new(focus);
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
            #[cfg(lab_maps)]
            if !crate::measure::single(&cell.setup(seed, false)) {
                continue;
            }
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
