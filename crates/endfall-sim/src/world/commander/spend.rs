//! The spend items: a building placed and raised, units queued, a research started. Buildings are shared with the
//! player: the runner only adds to a production queue (up to its item's count, `QUEUE_DEPTH` deep at one building) and
//! never cancels the player's entries.

use super::checks::researched_at;
use super::*;

impl World {
    pub(super) fn run_spend(&mut self, seat: u8, c: &mut Commander, run: &mut Run) -> State {
        match run.item.body.clone() {
            Body::Build {
                kind,
                tx,
                ty,
                builder,
            } => self.run_build(seat, c, run, (kind, tx, ty), builder),
            Body::Train { kind, count, at } => self.run_train(seat, c, run, kind, count, at),
            Body::Research { up } => self.run_research(seat, c, run, up),
            _ => State::Active,
        }
    }

    fn run_build(
        &mut self,
        seat: u8,
        c: &mut Commander,
        run: &mut Run,
        (kind, tx, ty): (BldgKind, i32, i32),
        builder: Option<Id>,
    ) -> State {
        if let Some(site) = run.site {
            let Some(b) = self.bldg(site) else {
                return State::Failed(Why::SiteLost);
            };
            if b.done {
                self.back_to_work(seat, c, &run.given);
                return State::Done;
            }
            let (bx, by) = (b.x, b.y);
            if !self
                .units
                .iter()
                .any(|u| u.task == (Task::Build { b: site }))
            {
                // (its builder fell or was taken: another of the plan's)
                if let Some(w) = self.free_worker(seat, c, bx, by) {
                    match self.plan_order(
                        seat,
                        c,
                        &Command::Build {
                            unit: w,
                            bldg: site,
                        },
                    ) {
                        Some(_) => run.given = vec![w],
                        None => return State::Waiting(Why::Hands),
                    }
                }
            }
            return State::Active;
        }
        if let Some(req) = kind.def().req.filter(|_| !self.has_req(seat, kind)) {
            return State::Waiting(Why::Needs(req));
        }
        if !self.hq_room(seat, kind) || !self.single_room(seat, kind) {
            return State::Failed(Why::Limit);
        }
        if let Some(r) = self.place_refusal(kind, tx, ty, seat) {
            return State::Failed(Why::Refused(r));
        }
        if !self.can_afford(seat, kind.def().cost) {
            return State::Waiting(Why::Gold);
        }
        let d = kind.def();
        let (cx, cy) = (
            (tx as f64 + d.w as f64 / 2.0) * TILE,
            (ty as f64 + d.h as f64 / 2.0) * TILE,
        );
        let worker = match builder {
            Some(b) if self.unit(b).is_none() => return State::Failed(Why::BuilderLost),
            Some(b) if !c.owns(b) => return State::Waiting(Why::Held),
            Some(b) => b,
            None => match self.free_worker(seat, c, cx, cy) {
                Some(w) => w,
                None => return State::Waiting(Why::NoWorker),
            },
        };
        let place = Command::Place {
            kind,
            tx,
            ty,
            builder: Some(worker),
        };
        match self.plan_order(seat, c, &place) {
            None => State::Waiting(Why::Hands),
            Some(Err(_)) => State::Failed(Why::Order),
            Some(Ok(())) => {
                run.site = self
                    .bldgs
                    .iter()
                    .find(|b| b.team == seat && b.kind == kind && (b.tx, b.ty) == (tx, ty))
                    .map(|b| b.id);
                run.given = vec![worker];
                if run.site.is_some() {
                    State::Active
                } else {
                    State::Failed(Why::Order)
                }
            }
        }
    }

    /// The plan's workers idle by a finished site go back to mining (one action).
    fn back_to_work(&mut self, seat: u8, c: &mut Commander, crew: &[Id]) {
        let orders: Vec<Command> = crew
            .iter()
            .filter_map(|&id| {
                let u = self
                    .unit(id)
                    .filter(|u| u.team == seat && u.task == Task::Idle)?;
                if !c.owns(id) {
                    return None;
                }
                let node = u
                    .last_node
                    .filter(|&n| self.map.node(n).is_some_and(|n| n.amount > 0))
                    .or_else(|| self.nearest_node(u.x, u.y, 40.0 * TILE))?;
                Some(Command::Gather { unit: id, node })
            })
            .collect();
        self.plan_orders(seat, c, &orders);
    }

