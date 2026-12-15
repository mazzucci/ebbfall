//! The unit items: a group resolved when its item starts (a unit in a later item leaves an earlier one), its plan-owned
//! members given the item's order (one action for the group; a member the player released is given it then), the
//! item done once they are there (moves, attacks), at once (gathering), or never (holding, defending: standing).

use super::*;

/// How far (tiles) from its area a defense draws the plan's free army.
const DEFEND_REACH: f64 = 40.0;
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
        if items[i].members.is_empty() {
            let members = self.resolve(seat, c, group, &body, items, i);
            if members.is_empty() {
                return match group {
                    Group::Units(_) => State::Failed(Why::Lost),
                    Group::Pick { .. } => State::Waiting(Why::NoUnits),
                };
            }
            // (a unit in a later item leaves an earlier one: the plan's newest word wins)
            for (j, other) in items.iter_mut().enumerate() {
                if j != i {
                    other.members.retain(|id| !members.contains(id));
                    other.given.retain(|id| !members.contains(id));
                }
            }
            items[i].members = members;
        }
        let run = &mut items[i];
        run.members
            .retain(|&id| self.unit(id).is_some_and(|u| u.team == seat));
        if run.members.is_empty() {
            return State::Failed(Why::Lost);
        }
        let ours: Vec<Id> = run
            .members
            .iter()
            .copied()
            .filter(|&id| c.owns(id))
            .collect();
        if ours.is_empty() {
            run.given.clear();
            return State::Waiting(Why::Held);
        }
        run.given.retain(|id| ours.contains(id));
        if let Body::Hold { x, y, r, .. } = body {
            self.tend_hold(seat, c, &ours, (x, y, r));
            return State::Active;
        }
        let fresh: Vec<Id> = ours
            .iter()
            .copied()
            .filter(|id| !run.given.contains(id))
            .collect();
        if !fresh.is_empty() {
            let orders = self.unit_orders(seat, &body, run.point, &fresh);
            if !self.plan_orders(seat, c, &orders) {
                return if run.given.is_empty() {
                    State::Waiting(Why::Hands)
                } else {
                    State::Active
                };
            }
            run.given.extend(fresh);
            if matches!(body, Body::Gather { .. }) && run.given.len() == ours.len() {
                return State::Done;
            }
            return State::Active;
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
                    return State::Done;
                }
                if arrived(self) {
                    return State::Failed(Why::TargetGone);
                }
            }
            Body::Gather { .. } => return State::Done,
            _ => {}
        }
        State::Active
    }

    /// The units an item starts with: its ids still alive, or the plan's own units its selector picks (those in no
    /// other item first, then the nearest; ties by id).
    fn resolve(
        &self,
        seat: u8,
        c: &Commander,
        group: &Group,
        body: &Body,
        items: &[Run],
        i: usize,
    ) -> Vec<Id> {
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
                let mut picked: Vec<(bool, f64, Id)> = self
                    .units
                    .iter()
                    .filter(|u| {
                        u.team == seat
                            && c.owns(u.id)
                            && if kinds.is_empty() {
                                u.kind.def().worker == workers
                            } else {
                                kinds.contains(&u.kind)
                            }
                    })
                    .map(|u| {
                        (
                            busy(u.id),
                            (u.x - x) * (u.x - x) + (u.y - y) * (u.y - y),
                            u.id,
                        )
                    })
                    .filter(|p| *r <= 0.0 || p.1 <= reach * reach)
                    .collect();
                picked.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)));
                let n = if *count == 0 {
                    picked.len()
                } else {
                    *count as usize
                };
                picked.into_iter().take(n).map(|p| p.2).collect()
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

    /// A hold: members away from the area walk into it; members in it and idle hold there.
    fn tend_hold(&mut self, seat: u8, c: &mut Commander, ours: &[Id], (x, y, r): (f64, f64, f64)) {
        let reach = r.max(1.0) * TILE;
        let away: Vec<Id> = ours
            .iter()
            .copied()
            .filter(|&id| {
                let u = self.u(id);
                dist(u.x, u.y, x, y) > reach && !matches!(u.task, Task::Move { .. })
            })
            .collect();
        if !away.is_empty() {
            self.plan_orders(seat, c, &[Command::Formation { units: away, x, y }]);
        }
        let idle: Vec<Command> = ours
            .iter()
            .copied()
            .filter(|&id| {
                let u = self.u(id);
                dist(u.x, u.y, x, y) <= reach && u.task == Task::Idle
            })
            .map(|unit| Command::Hold { unit })
            .collect();
        self.plan_orders(seat, c, &idle);
    }

    /// A defense: an armed enemy seen in the area draws the plan's free army near it (in no other item, not retreating)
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
                    && c.owns(u.id)
                    && !taken(u.id)
                    && u.hp >= u.maxhp * low
                    && dist(u.x, u.y, x, y) <= near
                    && !matches!(u.task, Task::Attack { .. })
                    && !matches!(u.task, Task::AMove { x: ax, y: ay, .. } if dist(ax, ay, tx, ty) <= 6.0 * TILE)
            })
            .map(|u| u.id)
            .collect();
        if !free.is_empty() {
            self.plan_orders(
                seat,
                c,
                &[Command::GroupAttackMove {
                    units: free,
                    x: tx,
                    y: ty,
                }],
            );
        }
        State::Active
    }

    /// The standing rules in force: the plan's hurt army in a fight walks home; spare workers repair. (`focus` is
    /// recorded and not yet acted on.)
    pub(super) fn apply_rules(&mut self, seat: u8, c: &mut Commander) {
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
                        && c.owns(u.id)
                        && u.hp < u.maxhp * low
                        && matches!(u.task, Task::Attack { .. } | Task::AMove { .. })
                })
                .map(|u| u.id)
                .collect();
            if let Some((hx, hy)) = home
                && !hurt.is_empty()
            {
                self.plan_orders(
                    seat,
                    c,
                    &[Command::Formation {
                        units: hurt,
                        x: hx,
                        y: hy,
                    }],
                );
            }
        }
        if rules.repairers > 0 && self.factions[seat as usize].repairs {
            let busy = self
                .units
                .iter()
                .filter(|u| u.team == seat && matches!(u.task, Task::Repair { .. }) && c.owns(u.id))
                .count();
            let worst = self
                .bldgs
                .iter()
                .filter(|b| b.team == seat && b.done && b.maxhp - b.hp >= 1.0)
                .map(|b| (b.hp / b.maxhp, b.id, b.x, b.y))
                .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
            if busy < rules.repairers as usize
                && let Some((_, b, bx, by)) = worst
                && let Some(w) = self.free_worker(seat, c, bx, by)
            {
                self.plan_order(seat, c, &Command::Repair { unit: w, bldg: b });
            }
        }
    }
}
