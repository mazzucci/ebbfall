//! The unit items: a group resolved when its item starts (a unit in a later item leaves an earlier one), its members
//! given the item's order (one action for the group, announced: pending.rs), the item done once they are there (moves,
//! attacks), once sent (gathering), or never (holding, defending: standing).

use super::*;

/// How far (tiles) from its area a defense draws the seat's free army.
const DEFEND_REACH: f64 = 40.0;
/// A holding unit stopped this far (tiles) past its area's edge is in place.
const HOLD_SLACK: f64 = 2.0;
/// Enemies this far (tiles) past a defended area's edge are already in it.
const DEFEND_MARGIN: f64 = 2.0;

impl World {
    pub(super) fn run_units(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
    ) -> State {
        let body = items[i].item.body.clone();
        let Some(group) = body.group() else {
            return State::Active;
        };
        if !items[i].resolved {
            let members = self.resolve(seat, group, &body, items, i);
            if members.is_empty() {
                return match group {
                    Group::Units(_) => State::Failed(Why::Lost),
                    Group::Pick { .. } => State::Waiting(Why::NoUnits),
                };
            }
            // (resolved once; a unit it takes leaves an earlier item for good: the newest word wins, and an item left
            // with none fails so the model hears it)
            let id = items[i].item.id;
            for (j, other) in items.iter_mut().enumerate() {
                if j == i || !other.resolved || other.state.ended() {
                    continue;
                }
                let had = !other.members.is_empty();
                other.members.retain(|m| !members.contains(m));
                other.given.retain(|m| !members.contains(m));
                if had && other.members.is_empty() {
                    runner::end(
                        &mut c.finished,
                        other,
                        State::Failed(Why::Taken(id)),
                        self.tick,
                    );
                }
            }
            items[i].members = members;
            items[i].resolved = true;
        }
        let run = &mut items[i];
        run.members
            .retain(|&id| self.unit(id).is_some_and(|u| u.team == seat));
        if run.members.is_empty() {
            return State::Failed(Why::Lost);
        }
        let ours = run.members.clone();
        run.given.retain(|id| ours.contains(id));
        let id = run.item.id;
        if let Body::Gather { mine, .. } = body
            && self.seen_empty(seat, mine, &c.empty_mines)
        {
            return State::Failed(Why::MineEmpty);
        }
        if let Body::Hold { x, y, r, .. } = body {
            let sent = run.given.clone();
            self.tend_hold(seat, c, id, &ours, &sent, (x, y, r));
            return State::Active;
        }
        let fresh: Vec<Id> = ours
            .iter()
            .copied()
            .filter(|id| !run.given.contains(id))
            .collect();
        if !fresh.is_empty() {
            let orders = self.unit_orders(seat, &body, run.point, &fresh);
            let given = run.given.is_empty();
            if self.announce(seat, c, id, orders, Outcome::Given(fresh)) || !given {
                return State::Active;
            }
            return State::Waiting(Why::Hands);
        }
        let arrived = |w: &World| {
            ours.iter()
                .all(|&id| matches!(w.u(id).task, Task::Idle | Task::Hold))
        };
        match body {
            Body::Move { .. } => {
                if ours
                    .iter()
                    .all(|&id| !matches!(self.u(id).task, Task::Move { .. }))
                {
                    return State::Done;
                }
            }
            Body::Attack {
                target: Target::Area(..),
                ..
            } => {
                if arrived(self) {
                    return State::Done;
                }
            }
            Body::Attack {
                target: Target::Unit(t),
                ..
            } => {
                if self.team_of(t).is_none() {
                    // (done only for a death the seat saw: `refresh_target`)
                    return if run.fell == Some(true) {
                        State::Done
                    } else {
                        State::Failed(Why::TargetGone)
                    };
                }
                if arrived(self) {
                    return State::Failed(Why::TargetGone);
                }
            }
            Body::Gather { mine, .. } => {
                // (done once its workers got there: none still on its way to this mine)
                let going = ours.iter().any(|&id| {
                    matches!(self.u(id).task,
                        Task::Gather { node, phase: Phase::Go, .. } if node == mine)
                });
                if !going {
                    return State::Done;
                }
            }
            _ => {}
        }
        State::Active
    }

