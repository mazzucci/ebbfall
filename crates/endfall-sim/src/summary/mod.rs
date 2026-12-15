//! The game summary: what each seat had, what it saw of its foes, its attacks, the main fights and how the game ended,
//! as compact JSON for a reader between games (a future "play against Claude": Claude reads it and rewrites its seat's
//! plan). Route-agnostic: the browser's `Game` keeps one (`summaryJson`), and native tools build their own.
//!
//! Read-only: `Summary::observe` takes the world after each tick and never changes it, so it moves no state hash and
//! draws no randomness. What it records comes from the world as it stands, compared with the tick before: units
//! trained and lost, buildings finished, cancelled and lost, research finished, seats going out; every `SAMPLE_EVERY`
//! ticks each seat's economy and army. Each seat's view of its foes uses its own sight only (`World::sees_unit`,
//! `sees_bldg`: its vision and its allies'). Deterministic: the same game gives the same summary, byte for byte.

mod attacks;
mod checkin;
mod contact;
mod json;
mod landmarks;
mod plan;
mod stream;

use crate::TICK_RATE;
use crate::data::*;
use crate::map::Id;
use crate::world::{Slip, World};
use attacks::Attacks;
use checkin::CheckIns;
use stream::Stream;

/// Ticks between two samples of each seat's economy and army: a minute of game time (the per-minute digests).
pub const SAMPLE_EVERY: u32 = 60 * TICK_RATE;
/// Ticks between two looks at an AI seat's notes on its plan (`World::ai_notes`): 1 s.
const NOTES_EVERY: u32 = TICK_RATE;
/// What money went to (`SeatRec::spent`), in this order.
pub(crate) const SPENT_ON: [&str; 6] = [
    "workers",
    "army",
    "buildings",
    "expansions",
    "towers",
    "tech",
];
/// Spending is also told by blocks of this many ticks: 5 minutes.
pub(crate) const SPENT_BLOCK: u32 = 300 * TICK_RATE;

/// A step of a plan whose waits are tallied (`SeatRec::slips`): the tech building, the n-th tower, the natural, the
/// n-th wave.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    Tech,
    Tower(usize),
    Expand,
    Wave(usize),
}
/// Ticks between two counts of the enemy army in a seat's sight (its largest is kept): 1 s.
const SIGHT_EVERY: u32 = TICK_RATE;
const NU: usize = UNIT_KINDS.len();
const NB: usize = BLDG_KINDS.len();

/// A unit or a building, by kind.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Thing {
    Unit(UnitKind),
    Bldg(BldgKind),
}

impl Thing {
    fn name(self) -> &'static str {
        match self {
            Thing::Unit(k) => k.def().name,
            Thing::Bldg(k) => k.def().name,
        }
    }
    /// What it cost (gold; the second slot is always 0).
    fn value(self) -> i32 {
        let c = match self {
            Thing::Unit(k) => k.def().cost,
            Thing::Bldg(k) => k.def().cost,
        };
        c[0] + c[1]
    }
}

/// Something standing at the tick before.
#[derive(Clone, Copy, Debug)]
struct Was {
    id: Id,
    team: u8,
    x: f64,
    y: f64,
    thing: Thing,
    done: bool,
}

/// A unit that died or a building that fell (cancelled sites left out), where it stood the tick before.
#[derive(Clone, Copy, Debug)]
struct Death {
    tick: u32,
    id: Id,
    team: u8,
    x: f64,
    y: f64,
    thing: Thing,
}

/// A headquarters a seat finished away from its start.
#[derive(Clone, Copy, Debug)]
struct Expansion {
    id: Id,
    done: u32,
    tx: i32,
    ty: i32,
    lost: Option<u32>,
}

/// What a seat saw of one enemy seat.
#[derive(Clone, Debug, Default)]
struct Saw {
    headquarters: Vec<landmarks::Sighting>,
    units: Vec<(UnitKind, u32)>,
    bldgs: Vec<(BldgKind, u32)>,
    /// Its expansions (headquarters away from its start), when first seen: (id, tick, tile x, tile y, finished then).
    expansions: Vec<(Id, u32, i32, i32, bool)>,
    /// The most of its fighting units in sight at once: (count, tick, by kind).
    peak: Option<(u32, u32, [u16; NU])>,
}

