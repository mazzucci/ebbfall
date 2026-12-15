//! Home: the idle army within `HOME_RADIUS` tiles of any of the seat's finished headquarters (the pool a wave draws on).
//! Units an attack, defend or raze sent (`Commander::sent`), left idle away from every base for `CALM_TICKS`, walk back
//! to the nearest headquarters and join it; units given a move or a hold stay where the model put them.

use super::units::DEFEND_GATHER;
use super::*;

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
}
