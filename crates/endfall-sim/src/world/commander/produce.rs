//! The produce item (standing): its buildings kept busy with a unit mix, one unit queued at a time a building (the one in
//! training: the runner's turn and `LEAD` leave a gap of about half a second between units, small against a unit's
//! training), the kind furthest below its weight first; supply raised ahead of need when asked, as the AI's economy
//! does (a lead that grows with the producers running); an army cap; the buildings' rally point, set last (a rally never
//! holds up the queue). Outside the spend order: it blocks nothing, and yields to a spend item that has waited
//! `SAVING_TICKS`: for gold, it then spends nothing until that one is bought; for places, it queues nothing more but
//! still raises supply. One action a turn, as every item.

use super::*;

impl World {
    pub(super) fn run_produce(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &[Run],
        i: usize,
    ) -> State {
        let Body::Produce {
            ref at,
            ref mix,
            supply,
            cap,
            rally,
        } = items[i].item.body
        else {
            return State::Active;
        };
        let id = items[i].item.id;
        // (a spend item that has waited long enough comes first: for gold, until bought; for places, no new queue)
        let tick = self.tick;
        let saver = |why: Why| {
            items
                .iter()
                .find(|r| {
                    r.item.body.spends()
                        && r.state == State::Waiting(why)
                        && r.saving.is_some_and(|t| tick >= t + SAVING_TICKS)
                })
                .map(|r| r.item.id)
        };
        if let Some(g) = saver(Why::Gold) {
            return State::Waiting(Why::Saving(g));
        }
        let for_places = saver(Why::Places);
        let wanted = |k: UnitKind| mix.iter().any(|m| m.0 == k && m.1 > 0);
        let chosen = |b: &Bldg| match at {
            Producers::Every => true,
            Producers::Kind(k) => b.kind == *k,
            Producers::Ids(ids) => ids.contains(&b.id),
        };
        let producers: Vec<Id> = self
            .bldgs
            .iter()
            .filter(|b| {
                b.team == seat
                    && b.done
                    && chosen(b)
                    && b.kind.def().trains.iter().any(|&k| wanted(k))
            })
            .map(|b| b.id)
            .collect();
        if producers.is_empty() {
            let f = self.factions[seat as usize];
            let maker = std::iter::once(f.hq)
                .chain(f.build_basic.iter().chain(f.build_advanced).copied())
                .find(|k| {
                    k.def().trains.iter().any(|&u| wanted(u))
                        && !matches!(at, Producers::Kind(x) if x != k)
                });
            return State::Waiting(maker.map_or(Why::Busy, |m| self.needs(seat, m)));
        }
        let most = mix.iter().map(|m| self.takes(seat, m.0)).max().unwrap_or(1);
        if supply && let Some(state) = self.produce_supply(seat, c, id, most, producers.len()) {
            return state;
        }
        let queued = match for_places {
            Some(g) => State::Waiting(Why::Saving(g)),
            None => self.produce_queue(seat, c, id, mix, cap, &producers),
        };
        // (the rally last, and only once it differs from what a rally there would leave: it never holds up the queue)
        if !self.announced_for(c, id)
            && let Some((x, y)) = rally
        {
            let off: Vec<Command> = producers
                .iter()
                .filter(|&&b| !self.rally_set(b, x, y))
                .map(|&bldg| Command::Rally {
                    bldg,
                    x,
                    y,
                    node: None,
                })
                .collect();
            if !off.is_empty() {
                self.announce(seat, c, id, off, Outcome::None);
            }
        }
        queued
    }

    /// Whether item `id` announced an action this very turn.
    fn announced_for(&self, c: &Commander, id: u16) -> bool {
        c.pending
            .as_ref()
            .is_some_and(|p| p.item == id && p.at == self.tick + LEAD)
    }

    /// Whether building `b`'s rally is what a rally at (x, y) would leave it (`World::set_rally`: the point kept on the
    /// map, and none for a point on the building itself).
    fn rally_set(&self, b: Id, x: f64, y: f64) -> bool {
        let Some(b) = self.bldg(b) else { return true };
        let (x, y) = (self.map.clamp_x(x), self.map.clamp_y(y));
        let on_itself = x >= b.tx as f64 * TILE
            && x < (b.tx + b.w) as f64 * TILE
            && y >= b.ty as f64 * TILE
            && y < (b.ty + b.h) as f64 * TILE;
        match b.rally {
            None => on_itself,
            Some(r) => !on_itself && r.node.is_none() && dist(r.x, r.y, x, y) <= 1.0,
        }
    }