/// One seat's record.
#[derive(Clone, Debug)]
struct SeatRec {
    // (each sample's)
    workers: Vec<u32>,
    gold_banked: Vec<i32>,
    income_per_min: Vec<i64>,
    army_value: Vec<i32>,
    army: Vec<[u16; NU]>,
    mined_at_sample: i64,
    trained: [u32; NU],
    first_trained: [Option<u32>; NU],
    built: Vec<(BldgKind, u32)>,
    researched: Vec<(crate::data::Upgrade, u8, u32)>,
    expansions: Vec<Expansion>,
    out_at: Option<u32>,
    /// By enemy seat (an ally's, and its own, stay empty).
    saw: Vec<Saw>,
    /// Buildings placed (sites, and any made finished), by kind and tick.
    placed: Vec<(BldgKind, u32)>,
    /// Money spent on each of `SPENT_ON`, by `SPENT_BLOCK` (refunds left out).
    spent: Vec<[i64; 6]>,
    /// By its unit kind: the value of its units of that kind lost, and of enemy units they killed (`lost_to`); and what
    /// its towers killed.
    trades: [(i64, f64); NU],
    tower_kills: f64,
    /// An AI seat's waits on the steps of its plan: seconds of each reason (`World::ai_notes`).
    slips: Vec<(Step, Slip, u32)>,
    /// The most workers it had, and when it first had them.
    peak_workers: (u32, u32),
}

/// The summary of one game so far. Build it on the world at its start (`new`), call `observe` after every tick, and
/// read it with `json` whenever.
#[derive(Clone, Debug)]
pub struct Summary {
    /// The tick last observed (a world that did not move on by one tick since is taken as a new start).
    tick: u32,
    seats: Vec<SeatRec>,
    samples: Vec<u32>,
    units: Vec<Was>,
    bldgs: Vec<Was>,
    upgrades: Vec<[u8; UPGRADES.len()]>,
    cancelled: Vec<[u32; NB]>,
    deaths: Vec<Death>,
    attacks: Attacks,
    /// The tick the game was over (a winner), if it is.
    over_at: Option<u32>,
    /// Each seat's units lost by what killed them at the tick before (`World::lost_to`): its trades.
    lost_to: Vec<Vec<u32>>,
    /// Check-ins for a planned seat (`check_in_for`), if asked for.
    check_ins: Option<CheckIns>,
    /// The commander's stream for a seat (`stream_for`), if asked for.
    stream: Option<Stream>,
    // (scratch, kept to spare an allocation a tick)
    units_now: Vec<Was>,
    bldgs_now: Vec<Was>,
}

fn was_unit(u: &crate::world::Unit) -> Was {
    Was {
        id: u.id,
        team: u.team,
        x: u.x,
        y: u.y,
        thing: Thing::Unit(u.kind),
        done: true,
    }
}

fn was_bldg(b: &crate::world::Bldg) -> Was {
    Was {
        id: b.id,
        team: b.team,
        x: b.x,
        y: b.y,
        thing: Thing::Bldg(b.kind),
        done: b.done,
    }
}

impl Summary {
    /// A summary of the game `w` starts (what stands at its start is neither trained nor built).
    pub fn new(w: &World) -> Summary {
        let n = w.seats();
        Summary {
            tick: w.tick,
            seats: (0..n)
                .map(|s| SeatRec {
                    workers: Vec::new(),
                    gold_banked: Vec::new(),
                    income_per_min: Vec::new(),
                    army_value: Vec::new(),
                    army: Vec::new(),
                    mined_at_sample: w.ledger.get(s).map_or(0, |l| l.mined[0] + l.mined[1]),
                    trained: [0; NU],
                    first_trained: [None; NU],
                    built: Vec::new(),
                    researched: Vec::new(),
                    expansions: Vec::new(),
                    out_at: None,
                    saw: vec![Saw::default(); n],
                    placed: Vec::new(),
                    spent: Vec::new(),
                    trades: [(0, 0.0); NU],
                    tower_kills: 0.0,
                    slips: Vec::new(),
                    peak_workers: (0, 0),
                })
                .collect(),
            samples: Vec::new(),
            units: w.units.iter().map(was_unit).collect(),
            bldgs: w.bldgs.iter().map(was_bldg).collect(),
            upgrades: w.upgrades.clone(),
            cancelled: w.ledger.iter().map(|l| l.cancelled).collect(),
            deaths: Vec::new(),
            attacks: Attacks::new(n),
            over_at: None,
            lost_to: w.lost_to.clone(),
            check_ins: None,
            stream: None,
            units_now: Vec::new(),
            bldgs_now: Vec::new(),
        }
    }

