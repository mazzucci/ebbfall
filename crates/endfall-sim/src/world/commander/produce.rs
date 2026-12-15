//! The produce item (standing): its buildings kept busy with a unit mix, one unit queued at a time a building (the one in
//! training: the runner's turn and `LEAD` leave a gap of about half a second between units, small against a unit's
//! training), the kind furthest below its weight first; supply raised ahead of need when asked, as the AI's economy
//! does (a lead that grows with the producers running); an army cap; the buildings' rally point. Outside the spend
//! order: it blocks nothing, and yields to a spend item only once that one has saved for gold `SAVING_TICKS`, until it
//! is bought. One action a turn, as every item.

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
        // (a spend item saving for gold long enough comes first, until bought)
        let tick = self.tick;
        if let Some(saver) = items.iter().find(|r| {
            r.item.body.spends()
                && r.state == State::Waiting(Why::Gold)
                && r.saving.is_some_and(|t| tick >= t + SAVING_TICKS)
        }) {
            return State::Waiting(Why::Saving(saver.item.id));
        }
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
        // the rally point, once a building's differs
        if let Some((x, y)) = rally {
            let (x, y) = (self.map.clamp_x(x), self.map.clamp_y(y));
            let off: Vec<Command> = producers
                .iter()
                .filter(|&&b| {
                    self.bldg(b).is_some_and(|b| {
                        b.rally
                            .is_none_or(|r| r.node.is_some() || dist(r.x, r.y, x, y) > 1.0)
                    })
                })
                .map(|&bldg| Command::Rally {
                    bldg,
                    x,
                    y,
                    node: None,
                })
                .collect();
            if !off.is_empty() {
                return if self.announce(seat, c, id, off, Outcome::None) {
                    State::Active
                } else {
                    State::Waiting(Why::Hands)
                };
            }
        }
        // supply ahead of need
        let f = self.factions[seat as usize];
        let most = mix.iter().map(|m| self.takes(seat, m.0)).max().unwrap_or(1);
        if supply {
            let lead = most * (1 + producers.len() as i32);
            let [used, cap_now] = self.sup(seat);
            let rising: Vec<&Bldg> = self
                .bldgs
                .iter()
                .filter(|b| b.team == seat && !b.done && b.kind.def().supply > 0)
                .collect();
            let future = cap_now + rising.iter().map(|b| b.kind.def().supply).sum::<i32>();
            if let Some(site) = rising
                .iter()
                .find(|b| !self.units.iter().any(|u| u.task == Task::Build { b: b.id }))
                .map(|b| (b.id, b.x, b.y))
            {
                // (a site with nobody at work: a worker to it)
                if let Some(w) = self.free_worker(seat, site.1, site.2) {
                    let build = vec![Command::Build {
                        unit: w,
                        bldg: site.0,
                    }];
                    if self.announce(seat, c, id, build, Outcome::None) {
                        return State::Active;
                    }
                }
            } else if future - used < lead && cap_now < self.sup_max(seat) {
                if !self.can_afford(seat, f.supply.def().cost) {
                    return State::Waiting(Why::Gold);
                }
                let avoid = c.planned_sites();
                let spot = self.plan_sites(seat, f.supply, 1, &|n| n.amount, &avoid);
                if let Some(&(tx, ty)) = spot.first() {
                    let d = f.supply.def();
                    let (cx, cy) = (
                        (tx as f64 + d.w as f64 / 2.0) * TILE,
                        (ty as f64 + d.h as f64 / 2.0) * TILE,
                    );
                    if let Some(w) = self.free_worker(seat, cx, cy) {
                        let place = vec![Command::Place {
                            kind: f.supply,
                            tx,
                            ty,
                            builder: Some(w),
                        }];
                        return if self.announce(seat, c, id, place, Outcome::None) {
                            State::Active
                        } else {
                            State::Waiting(Why::Hands)
                        };
                    }
                }
            }
        }
        // the army cap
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
        // a unit at an idle building: the kind furthest below its weight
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
        if self.announce(
            seat,
            c,
            id,
            vec![Command::Queue { bldg: b, kind }],
            Outcome::Queued(b),
        ) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        }
    }
}
