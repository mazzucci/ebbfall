//! Pressing an advantage (the AI rework, Hard's Kingdom): hunting a newly seen enemy expansion with a few of the units
//! at home (`Diff::hunt`), and reinforcing a winning wave (`Diff::reinforce_every`). Its scout's rounds that find the
//! expansions are in scouting.rs (`tend_rescout`), its waves in army.rs.

use super::army::{CONTACT_NEAR, SECOND_PRONG_GAP, army_worth};
use super::*;

/// Its hunt (`Diff::hunt`): it hits what it finds within `HUNT_NEAR` px of the expansion, sizes up its defense within
/// `CONTACT_NEAR` of its hunters, and is over after `HUNT_FOR` s whatever stands.
const HUNT_NEAR: f64 = 12.0 * TILE;
const HUNT_FOR: f64 = 180.0;

impl World {
    /// Reinforcing a winning wave (`Diff::reinforce_every`; the AI rework, Hard's Kingdom): with its wave out gone in
    /// (not gathering), one of its units within `REACHED` of an enemy building it sees, not outmatched there
    /// (`outmatched`) and no foe at its own buildings (the caller's), its idle fighters at home (its reserve, guards
    /// and hunters left out by the caller), once `reinforce_group` or more, join the wave, at most every
    /// `reinforce_every` seconds (a wave that broke into a base went on alone while its army at home stood idle, and
    /// the foe rebuilt). In a free-for-all's endgame at any level, every `FfaPlay::end_reinforce_every` once
    /// `end_reinforce_group` or more, wherever its wave stands while not outmatched (ffa.rs: a wave that won the fight
    /// on the way went on alone and fell at the foe's base).
    pub(super) fn reinforce_winning(&mut self, army: &[Id], t: f64, (gx, gy): (f64, f64)) {
        let d = self.level();
        let endgame = self.ffa_endgame(self.seat());
        let (every, group) = if endgame {
            (d.ffa.end_reinforce_every, d.ffa.end_reinforce_group)
        } else {
            (d.reinforce_every, d.reinforce_group)
        };
        let ai = self.ai();
        if every >= NEVER || !ai.attacking || ai.staging.is_some() || t - ai.reinforced_at < every {
            return;
        }
        let Some(mut attackers) = ai.attackers.clone() else {
            return;
        };
        let alive: Vec<Id> = attackers
            .iter()
            .copied()
            .filter(|&a| self.unit(a).is_some())
            .collect();
        let winning = if endgame {
            !alive.is_empty() && !self.outmatched(&alive)
        } else {
            self.wave_winning(&alive)
        };
        if !winning {
            return;
        }
        let home: Vec<Id> = army
            .iter()
            .copied()
            .filter(|a| !attackers.contains(a) && self.ai_task(*a) == Task::Idle)
            .filter(|&a| Self::hits_of(self.u(a).kind).0)
            .collect();
        if home.len() < group.max(1) {
            return;
        }
        for &a in &home {
            let ox = (self.rnd() - 0.5) * 80.0;
            let oy = (self.rnd() - 0.5) * 80.0;
            self.ai_amove(Why::Army, a, gx + ox, gy + oy);
        }
        self.ai_pace(&home);
        attackers.extend(&home);
        let ai = self.ai_mut();
        ai.wave_size += home.len();
        ai.attackers = Some(attackers);
        ai.reinforced_at = t;
    }