    /// Take in the tick the world just played. Read-only on the world. A world that did not move on by exactly one
    /// tick (a restart, a summary built late) starts the summary again from it.
    pub fn observe(&mut self, w: &World) {
        if w.tick != self.tick + 1 || w.seats() != self.seats.len() {
            let seat = self.check_in_seat();
            let stream = self.stream_seat();
            *self = Summary::new(w);
            self.check_in_for(seat);
            self.stream_for(w, stream);
            return;
        }
        self.tick = w.tick;
        if self.over_at.is_some() {
            return; // (the game is over: nothing more to tell)
        }
        let deaths = self.diff_entities(w);
        self.research(w);
        self.trades(w, &deaths);
        let news = self.attacks.observe(w, &deaths);
        if w.tick.is_multiple_of(NOTES_EVERY) {
            self.notes(w);
        }
        let first_top = self.sightings(w);
        if let Some(mut c) = self.check_ins.take() {
            c.observe(self, w, &deaths, &news, &first_top);
            self.check_ins = Some(c);
        }
        if let Some(mut st) = self.stream.take() {
            st.observe(self, w, &deaths);
            self.stream = Some(st);
        }
        self.deaths.extend(deaths);
        for s in 0..w.seats() {
            if w.out[s] && self.seats[s].out_at.is_none() {
                self.seats[s].out_at = Some(w.tick);
            }
        }
        if w.tick.is_multiple_of(SAMPLE_EVERY) {
            self.sample(w);
        }
        if w.winner >= 0 {
            self.over_at = Some(w.tick);
        }
    }

    /// The units and buildings that came and went since the tick before (merge walks: both lists are in id order),
    /// and the buildings finished. Returns this tick's deaths.
    fn diff_entities(&mut self, w: &World) -> Vec<Death> {
        let tick = w.tick;
        let mut deaths = Vec::new();
        self.units_now.clear();
        self.units_now.extend(w.units.iter().map(was_unit));
        self.bldgs_now.clear();
        self.bldgs_now.extend(w.bldgs.iter().map(was_bldg));
        // units: new ones were trained (or made), gone ones died
        let (mut i, mut j) = (0, 0);
        while i < self.units.len() || j < self.units_now.len() {
            let (a, b) = (self.units.get(i), self.units_now.get(j));
            match (a, b) {
                (Some(a), Some(b)) if a.id == b.id => {
                    i += 1;
                    j += 1;
                }
                (Some(a), b) if b.is_none_or(|b| a.id < b.id) => {
                    deaths.push(death(tick, a));
                    i += 1;
                }
                (_, Some(b)) => {
                    if let Thing::Unit(k) = b.thing {
                        let r = &mut self.seats[b.team as usize];
                        r.trained[k.index()] += 1;
                        r.first_trained[k.index()].get_or_insert(tick);
                        let on = if k.def().worker { 0 } else { 1 };
                        spend(r, tick, on, b.thing.value());
                    }
                    j += 1;
                }
                _ => unreachable!(),
            }
        }
        // buildings: finished ones, and gone ones fell (or were cancelled: the seat's ledger counts those)
        let mut cancelled = std::mem::take(&mut self.cancelled);
        let (mut i, mut j) = (0, 0);
        while i < self.bldgs.len() || j < self.bldgs_now.len() {
            let (a, b) = (self.bldgs.get(i).copied(), self.bldgs_now.get(j).copied());
            match (a, b) {
                (Some(a), Some(b)) if a.id == b.id => {
                    if !a.done && b.done {
                        self.finished(w, &b);
                    }
                    i += 1;
                    j += 1;
                }
                (Some(a), b) if b.is_none_or(|b| a.id < b.id) => {
                    let t = a.team as usize;
                    let k = match a.thing {
                        Thing::Bldg(k) => k.index(),
                        Thing::Unit(_) => unreachable!(),
                    };
                    let now = w.ledger.get(t).map_or(0, |l| l.cancelled[k]);
                    if !a.done && cancelled.get(t).is_some_and(|c| c[k] < now) {
                        cancelled[t][k] += 1; // (a site cancelled: no loss)
                    } else {
                        deaths.push(death(tick, &a));
                        if let Some(e) = self.seats[t].expansions.iter_mut().find(|e| e.id == a.id)
                        {
                            e.lost = Some(tick);
                        }
                    }
                    i += 1;
                }
                (_, Some(b)) => {
                    if let Thing::Bldg(k) = b.thing {
                        let f = w.factions[b.team as usize];
                        let on = if k.def().hq {
                            3
                        } else if k == f.ai.tower {
                            4
                        } else if k == f.ai.tech || Some(k) == f.ai.tech2 || Some(k) == f.ai.relay {
                            5
                        } else {
                            2
                        };
                        let r = &mut self.seats[b.team as usize];
                        r.placed.push((k, tick));
                        spend(r, tick, on, b.thing.value());
                    }
                    if b.done {
                        self.finished(w, &b); // (made finished: a test's or a debug spawn)
                    }
                    j += 1;
                }
                _ => unreachable!(),
            }
        }
        self.cancelled = cancelled;
        std::mem::swap(&mut self.units, &mut self.units_now);
        std::mem::swap(&mut self.bldgs, &mut self.bldgs_now);
        deaths
    }

