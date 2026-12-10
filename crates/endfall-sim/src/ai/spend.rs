//! How the AI spends early (Dec 8; `Diff::spend`, `Diff::tech_ramp`; Easy plays as before): on Hard and Brutal, another
//! producer of a kind whenever its own of that kind are kept busy with gold piling up (in place of its schedule's
//! clock); at Medium and Hard, the Expedition's natural once its home field is saturated and its first wave has gone;
//! and, on a plan only (no level: both cost the Kingdom its games, data/diff.rs), its surplus workers on a near field
//! until the natural stands (long-distance mining: ordinary gather orders, a trick open to both sides) and its tech
//! building's hold ramped up to all of its price.

use super::*;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

/// How near (tiles) a headquarters' middle a mine counts as that base's field (as `World::bases_dry` counts it).
const FIELD: f64 = 12.0;

impl Ai {
    /// Mix how it spends early into the state hash, once any of it is set (a level that does not, Easy, hashes as
    /// before).
    pub(crate) fn hash_spend(&self, mix: &mut dyn FnMut(i32)) {
        if !self.busy.is_empty() {
            mix(self.busy.len() as i32);
            for &(k, share) in &self.busy {
                mix(k.index() as i32);
                mix(jsmath::to_i32(share * 1024.0));
            }
        }
        if let Some(n) = self.far {
            mix(n as i32 + 1);
        }
        if self.far_looked > 0.0 {
            mix(jsmath::to_i32(self.far_looked * 30.0));
        }
        if self.far_rest > 0.0 {
            mix(jsmath::to_i32(self.far_rest * 30.0));
        }
        if let Some(t) = self.tech_since {
            mix(jsmath::to_i32(t * 30.0) + 1);
        }
    }
}

impl World {
    /// Whether seat `e`'s home field is saturated (`Spend::natural_crew`: `crew` workers or more), with fewer than two
    /// headquarters of its own standing or going up.
    pub(crate) fn saturated(&self, e: u8, my_b: &[Id], crew: usize) -> bool {
        let n = self.tuning(e).spend.natural_crew;
        n > 0
            && crew >= self.crew_of(e, n)
            && self.ai_count(my_b, false, self.factions[e as usize].hq) < 2
    }

    /// Whether seat `e`'s natural is due now by its crew: its home field saturated (`saturated`), and its opening's first
    /// wave gone where its level waits for it (`Spend::natural_after_first`: an opening's own natural, often later, holds
    /// until then).
    pub(crate) fn natural_by_crew(&self, e: u8, my_b: &[Id], crew: usize) -> bool {
        // (with an ally still in, once its first wave has gone on a level that takes it sooner only in a duel,
        // `Spend::natural_solo`)
        let sp = self.tuning(e).spend;
        let after_first = sp.natural_after_first || (sp.natural_solo && self.has_ally(e));
        self.saturated(e, my_b, crew)
            && (!after_first
                || self
                    .ai
                    .get(e as usize)
                    .and_then(|a| a.as_ref())
                    .is_some_and(|a| a.last_wave >= 0.0))
    }

    /// The share of its tech building's price seat `e`'s factories hold back now (`Diff::tech_hold`), ramped up to all
    /// of it over `Diff::tech_ramp` seconds since that building came due (`Ai::tech_since`).
    pub(crate) fn tech_share(&self, e: u8) -> f64 {
        let d = self.tuning(e);
        match self.ai.get(e as usize).and_then(|a| a.as_ref()?.tech_since) {
            Some(since) if d.tech_ramp > 0.0 => {
                let k = ((self.time - since) / d.tech_ramp).clamp(0.0, 1.0);
                d.tech_hold + (1.0 - d.tech_hold) * k
            }
            _ => d.tech_hold,
        }
    }

    /// Seat taking its turn: since when its build order has wanted its tech building (`wanted`) with its opening's first
    /// wave gone (its opening's army first: ramped from the start, its Blacksmith's price came out of the first wave of
    /// every opening, and the Kingdom won a fifth of its games against the Expedition), on a level that ramps its hold
    /// (`Diff::tech_ramp`).
    pub(crate) fn tend_tech_since(&mut self, wanted: bool) {
        if self.level().tech_ramp <= 0.0 {
            return;
        }
        let t = self.time;
        let a = self.ai_mut();
        a.tech_since = if wanted && a.last_wave >= 0.0 {
            Some(a.tech_since.unwrap_or(t))
        } else {
            None
        };
    }

