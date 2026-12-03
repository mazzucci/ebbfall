//! Observers read between ticks. Only the call to World::step is timed.
use crate::json::Json;
use endfall_sim::{
    data::TILE,
    map::Id,
    summary::Summary,
    world::{Event, World},
};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Completion {
    pub over: bool,
    pub winner: Option<i32>,
    pub end_tick: u32,
}

impl Completion {
    pub fn new(over: bool, winner: i32, end_tick: u32) -> Self {
        Self {
            over,
            winner: (over && winner >= 0).then_some(winner),
            end_tick,
        }
    }
}

#[derive(Default)]
pub(super) struct Timing {
    // Whole microseconds keep a long batch's pooled distribution compact.
    pub histogram: BTreeMap<u64, usize>,
    pub worst: Option<(u64, u32)>,
}

impl Timing {
    pub fn step(&mut self, ns: u64, tick: u32) {
        *self.histogram.entry(ns / 1000).or_default() += 1;
        if self.worst.is_none_or(|(worst, _)| ns > worst) {
            self.worst = Some((ns, tick));
        }
    }
}

pub(super) fn p99(histogram: &BTreeMap<u64, usize>) -> Option<u64> {
    let total = histogram.values().sum::<usize>();
    let rank = total - total / 100;
    let mut count = 0;
    histogram.iter().find_map(|(&us, &n)| {
        count += n;
        (count >= rank).then_some(us)
    })
}

#[derive(Default)]
pub(super) struct Responses {
    pub eligible: usize,
    pub censored: usize,
    pub latencies: Vec<u32>,
    /// The answerable episodes (`answerable`) observed through the deadline, and those answered.
    pub answerable: usize,
    pub answerable_answered: usize,
    /// The answerable episodes on the focal seat of an idle-format game, and those answered.
    pub focus_answerable: usize,
    pub focus_answered: usize,
}

/// An attack an ally can be asked to answer: `ANSWERABLE_ATTACKERS` or more armed enemies within the fight radius of
/// the alert as it fires, and a living ally of the seat whose own buildings have no armed enemy within it.
const ANSWERABLE_ATTACKERS: usize = 3;

fn answerable(w: &World, seat: u8, x: f64, y: f64) -> bool {
    let threat = |u: &endfall_sim::world::Unit, s: u8| {
        w.enemies(s, u.team) && !w.out[u.team as usize] && u.kind.def().threat() && !u.inside()
    };
    let near = |ux: f64, uy: f64, bx: f64, by: f64| {
        (ux - bx).powi(2) + (uy - by).powi(2) <= FIGHT_RADIUS * FIGHT_RADIUS
    };
    let attackers = w
        .units
        .iter()
        .filter(|u| threat(u, seat) && near(u.x, u.y, x, y))
        .count();
    let calm = |s: u8| {
        !w.bldgs.iter().filter(|b| b.team == s).any(|b| {
            w.units
                .iter()
                .any(|u| threat(u, s) && near(u.x, u.y, b.x, b.y))
        })
    };
    attackers >= ANSWERABLE_ATTACKERS
        && (0..w.seats() as u8)
            .any(|s| s != seat && w.allies(seat, s) && !w.out[s as usize] && calm(s))
}

const FIGHT_RADIUS: f64 = 12.0 * TILE; // the sim summary's fight radius

struct Episode {
    seat: u8,
    x: f64,
    y: f64,
    start: u32,
    outside: Vec<Id>,
    answerable: bool,
}

impl Episode {
    // Require the very same allied unit outside on the preceding tick. A spawn inside or a
    // unit already guarding the building cannot answer until it leaves and re-enters.
    fn crossings(&mut self, w: &World) -> bool {
        let mut outside = Vec::new();
        for u in &w.units {
            if u.team == self.seat
                || !w.allies(self.seat, u.team)
                || w.out[u.team as usize]
                || !u.kind.def().armed()
                || u.inside()
            {
                continue;
            }
            let d2 = (u.x - self.x).powi(2) + (u.y - self.y).powi(2);
            if d2 > FIGHT_RADIUS * FIGHT_RADIUS {
                outside.push(u.id);
            } else if self.outside.binary_search(&u.id).is_ok() {
                return true;
            }
        }
        self.outside = outside; // World::units is in id order
        false
    }
}

#[derive(Default)]
pub(super) struct Reinforcements {
    pending: Vec<Episode>,
    result: Responses,
    /// The idle format's focal seat.
    focus: Option<u8>,
}

