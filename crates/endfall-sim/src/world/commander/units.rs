//! The unit items: a group resolved when its item starts (a unit in a later item leaves an earlier one), its members
//! given the item's order (one action for the group, announced: pending.rs), the item done once they are there (moves,
//! attacks), once sent (gathering), or never (holding, defending: standing).

use super::*;

/// How far (tiles) from its area a defense draws the seat's free army.
const DEFEND_REACH: f64 = 40.0;
/// A hurt unit's group: the seat's army within this many tiles of it; near home (tiles) it walks to the base; it falls
/// back this many tiles behind its group's middle.
const RETREAT_GROUP: f64 = 16.0;
const RETREAT_HOME: f64 = 24.0;
const RETREAT_BEHIND: f64 = 4.0;
/// A holding unit stopped this far (tiles) past its area's edge is in place.
const HOLD_SLACK: f64 = 2.0;
/// A defense gathers this many tiles past its area's edge.
const DEFEND_BACK: f64 = 8.0;
/// A defense's free units within this many tiles of its gathering point are gathered.
pub(super) const DEFEND_GATHER: f64 = 5.0;
/// Enemies this far (tiles) past a defended area's edge are already in it.
const DEFEND_MARGIN: f64 = 2.0;
/// A defense's units never chase further than this many tiles past its area's radius: there they turn back.
const DEFEND_LEASH: f64 = 6.0;
/// An attack on an enemy chases it no further than this many tiles from where its order was given (its `r` if set).
pub const ATTACK_LEASH: f64 = 12.0;
/// A headquarters planned within this many tiles of a mine will show it (a gather there waits rather than scouting).
const GATHER_BASE: f64 = 12.0;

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
        if let Body::Gather { mine, .. } = body
            && !items[i].resolved
            && let Some(why) = self.gather_unseen(seat, c, items, i, mine)
        {
            return State::Waiting(why);
        }
        if !items[i].resolved {
            let members = self.resolve(seat, group, &body, items, i);
            if members.is_empty() {
                return match group {
                    Group::Units(_) => State::Failed(Why::Lost),
                    Group::Pick { .. } => State::Waiting(Why::NoUnits),
                };
            }
            self.take_members(c, items, i, members);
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
            self.tend_hold(c, id, &ours, &sent, (x, y, r));
            return State::Active;
        }
        // (an attack on an enemy past its leash: its units attack-move back to where the order was given, and it fails
        // once they are there)
        if let Body::Attack {
            target: Target::Unit(_),
            r: leash,
            ..
        } = body
            && let Some((fx, fy)) = run.from
            && (run.leashed
                || run.point.is_some_and(|(px, py)| {
                    dist(px, py, fx, fy) > leash.unwrap_or(ATTACK_LEASH) * TILE
                }))
        {
            run.leashed = true;
            let back = |u: &Unit| dist(u.x, u.y, fx, fy) <= 3.0 * TILE;
            if ours
                .iter()
                .all(|&id| back(self.u(id)) && self.u(id).task == Task::Idle)
            {
                return State::Failed(Why::Fled);
            }
            let heading = ours.iter().all(|&id| {
                let u = self.u(id);
                back(u) || matches!(u.task, Task::AMove { x, y, .. } if dist(x, y, fx, fy) <= TILE)
            });
            if !heading {
                let go = vec![Command::GroupAttackMove {
                    units: ours.clone(),
                    x: fx,
                    y: fy,
                }];
                self.announce(c, id, go, Outcome::None);
            }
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
            if given && run.from.is_none() {
                let n = fresh.len() as f64;
                let (sx, sy) = fresh.iter().fold((0.0, 0.0), |a, &id| {
                    (a.0 + self.u(id).x, a.1 + self.u(id).y)
                });
                run.from = Some((sx / n, sy / n));
            }
            if self.announce(c, id, orders, Outcome::Given(fresh)) || !given {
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
        let t = match run.item.body {
            Body::Attack {
                target: Target::Unit(t),
                ..
            }
            | Body::Wave {
                target: Target::Unit(t),
                ..
            } => t,
            _ => return,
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

    /// Item `i` takes `members` (resolved once): a unit it takes leaves an earlier item for good (the newest word wins),
    /// and an item left with none fails, so the model hears it.
    pub(super) fn take_members(
        &self,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        members: Vec<Id>,
    ) {
        let id = items[i].item.id;
        for (j, other) in items.iter_mut().enumerate() {
            if j == i || !other.resolved || other.state.ended() {
                continue;
            }
            let had = !other.members.is_empty();
            // (a wave's units taken by a later item: pulled back from it)
            if matches!(other.item.body, Body::Wave { .. }) {
                for &m in members.iter().filter(|m| other.members.contains(m)) {
                    c.pulled.retain(|p| p.0 != m);
                    c.pulled.push((m, self.tick));
                }
            }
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

    /// The units an item starts with: its ids still alive, or the seat's units its selector picks (never one in another
    /// item under way; the nearest first, ties by id).
    pub(super) fn resolve(
        &self,
        seat: u8,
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
    pub(super) fn unit_orders(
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
        &self,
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
            self.announce(c, item, go, Outcome::Given(away));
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
        self.announce(c, item, hold, Outcome::Given(idle));
    }

    /// A gather at a mine the seat has not seen yet waits for it to be seen: by the base planned by it (a headquarters
    /// by that mine, or built within `GATHER_BASE` tiles of it), else by a scout sent to look, as for a headquarters by a
    /// mine (scout.rs). Once it is seen the scout leaves the item, and the item's group is taken.
    fn gather_unseen(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        mine: Id,
    ) -> Option<Why> {
        let n = self.map.node(mine)?.clone();
        if self.mine_in(seat, &n, &self.explored) {
            items[i].members.clear(); // (its scout, if any: free again)
            return None;
        }
        let (mx, my) = (n.x, n.y);
        let planned = items.iter().enumerate().any(|(j, r)| {
            j != i
                && !r.state.ended()
                && match r.item.body {
                    Body::BuildAt { mine: m, .. } => m == mine,
                    Body::Build { kind, tx, ty, .. } => {
                        let d = kind.def();
                        let (bx, by) = (
                            (tx as f64 + d.w as f64 / 2.0) * TILE,
                            (ty as f64 + d.h as f64 / 2.0) * TILE,
                        );
                        d.hq && dist(bx, by, mx, my) <= GATHER_BASE * TILE
                    }
                    _ => false,
                }
        });
        if !planned {
            self.scout_toward(seat, c, items, i, (mx, my));
            items[i].resolved = false; // (its scout is not its group: that is taken once the mine is seen)
        }
        Some(Why::Unseen(mine))
    }

    /// A defense: an armed enemy seen in the area draws the seat's free army near it (in no other item, not fighting,
    /// not hurt below the rules' retreat) together, never one at a time: the free units gather at the area's edge on their
    /// own side (toward the nearest base), and those gathered go in with an attack-move at the nearest such enemy once
    /// `min` are there or as many as the enemy in the area; reinforcements follow in batches the same way.
    pub(super) fn run_defend(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        (x, y, r): (f64, f64, f64),
        min: u16,
    ) -> State {
        let taken = |items: &[Run], id: Id| {
            items
                .iter()
                .enumerate()
                .any(|(j, o)| j != i && !o.state.ended() && o.members.contains(&id))
        };
        // (the leash: its units gone in (and not idle since) chasing further than `DEFEND_LEASH` tiles past the area,
        // attacking there or a target there, or attack-moving to beyond it, walk back to its gathering point)
        items[i].given.retain(|&id| {
            self.unit(id)
                .is_some_and(|u| u.team == seat && !matches!(u.task, Task::Idle | Task::Hold))
        });
        let leash = (r + DEFEND_LEASH) * TILE;
        let far: Vec<Id> = items[i]
            .given
            .iter()
            .copied()
            .filter(|&id| {
                let u = self.u(id);
                let beyond = |px: f64, py: f64| dist(px, py, x, y) > leash;
                let far_off = match u.task {
                    // (past it, or going for a target past it)
                    Task::Attack { target, .. } => {
                        beyond(u.x, u.y) || self.unit(target).is_some_and(|t| beyond(t.x, t.y))
                    }
                    Task::AMove { x: ax, y: ay, .. } => beyond(u.x, u.y) && beyond(ax, ay),
                    _ => false,
                };
                far_off && !taken(items, id)
            })
            .collect();
        let id = items[i].item.id;
        if !far.is_empty() {
            // (to its gathering point: never past enemies still in the area)
            let (gx, gy) = self.defend_gather(seat, (x, y, r));
            let back = vec![Command::Formation {
                units: far,
                x: gx,
                y: gy,
            }];
            self.announce(c, id, back, Outcome::None);
            return State::Active;
        }
        let edge = (r + DEFEND_MARGIN) * TILE;
        let foes: Vec<(f64, Id, f64, f64)> = self
            .units
            .iter()
            .filter(|u| {
                self.enemies(seat, u.team)
                    && u.kind.def().threat()
                    && self.sees_unit(seat, u)
                    && dist(u.x, u.y, x, y) <= edge
            })
            .map(|u| (dist(u.x, u.y, x, y), u.id, u.x, u.y))
            .collect();
        let Some(&(_, _, tx, ty)) = foes
            .iter()
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
        else {
            return State::Active;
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
                    && !taken(items, u.id)
                    && !c.reflex.iter().any(|r| r.0 == u.id)
                    && u.hp >= u.maxhp * low
                    && dist(u.x, u.y, x, y) <= near
                    && !matches!(u.task, Task::Attack { .. })
                    && !matches!(u.task, Task::AMove { x: ax, y: ay, .. } if dist(ax, ay, tx, ty) <= 6.0 * TILE)
            })
            .map(|u| u.id)
            .collect();
        if free.is_empty() {
            return State::Active;
        }
        let (gx, gy) = self.defend_gather(seat, (x, y, r));
        let gathered: Vec<Id> = free
            .iter()
            .copied()
            .filter(|&id| dist(self.u(id).x, self.u(id).y, gx, gy) <= DEFEND_GATHER * TILE)
            .collect();
        if !gathered.is_empty() && (gathered.len() >= min as usize || foes.len() <= gathered.len())
        {
            let go = vec![Command::GroupAttackMove {
                units: gathered.clone(),
                x: tx,
                y: ty,
            }];
            self.announce(c, id, go, Outcome::Given(gathered));
            return State::Active;
        }
        let coming: Vec<Id> = free
            .iter()
            .copied()
            .filter(|&id| {
                let u = self.u(id);
                dist(u.x, u.y, gx, gy) > DEFEND_GATHER * TILE
                    && !matches!(u.task, Task::Move { x: mx, y: my } if dist(mx, my, gx, gy) <= DEFEND_GATHER * TILE)
            })
            .collect();
        if !coming.is_empty() {
            let go = vec![Command::Formation {
                units: coming.clone(),
                x: gx,
                y: gy,
            }];
            // (gathering is not going out: the walk home leaves them be, `sent` is for the go-in only)
            self.announce(c, id, go, Outcome::None);
        }
        State::Active
    }

    /// A defense's gathering point: past its area's edge toward the nearest base, out of the enemy's reach and of the
    /// units' own look, so they gather rather than wander in one by one (the base itself when nearer; the middle when
    /// the base is inside the area); on the nearest ground the army can stand on.
    pub fn defend_gather(&self, seat: u8, (x, y, r): (f64, f64, f64)) -> (f64, f64) {
        let edge = (r + DEFEND_MARGIN) * TILE;
        let back = edge + DEFEND_BACK * TILE;
        let (gx, gy) = match self.nearest_base(seat, x, y) {
            Some((hx, hy)) if dist(hx, hy, x, y) > back => {
                let d = dist(hx, hy, x, y);
                (x + (hx - x) / d * back, y + (hy - y) / d * back)
            }
            Some(base) if dist(base.0, base.1, x, y) > edge => base,
            _ => (x, y),
        };
        let foot = self.foot(self.factions[seat as usize].ai.basic);
        let (tx, ty) = self.map.tile_of(gx, gy);
        match self.map.nearest_passable_to(foot, tx, ty, 8, (gx, gy)) {
            Some((px, py)) if (px, py) != (tx, ty) => {
                ((px as f64 + 0.5) * TILE, (py as f64 + 0.5) * TILE)
            }
            _ => (gx, gy),
        }
    }

    /// Where hurt unit `id` falls back to: behind its group (the seat's healthy army within `RETREAT_GROUP` tiles of
    /// it, `low` the hurt share), `RETREAT_BEHIND` tiles past the group's middle away from the nearest enemy it sees; its
    /// main base when it is near home or has no group about it.
    fn fall_back_to(&self, seat: u8, id: Id, low: f64) -> Option<(f64, f64)> {
        let u = self.u(id);
        let home = self.main_base(seat);
        let near_home = home.is_some_and(|(hx, hy)| dist(u.x, u.y, hx, hy) <= RETREAT_HOME * TILE);
        let group: Vec<(f64, f64)> = self
            .units
            .iter()
            .filter(|o| {
                o.team == seat
                    && o.id != id
                    && !o.kind.def().worker
                    && o.hp >= o.maxhp * low
                    && dist(o.x, o.y, u.x, u.y) <= RETREAT_GROUP * TILE
            })
            .map(|o| (o.x, o.y))
            .collect();
        if near_home || group.is_empty() {
            return home;
        }
        let n = group.len() as f64;
        let (gx, gy) = (
            group.iter().map(|p| p.0).sum::<f64>() / n,
            group.iter().map(|p| p.1).sum::<f64>() / n,
        );
        let foe = self
            .units
            .iter()
            .filter(|e| self.enemies(seat, e.team) && self.sees_unit(seat, e))
            .map(|e| (dist(e.x, e.y, gx, gy), e.id, e.x, e.y))
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let Some((d, _, ex, ey)) = foe.filter(|f| f.0 > 0.0) else {
            return Some((gx, gy));
        };
        let back = RETREAT_BEHIND * TILE / d;
        Some((
            self.map.clamp_x(gx + (gx - ex) * back),
            self.map.clamp_y(gy + (gy - ey) * back),
        ))
    }

    /// The standing rules in force (item `item`'s): the hurt army in a fight walks home; spare workers repair. (`focus`
    /// is recorded and not yet acted on.)
    pub(super) fn apply_rules(&mut self, seat: u8, c: &mut Commander, item: u16) {
        let rules = c.rules;
        if rules.retreat_below > 0 {
            let low = rules.retreat_below as f64 / 100.0;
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
            // (the first of them and the hurt beside it fall back together: behind their group, away from the nearest
            // enemy; to the base only near home or with no group about them)
            if let Some(&first) = hurt.first()
                && let Some((x, y)) = self.fall_back_to(seat, first, low)
            {
                let (fx, fy) = (self.u(first).x, self.u(first).y);
                let units: Vec<Id> = hurt
                    .iter()
                    .copied()
                    .filter(|&id| dist(self.u(id).x, self.u(id).y, fx, fy) <= RETREAT_GROUP * TILE)
                    .collect();
                let back = vec![Command::Formation { units, x, y }];
                if self.announce(c, item, back, Outcome::None) {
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
                self.announce(c, item, repair, Outcome::None);
            }
        }
    }
}