    /// Its hunt (`Diff::hunt`; the AI rework, Hard's Kingdom): an enemy expansion it sees (a headquarters of the foe's
    /// more than `SECOND_PRONG_GAP` from the foe's start, one it has not hunted yet) draws that many of its foot
    /// units at home at once (walking fighters that hit the ground, no siege gun, raider or giant; the nearest it),
    /// if what it knows of the expansion's defense (`defense_near`: the units it sees there, the towers it has seen) is
    /// worth less than they are, and no foe is at its own buildings (`intruder`). Its wave out is left to its clock. Out
    /// there they hit the workers they see within `HUNT_NEAR` of it first, then its buildings there; the hunt is over
    /// (they go home and rejoin the army) when nothing of the enemy's it knows of is left there, all of them fell,
    /// they are outmatched (`outmatched`), or after `HUNT_FOR` seconds. Returns the rest of the army.
    pub(super) fn tend_hunt(
        &mut self,
        army: Vec<Id>,
        rally: Pt,
        t: f64,
        intruder: bool,
    ) -> Vec<Id> {
        let n = self.level().hunt;
        if n == 0 {
            self.ai_mut().hunters.clear();
            return army;
        }
        let mut hunters: Vec<Id> = self
            .ai()
            .hunters
            .iter()
            .copied()
            .filter(|a| army.contains(a))
            .collect();
        if let Some((_, hx, hy, since)) = self.ai().hunting {
            let near = |x: f64, y: f64| dist(x, y, hx, hy) < HUNT_NEAR;
            let buildings: Vec<Id> = self
                .ai()
                .known
                .iter()
                .filter(|k| self.bldg(k.0).is_some() && near(k.1, k.2))
                .map(|k| k.0)
                .collect();
            let over = hunters.is_empty()
                || buildings.is_empty()
                || t - since > HUNT_FOR
                || self.outmatched(&hunters);
            if over {
                for &a in &hunters {
                    let ox = (self.rnd() - 0.5) * 120.0;
                    let oy = (self.rnd() - 0.5) * 120.0;
                    self.ai_move(Why::Army, a, rally.x + ox, rally.y + oy);
                }
                let ai = self.ai_mut();
                ai.hunting = None;
                ai.hunters.clear();
                return army;
            }
            for &a in &hunters {
                let u = self.u(a);
                let (ux, uy) = (u.x, u.y);
                let on_worker = matches!(self.ai_task(a), Task::Attack { target, .. }
                    if self.unit(target).is_some_and(|o| o.kind.def().worker));
                if on_worker {
                    continue;
                }
                let prey = self
                    .units
                    .iter()
                    .filter(|o| {
                        self.hostile(o.team)
                            && o.kind.def().worker
                            && self.ai_sees_unit(o)
                            && near(o.x, o.y)
                    })
                    .min_by(|p, q| {
                        dist(p.x, p.y, ux, uy)
                            .total_cmp(&dist(q.x, q.y, ux, uy))
                            .then(p.id.cmp(&q.id))
                    })
                    .map(|o| o.id);
                if let Some(p) = prey.filter(|&p| self.can_hit(a, p)) {
                    self.ai_attack(Why::Fight, a, p);
                    continue;
                }
                if matches!(self.ai_task(a), Task::Attack { .. }) {
                    continue; // (on a building there, or on what came at it)
                }
                let site = buildings
                    .iter()
                    .filter_map(|&b| self.bldg(b))
                    .min_by(|p, q| {
                        dist(p.x, p.y, ux, uy)
                            .total_cmp(&dist(q.x, q.y, ux, uy))
                            .then(p.id.cmp(&q.id))
                    })
                    .map(|b| (b.id, b.x, b.y));
                if let Some((b, bx, by)) = site {
                    if dist(ux, uy, bx, by) < 700.0 {
                        self.ai_engage(Why::Fight, a, b);
                    } else if self.ai_task(a) == Task::Idle {
                        self.ai_amove(Why::Fight, a, bx, by);
                    }
                }
            }
            return army.into_iter().filter(|a| !hunters.contains(a)).collect();
        }
        if intruder {
            return army;
        }
        let foe = self.foe();
        let (fx, fy) = (self.foe_base().0 * TILE, self.foe_base().1 * TILE);
        let hunted = self.ai().hunted.clone();
        let Some((target, ex, ey)) = self
            .ai()
            .known
            .iter()
            .filter(|k| {
                k.3 && k.4 == foe
                    && self.bldg(k.0).is_some()
                    && !hunted.contains(&k.0)
                    && dist(k.1, k.2, fx, fy) > SECOND_PRONG_GAP
                    // (on sight: what defends it is seen with it, an army gathered there too)
                    && self.ai_sees(k.1, k.2)
            })
            .min_by(|p, q| {
                dist(p.1, p.2, rally.x, rally.y)
                    .total_cmp(&dist(q.1, q.2, rally.x, rally.y))
                    .then(p.0.cmp(&q.0))
            })
            .map(|k| (k.0, k.1, k.2))
        else {
            return army;
        };
        let out = self.ai().attackers.clone().unwrap_or_default();
        let raider = self.factions[self.seat() as usize].ai.raider;
        let mut free: Vec<Id> = army
            .iter()
            .copied()
            .filter(|a| {
                let k = self.u(*a).kind;
                let d = k.def();
                !out.contains(a)
                    && d.armed()
                    && d.bio
                    && Self::hits_of(k).0
                    && !d.air
                    && !d.capital
                    && !k.siege()
                    && k != raider
            })
            .collect();
        if free.len() < n {
            return army;
        }
        free.sort_by(|&p, &q| {
            let (up, uq) = (self.u(p), self.u(q));
            dist(up.x, up.y, ex, ey)
                .total_cmp(&dist(uq.x, uq.y, ex, ey))
                .then(p.cmp(&q))
        });
        free.truncate(n);
        let worth: f64 = free.iter().map(|&a| army_worth(self.u(a).kind)).sum();
        if worth <= self.defense_near(ex, ey) {
            return army;
        }
        for &a in &free {
            let ox = (self.rnd() - 0.5) * 80.0;
            let oy = (self.rnd() - 0.5) * 80.0;
            self.ai_amove(Why::Army, a, ex + ox, ey + oy);
        }
        hunters = free;
        let ai = self.ai_mut();
        ai.hunted.push(target);
        ai.hunting = Some((target, ex, ey, t));
        ai.hunters = hunters.clone();
        army.into_iter().filter(|a| !hunters.contains(a)).collect()
    }

    /// The worth of the enemy's defense it knows of within `CONTACT_NEAR` of (x, y): the armed units it sees there
    /// (workers left out) and the finished armed buildings it has seen there and not seen gone (a tower stays where it
    /// stood: its scout's look at an expansion counts once it has flown on).
    fn defense_near(&self, x: f64, y: f64) -> f64 {
        let near = |px: f64, py: f64| dist(px, py, x, y) < CONTACT_NEAR;
        let units: f64 = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().worker && u.kind.def().armed())
            .filter(|u| self.ai_sees_unit(u) && near(u.x, u.y))
            .map(|u| army_worth(u.kind))
            .sum();
        let towers: f64 = self
            .ai()
            .known
            .iter()
            .filter_map(|k| self.bldg(k.0))
            .filter(|b| {
                self.hostile(b.team) && b.done && b.kind.def().weapon.is_some() && near(b.x, b.y)
            })
            .map(|b| b.kind.def().cost[0] as f64)
            .sum();
        units + towers
    }
}