    /// The producer kinds of seat `e`'s people the busy rule watches, in order: its barracks, its air factory, its vehicle
    /// bay, its second tech building (the Portal).
    fn producer_kinds(&self, e: u8) -> Vec<BldgKind> {
        let s = &self.factions[e as usize].ai;
        let mut v = vec![s.rax, s.air];
        v.extend(s.heavy);
        v.extend(s.tech2);
        v.dedup();
        v
    }

    /// Seat taking its turn: each producer kind's busy share (its finished ones training or researching) folded into its
    /// running mean over about `Spend::busy_window` seconds (`Ai::busy`), from 0 when its first stands.
    pub(crate) fn tend_busy(&mut self, my_b: &[Id]) {
        let e = self.seat();
        let sp = self.level().spend;
        if sp.busy_share <= 0.0 {
            return;
        }
        let k = (AI_TURN as f64 / 30.0 / sp.busy_window.max(1.0)).min(1.0);
        let now: Vec<(BldgKind, f64)> = self
            .producer_kinds(e)
            .into_iter()
            .filter_map(|kind| {
                let (busy, done) = my_b
                    .iter()
                    .filter_map(|&id| self.bldg(id))
                    .filter(|b| b.kind == kind && b.done)
                    .fold((0, 0), |(busy, done), b| {
                        (
                            busy + (!b.queue.is_empty() || b.research.is_some()) as usize,
                            done + 1,
                        )
                    });
                (done > 0).then(|| (kind, busy as f64 / done as f64))
            })
            .collect();
        let old = std::mem::take(&mut self.ai_mut().busy);
        self.ai_mut().busy = now
            .into_iter()
            .map(|(kind, share)| {
                let was = old.iter().find(|o| o.0 == kind).map_or(0.0, |o| o.1);
                (kind, was + (share - was) * k)
            })
            .collect();
    }

    /// Seat `e`'s producers of kind `k`: their busy share over about the last `Spend::busy_window` seconds (0: none
    /// standing, or a level without the rule).
    pub fn busy_share(&self, e: u8, k: BldgKind) -> f64 {
        self.ai
            .get(e as usize)
            .and_then(|a| a.as_ref())
            .and_then(|a| a.busy.iter().find(|b| b.0 == k))
            .map_or(0.0, |b| b.1)
    }

    /// The producer to add (`Spend::busy_share`): its barracks (`main`), the build order's in place of `extra_rax`, or
    /// another of its tech producers (its air factory, its vehicle bay, its Portal), the build order's after its tech steps
    /// (before them a second Factory held the Hard motor pool's Lab, and its Buggies, back past its first wave). A kind
    /// whose finished ones have been kept busy, none of it going up, with `Spend::busy_bank` gold or more in hand while
    /// not saving up and room in supply for its units; under `busy_most` of it (its barracks: under its `schedule` and
    /// `Diff::extra_rax`, room for its line, not on a grid side whose line is at its maximum, nor while its air factory is
    /// due, `air_due`: another barracks before it left the Kingdom's Stables late). The busiest first, the order of
    /// `producer_kinds` on a tie. None: none due.
    pub(crate) fn busy_producer(
        &self,
        e: u8,
        my_b: &[Id],
        schedule: usize,
        air_due: bool,
        main: bool,
    ) -> Option<BldgKind> {
        let d = self.tuning(e);
        let sp = d.spend;
        if self.res[e as usize][0] < sp.busy_bank
            || self.ai().saving_since.is_some()
            || self.room(e) < self.places(e, 4)
        {
            return None;
        }
        let f = self.factions[e as usize];
        let mut best: Option<(f64, BldgKind)> = None;
        for k in self
            .producer_kinds(e)
            .into_iter()
            .filter(|&k| (k == f.ai.rax) == main)
        {
            let (all, done) = (self.ai_count(my_b, false, k), self.ai_count(my_b, true, k));
            let share = self.busy_share(e, k);
            if done == 0 || all > done || share < sp.busy_share {
                continue;
            }
            let under = if k == f.ai.rax {
                let room = if f.grid {
                    self.room(e).min(self.line_max(e) - self.line_used(e))
                } else {
                    self.room(e)
                };
                self.factories(e, my_b) < schedule + d.extra_rax
                    && room >= self.places(e, 4)
                    && !self.line_capped(e)
                    && !air_due
            } else {
                sp.busy_most
                    .iter()
                    .find(|m| m.0 == k)
                    .is_some_and(|m| all < m.1)
            };
            if under
                && f.builds(k)
                && self.has_req(e, k)
                && self.single_room(e, k)
                && best.is_none_or(|(s, _)| share > s)
            {
                best = Some((share, k));
            }
        }
        best.map(|(_, k)| k)
    }

