//! Scouting, for the scout item and for a headquarters by a mine that needs its ground seen: a group (by default one
//! free unit: the fastest idle army unit, else a free worker; never one another item under way holds, nor the home pool
//! while a wave draws on it) taken as the item's members, sent to the place to see, again when it stops, and another
//! taken when it falls. The scout item visits its places (or the mines the seat has not seen) nearest first, done once
//! all are seen; `known` takes in what it finds on every turn.

use super::*;

impl World {
    /// The item's scouts (its living members), or a free unit taken now. Empty: none to be had.
    fn scouts(
        &self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        toward: (f64, f64),
    ) -> Vec<Id> {
        items[i]
            .members
            .retain(|&id| self.unit(id).is_some_and(|u| u.team == seat));
        if !items[i].members.is_empty() {
            return items[i].members.clone();
        }
        let group = match &items[i].item.body {
            Body::Scout { group: Some(g), .. } => Some(g.clone()),
            _ => None,
        };
        let picked: Vec<Id> = match group {
            Some(g) => {
                if items[i].resolved && matches!(g, Group::Units(_)) {
                    return Vec::new(); // (its explicit units all fell)
                }
                let body = items[i].item.body.clone();
                self.resolve(seat, &g, &body, items, i)
            }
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
                let free = |u: &Unit| {
                    u.team == seat
                        && !items
                            .iter()
                            .enumerate()
                            .any(|(j, o)| j != i && !o.state.ended() && o.members.contains(&u.id))
                        && home.binary_search(&u.id).is_err()
                };
                let army = self
                    .units
                    .iter()
                    .filter(|u| free(u) && !u.kind.def().worker && u.task == Task::Idle)
                    .map(|u| {
                        (
                            -u.kind.def().speed,
                            dist(u.x, u.y, toward.0, toward.1),
                            u.id,
                        )
                    })
                    .min_by(|a, b| {
                        a.0.total_cmp(&b.0)
                            .then(a.1.total_cmp(&b.1))
                            .then(a.2.cmp(&b.2))
                    })
                    .map(|a| a.2);
                let worker = || {
                    self.units
                        .iter()
                        .filter(|u| {
                            free(u)
                                && u.kind.def().worker
                                && u.carry == 0
                                && (u.task == Task::Idle
                                    || matches!(
                                        u.task,
                                        Task::Gather {
                                            phase: Phase::Go | Phase::Wait,
                                            ..
                                        }
                                    ))
                        })
                        .map(|u| (dist(u.x, u.y, toward.0, toward.1), u.id))
                        .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
                        .map(|a| a.1)
                };
                army.or_else(worker).into_iter().collect()
            }
        };
        if picked.is_empty() {
            return picked;
        }
        self.take_members(c, items, i, picked.clone());
        picked
    }

    /// Send the item's scouts toward (x, y), unless they are on their way there: whether it has any.
    pub(super) fn scout_toward(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        (x, y): (f64, f64),
    ) -> bool {
        let scouts = self.scouts(seat, c, items, i, (x, y));
        if scouts.is_empty() {
            return false;
        }
        let going = scouts.iter().all(|&id| {
            matches!(self.u(id).task, Task::Move { x: mx, y: my } if dist(mx, my, x, y) <= 3.0 * TILE)
        });
        if !going {
            let go = vec![Command::Formation {
                units: scouts.clone(),
                x,
                y,
            }];
            self.announce(seat, c, items[i].item.id, go, Outcome::Given(scouts));
        }
        true
    }

    pub(super) fn run_scout(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
    ) -> State {
        let Body::Scout { ref places, .. } = items[i].item.body else {
            return State::Active;
        };
        let explored = &self.explored[seat as usize];
        let seen = |x: f64, y: f64| {
            let (tx, ty) = self.map.tile_of(x, y);
            explored[self.map.idx(tx, ty)] != 0
        };
        let left: Vec<(f64, f64)> = match places {
            Some(ps) => ps.iter().copied().filter(|&(x, y)| !seen(x, y)).collect(),
            None => self
                .map
                .nodes
                .iter()
                .filter(|n| !self.mine_in(seat, n, &self.explored))
                .map(|n| (n.x, n.y))
                .collect(),
        };
        if left.is_empty() {
            return State::Done;
        }
        // (its place in hand until seen, or until its scouts stop short of it: then the nearest left to them, or to the
        // main base before it has any; picked afresh each turn it would swing between two)
        let stopped = items[i]
            .members
            .iter()
            .all(|&id| self.unit(id).is_none_or(|u| u.task == Task::Idle));
        let held = items[i]
            .point
            .filter(|&(x, y)| !stopped && left.iter().any(|p| dist(p.0, p.1, x, y) < 1.0));
        let next = match held {
            Some(p) => p,
            None => {
                let from = items[i]
                    .members
                    .iter()
                    .find_map(|&id| self.unit(id).map(|u| (u.x, u.y)))
                    .or_else(|| self.main_base(seat))
                    .unwrap_or(left[0]);
                left.iter()
                    .copied()
                    .min_by(|a, b| {
                        dist(a.0, a.1, from.0, from.1)
                            .total_cmp(&dist(b.0, b.1, from.0, from.1))
                            .then(a.0.total_cmp(&b.0))
                            .then(a.1.total_cmp(&b.1))
                    })
                    .unwrap()
            }
        };
        items[i].point = Some(next);
        if self.scout_toward(seat, c, items, i, next) {
            State::Active
        } else {
            State::Waiting(Why::NoUnits)
        }
    }
}
