//! The wave and raze items. A wave (standing when it repeats): whenever `n` idle army units are in its pool (the home
//! pool, idle army by the main base, or a selector), they group attack-move at its target, and it waits for the next
//! `n`. A raze: every enemy building the seat knows of (`Commander::known`, seen or remembered) within its area,
//! nearest first, its group attack-moving between them (an attack on the building once near and in sight), fighting
//! what it meets; done once none is known there. Its group is taken once, when it starts (never from the home pool while
//! a wave draws on it, never a lone unit but from explicit ids); with too few units (none yet, or its group fell: then
//! at least 6, or half the group it last started with) it waits "no units" and starts again as one group (explicit
//! units that all fell: it fails). A target it gets nowhere with three times running (its group idle
//! again, no damage done: out of reach) is skipped for a minute; with only such targets left it waits "can't reach".

use super::*;

/// A raze's group close enough (tiles) to its building, which it sees, attacks the building itself.
const RAZE_CLOSE: f64 = 10.0;
/// A raze gives up on a target it got nowhere with this many times running (its group idle again, no damage done), for
/// `RAZE_SKIP` ticks (60 s).
const RAZE_TRIES: u16 = 3;
const RAZE_SKIP: u32 = 60 * crate::TICK_RATE;
/// A wave's units out are calm with no enemy seen within this many tiles of any of them.
const WAVE_CALM: f64 = 12.0;
/// A raze whose group fell starts again only with at least this many units free, or half its last group if more.
const RAZE_AGAIN: usize = 6;
/// The default raze group takes the army within this many tiles of its area's edge, idle or not.
const RAZE_NEAR: f64 = 8.0;
/// A raze sends at least this many units (its `min`) into an area where enemy defenses are known.
pub const RAZE_MIN: u16 = 6;
/// A raze group of at least two of these spreads: squads of at least this many, each on one of the nearest targets.
const RAZE_SQUAD: usize = 8;

impl World {
    /// Seat `seat`'s main base's headquarters' middle (its start's, else its first finished one), world px.
    pub fn main_base(&self, seat: u8) -> Option<(f64, f64)> {
        let start = self.map.bases.get(seat as usize).copied();
        self.bldgs
            .iter()
            .filter(|b| b.team == seat && b.kind.def().hq && b.done)
            .min_by_key(|b| (Some((b.tx, b.ty)) != start, b.id))
            .map(|b| (b.x, b.y))
    }

    /// Whether unit `id` is a member of an item under way other than `items[i]`.
    fn busy_elsewhere(items: &[Run], i: usize, id: Id) -> bool {
        items
            .iter()
            .enumerate()
            .any(|(j, o)| j != i && !o.state.ended() && o.members.contains(&id))
    }