    /// Long-distance mining (`Spend::far_tiles`), until seat taking its turn has two headquarters standing: its workers
    /// past its home field's crew (`Spend::natural_crew`) go to the nearest free field on its side (`far_field`), a raid
    /// there brings them home (and none goes for `Spend::far_rest` seconds), and once its natural stands those still out
    /// come home to its nearest field. Ordinary gather orders, charged to its hands.
    pub(crate) fn ai_far_mining(&mut self, brain: &mut Brain) {
        let Brain { e, t, harv, .. } = brain.clone();
        let d = self.level();
        let sp = d.spend;
        if sp.far_tiles <= 0 || sp.natural_crew == 0 {
            return;
        }
        let homes: Vec<(f64, f64)> = self
            .bldgs
            .iter()
            .filter(|b| b.team == e && b.kind.def().hq && b.done)
            .map(|b| (b.x, b.y))
            .collect();
        let Some(main) = self
            .bldgs
            .iter()
            .find(|b| b.team == e && b.kind.def().hq && b.done)
            .map(|b| (b.tx, b.ty, b.w, b.h))
        else {
            return;
        };
        let (hx, hy) = homes[0];
        let at_home = |n: &crate::map::Node| {
            homes
                .iter()
                .any(|&(x, y)| dist(n.x, n.y, x, y) < FIELD * TILE)
        };
        // (each worker on a field: its node and whether that field is by a headquarters of ours that stands)
        let mining: Vec<(Id, Id, bool)> = harv
            .iter()
            .filter_map(|&h| match self.ai_task(h) {
                Task::Gather { node, .. } => self.map.node(node).map(|n| (h, node, at_home(n))),
                _ => None,
            })
            .collect();
        let out: Vec<Id> = mining.iter().filter(|m| !m.2).map(|m| m.0).collect();
        let home_node = |w: &World, x: f64, y: f64| {
            let (hx, hy) = w.home_of(x, y);
            w.nearest_node(hx, hy, 800.0)
        };
        // Its natural stands: those still out come home, to the field nearest each.
        if homes.len() >= 2 {
            for h in out {
                let u = self.unit(h).unwrap();
                if let Some(n) = home_node(self, u.x, u.y) {
                    self.ai_gather(Why::Economy, h, n);
                }
            }
            self.ai_mut().far = None;
            return;
        }
        // Its field: still free (`far_field`'s terms), else another at most every half minute.
        let far = self.ai().far.filter(|&n| self.far_free(e, n));
        let far = match far {
            Some(n) => Some(n),
            None if t - self.ai().far_looked >= 30.0 => {
                self.ai_mut().far_looked = t;
                self.far_field(e, main, sp.far_tiles)
            }
            None => None,
        };
        self.ai_mut().far = far;
        let Some(far) = far else { return };
        // A raid there: armed enemies it sees near the field, or near one of its workers out there or on the way, bring
        // them home (raiders hunt workers on the road too: watching the field alone, its far miners fell to them by the
        // dozen).
        let (fx, fy) = self.map.node(far).map(|n| (n.x, n.y)).unwrap();
        let spots: Vec<(f64, f64)> = std::iter::once((fx, fy))
            .chain(
                mining
                    .iter()
                    .filter(|m| m.1 == far)
                    .filter_map(|m| self.unit(m.0).map(|u| (u.x, u.y))),
            )
            .collect();
        let raided = self.units.iter().any(|u| {
            self.hostile(u.team)
                && u.kind.def().threat()
                && self.ai_sees_unit(u)
                && spots
                    .iter()
                    .any(|&(x, y)| dist(u.x, u.y, x, y) < sp.far_raid * TILE)
        });
        if raided {
            let back: Vec<Id> = mining.iter().filter(|m| m.1 == far).map(|m| m.0).collect();
            if let Some(n) = self.nearest_node(hx, hy, 800.0)
                && !back.is_empty()
            {
                self.ai_order(Why::Economy, Order::Gather(back, n));
            }
            self.ai_mut().far_rest = t + sp.far_rest;
            return;
        }
        if t < self.ai().far_rest {
            return;
        }
        // Its surplus past the home field's crew: those mining at home with nothing in hand, on their way or waiting.
        let crew = self.crew_of(e, sp.natural_crew);
        let at_mine = mining.iter().filter(|m| m.2).count();
        let movers: Vec<Id> = mining
            .iter()
            .filter(|m| m.2)
            .map(|m| m.0)
            .filter(|&h| {
                self.unit(h).is_some_and(|u| u.carry == 0)
                    && matches!(
                        self.ai_task(h),
                        Task::Gather {
                            phase: Phase::Go | Phase::Wait,
                            ..
                        }
                    )
            })
            .take(at_mine.saturating_sub(crew))
            .collect();
        if !movers.is_empty() {
            self.ai_order(Why::Economy, Order::Gather(movers, far));
        }
    }

