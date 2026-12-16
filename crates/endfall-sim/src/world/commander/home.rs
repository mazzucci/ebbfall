//! Home: the idle army within `HOME_RADIUS` tiles of any of the seat's finished headquarters (the pool a wave draws on).
//! Units an attack, defend or raze sent (`Commander::sent`), left idle away from every base for `CALM_TICKS`, walk back
//! to the nearest headquarters and join it; units given a move or a hold stay where the model put them.

use super::units::DEFEND_GATHER;
use super::*;

/// Idle units at home answer enemies seen within this many tiles of them, or of a building of theirs they stand beside
/// (within `REFLEX_BESIDE` tiles of it), and walk back to their spot once idle again, or past `REFLEX_LEASH` tiles of it.
const REFLEX: f64 = 6.0;
const REFLEX_BESIDE: f64 = 3.0;
const REFLEX_LEASH: f64 = 12.0;

impl World {
    /// The middle of the seat's finished headquarters nearest (x, y), world px.
    pub fn nearest_base(&self, seat: u8, x: f64, y: f64) -> Option<(f64, f64)> {
        self.bldgs
            .iter()
            .filter(|b| b.team == seat && b.kind.def().hq && b.done)
            .map(|b| (dist(b.x, b.y, x, y), b.id, b.x, b.y))
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
            .map(|b| (b.2, b.3))
    }

    /// Whether (x, y) is at home: within `HOME_RADIUS` tiles of one of the seat's finished headquarters.
    pub fn at_home(&self, seat: u8, x: f64, y: f64) -> bool {
        self.nearest_base(seat, x, y)
            .is_some_and(|(hx, hy)| dist(x, y, hx, hy) <= HOME_RADIUS * TILE)
    }

    /// The home pool: seat `seat`'s idle armed army at home, in id order.
    pub fn home_army(&self, seat: u8) -> Vec<Id> {
        self.units
            .iter()
            .filter(|u| {
                u.team == seat
                    && !u.kind.def().worker
                    && u.kind.def().armed()
                    && u.task == Task::Idle
                    && self.at_home(seat, u.x, u.y)
            })
            .map(|u| u.id)
            .collect()
    }

    /// Units an attack, defend or raze sent: kept to walk home once idle away from every base.
    pub(super) fn note_sent(c: &mut Commander, units: &[Id]) {
        for &id in units {
            if let Err(i) = c.sent.binary_search_by_key(&id, |s| s.0) {
                c.sent.insert(i, (id, 0));
            }
        }
    }

    /// The units sent and left idle away from every base `CALM_TICKS` walk to the nearest headquarters (those bound
    /// for one base as one action). Units home again, dead, or now in a move or a hold leave the list; units in another
    /// item under way are not idle.
    pub(super) fn send_home(&mut self, seat: u8, c: &mut Commander) {
        let tick = self.tick;
        let placed = |id: Id| {
            c.items.iter().any(|r| {
                !r.state.ended()
                    && r.members.contains(&id)
                    && matches!(r.item.body, Body::Move { .. } | Body::Hold { .. })
            })
        };
        // (units gathered at a defense's gathering point wait there for it: never walked home)
        let gathers: Vec<(f64, f64)> = c
            .items
            .iter()
            .filter(|r| r.started && !r.state.ended())
            .filter_map(|r| match r.item.body {
                Body::Defend { x, y, r: rad, .. } => Some(self.defend_gather(seat, (x, y, rad))),
                _ => None,
            })
            .collect();
        let gathering = |u: &Unit| {
            gathers
                .iter()
                .any(|&(gx, gy)| dist(u.x, u.y, gx, gy) <= DEFEND_GATHER * TILE)
        };
        let busy = |id: Id| {
            c.items
                .iter()
                .any(|r| !r.state.ended() && r.members.contains(&id))
                || gathering(self.u(id))
        };
        let mut sent = std::mem::take(&mut c.sent);
        // (home again means idle at home: a unit just sent out is still there)
        sent.retain(|&(id, _)| {
            self.unit(id).is_some_and(|u| {
                u.team == seat
                    && !(u.task == Task::Idle && !busy(id) && self.at_home(seat, u.x, u.y))
            }) && !placed(id)
        });
        for s in &mut sent {
            let u = self.u(s.0);
            let idle = u.task == Task::Idle && !busy(s.0) && !self.at_home(seat, u.x, u.y);
            s.1 = if !idle {
                0
            } else if s.1 == 0 {
                tick
            } else {
                s.1
            };
        }
        let due: Vec<(Id, (f64, f64))> = sent
            .iter()
            .filter(|s| s.1 > 0 && tick >= s.1 + CALM_TICKS)
            .filter_map(|s| {
                let u = self.u(s.0);
                Some((s.0, self.nearest_base(seat, u.x, u.y)?))
            })
            .collect();
        c.sent = sent;
        if let Some(&(_, base)) = due.first() {
            let units: Vec<Id> = due.iter().filter(|d| d.1 == base).map(|d| d.0).collect();
            let go = vec![Command::Formation {
                units,
                x: base.0,
                y: base.1,
            }];
            // (on no item's account: none is under way for them)
            self.announce(c, 0, go, Outcome::None);
        }
    }