    /// A building finished: its time, and a headquarters away from its seat's start is an expansion.
    fn finished(&mut self, w: &World, b: &Was) {
        let Thing::Bldg(k) = b.thing else { return };
        let r = &mut self.seats[b.team as usize];
        r.built.push((k, w.tick));
        if let Some(bl) = w.bldg(b.id)
            && k.def().hq
            && w.map.bases.get(b.team as usize) != Some(&(bl.tx, bl.ty))
        {
            r.expansions.push(Expansion {
                id: b.id,
                done: w.tick,
                tx: bl.tx,
                ty: bl.ty,
                lost: None,
            });
        }
    }

    /// Research finished: each seat's levels against the tick before.
    fn research(&mut self, w: &World) {
        for (s, now) in w.upgrades.iter().enumerate() {
            let Some(was) = self.upgrades.get_mut(s) else {
                continue;
            };
            for (i, &up) in UPGRADES.iter().enumerate() {
                for level in was[i] + 1..=now[i] {
                    let r = &mut self.seats[s];
                    r.researched.push((up, level, w.tick));
                    let c = up.cost(level);
                    spend(r, w.tick, 5, c[0] + c[1]);
                }
            }
            *was = *now;
        }
    }

    /// What each seat in the game sees of each enemy for the first time: a kind of unit or building, an expansion; and
    /// every `SIGHT_EVERY` ticks, the enemy's fighting units in its sight. Its own sight and its allies' only.
    fn sightings(&mut self, w: &World) -> Vec<(usize, UnitKind)> {
        let mut first_top = Vec::new();
        let n = w.seats();
        let count = w.tick.is_multiple_of(SIGHT_EVERY);
        for s in 0..n {
            if w.out[s] {
                continue;
            }
            let me = s as u8;
            let mut army: Vec<(u32, [u16; NU])> = vec![(0, [0; NU]); n];
            let saw = &mut self.seats[s].saw;
            for u in w.units.iter().filter(|u| w.enemies(me, u.team)) {
                let e = &mut saw[u.team as usize];
                let new = !e.units.iter().any(|&(k, _)| k == u.kind);
                let fighter = !u.kind.def().worker && u.kind.def().armed();
                if (new || (count && fighter)) && w.sees_unit(me, u) {
                    if new {
                        e.units.push((u.kind, w.tick));
                        if u.kind.ai_tier() >= 2 {
                            first_top.push((s, u.kind));
                        }
                    }
                    if count && fighter {
                        let a = &mut army[u.team as usize];
                        a.0 += 1;
                        a.1[u.kind.index()] += 1;
                    }
                }
            }
            for b in w.bldgs.iter().filter(|b| w.enemies(me, b.team)) {
                let e = &mut saw[b.team as usize];
                let new = !e.bldgs.iter().any(|&(k, _)| k == b.kind);
                let expansion = b.kind.def().hq
                    && w.map.bases.get(b.team as usize) != Some(&(b.tx, b.ty))
                    && !e.expansions.iter().any(|x| x.0 == b.id);
                if (new || b.kind.def().hq) && w.sees_bldg(me, b) {
                    if b.kind.def().hq {
                        landmarks::observe(&mut e.headquarters, w, b);
                    }
                    if new {
                        e.bldgs.push((b.kind, w.tick));
                    }
                    if expansion {
                        e.expansions.push((b.id, w.tick, b.tx, b.ty, b.done));
                    }
                }
            }
            for (e, (c, kinds)) in army.into_iter().enumerate() {
                landmarks::revisit(&mut saw[e].headquarters, w, me);
                if c > 0 && saw[e].peak.is_none_or(|p| c > p.0) {
                    saw[e].peak = Some((c, w.tick, kinds));
                }
            }
        }
        first_top
    }

