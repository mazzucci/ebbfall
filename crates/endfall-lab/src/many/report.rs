//! Stable game records and format totals, plus wall-clock measurements in their own file.
use super::{
    metrics::{Geometry, p99},
    *,
};
use crate::{
    batch::LEVELS,
    json::Json,
    stats::{median, wilson},
};
use endfall_sim::data::FACTIONS;
use std::{collections::BTreeMap, fmt::Write};

const TIMING_NOTE: &str = "World::step timings are only comparable with --threads 1.";
const ALERT_NOTE: &str =
    "Building attack alerts are throttled by the sim (12 seconds within 480 pixels).";

impl Geometry {
    fn json(self) -> Json {
        Json::obj()
            .with("distance_squared_tiles", self.distance2)
            .with("nearest", self.nearest)
            .with("tied_nearest", self.tied_nearest)
            .with("partner", self.partner)
            .with("foe_of", self.preferred)
    }
}

impl Cell {
    fn json(&self) -> Json {
        let s = self.setup(1, false);
        Json::obj()
            .with("format", self.format.name())
            .with("map", self.map.name)
            .with("map_seed", self.map.seed)
            .with("kind", format!("{:?}", s.map))
            .with("size", s.size)
            .with(
                "teams",
                s.teams
                    .unwrap()
                    .into_iter()
                    .map(u32::from)
                    .collect::<Vec<_>>(),
            )
            .with(
                "peoples",
                s.races
                    .iter()
                    .map(|&r| FACTIONS[r].name)
                    .collect::<Vec<_>>(),
            )
            .with(
                "levels",
                s.levels.iter().map(|&l| LEVELS[l]).collect::<Vec<_>>(),
            )
    }
}

impl Waves {
    fn json(&self) -> Json {
        Json::obj()
            .with("overlapping", self.overlapping)
            .with("alone", self.alone)
            .with("never_arrived", self.never_arrived)
    }
}

fn rate(k: usize, n: usize) -> Option<f64> {
    (n > 0).then(|| k as f64 / n as f64)
}

impl Record {
    fn json(&self, c: usize) -> Json {
        let g = &self.completion;
        let mut j = Json::obj()
            .with("cell", c)
            .with("seed", self.seed)
            .with("side", self.side)
            .with("over", g.over)
            .with("winning_team", g.winner)
            .with("end_tick", g.end_tick)
            .with("timeout", !g.over)
            .with("eligible", self.responses.eligible)
            .with("censored", self.responses.censored)
            .with("response_latency_ticks", self.responses.latencies.clone())
            .with("waves", self.waves.json());
        if let Some(focus) = self.focus {
            j = j
                .with("focus_seat", u32::from(focus))
                .with("idle", self.idle)
                .with(
                    "enemy_first_waves",
                    self.first
                        .iter()
                        .map(|f| {
                            f.geometry
                                .json()
                                .with("attacker", u32::from(f.attacker))
                                .with("launched", f.launched)
                                .with("target_seat", f.target.map(u32::from))
                        })
                        .collect::<Vec<_>>(),
                );
        }
        j
    }
}

#[derive(Default)]
struct Totals {
    games: usize,
    over: usize,
    wins: BTreeMap<i32, usize>,
    end_ticks: Vec<f64>,
    eligible: usize,
    censored: usize,
    latencies: Vec<f64>,
    waves: Waves,
}

impl Totals {
    fn add(&mut self, g: &Record) {
        self.games += 1;
        self.over += usize::from(g.completion.over);
        if let Some(t) = g.completion.winner {
            *self.wins.entry(t).or_default() += 1;
        }
        self.end_ticks.push(f64::from(g.completion.end_tick));
        self.eligible += g.responses.eligible;
        self.censored += g.responses.censored;
        self.latencies
            .extend(g.responses.latencies.iter().copied().map(f64::from));
        self.waves.overlapping += g.waves.overlapping;
        self.waves.alone += g.waves.alone;
        self.waves.never_arrived += g.waves.never_arrived;
    }

