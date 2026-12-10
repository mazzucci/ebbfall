//! The AI's economy: workers on gold, more harvesters, staffing an expansion.

use super::*;

/// Workers the AI adds for each base past its first, up to `CREW_BASES` of them (one before Nov 13: under the cap of
/// 40 a third base brought only a Market and fresh fields; under caps of 100 and more a crew of two bases left every
/// later base idle, and long games flat).
const EXP_CREW: usize = 3;
const CREW_BASES: usize = 3;
/// The workers inside a mine at once the levels' crews (`Diff::harv`) are written for (seven before the economy's
/// second round, the cap of every worker then).
const CREW_CAP: usize = 7;

impl World {
    /// The point our nearest finished Core stands on (where harvesters should mine), else the given point.
    pub(crate) fn home_of(&self, x: f64, y: f64) -> (f64, f64) {
        self.bldgs
            .iter()
            .filter(|b| b.team == self.seat() && b.kind.def().hq && b.done)
            .min_by(|a, b| {
                dist(a.x, a.y, x, y)
                    .total_cmp(&dist(b.x, b.y, x, y))
                    .then(a.id.cmp(&b.id))
            })
            .map_or((x, y), |b| (b.x, b.y))
    }

    /// Our finished buildings that pay by themselves (Markets, Wind turbines).
    pub fn payers(&self, e: u8) -> usize {
        self.bldgs
            .iter()
            .filter(|b| b.team == e && b.done && b.kind.def().pays > 0.0)
            .count()
    }

    /// Workers: idle ones mine gold from their own base. (A Market needs no crew: it pays by itself.)
    pub(crate) fn ai_workers(&mut self, brain: &mut Brain) {
        let Brain { harv, .. } = brain.clone();
        for &h in &harv {
            let u = self.unit(h).unwrap();
            if self.ai_task(h) == Task::Idle {
                let (hx, hy) = self.home_of(u.x, u.y); // never the enemy's fields
                let n = self
                    .nearest_node(hx, hy, 800.0)
                    .or_else(|| self.nearest_node(hx, hy, 1200.0))
                    .or_else(|| self.our_side_node(self.seat(), hx, hy, &|_| true));
                if let Some(n) = n {
                    self.ai_gather(Why::Economy, h, n);
                }
            }
        }
        brain.payers = self.payers(self.seat());
    }

    /// Every mine near home dry (its idle workers would stand there for good): the nearest mine with gold to (x, y)
    /// that lies nearer one of our buildings than any enemy's, wherever it is (never the enemy's fields).
    pub(crate) fn our_side_node(
        &self,
        e: u8,
        x: f64,
        y: f64,
        allowed: &dyn Fn(&crate::map::Node) -> bool,
    ) -> Option<Id> {
        let near = |n: &crate::map::Node, ours: bool| {
            self.bldgs
                .iter()
                .filter(|b| {
                    if ours {
                        b.team == e
                    } else {
                        self.enemies(e, b.team) && (self.is_ai(e) || self.sees_bldg(e, b))
                    }
                })
                .map(|b| dist(b.x, b.y, n.x, n.y))
                .fold(f64::INFINITY, f64::min)
        };
        self.map
            .nodes
            .iter()
            .filter(|n| n.amount > 0 && allowed(n) && near(n, true) < near(n, false))
            .min_by(|a, b| {
                dist(a.x, a.y, x, y)
                    .total_cmp(&dist(b.x, b.y, x, y))
                    .then(a.id.cmp(&b.id))
            })
            .map(|n| n.id)
    }

    /// The crew the AI trains workers for, with `cores` finished Cores (`harv_target_of` the seat taking its turn).
    pub(crate) fn harv_target(&self, cores: usize) -> usize {
        self.harv_target_of(self.seat(), cores)
    }

    /// The crew AI seat `e` trains workers for, with `cores` finished Cores: its difficulty's, and `EXP_CREW` more
    /// for each base past the first, up to `CREW_BASES`; in its worker's crew size for a mine (`crew_of`).
    pub fn harv_target_of(&self, e: u8, cores: usize) -> usize {
        let d = self.tuning(e);
        // (crews at the knee, `Spend::mine_crew`: its crew a mine its headquarters work, those going up too when `cores`
        // counts one more than stand; crews.rs)
        if d.spend.mine_crew > 0 {
            let done = self
                .bldgs
                .iter()
                .filter(|b| b.team == e && b.kind.def().hq && b.done)
                .count();
            return self.knee_crew(e, cores > done);
        }
        let more = cores.saturating_sub(1).min(CREW_BASES);
        // (more a base on a level that spends early, `Spend::base_crew`)
        let per = if d.spend.base_crew > 0 {
            d.spend.base_crew
        } else {
            EXP_CREW
        };
        self.crew_of(e, d.harv + per * more)
    }

    /// A crew of `n` in seat `e`'s workers, sized by income: the levels' crews are written for a mine of `CREW_CAP`
    /// inside at once, so the worker a mine fits most of (`MINE_CAP_MOST`: eight Villagers) keeps as many more, and
    /// any other people's crew brings in at least as much gold a trip as that one (five Bots fit a mine, but each
    /// carries more: fewer of them, as much income). Sized by the mine's cap instead, the Expedition's crew mined
    /// some 15% less than the Kingdom's on every level, and Easy's, with no machines, lost every game (the PM, Nov
    /// 13; Stelian, Nov 12: the Kingdom many and cheap, the Expedition few and efficient).
    pub fn crew_of(&self, e: u8, n: usize) -> usize {
        let most = FACTIONS
            .iter()
            .map(|f| f.worker.def())
            .max_by_key(|w| w.mine_cap)
            .unwrap();
        let reference = (n * MINE_CAP_MOST as usize + CREW_CAP / 2) / CREW_CAP;
        let gold = reference * most.mine_load as usize;
        let load = self.factions[e as usize].worker.def().mine_load.max(1) as usize;
        gold.div_ceil(load)
    }