impl Reinforcements {
    pub fn new(focus: Option<u8>) -> Self {
        Self {
            focus,
            ..Self::default()
        }
    }

    pub fn observe(&mut self, w: &World, window: u32) {
        let focus = self.focus;
        self.pending.retain_mut(|e| {
            let latency = w.tick - e.start;
            let answered = e.crossings(w);
            if answered {
                self.result.latencies.push(latency);
            } else if latency < window {
                return true;
            }
            let r = &mut self.result;
            r.eligible += 1;
            if e.answerable {
                r.answerable += 1;
                r.answerable_answered += usize::from(answered);
                if focus == Some(e.seat) {
                    r.focus_answerable += 1;
                    r.focus_answered += usize::from(answered);
                }
            }
            false
        });
        for event in &w.events {
            if let Event::Attacked {
                team,
                x,
                y,
                building: true,
            } = *event
                && (0..w.seats() as u8)
                    .any(|s| s != team && w.allies(team, s) && !w.out[s as usize])
            {
                let mut episode = Episode {
                    seat: team,
                    x,
                    y,
                    start: w.tick,
                    outside: vec![],
                    answerable: answerable(w, team, x, y),
                };
                episode.crossings(w);
                self.pending.push(episode);
            }
        }
    }

    pub fn finish(mut self) -> Responses {
        self.result.censored = self.pending.len();
        self.result
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Geometry {
    pub distance2: i32,
    pub nearest: bool,
    pub tied_nearest: bool,
    pub partner: bool,
    pub preferred: bool,
}

pub(super) struct FirstWave {
    pub attacker: u8,
    pub geometry: Geometry,
    pub launched: bool,
    pub target: Option<u8>,
}

impl FirstWave {
    // Classify before the game, so eliminations cannot change an idle/control pair's stratum.
    pub fn opponents(w: &World, focus: u8) -> Vec<Self> {
        (0..w.seats() as u8)
            .filter(|&s| w.enemies(s, focus))
            .map(|s| {
                let (x, y) = w.map.bases[s as usize];
                let dist = |t: u8| {
                    let (tx, ty) = w.map.bases[t as usize];
                    (x - tx).pow(2) + (y - ty).pow(2)
                };
                let foe = w.foe_of(s);
                let distance2 = dist(focus);
                let nearest = distance2 == dist(foe);
                let tied_nearest = nearest
                    && (0..w.seats() as u8)
                        .any(|t| t != focus && w.enemies(s, t) && dist(t) == distance2);
                Self {
                    attacker: s,
                    launched: false,
                    target: None,
                    geometry: Geometry {
                        distance2,
                        nearest,
                        tied_nearest,
                        partner: focus == (s ^ 1),
                        preferred: focus == foe,
                    },
                }
            })
            .collect()
    }
}

#[derive(Default)]
pub(super) struct Waves {
    pub overlapping: usize,
    pub alone: usize,
    pub never_arrived: usize,
}

#[derive(Default)]
struct Attack {
    seat: usize,
    number: usize,
    target: Option<u8>,
}

pub(super) struct WaveTracker {
    active: Vec<bool>,
    overlapping: BTreeSet<(usize, usize)>,
    attacks: Vec<Attack>,
}

impl WaveTracker {
    pub fn new(n: usize) -> Self {
        Self {
            active: vec![false; n],
            overlapping: BTreeSet::new(),
            attacks: vec![],
        }
    }

    pub fn observe(&mut self, w: &World, summary: &Summary, last: bool) {
        let out = |s: usize| w.ai_wave_of(s as u8).is_some();
        let closing = self
            .active
            .iter()
            .enumerate()
            .any(|(s, &was)| was && !out(s));
        if closing || last {
            // Summary publishes m:ss, so comparing its printed times would invent subsecond
            // overlaps. Read its targets on the actual tick a wave closes (or the run ends).
            let snapshot = Json::parse(&summary.json(w, !w.over)).expect("sim summary JSON");
            self.snapshot(w, &snapshot, last);
        }
        for (s, active) in self.active.iter_mut().enumerate() {
            *active = out(s);
        }
    }

    fn snapshot(&mut self, w: &World, snapshot: &Json, last: bool) {
        let mut current = Vec::new();
        for (s, seat) in snapshot
            .get("seats")
            .expect("summary seats")
            .arr()
            .iter()
            .enumerate()
        {
            if !w.is_ai(s as u8) {
                continue;
            }
            let attacks = seat.get("attacks").expect("summary attacks").arr();
            for (number, a) in attacks.iter().enumerate() {
                let target = a.get("target_seat").and_then(Json::num).map(|t| t as u8);
                if number + 1 == attacks.len()
                    && (self.active[s] || w.ai_wave_of(s as u8).is_some())
                    && let Some(t) = target
                {
                    current.push((s, number, t));
                }
                if last {
                    self.attacks.push(Attack {
                        seat: s,
                        number,
                        target,
                    });
                }
            }
        }
        self.mark_overlap(&current, &w.teams);
    }

    fn mark_overlap(&mut self, current: &[(usize, usize, u8)], teams: &[u8]) {
        for &(s, number, target) in current {
            if current
                .iter()
                .any(|&(other, _, t)| other != s && teams[other] == teams[s] && t == target)
            {
                self.overlapping.insert((s, number));
            }
        }
    }

    pub fn finish(self, first: &mut [FirstWave]) -> Waves {
        let mut waves = Waves::default();
        for a in self.attacks {
            if a.number == 0
                && let Some(f) = first.iter_mut().find(|f| f.attacker as usize == a.seat)
            {
                f.launched = true;
                f.target = a.target;
            }
            if a.target.is_none() {
                waves.never_arrived += 1;
            } else if self.overlapping.contains(&(a.seat, a.number)) {
                waves.overlapping += 1;
            } else {
                waves.alone += 1;
            }
        }
        waves
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::many::{Format, tests::cell};
    use crate::trace;

    #[test]
    fn waves_overlap_only_after_both_arrive_and_before_either_ends() {
        let w = trace::world(&cell(Format::Idle).setup(1, false));
        let snap = |attacks: &[&str]| {
            Json::obj().with(
                "seats",
                attacks
                    .iter()
                    .map(|s| Json::obj().with("attacks", Json::parse(s).unwrap()))
                    .collect::<Vec<_>>(),
            )
        };
        let mut tracker = WaveTracker::new(8);
        // First two allies at seat 4, third is en route, fourth is at a different target.
        // Enemy 5 also reaches 4 in this synthetic sequence; it cannot count as an ally.
        tracker.active = vec![true, true, true, true, false, true, false, false];
        let at4 = r#"[{"target_seat":4}]"#;
        let at5 = r#"[{"target_seat":5}]"#;
        tracker.snapshot(
            &w,
            &snap(&[at4, at4, "[{}]", at5, "[]", at4, "[]", "[]"]),
            false,
        );
        tracker.active = vec![false, false, true, false, false, false, true, false];
        tracker.snapshot(
            &w,
            &snap(&[
                at4,
                at4,
                at4,
                at5,
                "[]",
                at4,
                "[{}, {\"target_seat\":0}]",
                "[]",
            ]),
            true,
        );
        let mut first = FirstWave::opponents(&w, 0);
        let r = tracker.finish(&mut first);
        assert_eq!((r.overlapping, r.alone, r.never_arrived), (2, 4, 1));
        let f = first.iter().find(|f| f.attacker == 6).unwrap();
        assert!(f.launched);
        assert_eq!(
            f.target, None,
            "a second launch cannot replace a missing first arrival"
        );
        assert!(!first.iter().find(|f| f.attacker == 7).unwrap().launched);
    }

    #[test]
    fn p99_uses_tick_counts_and_keeps_the_first_worst_tick() {
        let mut t = Timing::default();
        for tick in 1..=98 {
            t.step(1001, tick);
        }
        t.step(2100, 99);
        t.step(10000, 100);
        assert_eq!(p99(&t.histogram), Some(2));
        t.step(10000, 101);
        assert_eq!(t.worst, Some((10000, 100)));
        assert_eq!(p99(&BTreeMap::new()), None);
    }

    #[test]
    fn targeting_strata_use_start_distance_and_the_actual_partner_tie_break() {
        let mut w = trace::world(&cell(Format::Teams2v2).setup(1, false));
        w.set_teams(&[0, 1, 1, 0]);
        w.map.bases[..4].copy_from_slice(&[(0, 0), (1, 0), (0, 1), (5, 5)]);
        let geom = |focus| {
            FirstWave::opponents(&w, focus)
                .into_iter()
                .find(|f| f.attacker == 0)
                .unwrap()
                .geometry
        };
        let (partner, other) = (geom(1), geom(2));
        assert!(partner.nearest && partner.tied_nearest && partner.partner && partner.preferred);
        assert!(other.nearest && other.tied_nearest && !other.partner && !other.preferred);
        assert_eq!(partner.distance2, 1);
    }
}