    /// The plan's nearest free worker to (x, y): idle, or on its way to a mine with nothing carried; not inside a mine,
    /// building or repairing. Ties: the lower id.
    pub(super) fn free_worker(&self, seat: u8, c: &Commander, x: f64, y: f64) -> Option<Id> {
        self.units
            .iter()
            .filter(|u| {
                u.team == seat
                    && u.kind.def().worker
                    && c.owns(u.id)
                    && u.stun <= 0.0
                    && u.carry == 0
                    && u.no_build_until <= self.time
                    && (u.task == Task::Idle
                        || matches!(
                            u.task,
                            Task::Gather {
                                phase: Phase::Go | Phase::Wait,
                                ..
                            }
                        ))
            })
            .map(|u| ((u.x - x) * (u.x - x) + (u.y - y) * (u.y - y), u.id))
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
            .map(|m| m.1)
    }

    fn run_train(
        &mut self,
        seat: u8,
        c: &mut Commander,
        run: &mut Run,
        kind: UnitKind,
        count: u16,
        at: Option<Id>,
    ) -> State {
        if run.count >= count {
            return State::Done;
        }
        if let Some(req) = kind.def().req.filter(|&r| !self.has_bldg(seat, r)) {
            return State::Waiting(Why::Needs(req));
        }
        let able = |b: &Bldg| b.team == seat && b.done && b.kind.def().trains.contains(&kind);
        let producers: Vec<(usize, Id)> = match at {
            Some(id) => match self.bldg(id) {
                None => return State::Failed(Why::SiteLost),
                Some(b) if !able(b) => return State::Waiting(Why::Needs(b.kind)),
                Some(b) => vec![(b.queue.len(), b.id)],
            },
            None => self
                .bldgs
                .iter()
                .filter(|b| able(b))
                .map(|b| (b.queue.len(), b.id))
                .collect(),
        };
        if producers.is_empty() {
            let f = self.factions[seat as usize];
            let maker = std::iter::once(f.hq)
                .chain(f.build_basic.iter().chain(f.build_advanced).copied())
                .find(|k| k.def().trains.contains(&kind));
            return State::Waiting(maker.map_or(Why::Busy, Why::Needs));
        }
        let started = if run.count > 0 {
            State::Active
        } else {
            State::Waiting(Why::Busy)
        };
        let Some(&(_, b)) = producers.iter().filter(|p| p.0 < QUEUE_DEPTH).min() else {
            return started;
        };
        if self.room(seat) < self.takes(seat, kind) {
            return State::Waiting(Why::Places);
        }
        if !self.can_afford(seat, self.unit_cost(seat, kind)) {
            return State::Waiting(Why::Gold);
        }
        match self.plan_order(seat, c, &Command::Queue { bldg: b, kind }) {
            None => State::Waiting(Why::Hands),
            Some(Err(_)) => State::Failed(Why::Order),
            Some(Ok(())) => {
                run.count += 1;
                run.site = Some(b);
                if run.count >= count {
                    State::Done
                } else {
                    State::Active
                }
            }
        }
    }

    fn run_research(&mut self, seat: u8, c: &mut Commander, run: &mut Run, up: Upgrade) -> State {
        let level = self.upgrades[seat as usize][up.index()];
        if let Some(lab) = run.site {
            if level as u16 >= run.count {
                return State::Done;
            }
            return match self.bldg(lab) {
                Some(b) if b.research.is_some_and(|(u, _)| u == up) => State::Active,
                Some(_) => State::Failed(Why::Canceled),
                None => State::Failed(Why::SiteLost),
            };
        }
        if level >= up.levels() {
            return State::Failed(Why::Maxed);
        }
        let mine = |b: &&Bldg| b.team == seat;
        if self
            .bldgs
            .iter()
            .filter(mine)
            .any(|b| b.research.is_some_and(|(u, _)| u == up))
        {
            return State::Waiting(Why::Busy);
        }
        if let Some(req) = up.def().req.filter(|&r| !self.has_bldg(seat, r)) {
            return State::Waiting(Why::Needs(req));
        }
        let labs: Vec<&Bldg> = self
            .bldgs
            .iter()
            .filter(mine)
            .filter(|b| b.done && b.kind.def().researches.contains(&up))
            .collect();
        if labs.is_empty() {
            let at = researched_at(self.factions[seat as usize], up);
            return State::Waiting(at.map_or(Why::Busy, Why::Needs));
        }
        let Some(lab) = labs.iter().find(|b| b.research.is_none()).map(|b| b.id) else {
            return State::Waiting(Why::Busy);
        };
        if !self.can_afford(seat, up.cost(level + 1)) {
            return State::Waiting(Why::Gold);
        }
        match self.plan_order(seat, c, &Command::Research { bldg: lab, up }) {
            None => State::Waiting(Why::Hands),
            Some(Err(_)) => State::Failed(Why::Order),
            Some(Ok(())) => {
                run.site = Some(lab);
                run.count = level as u16 + 1;
                State::Active
            }
        }
    }
}