    /// Each seat's trades by unit kind: its units lost this tick (their value), and the value of what its units killed,
    /// from the world's `lost_to` (each loss's killer by kind): a tick's losses of one seat are shared evenly among the
    /// kills it counted, credited to the one enemy seat that fields the killer's kind (none when several could).
    fn trades(&mut self, w: &World, deaths: &[Death]) {
        let n = w.seats();
        for s in 0..n {
            let (Some(now), Some(was)) = (w.lost_to.get(s), self.lost_to.get_mut(s)) else {
                continue;
            };
            let lost: Vec<&Death> = deaths
                .iter()
                .filter(|d| d.team as usize == s && matches!(d.thing, Thing::Unit(_)))
                .collect();
            for d in &lost {
                if let Thing::Unit(k) = d.thing {
                    self.seats[s].trades[k.index()].0 += d.thing.value() as i64;
                }
            }
            was.resize(now.len(), 0);
            let kills: u32 = now.iter().zip(was.iter()).map(|(a, b)| a - b).sum();
            if kills > 0 {
                let each = lost.iter().map(|d| d.thing.value() as f64).sum::<f64>() / kills as f64;
                for (slot, (a, b)) in now.iter().zip(was.iter()).enumerate() {
                    if a == b {
                        continue;
                    }
                    let credit = each * (a - b) as f64;
                    let can = |e: usize| {
                        w.enemies(s as u8, e as u8)
                            && match UNIT_KINDS.get(slot) {
                                Some(k) => json::trainable(w.factions[e]).contains(k),
                                None => BLDG_KINDS
                                    .get(slot - NU)
                                    .is_some_and(|b| w.factions[e].ai.tower == *b),
                            }
                    };
                    let mut who = (0..n).filter(|&e| can(e));
                    if let (Some(e), None) = (who.next(), who.next()) {
                        match UNIT_KINDS.get(slot) {
                            Some(k) => self.seats[e].trades[k.index()].1 += credit,
                            None => self.seats[e].tower_kills += credit,
                        }
                    }
                }
            }
            was.copy_from_slice(now);
        }
    }

    /// An AI seat's notes on its plan (`World::ai_notes`), each second: the seconds each step waited, and why.
    fn notes(&mut self, w: &World) {
        for s in 0..w.seats() {
            let Some(n) = w.ai_notes(s as u8).filter(|_| !w.out[s]) else {
                continue;
            };
            let r = &self.seats[s];
            let f = w.factions[s];
            let towers = r.placed.iter().filter(|p| p.0 == f.ai.tower).count();
            let waves = self.attacks.count_of(s as u8);
            let steps = [
                (Step::Tech, n.tech),
                (Step::Tower(towers), n.tower),
                (Step::Expand, n.expand),
                (Step::Wave(waves), n.wave),
            ];
            let r = &mut self.seats[s];
            for (step, why) in steps {
                let Some(why) = why else { continue };
                match r.slips.iter_mut().find(|x| x.0 == step && x.1 == why) {
                    Some(x) => x.2 += 1,
                    None => r.slips.push((step, why, 1)),
                }
            }
        }
    }

    /// Check-ins for seat `seat` from now on (None: none), claude/PROTOCOL.md: every 2 game-minutes and on key events.
    pub fn check_in_for(&mut self, seat: Option<u8>) {
        self.check_ins = seat.map(|s| CheckIns::new(s, self.tick));
    }

    /// Freeze a decision digest and start the next interval. Ordinary check-ins continue using their own cadence.
    pub fn decision_digest(&mut self, w: &World) -> Option<String> {
        let mut c = self.check_ins.take()?;
        let digest = c.freeze(self, w);
        self.check_ins = Some(c);
        Some(digest)
    }

    /// The seat check-ins are for, if any.
    pub fn check_in_seat(&self) -> Option<u8> {
        self.check_ins.as_ref().map(|c| c.seat)
    }