    /// The idle-home reflex: idle army at home (in no item) answers enemies seen close to it or to a building it stands
    /// beside, with an attack-move; those units go back to their spot once idle again, or once they chase past
    /// `REFLEX_LEASH` tiles of it (the defend leash's bound). One action a turn, on no item's account.
    pub(super) fn reflex(&self, seat: u8, c: &mut Commander) {
        let busy = |id: Id| {
            c.items
                .iter()
                .any(|r| !r.state.ended() && r.members.contains(&id))
        };
        let mine = |id: Id| self.unit(id).is_some_and(|u| u.team == seat);
        let out: Vec<(Id, (f64, f64))> = c
            .reflex
            .iter()
            .copied()
            .filter(|&(id, _)| mine(id) && !busy(id))
            .collect();
        // (back on their spot and idle: done)
        let home_again = |&(id, (x, y)): &(Id, (f64, f64))| {
            let u = self.u(id);
            u.task == Task::Idle && dist(u.x, u.y, x, y) <= 1.5 * TILE
        };
        c.reflex = out.iter().copied().filter(|r| !home_again(r)).collect();
        let back: Vec<Command> = c
            .reflex
            .iter()
            .filter(|&&(id, (x, y))| {
                let u = self.u(id);
                let far = dist(u.x, u.y, x, y);
                (u.task == Task::Idle && far > 1.5 * TILE)
                    || (matches!(u.task, Task::Attack { .. } | Task::AMove { .. })
                        && far > REFLEX_LEASH * TILE)
            })
            .map(|&(unit, (x, y))| Command::Move { unit, x, y })
            .collect();
        if !back.is_empty() {
            self.announce(c, 0, back, Outcome::None);
            return;
        }
        let near_enemy = |x: f64, y: f64, r: f64| {
            self.units
                .iter()
                .filter(|e| {
                    self.enemies(seat, e.team)
                        && self.sees_unit(seat, e)
                        && dist(e.x, e.y, x, y) <= r * TILE
                })
                .map(|e| (dist(e.x, e.y, x, y), e.id, e.x, e.y))
                .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
        };
        let mut answer: Vec<Id> = Vec::new();
        let mut at: Option<(f64, f64)> = None;
        let low = c.rules.retreat_below as f64 / 100.0;
        for id in self.home_army(seat) {
            let u = self.u(id);
            // (not one in an item, out already, or hurt below the rules' retreat)
            if busy(id) || c.reflex.iter().any(|r| r.0 == id) || u.hp < u.maxhp * low {
                continue;
            }
            let by_bldg = || {
                self.bldgs
                    .iter()
                    .filter(|b| {
                        let d = b.kind.def();
                        b.team == seat
                            && dist(u.x, u.y, b.x, b.y)
                                <= (d.w.max(d.h) as f64 / 2.0 + REFLEX_BESIDE) * TILE
                    })
                    .find_map(|b| near_enemy(b.x, b.y, REFLEX))
            };
            if let Some(e) = near_enemy(u.x, u.y, REFLEX).or_else(by_bldg) {
                at.get_or_insert((e.2, e.3));
                answer.push(id);
            }
        }
        let Some((x, y)) = at else {
            return;
        };
        for &id in &answer {
            let u = self.u(id);
            c.reflex.push((id, (u.x, u.y)));
        }
        let go = vec![Command::GroupAttackMove {
            units: answer,
            x,
            y,
        }];
        self.announce(c, 0, go, Outcome::None);
    }
}