    /// Whether mine `n` is still a free field for seat `e`'s far mining: gold left, no headquarters of anyone else's by it
    /// (nor a finished one of its own: that is a base's field), and nearer its own start than any enemy's.
    pub(crate) fn far_free(&self, e: u8, n: Id) -> bool {
        let Some(n) = self.map.node(n) else {
            return false;
        };
        let from = |(x, y): (f64, f64)| jsmath::hypot(n.tx as f64 - x, n.ty as f64 - y);
        let start = |s: usize| {
            let (x, y) = self.map.bases[s];
            (x as f64 + 2.0, y as f64 + 2.0)
        };
        let mine = from(start(e as usize));
        n.amount > 0
            && !self.bldgs.iter().any(|b| {
                b.kind.def().hq
                    && (b.team != e || b.done)
                    && from((b.tx as f64 + 2.0, b.ty as f64 + 2.0)) <= FIELD
            })
            && (0..self.seats())
                .filter(|&s| s < self.map.bases.len() && self.enemies(e, s as u8))
                .all(|s| from(start(s)) > mine)
    }

    /// The nearest free field (`far_free`) within `most` path tiles of seat `e`'s main (its headquarters' footprint
    /// `tx, ty, w, h`), by its workers' walk (octile steps, no corner cut) from the free ring round the headquarters to
    /// the free ring round the mine; None: none that near.
    pub(crate) fn far_field(
        &self,
        e: u8,
        (tx, ty, w, h): (i32, i32, i32, i32),
        most: i32,
    ) -> Option<Id> {
        let foot = self.foot(self.factions[e as usize].worker);
        let map = &self.map;
        let pass = |x: i32, y: i32| map.in_map(x, y) && map.passable(foot, x, y);
        // (tenths of a tile: 10 a step, 14 a diagonal one)
        let cap = most * 10;
        let mut cost = vec![i32::MAX; map.rock.len()];
        let mut heap = BinaryHeap::new();
        for y in ty - 1..=ty + h {
            for x in tx - 1..=tx + w {
                if pass(x, y) {
                    cost[map.idx(x, y)] = 0;
                    heap.push(Reverse((0, map.idx(x, y))));
                }
            }
        }
        while let Some(Reverse((c, i))) = heap.pop() {
            if c > cost[i] || c > cap {
                continue;
            }
            let (x, y) = ((i as i32) % map.w, (i as i32) / map.w);
            for (dx, dy) in [
                (1, 0),
                (-1, 0),
                (0, 1),
                (0, -1),
                (1, 1),
                (1, -1),
                (-1, 1),
                (-1, -1),
            ] {
                let (nx, ny) = (x + dx, y + dy);
                if !pass(nx, ny) || (dx != 0 && dy != 0 && (!pass(x + dx, y) || !pass(x, y + dy))) {
                    continue;
                }
                let nc = c + if dx != 0 && dy != 0 { 14 } else { 10 };
                let j = map.idx(nx, ny);
                if nc < cost[j] {
                    cost[j] = nc;
                    heap.push(Reverse((nc, j)));
                }
            }
        }
        map.nodes
            .iter()
            .filter(|n| self.far_free(e, n.id))
            .filter_map(|n| {
                let ring = (n.ty - 1..=n.ty + n.s)
                    .flat_map(|y| (n.tx - 1..=n.tx + n.s).map(move |x| (x, y)))
                    .filter(|&(x, y)| map.in_map(x, y))
                    .map(|(x, y)| cost[map.idx(x, y)])
                    .min()?;
                (ring <= cap).then_some((ring, n.id))
            })
            .min()
            .map(|(_, id)| id)
    }
}