    pub(super) fn run_wave(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
    ) -> State {
        let Body::Wave {
            pool,
            n,
            target,
            repeat,
            extra,
        } = items[i].item.body.clone()
        else {
            return State::Active;
        };
        let (vs, stay) = extra.unwrap_or((0, false));
        // (its units out: home again, they rejoin the pool; with `stay`, they are free once their fight is over)
        if let Some(state) = self.wave_return(seat, c, items, i, stay) {
            return state;
        }
        if !repeat && items[i].count >= 1 {
            return if items[i].members.is_empty() {
                State::Done
            } else {
                State::Active
            };
        }
        if let Target::Unit(t) = target
            && self.team_of(t).is_none()
        {
            return if items[i].fell == Some(true) {
                State::Done
            } else {
                State::Failed(Why::TargetGone)
            };
        }
        // (units pulled back from a wave lately sit out its pool: `PULLED_COOLDOWN`)
        let tick = self.tick;
        c.pulled.retain(|p| tick < p.1 + PULLED_COOLDOWN);
        let pulled: Vec<Id> = c.pulled.iter().map(|p| p.0).collect();
        let free = |id: &Id| !Self::busy_elsewhere(items, i, *id) && !pulled.contains(id);
        let ready: Vec<Id> = match &pool {
            None => self.home_army(seat).into_iter().filter(free).collect(),
            Some(Group::Pick {
                kinds,
                x,
                y,
                r,
                count,
            }) => {
                let reach = r * TILE;
                let mut ids: Vec<(f64, Id)> = self
                    .units
                    .iter()
                    .filter(|u| {
                        u.team == seat
                            && u.task == Task::Idle
                            && free(&u.id)
                            && if kinds.is_empty() {
                                !u.kind.def().worker && u.kind.def().armed()
                            } else {
                                kinds.contains(&u.kind)
                            }
                    })
                    .map(|u| ((u.x - x) * (u.x - x) + (u.y - y) * (u.y - y), u.id))
                    .filter(|p| *r <= 0.0 || p.0 <= reach * reach)
                    .collect();
                ids.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                let take = if *count == 0 {
                    ids.len()
                } else {
                    *count as usize
                };
                ids.into_iter().take(take).map(|p| p.1).collect()
            }
            Some(Group::Units(_)) => Vec::new(),
        };
        if ready.len() < n as usize {
            return State::Active;
        }
        // (the strength check: the pool's value against the enemy estimate, recent and not stale: army.rs)
        if vs > 0 {
            let mine: i64 = ready
                .iter()
                .map(|&id| self.u(id).kind.def().cost[0] as i64)
                .sum();
            if self.strength_check(c, mine, vs).is_err() {
                return State::Active;
            }
        }
        let point = items[i].point;
        let order = Body::Attack {
            group: Group::Units(Vec::new()),
            target,
            r: None,
        };
        let orders = self.unit_orders(seat, &order, point, &ready);
        let id = items[i].item.id;
        if self.announce(c, id, orders, Outcome::Wave(ready)) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        }
    }

    /// A wave's units out (its members): those home again leave it (the pool has them back); when every one out is idle
    /// with no enemy seen within `WAVE_CALM` tiles of any of them for `CALM_TICKS`, they walk to the nearest base (or,
    /// with `stay`, are let go where they are). Some state when it gave that order.
    fn wave_return(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        stay: bool,
    ) -> Option<State> {
        let tick = self.tick;
        let run = &mut items[i];
        run.members.retain(|&id| {
            self.unit(id).is_some_and(|u| {
                u.team == seat && !(u.task == Task::Idle && self.at_home(seat, u.x, u.y))
            })
        });
        if run.members.is_empty() {
            run.calm = None;
            return None;
        }
        let near_foe = run.members.iter().any(|&id| {
            let u = self.u(id);
            self.units.iter().any(|e| {
                self.enemies(seat, e.team)
                    && self.sees_unit(seat, e)
                    && dist(e.x, e.y, u.x, u.y) <= WAVE_CALM * TILE
            })
        });
        let idle = run.members.iter().all(|&id| self.u(id).task == Task::Idle);
        if near_foe || !idle {
            run.calm = None;
            return None;
        }
        let since = *run.calm.get_or_insert(tick);
        if tick < since + CALM_TICKS {
            return None;
        }
        run.calm = None;
        if stay {
            run.members.clear();
            return None;
        }
        let units = run.members.clone();
        let n = units.len() as f64;
        let (mx, my) = units
            .iter()
            .map(|&id| (self.u(id).x, self.u(id).y))
            .fold((0.0, 0.0), |a, p| (a.0 + p.0 / n, a.1 + p.1 / n));
        let (hx, hy) = self.nearest_base(seat, mx, my)?;
        let id = run.item.id;
        let go = vec![Command::Formation {
            units,
            x: hx,
            y: hy,
        }];
        self.announce(c, id, go, Outcome::None)
            .then_some(State::Active)
    }

    pub(super) fn run_raze(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
    ) -> State {
        let Body::Raze {
            group,
            x,
            y,
            r,
            min,
        } = items[i].item.body.clone()
        else {
            return State::Active;
        };
        if !items[i].resolved {
            // (a wave drawing on the home pool keeps it: the raze never takes from it)
            let home_drawn = items.iter().enumerate().any(|(j, o)| {
                j != i && !o.state.ended() && matches!(o.item.body, Body::Wave { pool: None, .. })
            });
            let home = if home_drawn {
                self.home_army(seat)
            } else {
                Vec::new()
            };
            let mut members: Vec<Id> = match &group {
                Some(g) => {
                    let body = items[i].item.body.clone();
                    self.resolve(seat, g, &body, items, i)
                }
                None => self
                    .units
                    .iter()
                    .filter(|u| {
                        u.team == seat
                            && !u.kind.def().worker
                            && u.kind.def().armed()
                            && !Self::busy_elsewhere(items, i, u.id)
                            && (u.task == Task::Idle
                                || dist(u.x, u.y, x, y) <= (r + RAZE_NEAR) * TILE)
                    })
                    .map(|u| u.id)
                    .collect(),
            };
            if !matches!(group, Some(Group::Units(_))) {
                members.retain(|id| home.binary_search(id).is_err());
            }
            // (never a lone unit but from explicit ids; after its group fell, at least `RAZE_AGAIN` or half the group it
            // last started with, whichever is more, so it never trickles in unit by unit)
            let least = match &group {
                Some(Group::Units(_)) => 1,
                _ => {
                    let started = items[i].started_with as usize;
                    let least = if started == 0 {
                        2
                    } else {
                        RAZE_AGAIN.max(started / 2)
                    };
                    match group {
                        Some(Group::Pick { count, .. }) if count > 0 => least.min(count as usize),
                        _ => least,
                    }
                }
            };
            // (enemy defenses known in its area: never fewer than its `min`, whatever its group)
            let defended = c.known.iter().any(|k| {
                let d = k.kind.def();
                let (kx, ky) = (
                    (k.tx as f64 + d.w as f64 / 2.0) * TILE,
                    (k.ty as f64 + d.h as f64 / 2.0) * TILE,
                );
                d.weapon.is_some() && dist(kx, ky, x, y) <= (r + 2.0) * TILE
            });
            let min = min.unwrap_or(RAZE_MIN) as usize;
            if defended && !members.is_empty() && members.len() < min {
                return State::Waiting(Why::Fewer(min as u16));
            }
            if members.is_empty() || members.len() < least {
                return match &group {
                    Some(Group::Units(_)) => State::Failed(Why::Lost),
                    _ => State::Waiting(Why::NoUnits),
                };
            }
            items[i].started_with = members.len() as u16;
            self.take_members(c, items, i, members);
        }
        let run = &mut items[i];
        run.members
            .retain(|&id| self.unit(id).is_some_and(|u| u.team == seat));
        if run.members.is_empty() {
            // (its group fell: explicit units are lost; a selector or the default group waits for units, and starts
            // again with those it finds)
            if matches!(group, Some(Group::Units(_))) {
                return State::Failed(Why::Lost);
            }
            run.resolved = false;
            run.given.clear();
            run.site = None;
            run.count = 0;
            return State::Waiting(Why::NoUnits);
        }
        let reach = r * TILE;
        let (gx, gy) = {
            let n = run.members.len() as f64;
            let (sx, sy) = run
                .members
                .iter()
                .map(|&id| (self.u(id).x, self.u(id).y))
                .fold((0.0, 0.0), |a, p| (a.0 + p.0, a.1 + p.1));
            (sx / n, sy / n)
        };
        let tick = self.tick;
        run.skipped.retain(|s| s.1 > tick);
        let in_area: Vec<Known> = c
            .known
            .iter()
            .filter(|k| {
                let (cx, cy) = k.centre();
                dist(cx, cy, x, y) <= reach
            })
            .copied()
            .collect();
        let Some(target) = in_area
            .iter()
            .filter(|k| !run.skipped.iter().any(|s| s.0 == k.id))
            .map(|k| (dist(k.centre().0, k.centre().1, gx, gy), *k))
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.id.cmp(&b.1.id)))
            .map(|t| t.1)
        else {
            // (none known there: done; only those it could not get at lately: it waits)
            return if in_area.is_empty() {
                State::Done
            } else {
                State::Waiting(Why::Unreachable)
            };
        };
        let idle = run
            .members
            .iter()
            .all(|&id| matches!(self.u(id).task, Task::Idle | Task::Hold));
        // (a big group spreads over the nearest targets, a squad each, sent together once all are idle: a beaten
        // enemy's last buildings fall at once rather than one by one)
        let mut near: Vec<(f64, Known)> = in_area
            .iter()
            .filter(|k| !run.skipped.iter().any(|s| s.0 == k.id))
            .map(|k| (dist(k.centre().0, k.centre().1, gx, gy), *k))
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.id.cmp(&b.1.id)));
        let squads = (run.members.len() / RAZE_SQUAD).min(near.len());
        if squads >= 2 {
            if !idle {
                return State::Active;
            }
            // (idle again with the nearest one standing: no progress there; after `RAZE_TRIES` it is skipped)
            if run.site == Some(target.id) {
                run.count += 1;
                if run.count >= RAZE_TRIES {
                    run.skipped.push((target.id, tick + RAZE_SKIP));
                    run.count = 0;
                    run.site = None;
                    return State::Active;
                }
            } else {
                run.count = 0;
            }
            let units = run.members.clone();
            let per = units.len().div_ceil(squads);
            let mut left = units.clone();
            let mut orders = Vec::new();
            for (_, t) in near.iter().take(squads) {
                let (tx, ty) = t.centre();
                left.sort_by(|&a, &b| {
                    let (ua, ub) = (self.u(a), self.u(b));
                    dist(ua.x, ua.y, tx, ty)
                        .total_cmp(&dist(ub.x, ub.y, tx, ty))
                        .then(a.cmp(&b))
                });
                let squad: Vec<Id> = left.drain(..per.min(left.len())).collect();
                if !squad.is_empty() {
                    orders.push(Command::GroupAttackMove {
                        units: squad,
                        x: tx,
                        y: ty,
                    });
                }
            }
            let id = run.item.id;
            return if self.announce(c, id, orders, Outcome::Raze(target.id, units)) {
                State::Active
            } else {
                State::Waiting(Why::Hands)
            };
        }
        let health = self
            .bldg(target.id)
            .filter(|b| self.sees_bldg(seat, b))
            .map_or(-1, |b| jsmath::to_i32(b.hp * 16.0));
        if run.site == Some(target.id) {
            if !idle {
                return State::Active; // (on its way, or at it)
            }
            // (idle again at the same target: progress is damage done since its last action)
            if health >= 0 && run.mark >= 0 && health < run.mark {
                run.count = 0;
            } else {
                run.count += 1;
            }
            if run.count >= RAZE_TRIES {
                run.skipped.push((target.id, tick + RAZE_SKIP));
                run.count = 0;
                run.site = None;
                return State::Active; // (the next target on the next turn)
            }
        } else {
            run.count = 0;
        }
        run.mark = health;
        let (tx, ty) = target.centre();
        let seen = self
            .bldg(target.id)
            .is_some_and(|b| self.sees_bldg(seat, b));
        let units = run.members.clone();
        let orders = if seen && dist(gx, gy, tx, ty) <= RAZE_CLOSE * TILE {
            units
                .iter()
                .map(|&unit| Command::Attack {
                    unit,
                    target: target.id,
                })
                .collect()
        } else {
            vec![Command::GroupAttackMove {
                units: units.clone(),
                x: tx,
                y: ty,
            }]
        };
        let id = run.item.id;
        if self.announce(c, id, orders, Outcome::Raze(target.id, units)) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        }
    }
}