    /// An attack's target, every turn, its action on the way or not: while in sight, where and when it was last seen
    /// (units given the order later go there if it is out of sight); the turn it is first found gone, whether the seat
    /// saw it fall (in sight at the turn before, its spot in sight now).
    pub(super) fn refresh_target(&self, seat: u8, run: &mut Run) {
        let Body::Attack {
            target: Target::Unit(t),
            ..
        } = run.item.body
        else {
            return;
        };
        if self.seen_by(seat, t) {
            run.point = self.geo(t).map(|g| g.center());
            run.seen = self.tick;
        } else if self.team_of(t).is_none() && run.fell.is_none() {
            let spot_seen = run.point.is_some_and(|(x, y)| {
                let (tx, ty) = self.map.tile_of(x, y);
                self.vis[seat as usize][self.map.idx(tx, ty)] != 0
            });
            run.fell = Some(self.tick <= run.seen + RUN_EVERY && spot_seen);
        }
    }

    /// The units an item starts with: its ids still alive, or the seat's units its selector picks (never one in another
    /// item under way; the nearest first, ties by id).
    fn resolve(&self, seat: u8, group: &Group, body: &Body, items: &[Run], i: usize) -> Vec<Id> {
        match group {
            Group::Units(ids) => ids
                .iter()
                .copied()
                .filter(|&id| self.unit(id).is_some_and(|u| u.team == seat))
                .collect(),
            Group::Pick {
                kinds,
                x,
                y,
                r,
                count,
            } => {
                let workers = matches!(body, Body::Gather { .. });
                let busy = |id: Id| {
                    items
                        .iter()
                        .enumerate()
                        .any(|(j, o)| j != i && !o.state.ended() && o.members.contains(&id))
                };
                let reach = r * TILE;
                let mut picked: Vec<(f64, Id)> = self
                    .units
                    .iter()
                    .filter(|u| {
                        u.team == seat
                            && if kinds.is_empty() {
                                u.kind.def().worker == workers
                            } else {
                                kinds.contains(&u.kind)
                            }
                    })
                    .filter(|u| !busy(u.id))
                    .map(|u| ((u.x - x) * (u.x - x) + (u.y - y) * (u.y - y), u.id))
                    .filter(|p| *r <= 0.0 || p.0 <= reach * reach)
                    .collect();
                picked.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                let n = if *count == 0 {
                    picked.len()
                } else {
                    *count as usize
                };
                picked.into_iter().take(n).map(|p| p.1).collect()
            }
        }
    }

    /// The orders that carry an item out for `units` (given as one action).
    fn unit_orders(
        &self,
        seat: u8,
        body: &Body,
        point: Option<(f64, f64)>,
        units: &[Id],
    ) -> Vec<Command> {
        let units = units.to_vec();
        match *body {
            Body::Move { x, y, .. } => vec![Command::Formation { units, x, y }],
            Body::Attack {
                target: Target::Area(x, y),
                ..
            } => vec![Command::GroupAttackMove { units, x, y }],
            Body::Attack {
                target: Target::Unit(t),
                ..
            } => {
                if self.seen_by(seat, t) {
                    units
                        .into_iter()
                        .map(|unit| Command::Attack { unit, target: t })
                        .collect()
                } else {
                    // (out of sight: a click where it was last seen)
                    let (x, y) = point.unwrap_or_else(|| (self.u(units[0]).x, self.u(units[0]).y));
                    vec![Command::GroupAttackMove { units, x, y }]
                }
            }
            Body::Gather { mine, .. } => units
                .into_iter()
                .map(|unit| Command::Gather { unit, node: mine })
                .collect(),
            _ => Vec::new(),
        }
    }

    /// A hold: members away from the area walk into it; members in it and idle hold there. The area is at least big enough
    /// for the group (`1 + sqrt(n)` tiles), and a unit already sent (`sent`) that stopped within `HOLD_SLACK` tiles of it
    /// counts as in it: no unit is sent to the exact centre again and again, and one never sent walks in.
    fn tend_hold(
        &mut self,
        seat: u8,
        c: &mut Commander,
        item: u16,
        ours: &[Id],
        sent: &[Id],
        (x, y, r): (f64, f64, f64),
    ) {
        let area = r.max(1.0 + (ours.len() as f64).sqrt());
        let reach = |id: Id| (area + if sent.contains(&id) { HOLD_SLACK } else { 0.0 }) * TILE;
        let away: Vec<Id> = ours
            .iter()
            .copied()
            .filter(|&id| {
                let u = self.u(id);
                dist(u.x, u.y, x, y) > reach(id) && !matches!(u.task, Task::Move { .. })
            })
            .collect();
        if !away.is_empty() {
            let go = vec![Command::Formation {
                units: away.clone(),
                x,
                y,
            }];
            self.announce(seat, c, item, go, Outcome::Given(away));
            return;
        }
        let idle: Vec<Id> = ours
            .iter()
            .copied()
            .filter(|&id| {
                let u = self.u(id);
                dist(u.x, u.y, x, y) <= reach(id) && u.task == Task::Idle
            })
            .collect();
        let hold = idle.iter().map(|&unit| Command::Hold { unit }).collect();
        self.announce(seat, c, item, hold, Outcome::Given(idle));
    }