    /// Supply ahead of need: a worker to a supply site nobody works on, else a new supply building at the header's
    /// site once the free places fall under `most` (the mix's largest unit) times one more than the producers running.
    /// Some state when it acted or must wait; None to go on.
    fn produce_supply(
        &mut self,
        seat: u8,
        c: &mut Commander,
        id: u16,
        most: i32,
        producers: usize,
    ) -> Option<State> {
        let f = self.factions[seat as usize];
        let lead = most * (1 + producers as i32);
        let [used, cap_now] = self.sup(seat);
        let rising: Vec<(Id, f64, f64, i32, bool)> = self
            .bldgs
            .iter()
            .filter(|b| b.team == seat && !b.done && b.kind.def().supply > 0)
            .map(|b| {
                let worked = self.units.iter().any(|u| u.task == Task::Build { b: b.id });
                (b.id, b.x, b.y, b.kind.def().supply, worked)
            })
            .collect();
        let future = cap_now + rising.iter().map(|r| r.3).sum::<i32>();
        if let Some(&(site, x, y, _, _)) = rising.iter().find(|r| !r.4) {
            // (a site with nobody at work: a worker to it)
            let w = self.free_worker(seat, x, y)?;
            let build = vec![Command::Build {
                unit: w,
                bldg: site,
            }];
            return self
                .announce(seat, c, id, build, Outcome::None)
                .then_some(State::Active);
        }
        if future - used >= lead || cap_now >= self.sup_max(seat) || !rising.is_empty() {
            return None;
        }
        if !self.can_afford(seat, f.supply.def().cost) {
            return Some(State::Waiting(Why::Gold));
        }
        let avoid = c.planned_sites();
        let &(tx, ty) = self
            .plan_sites(seat, f.supply, 1, &|n| n.amount, &avoid)
            .first()?;
        let d = f.supply.def();
        let (cx, cy) = (
            (tx as f64 + d.w as f64 / 2.0) * TILE,
            (ty as f64 + d.h as f64 / 2.0) * TILE,
        );
        let w = self.free_worker(seat, cx, cy)?;
        let place = vec![Command::Place {
            kind: f.supply,
            tx,
            ty,
            builder: Some(w),
        }];
        Some(if self.announce(seat, c, id, place, Outcome::None) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        })
    }

    /// A unit at an idle building: the kind furthest below its weight; the army cap first.
    fn produce_queue(
        &mut self,
        seat: u8,
        c: &mut Commander,
        id: u16,
        mix: &[(UnitKind, u8)],
        cap: u16,
        producers: &[Id],
    ) -> State {
        let army: i32 = self
            .units
            .iter()
            .filter(|u| u.team == seat && !u.kind.def().worker)
            .map(|u| self.takes(seat, u.kind))
            .chain(self.bldgs.iter().filter(|b| b.team == seat).flat_map(|b| {
                b.queued_kinds()
                    .filter(|k| !k.def().worker)
                    .map(|&k| self.takes(seat, k))
                    .collect::<Vec<_>>()
            }))
            .sum();
        if cap > 0 && army >= self.places(seat, cap as i32) {
            return State::Waiting(Why::Capped);
        }
        let count = |k: UnitKind| {
            self.units
                .iter()
                .filter(|u| u.team == seat && u.kind == k)
                .count()
                + self
                    .bldgs
                    .iter()
                    .filter(|b| b.team == seat)
                    .map(|b| b.queued_kinds().filter(|&&q| q == k).count())
                    .sum::<usize>()
        };
        let idle = producers
            .iter()
            .copied()
            .find(|&b| self.bldg(b).is_some_and(|b| b.queue.is_empty()));
        let Some(b) = idle else {
            return State::Active; // (every building busy)
        };
        let trains = self.bldg(b).unwrap().kind.def().trains;
        let kind = mix
            .iter()
            .filter(|m| {
                m.1 > 0
                    && trains.contains(&m.0)
                    && m.0.def().req.is_none_or(|r| self.has_bldg(seat, r))
            })
            .map(|m| (count(m.0) as f64 / m.1 as f64, m.0))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map(|m| m.1);
        let Some(kind) = kind else {
            return State::Waiting(Why::Busy);
        };
        if self.room(seat) < self.takes(seat, kind) {
            return State::Waiting(Why::Places);
        }
        if !self.can_afford(seat, self.unit_cost(seat, kind)) {
            return State::Waiting(Why::Gold);
        }
        let queue = vec![Command::Queue { bldg: b, kind }];
        if self.announce(seat, c, id, queue, Outcome::Queued(b)) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        }
    }
}
