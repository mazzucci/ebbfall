//! The spend items: a building placed and raised, units queued, a research started. Buildings are shared with the
//! player: the runner only adds to a production queue (up to its item's count, `QUEUE_DEPTH` deep at one building) and
//! never cancels the player's entries.

use super::checks::researched_at;
use super::*;

impl World {
    pub(super) fn run_spend(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
    ) -> State {
        if let Body::BuildAt {
            kind,
            mine,
            builder,
        } = items[i].item.body
        {
            return self.run_build_at(seat, c, items, i, (kind, mine), builder);
        }
        let run = &mut items[i];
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
                // (done once its crew went back to mining: their action announced on this item's account)
                let id = run.item.id;
                return if self.back_to_work(seat, c, id, &run.given) {
                    State::Active
                } else {
                    State::Done
                };
            }
            let (bx, by) = (b.x, b.y);
            if !self
                .units
                .iter()
                .any(|u| u.task == (Task::Build { b: site }))
            {
                // (its builder fell or went elsewhere: another worker)
                if let Some(w) = self.free_worker(seat, bx, by) {
                    let build = Command::Build {
                        unit: w,
                        bldg: site,
                    };
                    let id = run.item.id;
                    self.announce(seat, c, id, vec![build], Outcome::Given(vec![w]));
                }
            }
            return State::Active;
        }
        if let Some(req) = kind.def().req.filter(|_| !self.has_req(seat, kind)) {
            return State::Waiting(self.needs(seat, req));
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
            Some(b) => b,
            None => match self.free_worker(seat, cx, cy) {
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
        let site = Outcome::Site {
            kind,
            tx,
            ty,
            worker,
        };
        if self.announce(seat, c, run.item.id, vec![place], site) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        }
    }

    /// A headquarters by a mine: its spot found now (the site scorer's, explored ground only), then as a build; on
    /// ground not yet explored it waits "needs scouting", and sends one idle unit to look.
    fn run_build_at(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        (kind, mine): (BldgKind, Id),
        builder: Option<Id>,
    ) -> State {
        if let Some(site) = items[i].site.and_then(|s| self.bldg(s)) {
            let (tx, ty) = (site.tx, site.ty);
            return self.run_build(seat, c, &mut items[i], (kind, tx, ty), builder);
        }
        if self.seen_empty(seat, mine, &c.empty_mines) {
            return State::Failed(Why::MineEmpty);
        }
        match self.site_by_mine(seat, kind, mine) {
            Ok((tx, ty)) => {
                // (its scout, if any, is free again)
                items[i].members.clear();
                self.run_build(seat, c, &mut items[i], (kind, tx, ty), builder)
            }
            Err((Why::NeedsScouting, Some((sx, sy)))) => {
                self.send_scout(seat, c, items, i, (sx, sy));
                State::Waiting(Why::NeedsScouting)
            }
            Err((why, _)) => State::Failed(why),
        }
    }

    /// A scout toward (x, y), the unexplored ground a headquarters spot by a mine waits on: its unit sent again once it
    /// stopped, else a free idle army unit (in no other item under way, and not of the home pool while a wave draws on it),
    /// taken as the item's member as any group's.
    fn send_scout(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        (x, y): (f64, f64),
    ) {
        items[i]
            .members
            .retain(|&id| self.unit(id).is_some_and(|u| u.team == seat));
        let scout = match items[i].members.first() {
            Some(&u) if self.u(u).task != Task::Idle => return, // (on its way)
            Some(&u) => u,
            None => {
                let home_drawn = items.iter().enumerate().any(|(j, r)| {
                    j != i
                        && !r.state.ended()
                        && matches!(r.item.body, Body::Wave { pool: None, .. })
                });
                let home = if home_drawn {
                    self.home_army(seat)
                } else {
                    Vec::new()
                };
                let busy = |id: Id| {
                    items
                        .iter()
                        .enumerate()
                        .any(|(j, o)| j != i && !o.state.ended() && o.members.contains(&id))
                };
                let Some(u) = self
                    .units
                    .iter()
                    .filter(|u| {
                        u.team == seat
                            && u.task == Task::Idle
                            && !u.kind.def().worker
                            && !busy(u.id)
                            && home.binary_search(&u.id).is_err()
                    })
                    .map(|u| (dist(u.x, u.y, x, y), u.id))
                    .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
                    .map(|s| s.1)
                else {
                    return;
                };
                self.take_members(c, items, i, vec![u]);
                u
            }
        };
        let go = vec![Command::Move { unit: scout, x, y }];
        self.announce(seat, c, items[i].item.id, go, Outcome::Given(vec![scout]));
    }

    /// Workers idle by a finished site go back to mining (one action, announced for item `item`): whether it was.
    fn back_to_work(&mut self, seat: u8, c: &mut Commander, item: u16, crew: &[Id]) -> bool {
        let orders: Vec<Command> = crew
            .iter()
            .filter_map(|&id| {
                let u = self
                    .unit(id)
                    .filter(|u| u.team == seat && u.task == Task::Idle)?;
                let node = u
                    .last_node
                    .filter(|&n| self.map.node(n).is_some_and(|n| n.amount > 0))
                    .or_else(|| self.nearest_node(u.x, u.y, 40.0 * TILE))?;
                Some(Command::Gather { unit: id, node })
            })
            .collect();
        self.announce(seat, c, item, orders, Outcome::None)
    }

    /// Why an item waits for building `k`: it, and what it needs in turn if that is missing too.
    pub(super) fn needs(&self, seat: u8, k: BldgKind) -> Why {
        match k.def().req.filter(|&r| !self.has_bldg(seat, r)) {
            Some(r) => Why::NeedsChain(k, r),
            None => Why::Needs(k),
        }
    }

    /// The seat's nearest free worker to (x, y): idle, or on its way to a mine with nothing carried; not inside a mine,
    /// building or repairing. Ties: the lower id.
    pub(super) fn free_worker(&self, seat: u8, x: f64, y: f64) -> Option<Id> {
        self.units
            .iter()
            .filter(|u| {
                u.team == seat
                    && u.kind.def().worker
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
        let able = |b: &Bldg| b.team == seat && b.done && b.kind.def().trains.contains(&kind);
        let producers: Vec<(usize, Id)> = match at {
            Some(id) => match self.bldg(id) {
                None => return State::Failed(Why::SiteLost),
                Some(b) if !able(b) => return State::Waiting(self.needs(seat, b.kind)),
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
            // (the missing producer first, then what it needs: "needs a Stables, which needs a Blacksmith")
            return State::Waiting(maker.map_or(Why::Busy, |m| self.needs(seat, m)));
        }
        if let Some(req) = kind.def().req.filter(|&r| !self.has_bldg(seat, r)) {
            return State::Waiting(self.needs(seat, req));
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
        let queue = Command::Queue { bldg: b, kind };
        if self.announce(seat, c, run.item.id, vec![queue], Outcome::Queued(b)) {
            State::Active
        } else {
            if run.count > 0 {
                State::Active
            } else {
                State::Waiting(Why::Hands)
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
        let labs: Vec<&Bldg> = self
            .bldgs
            .iter()
            .filter(mine)
            .filter(|b| b.done && b.kind.def().researches.contains(&up))
            .collect();
        if labs.is_empty() {
            let at = researched_at(self.factions[seat as usize], up);
            return State::Waiting(at.map_or(Why::Busy, |k| self.needs(seat, k)));
        }
        if let Some(req) = up.def().req.filter(|&r| !self.has_bldg(seat, r)) {
            return State::Waiting(self.needs(seat, req));
        }
        let Some(lab) = labs.iter().find(|b| b.research.is_none()).map(|b| b.id) else {
            return State::Waiting(Why::Busy);
        };
        if !self.can_afford(seat, up.cost(level + 1)) {
            return State::Waiting(Why::Gold);
        }
        let research = Command::Research { bldg: lab, up };
        let effect = Outcome::Research(lab, level + 1);
        if self.announce(seat, c, run.item.id, vec![research], effect) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        }
    }
}