    /// A defense: an armed enemy seen in the area draws the seat's free army near it (in no other item, not retreating)
    /// at it, with an attack-move to the nearest such enemy.
    pub(super) fn run_defend(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &[Run],
        i: usize,
        (x, y, r): (f64, f64, f64),
    ) -> State {
        let edge = (r + DEFEND_MARGIN) * TILE;
        let threat = self
            .units
            .iter()
            .filter(|u| {
                self.enemies(seat, u.team)
                    && u.kind.def().threat()
                    && self.sees_unit(seat, u)
                    && dist(u.x, u.y, x, y) <= edge
            })
            .map(|u| (dist(u.x, u.y, x, y), u.id, u.x, u.y))
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let Some((_, _, tx, ty)) = threat else {
            return State::Active;
        };
        let taken = |id: Id| {
            items
                .iter()
                .enumerate()
                .any(|(j, o)| j != i && !o.state.ended() && o.members.contains(&id))
        };
        let low = c.rules.retreat_below as f64 / 100.0;
        let near = DEFEND_REACH * TILE;
        let free: Vec<Id> = self
            .units
            .iter()
            .filter(|u| {
                u.team == seat
                    && !u.kind.def().worker
                    && u.kind.def().armed()
                    && !taken(u.id)
                    && u.hp >= u.maxhp * low
                    && dist(u.x, u.y, x, y) <= near
                    && !matches!(u.task, Task::Attack { .. })
                    && !matches!(u.task, Task::AMove { x: ax, y: ay, .. } if dist(ax, ay, tx, ty) <= 6.0 * TILE)
            })
            .map(|u| u.id)
            .collect();
        if !free.is_empty() {
            let go = vec![Command::GroupAttackMove {
                units: free.clone(),
                x: tx,
                y: ty,
            }];
            self.announce(seat, c, items[i].item.id, go, Outcome::Given(free));
        }
        State::Active
    }

    /// The standing rules in force (item `item`'s): the hurt army in a fight walks home; spare workers repair. (`focus`
    /// is recorded and not yet acted on.)
    pub(super) fn apply_rules(&mut self, seat: u8, c: &mut Commander, item: u16) {
        let rules = c.rules;
        if rules.retreat_below > 0 {
            let low = rules.retreat_below as f64 / 100.0;
            let home = self
                .bldgs
                .iter()
                .find(|b| b.team == seat && b.done && b.kind.def().hq)
                .map(|b| (b.x, b.y));
            let hurt: Vec<Id> = self
                .units
                .iter()
                .filter(|u| {
                    u.team == seat
                        && !u.kind.def().worker
                        && u.hp < u.maxhp * low
                        && matches!(u.task, Task::Attack { .. } | Task::AMove { .. })
                })
                .map(|u| u.id)
                .collect();
            if let Some((hx, hy)) = home
                && !hurt.is_empty()
            {
                let home = vec![Command::Formation {
                    units: hurt,
                    x: hx,
                    y: hy,
                }];
                if self.announce(seat, c, item, home, Outcome::None) {
                    return;
                }
            }
        }
        if rules.repairers > 0 && self.factions[seat as usize].repairs {
            let busy = self
                .units
                .iter()
                .filter(|u| u.team == seat && matches!(u.task, Task::Repair { .. }))
                .count();
            let worst = self
                .bldgs
                .iter()
                .filter(|b| b.team == seat && b.done && b.maxhp - b.hp >= 1.0)
                .map(|b| (b.hp / b.maxhp, b.id, b.x, b.y))
                .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
            if busy < rules.repairers as usize
                && let Some((_, b, bx, by)) = worst
                && let Some(w) = self.free_worker(seat, bx, by)
            {
                let repair = vec![Command::Repair { unit: w, bldg: b }];
                self.announce(seat, c, item, repair, Outcome::None);
            }
        }
    }
}