    fn json(&self) -> Json {
        Json::obj()
            .with("games", self.games)
            .with("over", self.over)
            .with("timeouts", self.games - self.over)
            .with(
                "wins_by_team",
                self.wins
                    .iter()
                    .fold(Json::obj(), |j, (t, &n)| j.with(&t.to_string(), n)),
            )
            .with("median_end_tick", median(&self.end_ticks))
            .with("eligible", self.eligible)
            .with("censored", self.censored)
            .with("answered", self.latencies.len())
            .with("response_rate", rate(self.latencies.len(), self.eligible))
            .with("median_latency_ticks", median(&self.latencies))
            .with("waves", self.waves.json())
    }
}

// Shares among opponents whose first wave acquired a target. Missing arrivals remain visible.
#[derive(Default)]
struct Share {
    foes: usize,
    arrived: usize,
    hit: usize,
}

impl Share {
    fn add(&mut self, target: Option<u8>, focus: u8) {
        self.foes += 1;
        self.arrived += usize::from(target.is_some());
        self.hit += usize::from(target == Some(focus));
    }
    fn json(&self) -> Json {
        let (lo, hi) = wilson(self.hit, self.arrived);
        Json::obj()
            .with("opponents", self.foes)
            .with("arrived", self.arrived)
            .with("targeted_focus", self.hit)
            .with("share", rate(self.hit, self.arrived))
            .with("wilson95", (self.arrived > 0).then_some(vec![lo, hi]))
    }
    fn show(&self) -> String {
        let (k, n) = (self.hit, self.arrived);
        if n == 0 {
            return "0/0 (—)".into();
        }
        let (lo, hi) = wilson(k, n);
        format!(
            "{k}/{n} ({:.0}%, {:.0}–{:.0}%)",
            100.0 * k as f64 / n as f64,
            100.0 * lo,
            100.0 * hi
        )
    }
}

#[derive(Default)]
struct FormatTiming {
    histogram: BTreeMap<u64, usize>,
    worst: Option<WorstStep>,
}

struct WorstStep {
    ns: u64,
    cell: usize,
    seed: u32,
    tick: u32,
    idle: bool,
}

impl FormatTiming {
    fn add(&mut self, cell: usize, game: &Record) {
        for (us, n) in &game.timing.histogram {
            *self.histogram.entry(*us).or_default() += n;
        }
        if let Some((ns, tick)) = game.timing.worst
            && self.worst.as_ref().is_none_or(|w| ns > w.ns)
        {
            self.worst = Some(WorstStep {
                ns,
                cell,
                seed: game.seed,
                tick,
                idle: game.idle,
            });
        }
    }

    fn json(&self, format: Format) -> Json {
        Json::obj()
            .with("format", format.name())
            .with("steps", self.histogram.values().sum::<usize>())
            .with("p99_us", p99(&self.histogram).map(|n| n as f64))
            .with(
                "worst",
                self.worst.as_ref().map(|w| {
                    Json::obj()
                        .with("ns", w.ns as f64)
                        .with("cell", w.cell)
                        .with("seed", w.seed)
                        .with("tick", w.tick)
                        .with("idle", w.idle)
                }),
            )
    }
}