    /// The next check-in due, oldest first: `{kind, tick, digest}` as JSON.
    pub fn take_check_in(&mut self) -> Option<String> {
        self.check_ins.as_mut()?.take()
    }

    /// The commander's stream for seat `seat` from now on (None: none; kept when it is for that seat already).
    pub fn stream_for(&mut self, w: &World, seat: Option<u8>) {
        if self.stream_seat() != seat {
            self.stream = seat.map(|s| Stream::new(s, w));
        }
    }

    /// The seat the commander's stream is for, if any.
    pub fn stream_seat(&self) -> Option<u8> {
        self.stream.as_ref().map(|s| s.seat)
    }

    /// The stream's lines not yet drained, as JSON (`[]` without a stream).
    pub fn take_stream(&mut self) -> String {
        self.stream.as_mut().map_or("[]".into(), |s| s.take())
    }

    /// Whether the lines last drained held a `!!`.
    pub fn stream_woke(&self) -> bool {
        self.stream.as_ref().is_some_and(|s| s.wake)
    }

    /// A line for the stream from outside the tick (`rank` 2: `!!`, 1: `!`, 0: `.`).
    pub fn stream_note(&mut self, tick: u32, rank: u8, text: String) {
        if let Some(s) = &mut self.stream {
            s.note(tick, rank.min(2), text);
        }
    }

    /// The player handed control back to the commander: the stream's wake line.
    pub fn stream_handed_back(&mut self, tick: u32) {
        if let Some(s) = &mut self.stream {
            s.handed_back(tick);
        }
    }

    /// The commander's header (stream.rs), as JSON; None without a stream.
    pub fn stream_header(&mut self, w: &World) -> Option<String> {
        let mut st = self.stream.take()?;
        let header = st.header(self, w);
        self.stream = Some(st);
        Some(header)
    }

    /// The check-ins made so far (sizes for the lab: how many, how long).
    pub fn check_ins_made(&self) -> usize {
        self.check_ins.as_ref().map_or(0, |c| c.made)
    }

    /// Each seat's economy and army now.
    fn sample(&mut self, w: &World) {
        self.samples.push(w.tick);
        for (s, r) in self.seats.iter_mut().enumerate() {
            let mut army = [0u16; NU];
            let (mut workers, mut value) = (0, 0);
            for u in w.units.iter().filter(|u| u.team as usize == s) {
                if u.kind.def().worker {
                    workers += 1;
                } else {
                    army[u.kind.index()] += 1;
                    value += Thing::Unit(u.kind).value();
                }
            }
            let mined = w.ledger.get(s).map_or(0, |l| l.mined[0] + l.mined[1]);
            if workers > r.peak_workers.0 {
                r.peak_workers = (workers, w.tick);
            }
            r.workers.push(workers);
            r.gold_banked.push(w.res[s][0] + w.res[s][1]);
            r.income_per_min
                .push((mined - r.mined_at_sample) * 60 / (SAMPLE_EVERY / TICK_RATE) as i64);
            r.mined_at_sample = mined;
            r.army_value.push(value);
            r.army.push(army);
        }
    }

    /// The summary as JSON (`json.rs` describes its fields). `timed_out`: the game was stopped at a time limit (a
    /// tool's cap) rather than read while it plays.
    pub fn json(&self, w: &World, timed_out: bool) -> String {
        json::write(self, w, timed_out)
    }
}

/// Money spent at `tick` on `SPENT_ON[on]`.
fn spend(r: &mut SeatRec, tick: u32, on: usize, value: i32) {
    let block = (tick / SPENT_BLOCK) as usize;
    if r.spent.len() <= block {
        r.spent.resize(block + 1, [0; 6]);
    }
    r.spent[block][on] += value as i64;
}

fn death(tick: u32, a: &Was) -> Death {
    Death {
        tick,
        id: a.id,
        team: a.team,
        x: a.x,
        y: a.y,
        thing: a.thing,
    }
}

/// Play `w` for `ticks` ticks, or until it is over, observing it: the summary of what it played (native tools and
/// tests). `timed_out` in its JSON is the caller's: the game stopped at the limit with no winner.
pub fn play(w: &mut World, ticks: u32) -> Summary {
    let mut s = Summary::new(w);
    for _ in 0..ticks {
        if w.winner >= 0 {
            break;
        }
        w.step();
        w.events.clear();
        s.observe(w);
    }
    s
}