    /// More harvesters while short of the target; an expansion gets five from the main base.
    pub(crate) fn ai_harvesters(&mut self, brain: &mut Brain) {
        let Brain { harv, my_b, .. } = brain.clone();
        // Economy and build order.
        let queued_h: usize = my_b
            .iter()
            .map(|&id| {
                self.bldg(id)
                    .unwrap()
                    .queued_kinds()
                    .filter(|&&q| q.def().worker)
                    .count()
            })
            .sum::<usize>()
            + self.ai_queuing(self.seat(), &|k| k.def().worker);
        let cores: Vec<Id> = my_b
            .iter()
            .copied()
            .filter(|&id| self.bldg(id).is_some_and(|b| b.kind.def().hq && b.done))
            .collect();
        // (on a level that spends early, `Spend::base_crew`: one base more while its natural goes up, or while its home
        // field is saturated with a near field to mine meanwhile: the workers it will need there; spend.rs)
        let e = self.seat();
        let ahead = self.tuning(e).spend.base_crew > 0
            && (self.ai_count(&my_b, false, self.factions[e as usize].hq) > cores.len()
                || (self.saturated(e, &my_b, harv.len()) && self.ai().far.is_some()));
        let harv_target = self.harv_target(cores.len() + ahead as usize);
        // A builder stays at its site until the building stands (either people), so the AI keeps one spare for it: it
        // replaces one worker away building or repairing, so its income does not dip with every building it raises.
        // (One at most: workers are never disbanded, so more would stay for good.)
        let away = harv
            .iter()
            .filter(|&&h| matches!(self.ai_task(h), Task::Build { .. } | Task::Repair { .. }))
            .count();
        let crew = harv.len() - away.min(1);
        let mut queued = queued_h;
        // (crews at the knee: the headquarters whose own mines are shortest of their crews first, crews.rs)
        let knee = self.tuning(e).spend.mine_crew;
        let order: Vec<Id> = if knee > 0 {
            let mut by: Vec<(i64, Id)> = cores
                .iter()
                .map(|&c| (-(self.base_shortfall(c, &harv) as i64), c))
                .collect();
            by.sort();
            by.into_iter().map(|p| p.1).collect()
        } else {
            cores.clone()
        };
        for &c in &order {
            if crew + queued < harv_target
                && self.ai_queue_len(c) == 0
                && self.ai_order(
                    Why::Produce,
                    Order::Queue(c, self.factions[self.seat() as usize].worker),
                )
            {
                queued += 1;
            }
        }
        // (crews at the knee: every mine its headquarters work to its crew, the surplus of one moved to another; crews.rs)
        if knee > 0 {
            self.ai_balance_crews(&harv);
            brain.cores = cores;
            return;
        }
        // An expansion gets harvesters from the main base until five work its fields.
        if let Some(&exp) = cores.get(1) {
            let (ex, ey) = (self.bldg(exp).unwrap().x, self.bldg(exp).unwrap().y);
            let near_exp = |w: &World, h: Id| match w.unit(h).map(|_| w.ai_task(h)) {
                // (one that ran from a raid there still works there: no replacement sent into the raid)
                Some(
                    Task::Gather { node, .. }
                    | Task::Flee {
                        node: Some(node), ..
                    },
                ) => w
                    .map
                    .node(node)
                    .is_some_and(|n| dist(n.x, n.y, ex, ey) < 400.0), // the radius it assigns within
                _ => false,
            };
            let working = harv.iter().filter(|&&h| near_exp(self, h)).count();
            // (five and eight in the levels' crews: in its own workers, `crew_of`)
            let e = self.seat();
            if working < self.crew_of(e, 5) && harv.len() >= self.crew_of(e, 8) {
                let mover = harv.iter().copied().find(|&h| {
                    let u = self.unit(h).unwrap();
                    !near_exp(self, h)
                        && u.carry == 0
                        && matches!(
                            self.ai_task(h),
                            Task::Gather {
                                phase: Phase::Go | Phase::Wait,
                                ..
                            }
                        )
                });
                if let (Some(h), Some(n)) = (mover, self.nearest_node(ex, ey, 400.0)) {
                    self.ai_gather(Why::Economy, h, n);
                }
            }
        }
        brain.cores = cores;
    }
}

#[cfg(test)]
mod tests {
    use crate::data::*;
    use crate::world::World;

    #[test]
    fn the_crew_grows_with_each_base_up_to_four() {
        // Workers for each base past the first (`EXP_CREW`), up to four bases: under caps of 100 and more a crew of two
        // bases left every later base idle, and long games flat.
        let w = World::new(17, 1);
        let crew: Vec<usize> = (1..=5).map(|c| w.harv_target_of(ENEMY, c)).collect();
        assert!(
            crew[0] < crew[1] && crew[1] < crew[2] && crew[2] < crew[3],
            "{crew:?}"
        );
        assert_eq!(crew[3], crew[4], "no more past four: {crew:?}");
    }
}