impl Run {
    /// The report JSON and its Markdown use only deterministic observations.
    pub fn report(&self, commit: &str, timing_file: &str) -> (Json, String) {
        let mut formats = BTreeMap::<Format, Totals>::new();
        let mut targeting = BTreeMap::<Geometry, [Share; 2]>::new();
        for (c, g) in &self.games {
            formats.entry(self.cells[*c].format).or_default().add(g);
            if let Some(focus) = g.focus {
                for f in &g.first {
                    targeting.entry(f.geometry).or_default()[usize::from(g.idle)]
                        .add(f.target, focus);
                }
            }
        }
        let mut md = format!(
            "# Many-seat balance lab\n\nCommit {commit}. {} games, {} min cap. {ALERT_NOTE} Response window {} s.\n\n| Format | Games | Over | Wins by team | Timeouts | Median end tick | Answered / eligible | Censored | Response rate | Median latency (ticks) | Overlapping | Alone | Never arrived |\n|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n",
            self.games.len(),
            self.batch.cap_min,
            self.batch.response_seconds
        );
        let show = |v: Option<f64>| v.map_or("—".into(), |x| format!("{x:.1}"));
        for (&format, t) in &formats {
            let wins = t
                .wins
                .iter()
                .map(|(team, n)| format!("T{team} {n}"))
                .collect::<Vec<_>>()
                .join(", ");
            writeln!(
                md,
                "| {} | {} | {} | {} | {} | {} | {}/{} | {} | {} | {} | {} | {} | {} |",
                format.name(),
                t.games,
                t.over,
                wins,
                t.games - t.over,
                show(median(&t.end_ticks)),
                t.latencies.len(),
                t.eligible,
                t.censored,
                rate(t.latencies.len(), t.eligible)
                    .map_or("—".into(), |r| format!("{:.1}%", r * 100.0)),
                show(median(&t.latencies)),
                t.waves.overlapping,
                t.waves.alone,
                t.waves.never_arrived
            )
            .unwrap();
        }
        if !targeting.is_empty() {
            md.push_str("\n## First-wave targeting of the paired seat\n\nShares of arrived first waves with 95% Wilson intervals. Distance is squared start-to-start distance in tiles.\n\n| Distance² | Nearest | Tied nearest | Partner | Initial foe_of | Idle | Computer |\n|---:|---|---|---|---|---|---|\n");
            for (g, [computer, idle]) in &targeting {
                writeln!(
                    md,
                    "| {} | {} | {} | {} | {} | {} | {} |",
                    g.distance2,
                    g.nearest,
                    g.tied_nearest,
                    g.partner,
                    g.preferred,
                    idle.show(),
                    computer.show()
                )
                .unwrap();
            }
        }
        writeln!(
            md,
            "\nTick p99 and worst step (seed and tick) are in `{timing_file}`. {TIMING_NOTE}"
        )
        .unwrap();
        let mut json = Json::obj()
            .with("commit", commit)
            .with("seed_start", self.batch.seed_start)
            .with("seeds", self.batch.seeds)
            .with("cap_minutes", self.batch.cap_min)
            .with("response_seconds", self.batch.response_seconds)
            .with("alert_note", ALERT_NOTE)
            .with("timing_file", timing_file)
            .with("timing_note", TIMING_NOTE)
            .with(
                "formats",
                formats
                    .iter()
                    .map(|(f, t)| t.json().with("format", f.name()))
                    .collect::<Vec<_>>(),
            )
            .with(
                "cells",
                self.cells.iter().map(Cell::json).collect::<Vec<_>>(),
            )
            .with(
                "games",
                self.games
                    .iter()
                    .map(|(c, g)| g.json(*c))
                    .collect::<Vec<_>>(),
            );
        if !targeting.is_empty() {
            json = json.with(
                "idle_targeting",
                targeting
                    .iter()
                    .map(|(g, [computer, idle])| {
                        g.json()
                            .with("idle", idle.json())
                            .with("computer", computer.json())
                    })
                    .collect::<Vec<_>>(),
            );
        }
        (json, md)
    }

    pub fn timings(&self, commit: &str, threads: usize) -> Json {
        let mut formats = BTreeMap::<Format, FormatTiming>::new();
        for (c, game) in &self.games {
            formats
                .entry(self.cells[*c].format)
                .or_default()
                .add(*c, game);
        }
        Json::obj()
            .with("commit", commit)
            .with("threads", threads)
            .with("note", TIMING_NOTE)
            .with(
                "formats",
                formats.iter().map(|(&f, t)| t.json(f)).collect::<Vec<_>>(),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(over: bool, winner: i32, end_tick: u32) -> Record {
        Record {
            completion: Completion::new(over, winner, end_tick),
            seed: 1,
            side: 0,
            idle: false,
            focus: None,
            waves: Waves::default(),
            responses: Responses::default(),
            timing: Timing::default(),
            first: vec![],
        }
    }

    #[test]
    fn completion_uses_the_over_flag_even_on_the_cap_tick_and_pools_each_response() {
        let mut totals = Totals::default();
        let mut win = record(true, 1, 900);
        win.responses = Responses {
            eligible: 4,
            censored: 0,
            latencies: vec![30, 90],
        };
        let mut timeout = record(false, -1, 900);
        timeout.responses = Responses {
            eligible: 2,
            censored: 1,
            latencies: vec![75],
        };
        for game in [win, timeout, record(true, -1, 300)] {
            totals.add(&game);
        }
        let j = totals.json();
        assert_eq!(
            (j.f("over"), j.f("timeouts"), j.f("median_end_tick")),
            (2., 1., 900.)
        );
        assert_eq!(j.get("wins_by_team").unwrap(), &Json::obj().with("1", 1));
        assert_eq!(
            (
                j.f("response_rate"),
                j.f("median_latency_ticks"),
                j.f("censored")
            ),
            (0.5, 75., 1.)
        );
    }

    #[test]
    fn format_timing_pools_ticks_and_identifies_the_game_with_the_worst_step() {
        let mut first = record(false, -1, 100);
        for tick in 1..=100 {
            first.timing.step(1234, tick);
        }
        let mut second = record(true, 0, 1);
        second.seed = 7;
        second.idle = true;
        second.timing.step(60000, 1);
        let mut group = FormatTiming::default();
        group.add(1, &first);
        group.add(2, &second);
        let json = group.json(Format::Idle);
        assert_eq!((json.f("steps"), json.f("p99_us")), (101., 1.));
        let worst = json.get("worst").unwrap();
        assert_eq!(
            (
                worst.f("ns"),
                worst.f("cell"),
                worst.f("seed"),
                worst.f("tick")
            ),
            (60000., 2., 7., 1.)
        );
        assert_eq!(worst.get("idle"), Some(&Json::Bool(true)));
    }

    #[test]
    fn first_wave_shares_keep_the_paired_seat_and_count_missing_targets_separately() {
        let c = super::super::tests::cell(Format::Idle);
        let world = trace::world(&c.setup(1, false));
        let mut control = record(false, -1, 30);
        let mut idle = record(false, -1, 30);
        for g in [&mut control, &mut idle] {
            g.focus = Some(0);
            g.first = FirstWave::opponents(&world, 0);
            g.first.truncate(1);
        }
        idle.idle = true;
        idle.first[0].launched = true;
        idle.first[0].target = Some(0);
        control.first[0].launched = true;
        control.first[0].target = Some(1);
        let mut no_arrival = record(false, -1, 30);
        no_arrival.focus = Some(0);
        no_arrival.idle = true;
        no_arrival.first = FirstWave::opponents(&world, 0);
        no_arrival.first.truncate(1);
        let run = Run {
            cells: vec![c],
            batch: Batch::default(),
            games: vec![(0, control), (0, idle), (0, no_arrival)],
        };
        let (j, _) = run.report("test", "timing.json");
        let row = &j.get("idle_targeting").unwrap().arr()[0];
        let (i, c) = (row.get("idle").unwrap(), row.get("computer").unwrap());
        assert_eq!(
            (i.f("opponents"), i.f("arrived"), i.f("share"), c.f("share")),
            (2., 1., 1., 0.)
        );
        let (lo, hi) = wilson(1, 1);
        assert_eq!(i.get("wilson95"), Some(&Json::from(vec![lo, hi])));
    }
}
