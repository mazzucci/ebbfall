//! Taking control (phase 4, Dec 9; `Wits`, Hard and Brutal, off with an ally still in): a losing wave pulls back and
//! merges into the next instead of trickling out, its next wave hits while the foe recovers from an attack it broke, a
//! small squad harasses the foe's workers at an untowered base while its own base goes up or its wave gathers, and a
//! little micro (its siege guns advance in short steps and stay set up under fire, its ranged units step back from
//! melee). No action cap is raised: every order goes through its hands (`World::ai_order`). A level whose `Wits` are
//! off (Easy, Medium) never reads any of it.

use super::army::army_worth;
use super::*;
use crate::data::radio;

/// Its harass squad's errand (`Wits::harass`): the target (px), the side it comes from (+1 or -1), its phase (`APPROACH`,
/// `STRIKE`, `REST`) and since when, or until when it rests.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Harass {
    pub x: f64,
    pub y: f64,
    pub side: f64,
    pub phase: u8,
    pub at: f64,
}

const APPROACH: u8 = 0;
const STRIKE: u8 = 1;
const REST: u8 = 2;
/// How far short of its target (tiles) the squad's way in turns, and how near it counts as there.
const APPROACH_SHORT: f64 = 6.0;
const ARRIVED: f64 = 3.0;
/// The longest (s) its way in takes before it strikes from wherever it is.
const APPROACH_MOST: f64 = 25.0;
/// Defenders this near (tiles) its squad's middle count against it; workers this near its target are its prey.
const DEFEND_NEAR: f64 = 8.0;
const PREY_NEAR: f64 = 12.0;
/// The least of its raiders that make a squad, and the share of its fighters a squad takes at most (one in this many).
const SQUAD_MIN: usize = 2;
const SQUAD_SHARE: usize = 4;
/// The longest (s) a hurt harasser waits at home to mend (a machine with no gold for its repair, a unit hit there again).
const MEND_MOST: f64 = 75.0;
/// A base more than this many tiles from the foe's start is past its main (its natural: a raid's first target).
const RAID_PAST: f64 = 12.0;
/// A ranged unit kites only with a reach of this many tiles or more.
const KITE_RANGE: f64 = 3.0;

impl Ai {
    /// Mix its taking control into the state hash, once any of it is set (a level that does not hashes as before).
    pub(crate) fn hash_control(&self, mix: &mut dyn FnMut(i32)) {
        if let Some(t) = self.regroup {
            mix(jsmath::to_i32(t * 30.0) + 1);
        }
        if self.raid_peak > 0.0 {
            mix(jsmath::to_i32(self.raid_peak));
        }
        if self.broke_at >= 0.0 {
            mix(jsmath::to_i32(self.broke_at * 30.0) + 1);
        }
        if let Some(h) = self.harass {
            mix(jsmath::to_i32(h.x));
            mix(jsmath::to_i32(h.y));
            mix(jsmath::to_i32(h.side));
            mix(h.phase as i32 + 1);
            mix(jsmath::to_i32(h.at * 30.0));
        }
        for &(id, at) in &self.mending {
            mix(id as i32);
            mix(jsmath::to_i32(at * 30.0));
        }
    }
}

impl World {
    /// Seat taking its turn: the worth of the enemy fighters it sees at its buildings now, the most of an attack lately
    /// (`Ai::raid_peak`), and once an attack worth `Wits::recover_min` or more has none of it left there, when it broke
    /// (`Ai::broke_at`).
    pub(crate) fn tend_recovery(&mut self, my_b: &[Id], t: f64) {
        let w = self.wits();
        if w.recover_for <= 0.0 {
            return;
        }
        let at: f64 = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && u.kind.def().threat() && self.ai_sees_unit(u))
            .filter(|u| {
                my_b.iter()
                    .filter_map(|&id| self.bldg(id))
                    .any(|b| dist(u.x, u.y, b.x, b.y) < 420.0 + b.r)
            })
            .map(|u| army_worth(u.kind))
            .sum();
        let a = self.ai_mut();
        if at > 0.0 {
            a.raid_peak = a.raid_peak.max(at);
        } else if a.raid_peak > 0.0 {
            if a.raid_peak >= w.recover_min {
                a.broke_at = t;
            }
            a.raid_peak = 0.0;
        }
    }

    /// Whether the seat taking its turn hits while its foe recovers (`Wits::recover_for`): an attack on its buildings
    /// broke that long ago or less.
    pub(crate) fn recovering(&self, t: f64) -> bool {
        let w = self.wits();
        let at = self.ai().broke_at;
        w.recover_for > 0.0 && at >= 0.0 && t - at <= w.recover_for
    }

    /// Seat taking its turn, its wave pulled back (`Wits::regroup_wait`): its next waits for the army to gather.
    pub(crate) fn start_regroup(&mut self, t: f64) {
        if self.wits().regroup_wait > 0.0 {
            self.ai_mut().regroup = Some(t);
        }
    }

    /// Whether the seat taking its turn's army still regroups at `rally` after a wave pulled back: under
    /// `Wits::regroup_share` of `army` within `Wits::regroup_near` tiles of it, for `Wits::regroup_wait` seconds at most.
    /// (Its next wave clears it as it leaves.)
    pub(crate) fn regrouping(&self, army: &[Id], t: f64, rally: Pt) -> bool {
        let Some(since) = self.ai().regroup else {
            return false;
        };
        let w = self.wits();
        let near = army
            .iter()
            .filter(|&&a| dist(self.u(a).x, self.u(a).y, rally.x, rally.y) < w.regroup_near * TILE)
            .count();
        t - since <= w.regroup_wait && (near as f64) < army.len() as f64 * w.regroup_share
    }

    /// Whether its harass squad may take unit kind `k` (`Wits::harass`): a quick one (`Wits::harass_speed` or faster:
    /// the Kingdom's Riders and Knights, the Expedition's Drones and Buggies; at a headquarters going up, `deny`, any
    /// fighter), never a worker, a siege gun or a capital unit, a flyer only if armed against the ground, a machine only
    /// once its signal reaches everywhere (its Uplink stands).
    pub(crate) fn harasser(&self, k: UnitKind, deny: bool) -> bool {
        let seat = self.seat();
        let d = k.def();
        !d.worker
            && !d.capital
            && Self::hits_of(k).0
            && (deny || d.speed >= self.wits().harass_speed)
            && !k.siege()
            && (!radio::needs_range(k) || self.signal_everywhere(seat))
    }

    /// Pressure from a small group (`Wits::harass`; Stelian, Dec 9: "make every unit built inflict as much damage as possible
    /// before it dies"), in place of the raiders' plain hunt. Its squad, a quarter of its fighters at most, goes first at a
    /// foe's headquarters going up that it knows (its builders, then the site: no second base for free), else at the
    /// workers by an untowered base, else at an exposed producer; in by a way `Wits::harass_side` tiles off the straight
    /// one; a unit hurt below `Wits::harass_hurt` goes home on its own, and the squad leaves once the defenders near it are
    /// worth `Wits::harass_flee` times it or a tower reaches it, rests `Wits::harass_rest` seconds and comes back from the
    /// other side. Before its opening's first wave only at a headquarters going up. A unit joins a squad only with
    /// `Wits::harass_ready` of its health, and one sent home hurt waits there until it has it again (`tend_mending`).
    /// False: off on this level.
    pub(crate) fn tend_harass(&mut self, candidates: &[Id], rally: Pt, t: f64) -> bool {
        let w = self.wits();
        if w.harass == 0 {
            return false;
        }
        let share = |w: &World, id: Id| w.unit(id).map_or(0.0, |u| u.hp / u.maxhp);
        let mut squad: Vec<Id> = Vec::new();
        let mut home: Vec<Id> = Vec::new();
        for r in self.ai().raiders.clone() {
            if self.unit(r).is_none() {
                continue;
            }
            if share(self, r) >= w.harass_hurt {
                squad.push(r);
            } else {
                home.push(r); // (hurt: out of the fight before it falls, home to mend)
            }
        }
        if !home.is_empty() {
            self.ai_order(
                Why::Army,
                Order::Move(home.iter().map(|&r| (r, rally.x, rally.y)).collect()),
            );
            self.ai_mut().mending.extend(home.iter().map(|&r| (r, t)));
        }
        self.tend_mending(rally, t);
        let errand = self.ai().harass;
        let side = errand.map_or(1.0, |h| h.side);
        let resting = errand.is_some_and(|h| h.phase == REST && t < h.at);
        if resting {
            self.ai_mut().raiders = squad;
            return true;
        }
        // A new errand (or its squad gone): its target, then its squad.
        if squad.is_empty() || errand.is_none_or(|h| h.phase == REST) {
            let opening = self.ai().last_wave < 0.0;
            // (an opening's raid before its first wave, `Wits::raid_from`: at the foe's untowered base it knows of, else
            // at its likely natural)
            let raiding = opening && t >= w.raid_from;
            let e = self.seat();
            let gathering = self.expanding(e) || !self.ai().attacking;
            let deny = self.deny_target();
            let target = deny.or_else(|| {
                if raiding {
                    self.raid_target(rally)
                } else {
                    (!opening && gathering)
                        .then(|| self.harass_target(rally.x, rally.y))
                        .flatten()
                }
            });
            let Some((x, y)) = target else {
                self.idle_squad(&squad, rally);
                return true;
            };
            if squad.is_empty() {
                // (its quickest first; at a headquarters going up any fighter, at workers its quick ones only)
                let most = if raiding && deny.is_none() {
                    w.raid_size
                } else {
                    w.harass.min(self.fighters_of(e) / SQUAD_SHARE)
                };
                let mut fit: Vec<Id> = candidates
                    .iter()
                    .copied()
                    .filter(|&id| share(self, id) >= w.harass_ready)
                    .filter(|&id| self.harasser(self.u(id).kind, deny.is_some() || raiding))
                    .collect();
                fit.sort_by(|&p, &q| {
                    self.u(q)
                        .kind
                        .def()
                        .speed
                        .total_cmp(&self.u(p).kind.def().speed)
                        .then(p.cmp(&q))
                });
                squad = fit.into_iter().take(most).collect();
                // (a raid waits for its whole squad)
                if squad.len() < SQUAD_MIN || (raiding && deny.is_none() && squad.len() < most) {
                    self.ai_mut().raiders = Vec::new();
                    return true;
                }
            }
            let h = Harass {
                x,
                y,
                side,
                phase: APPROACH,
                at: t,
            };
            let (wx, wy) = self.harass_way(&h, rally);
            self.ai_order(
                Why::Army,
                Order::Move(squad.iter().map(|&r| (r, wx, wy)).collect()),
            );
            let a = self.ai_mut();
            a.harass = Some(h);
            a.raiders = squad;
            return true;
        }
        let mut h = errand.unwrap();
        let (mx, my) = centre(self, &squad);
        // Out once the defenders are too many, or a tower reaches it: home, a rest, then the other side.
        if self.harass_beaten(&squad, mx, my) {
            self.ai_order(
                Why::Army,
                Order::Move(squad.iter().map(|&r| (r, rally.x, rally.y)).collect()),
            );
            let a = self.ai_mut();
            a.harass = Some(Harass {
                side: -h.side,
                phase: REST,
                at: t + w.harass_rest,
                ..h
            });
            a.raiders = Vec::new();
            return true;
        }
        if h.phase == APPROACH {
            let (wx, wy) = self.harass_way(&h, rally);
            if dist(mx, my, wx, wy) < ARRIVED * TILE || t - h.at > APPROACH_MOST {
                h.phase = STRIKE;
                h.at = t;
            }
        }
        let mut done = false;
        if h.phase == STRIKE {
            // (a raid sent at a likely site: on to the foe's base it now sees there)
            let at_site = self
                .ai()
                .known
                .iter()
                .any(|k| dist(k.1, k.2, h.x, h.y) < 2.0 * TILE && self.bldg(k.0).is_some());
            let raid = self.ai().last_wave < 0.0 && t >= w.raid_from;
            if raid
                && !at_site
                && let Some(k) = self
                    .ai()
                    .known
                    .iter()
                    .filter(|k| k.3 && self.hostile(k.4) && self.bldg(k.0).is_some())
                    .filter(|k| dist(k.1, k.2, h.x, h.y) < PREY_NEAR * TILE)
                    .min_by(|p, q| {
                        dist(p.1, p.2, h.x, h.y)
                            .total_cmp(&dist(q.1, q.2, h.x, h.y))
                            .then(p.0.cmp(&q.0))
                    })
            {
                (h.x, h.y) = (k.1, k.2);
            }
            // (its prey: the workers by its target, those farthest from the foe's towers it sees first; a headquarters
            // going up, its builders and then the site)
            let towers: Vec<(f64, f64)> = self
                .bldgs
                .iter()
                .filter(|b| {
                    self.hostile(b.team)
                        && b.done
                        && b.kind.def().weapon.is_some()
                        && self.ai_sees(b.x, b.y)
                })
                .map(|b| (b.x, b.y))
                .collect();
            let exposed = |x: f64, y: f64| {
                towers
                    .iter()
                    .map(|&(tx, ty)| dist(tx, ty, x, y))
                    .fold(f64::INFINITY, f64::min)
            };
            let prey: Vec<(Id, f64)> = self
                .units
                .iter()
                .filter(|o| self.hostile(o.team) && o.kind.def().worker && self.ai_sees_unit(o))
                .filter(|o| dist(o.x, o.y, h.x, h.y) < PREY_NEAR * TILE)
                .map(|o| (o.id, exposed(o.x, o.y)))
                .collect();
            let site = self
                .ai()
                .known
                .iter()
                .filter(|k| dist(k.1, k.2, h.x, h.y) < 2.0 * TILE)
                .filter_map(|k| self.bldg(k.0))
                .find(|b| !b.done)
                .map(|b| b.id);
            for &r in &squad {
                let busy = matches!(self.ai_task(r), Task::Attack { target, .. }
                    if self.unit(target).is_some_and(|t| t.kind.def().worker) || Some(target) == site);
                if busy {
                    continue;
                }
                let (ux, uy) = (self.u(r).x, self.u(r).y);
                let pick = prey.iter().max_by(|a, b| {
                    let score = |p: &(Id, f64)| {
                        let o = self.u(p.0);
                        p.1.min(20.0 * TILE) - 0.5 * dist(o.x, o.y, ux, uy)
                    };
                    score(a).total_cmp(&score(b)).then(b.0.cmp(&a.0))
                });
                match (pick, site) {
                    (Some(&(p, _)), _) => {
                        self.ai_attack(Why::Fight, r, p);
                    }
                    (None, Some(s)) => {
                        self.ai_attack(Why::Fight, r, s);
                    }
                    (None, None) if self.ai_task(r) == Task::Idle => {
                        self.ai_amove(Why::Army, r, h.x, h.y);
                    }
                    _ => {}
                }
            }
            // (its target gone, or nothing left to hunt there for a while: home to rest, then the other side)
            let gone = !self
                .ai()
                .known
                .iter()
                .any(|k| dist(k.1, k.2, h.x, h.y) < 2.0 * TILE && self.bldg(k.0).is_some());
            // (a raid at a likely site walks onto it before it calls the site empty)
            let looked =
                !raid || dist(mx, my, h.x, h.y) < ARRIVED * TILE || t - h.at > APPROACH_MOST;
            done =
                (gone && looked) || (prey.is_empty() && site.is_none() && t - h.at > APPROACH_MOST);
        }
        if done {
            self.ai_order(
                Why::Army,
                Order::Move(squad.iter().map(|&r| (r, rally.x, rally.y)).collect()),
            );
            h = Harass {
                side: -h.side,
                phase: REST,
                at: t + w.harass_rest,
                ..h
            };
            squad.clear();
        }
        let a = self.ai_mut();
        a.harass = Some(h);
        a.raiders = squad;
        true
    }

    /// Its hurt harassers wait at its rally (`Ai::mending`): a living unit recovers there out of the fight, a machine
    /// parks within `Diff::repair_rally` of it for its idle workers to repair (repair.rs). One that strays (pushed,
    /// pulled into a defence) walks back once idle; each is the army's again with `Wits::harass_ready` of its health, or
    /// after `MEND_MOST` seconds whatever its health.
    fn tend_mending(&mut self, rally: Pt, t: f64) {
        let ready = self.wits().harass_ready;
        let near = self.tuning(self.seat()).repair_rally * TILE;
        let mut keep = Vec::new();
        for (id, at) in self.ai().mending.clone() {
            let Some(u) = self.unit(id) else {
                continue;
            };
            if u.hp >= ready * u.maxhp || t - at >= MEND_MOST {
                continue;
            }
            let stray = dist(u.x, u.y, rally.x, rally.y) > near;
            if stray && matches!(u.task, Task::Idle | Task::Hold) && !self.ai_busy(id) {
                self.ai_move(Why::Army, id, rally.x, rally.y);
            }
            keep.push((id, at));
        }
        self.ai_mut().mending = keep;
    }

    /// Whether `id` waits at home hurt (`Ai::mending`): out of its waves and squads.
    pub(crate) fn mending(&self, id: Id) -> bool {
        self.ai().mending.iter().any(|m| m.0 == id)
    }

    /// A squad with no errand waits at the rally (and is the army's again).
    fn idle_squad(&mut self, squad: &[Id], rally: Pt) {
        for &r in squad {
            let u = self.u(r);
            if self.ai_task(r) == Task::Idle && dist(u.x, u.y, rally.x, rally.y) > 160.0 {
                self.ai_move(Why::Army, r, rally.x, rally.y);
            }
        }
        self.ai_mut().raiders = Vec::new();
    }

    /// A foe's headquarters going up that it knows (`Ai::known`), with no working tower it knows of within
    /// `Wits::soft_within` tiles: the nearest its rally (px); None: none.
    fn deny_target(&self) -> Option<(f64, f64)> {
        let rally = self.ai().rally?;
        let within = self.wits().soft_within.max(1.0) * TILE;
        let towers: Vec<(f64, f64)> = self
            .ai()
            .known
            .iter()
            .filter(|k| {
                self.bldg(k.0)
                    .is_some_and(|b| b.done && b.kind.def().weapon.is_some())
            })
            .map(|k| (k.1, k.2))
            .collect();
        self.ai()
            .known
            .iter()
            .filter(|k| k.3 && self.hostile(k.4))
            .filter(|k| self.bldg(k.0).is_some_and(|b| !b.done))
            .filter(|k| towers.iter().all(|&(x, y)| dist(x, y, k.1, k.2) > within))
            .min_by(|p, q| {
                dist(p.1, p.2, rally.x, rally.y)
                    .total_cmp(&dist(q.1, q.2, rally.x, rally.y))
                    .then(p.0.cmp(&q.0))
            })
            .map(|k| (k.1, k.2))
    }

    /// Its raid's target before its first wave (`Wits::raid_from`, px): the foe's base past its main it knows of with no
    /// working tower it knows of near (the greedy natural), else the expansion spot nearest the foe's start past its main, else what a
    /// harass goes at after the first wave (`harass_target`).
    fn raid_target(&self, rally: Pt) -> Option<(f64, f64)> {
        let within = self.wits().soft_within.max(1.0) * TILE;
        let (fx, fy) = (self.foe_base().0 * TILE, self.foe_base().1 * TILE);
        let known = &self.ai().known;
        let towers: Vec<(f64, f64)> = known
            .iter()
            .filter(|k| {
                self.bldg(k.0)
                    .is_some_and(|b| b.done && b.kind.def().weapon.is_some())
            })
            .map(|k| (k.1, k.2))
            .collect();
        known
            .iter()
            .filter(|k| k.3 && self.hostile(k.4) && self.bldg(k.0).is_some())
            .filter(|k| dist(k.1, k.2, fx, fy) > RAID_PAST * TILE)
            .filter(|k| towers.iter().all(|&(x, y)| dist(x, y, k.1, k.2) > within))
            .min_by(|p, q| {
                dist(p.1, p.2, rally.x, rally.y)
                    .total_cmp(&dist(q.1, q.2, rally.x, rally.y))
                    .then(p.0.cmp(&q.0))
            })
            .map(|k| (k.1, k.2))
            .or_else(|| {
                // (else its natural: the expansion spot nearest its start past its main, where a headquarters would stand)
                self.map
                    .expansions
                    .iter()
                    .map(|&(ex, ey)| ((ex + 2.0) * TILE, (ey + 2.0) * TILE))
                    .filter(|&(ex, ey)| dist(ex, ey, fx, fy) > RAID_PAST * TILE)
                    .min_by(|p, q| {
                        dist(p.0, p.1, fx, fy)
                            .total_cmp(&dist(q.0, q.1, fx, fy))
                            .then(p.0.total_cmp(&q.0))
                            .then(p.1.total_cmp(&q.1))
                    })
            })
            .or_else(|| self.harass_target(rally.x, rally.y))
    }

    /// Its squad's way in (px): `APPROACH_SHORT` tiles short of the target on the way from its rally, `Wits::harass_side`
    /// tiles to its errand's side.
    fn harass_way(&self, h: &Harass, rally: Pt) -> (f64, f64) {
        let (dx, dy) = (h.x - rally.x, h.y - rally.y);
        let len = jsmath::hypot(dx, dy).max(1.0);
        let (ux, uy) = (dx / len, dy / len);
        let off = self.wits().harass_side * TILE * h.side;
        let back = APPROACH_SHORT * TILE;
        let (x, y) = (h.x - ux * back - uy * off, h.y - uy * back + ux * off);
        let (mw, mh) = (self.map.w as f64 * TILE, self.map.h as f64 * TILE);
        (x.clamp(TILE, mw - TILE), y.clamp(TILE, mh - TILE))
    }

    /// Its harass target (px): the foe's headquarters it knows with no working tower it knows of within
    /// `Wits::soft_within` tiles, the nearest (x, y); else such a production building of the foe's; None: none.
    fn harass_target(&self, x: f64, y: f64) -> Option<(f64, f64)> {
        let within = self.wits().soft_within.max(1.0) * TILE;
        let foe = self.foe();
        let known = &self.ai().known;
        let towers: Vec<(f64, f64)> = known
            .iter()
            .filter(|k| {
                self.bldg(k.0)
                    .is_some_and(|b| b.done && b.kind.def().weapon.is_some())
            })
            .map(|k| (k.1, k.2))
            .collect();
        let soft = |k: &&(Id, f64, f64, bool, u8)| {
            k.4 == foe
                && self.bldg(k.0).is_some()
                && towers
                    .iter()
                    .all(|&(tx, ty)| dist(tx, ty, k.1, k.2) > within)
        };
        let nearest = |v: Vec<&(Id, f64, f64, bool, u8)>| {
            v.into_iter()
                .min_by(|p, q| {
                    dist(p.1, p.2, x, y)
                        .total_cmp(&dist(q.1, q.2, x, y))
                        .then(p.0.cmp(&q.0))
                })
                .map(|k| (k.1, k.2))
        };
        nearest(known.iter().filter(soft).filter(|k| k.3).collect()).or_else(|| {
            nearest(
                known
                    .iter()
                    .filter(soft)
                    .filter(|k| {
                        self.bldg(k.0)
                            .is_some_and(|b| !b.kind.def().trains.is_empty())
                    })
                    .collect(),
            )
        })
    }

    /// Whether its squad (its middle at mx, my) is beaten off: the enemy fighters it sees within `DEFEND_NEAR` tiles worth
    /// `Wits::harass_flee` times it or more, or a working enemy tower it sees reaching one of it.
    fn harass_beaten(&self, squad: &[Id], mx: f64, my: f64) -> bool {
        let mine: f64 = squad.iter().map(|&r| army_worth(self.u(r).kind)).sum();
        let theirs: f64 = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().worker && u.kind.def().armed())
            .filter(|u| self.ai_sees_unit(u) && dist(u.x, u.y, mx, my) < DEFEND_NEAR * TILE)
            .map(|u| army_worth(u.kind))
            .sum();
        let towered = self.bldgs.iter().any(|b| {
            self.hostile(b.team)
                && b.done
                && self.ai_sees(b.x, b.y)
                && b.kind.def().weapon.is_some_and(|wp| {
                    squad.iter().any(|&r| {
                        let u = self.u(r);
                        dist(u.x, u.y, b.x, b.y) < b.r + (wp.range + 1.0) * TILE
                    })
                })
        });
        towered || theirs >= self.wits().harass_flee * mine
    }

    /// Whether siege gun `a` stays where it is (`Wits::siege_hold`): set up, or setting up, with an enemy it sees in its
    /// reach (moved, it would pack up under fire).
    pub(crate) fn siege_holds(&self, a: Id) -> bool {
        let u = self.u(a);
        if !self.wits().siege_hold || !u.kind.siege() || (u.mode.is_none() && u.swap <= 0.0) {
            return false;
        }
        let reach = u.kind.def().weapon.map_or(0.0, |w| w.range + 1.0) * TILE;
        self.units.iter().any(|o| {
            self.hostile(o.team)
                && !o.kind.def().air
                && self.ai_sees_unit(o)
                && dist(o.x, o.y, u.x, u.y) < reach
        })
    }

    /// Where unit `a` goes on its way to (x, y): a siege gun on a level that steps it (`Wits::siege_step`) at most that
    /// many tiles at a time, anyone else straight there.
    pub(crate) fn siege_way(&self, a: Id, x: f64, y: f64) -> (f64, f64) {
        let step = self.wits().siege_step * TILE;
        let u = self.u(a);
        let d = dist(u.x, u.y, x, y);
        if step <= 0.0 || !u.kind.siege() || d <= step {
            return (x, y);
        }
        (u.x + (x - u.x) / d * step, u.y + (y - u.y) / d * step)
    }

    /// Its wave's ranged units step back from melee (`Wits::kite`): up to that many a turn, each reloading with an enemy
    /// melee fighter it sees within `Wits::kite_near` tiles, `Wits::kite_step` tiles straight away from it.
    pub(crate) fn tend_kiting(&mut self, alive: &[Id]) {
        let w = self.wits();
        if w.kite == 0 {
            return;
        }
        let melee: Vec<(f64, f64)> = self
            .units
            .iter()
            .filter(|o| {
                self.hostile(o.team)
                    && !o.kind.def().worker
                    && !o.kind.def().air
                    && o.kind.def().weapon.is_some_and(|wp| wp.melee)
                    && self.ai_sees_unit(o)
            })
            .map(|o| (o.x, o.y))
            .collect();
        if melee.is_empty() {
            return;
        }
        let mut n = 0;
        for &a in alive {
            if n >= w.kite {
                break;
            }
            let u = self.u(a);
            let ranged = u
                .kind
                .def()
                .weapon
                .is_some_and(|wp| !wp.melee && !wp.siege && wp.range >= KITE_RANGE);
            if !ranged
                || u.kind.def().air
                || u.cd <= 0.0
                || matches!(self.ai_task(a), Task::Move { .. })
            {
                continue;
            }
            let (ux, uy) = (u.x, u.y);
            let near = melee
                .iter()
                .copied()
                .filter(|&(x, y)| dist(x, y, ux, uy) < w.kite_near * TILE + u.r)
                .min_by(|p, q| dist(p.0, p.1, ux, uy).total_cmp(&dist(q.0, q.1, ux, uy)));
            if let Some((x, y)) = near {
                let d = dist(x, y, ux, uy).max(1.0);
                let step = w.kite_step * TILE;
                let (mw, mh) = (self.map.w as f64 * TILE, self.map.h as f64 * TILE);
                let to = (
                    (ux + (ux - x) / d * step).clamp(TILE, mw - TILE),
                    (uy + (uy - y) / d * step).clamp(TILE, mh - TILE),
                );
                if self.ai_move(Why::Fight, a, to.0, to.1) {
                    n += 1;
                }
            }
        }
    }
}

/// The middle (px) of `units`.
fn centre(w: &World, units: &[Id]) -> (f64, f64) {
    let n = units.len().max(1) as f64;
    let (x, y) = units
        .iter()
        .fold((0.0, 0.0), |(x, y), &a| (x + w.u(a).x, y + w.u(a).y));
    (x / n, y / n)
}

#[cfg(test)]
mod tests {
    use super::{APPROACH, REST, STRIKE};
    use crate::ai::Brain;
    use crate::data::*;
    use crate::map::{Id, MapKind, MapSize};
    use crate::path::Pt;
    use crate::world::{Task, World};

    /// Seat 1's Hard Kingdom (its wave of `wave`, no strength wait, no reserve) on a 96x96 duel, ten Guards of its by its
    /// Castle, its last wave at 5:00; its turn at 6:40.
    fn ready(wave: usize) -> (World, Vec<Id>, Brain) {
        let plan = Diff {
            reserve: 0.0,
            wave,
            wave_margin: 0.0,
            ..DIFF[2]
        };
        let mut w = World::with_size(
            5,
            2,
            MapKind::Standard,
            MapSize::DEFAULT,
            0,
            &[&HUMANS, &HUMANS],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        assert!(w.set_ai_plans(&[None, Some(plan)]));
        w.ai_turn = 1;
        let (hx, hy) = home(&w);
        let army: Vec<Id> = (0..10)
            .map(|i| {
                w.make_unit(
                    UnitKind::Trooper,
                    1,
                    hx + 60.0 + (i % 5) as f64 * 24.0,
                    hy + 80.0 + (i / 5) as f64 * 24.0,
                )
            })
            .collect();
        w.update_fog();
        let ai = w.ai_mut();
        ai.last_wave = 300.0;
        ai.rally = Some(Pt { x: hx, y: hy });
        let b = brain(&w, &army, 400.0);
        (w, army, b)
    }
    fn home(w: &World) -> (f64, f64) {
        let (bx, by) = w.map.bases[1];
        ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE)
    }
    fn brain(w: &World, army: &[Id], t: f64) -> Brain {
        let (hx, hy) = home(w);
        Brain {
            e: 1,
            t,
            my_b: w
                .bldgs
                .iter()
                .filter(|b| b.team == 1)
                .map(|b| b.id)
                .collect(),
            army: army.to_vec(),
            rally: Pt { x: hx, y: hy },
            ..Brain::default()
        }
    }

    #[test]
    fn easy_and_medium_take_no_control_and_hard_and_brutal_do() {
        for level in [0, 1] {
            for f in [&HUMANS, &VAEL] {
                let w = DIFF[level].for_people(f.hq).wits;
                assert_eq!(
                    (
                        w.regroup_wait,
                        w.recover_for,
                        w.harass,
                        w.siege_hold,
                        w.kite
                    ),
                    (0.0, 0.0, 0, false, 0),
                    "level {level}, {}",
                    f.name
                );
            }
        }
        for level in [2, 3] {
            let w = DIFF[level].wits;
            assert!(
                w.regroup_wait > 0.0 && w.recover_for > 0.0 && w.harass > 0,
                "level {level}"
            );
            assert!(w.siege_hold && w.kite > 0, "level {level}");
        }
    }

    #[test]
    fn a_wave_that_pulled_back_merges_into_the_next_once_its_army_has_gathered() {
        let (mut w, army, mut b) = ready(4);
        w.ai_mut().regroup = Some(390.0);
        // (eight of its ten still on their way home, far off: it waits)
        for &a in &army[..8] {
            w.um(a).x += 30.0 * TILE;
        }
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "its army not gathered: no wave");
        // (home, all of them: the merged wave goes)
        for &a in &army[..8] {
            w.um(a).x -= 30.0 * TILE;
        }
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "gathered: it goes");
        assert_eq!(w.ai().regroup, None);
        assert_eq!(
            w.ai().wave_size,
            army.len(),
            "the whole army, the survivors in it"
        );
    }

    #[test]
    fn a_regroup_waits_no_longer_than_its_time() {
        let (mut w, army, _) = ready(4);
        w.ai_mut().regroup = Some(360.0);
        for &a in &army[..8] {
            w.um(a).x += 30.0 * TILE;
        }
        let mut b = brain(&w, &army, 360.0 + DIFF[2].wits.regroup_wait + 1.0);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "past its wait it goes as it is");
    }

    #[test]
    fn its_next_wave_hits_while_the_foe_recovers_from_an_attack_it_broke() {
        // Ten Guards against a wave count of twenty, its gap not run out (its last wave at 6:20): no wave. An attack on its
        // buildings broken at 6:30 and five Guards of the foe's left in what it saw: its ten go now.
        let wave = 20;
        let (mut w, army, mut b) = ready(wave);
        w.ai_mut().last_wave = 380.0;
        w.ai_mut().army_seen = (5.0 * 50.0, 390.0, 0.0);
        w.ai_army(&mut b);
        assert!(
            !w.ai().attacking,
            "short of its count, inside its gap: it waits"
        );
        let (mut w, _, mut b) = ready(wave);
        w.ai_mut().last_wave = 380.0;
        w.ai_mut().army_seen = (5.0 * 50.0, 390.0, 0.0);
        w.ai_mut().broke_at = 390.0;
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "the foe recovering: it hits now");
        assert_eq!(w.ai().wave_size, army.len());
    }

    #[test]
    fn an_attack_at_its_buildings_that_breaks_is_noted() {
        let (mut w, _, b) = ready(4);
        let (hx, hy) = home(&w);
        let raiders: Vec<Id> = (0..8)
            .map(|i| {
                w.make_unit(
                    UnitKind::Trooper,
                    0,
                    hx - 100.0 + i as f64 * 16.0,
                    hy - 60.0,
                )
            })
            .collect();
        w.update_fog();
        w.tend_recovery(&b.my_b, 400.0);
        assert!(
            w.ai().raid_peak >= DIFF[2].wits.recover_min,
            "{}",
            w.ai().raid_peak
        );
        assert!(w.ai().broke_at < 0.0);
        for id in raiders {
            w.um(id).hp = 0.0;
        }
        w.units.retain(|u| u.hp > 0.0);
        w.update_fog();
        w.tend_recovery(&b.my_b, 410.0);
        assert_eq!(w.ai().broke_at, 410.0);
        assert_eq!(w.ai().raid_peak, 0.0);
    }

    /// The foe's natural, an unbreakable Castle with four Villagers by it, known to seat 1: its middle (px) and workers.
    fn foe_natural(w: &mut World) -> ((f64, f64), Vec<Id>) {
        // (at the expansion site nearest the foe's start, 15 tiles off it or more)
        let (fx, fy) = w.map.bases[0];
        let (fx, fy) = (fx as f64 + 2.0, fy as f64 + 2.0);
        let (ex, ey) = w
            .map
            .expansions
            .iter()
            .copied()
            .filter(|p| (p.0 - fx).hypot(p.1 - fy) > 15.0)
            .min_by(|p, q| {
                (p.0 - fx)
                    .hypot(p.1 - fy)
                    .total_cmp(&(q.0 - fx).hypot(q.1 - fy))
            })
            .unwrap();
        let id = w.make_building(BldgKind::Core, 0, ex as i32, ey as i32, true);
        let (bx, by) = {
            let b = w.bldgs.iter_mut().find(|b| b.id == id).unwrap();
            (b.hp, b.maxhp) = (1e9, 1e9);
            (b.x, b.y)
        };
        let workers: Vec<Id> = (0..4)
            .map(|i| {
                w.make_unit(
                    UnitKind::Harvester,
                    0,
                    bx + 80.0,
                    by - 30.0 + i as f64 * 20.0,
                )
            })
            .collect();
        w.ai_mut().known.push((id, bx, by, true, 0));
        ((bx, by), workers)
    }

    #[test]
    fn its_raiders_harass_an_untowered_base_leave_when_defenders_come_and_return_from_the_other_side()
     {
        let (mut w, _, b) = ready(40);
        let (hx, hy) = home(&w);
        let ((nx, ny), workers) = foe_natural(&mut w);
        let riders: Vec<Id> = (0..5)
            .map(|i| w.make_unit(UnitKind::Rider, 1, hx + 40.0 + i as f64 * 20.0, hy + 40.0))
            .collect();
        w.update_fog();
        // Its next wave gathering (none out): the squad goes, by a way off the straight one.
        assert!(w.tend_harass(&riders, b.rally, 400.0));
        let h = w.ai().harass.expect("an errand");
        assert_eq!((h.phase, (h.x, h.y)), (APPROACH, (nx, ny)));
        // (a quarter of its fifteen fighters: three)
        assert_eq!(w.ai().raiders.len(), 3);
        let riders: Vec<Id> = w.ai().raiders.clone();
        let way = |w: &World| match w.u(riders[0]).task {
            Task::Move { .. } => w.u(riders[0]).path.as_ref().and_then(|p| p.last().copied()),
            _ => None,
        };
        assert!(way(&w).is_some(), "on its way");
        // There: it strikes, at the workers.
        let (wx, wy) = w.harass_way(&h, b.rally);
        for (i, &r) in riders.iter().enumerate() {
            let u = w.um(r);
            (u.x, u.y) = (wx + i as f64 * 10.0, wy);
        }
        w.update_fog();
        w.tend_harass(&riders, b.rally, 410.0);
        assert_eq!(w.ai().harass.unwrap().phase, STRIKE);
        // (closer in, the workers in its sight)
        for (i, &r) in riders.iter().enumerate() {
            let u = w.um(r);
            (u.x, u.y) = (nx + 120.0 + i as f64 * 10.0, ny);
        }
        w.update_fog();
        w.tend_harass(&riders, b.rally, 411.0);
        let hunting = riders
            .iter()
            .filter(|&&r| matches!(w.u(r).task, Task::Attack { target, .. } if workers.contains(&target)))
            .count();
        assert_eq!(hunting, riders.len(), "at the workers");
        // Defenders come, worth more than it: home, a rest, and the other side next.
        for i in 0..8 {
            w.make_unit(UnitKind::Trooper, 0, nx + 90.0, ny - 40.0 + i as f64 * 12.0);
        }
        w.update_fog();
        w.tend_harass(&riders, b.rally, 412.0);
        let h2 = w.ai().harass.unwrap();
        assert_eq!(h2.phase, REST);
        assert_eq!(h2.side, -h.side, "the other side next time");
        assert!(w.ai().raiders.is_empty());
        assert!(
            riders
                .iter()
                .all(|&r| matches!(w.u(r).task, Task::Move { .. })),
            "home"
        );
    }

    #[test]
    fn a_squad_goes_at_once_at_a_headquarters_going_up_its_builder_first_then_the_site() {
        // Before its first wave (its next wave nowhere near ready), a foe's Castle going up that it sees: a squad of its
        // Riders goes, kills the builder and then hits the site.
        let (mut w, _, b) = ready(40);
        w.ai_mut().last_wave = -20.0;
        let (hx, hy) = home(&w);
        let ((nx, ny), workers) = foe_natural(&mut w);
        let site = w.ai().known.last().unwrap().0;
        if let Some(s) = w.bldgs.iter_mut().find(|x| x.id == site) {
            (s.done, s.progress, s.hp, s.maxhp) = (false, 0.3, 300.0, 1300.0);
        }
        let riders: Vec<Id> = (0..4)
            .map(|i| w.make_unit(UnitKind::Rider, 1, hx + 40.0 + i as f64 * 20.0, hy + 40.0))
            .collect();
        w.update_fog();
        assert!(w.tend_harass(&riders, b.rally, 400.0));
        let h = w.ai().harass.expect("a squad at the site");
        assert_eq!((h.phase, (h.x, h.y)), (APPROACH, (nx, ny)));
        let squad = w.ai().raiders.clone();
        assert!(squad.len() >= 2);
        // (there, its workers in sight: at them; none left, the site)
        for (i, &r) in squad.iter().enumerate() {
            let u = w.um(r);
            (u.x, u.y) = (nx + 120.0 + i as f64 * 10.0, ny);
        }
        w.update_fog();
        w.tend_harass(&riders, b.rally, 430.0);
        w.tend_harass(&riders, b.rally, 431.0);
        assert!(squad.iter().all(
            |&r| matches!(w.u(r).task, Task::Attack { target, .. } if workers.contains(&target))
        ));
        w.units.retain(|u| !workers.contains(&u.id));
        w.update_fog();
        w.tend_harass(&riders, b.rally, 432.0);
        assert!(
            squad
                .iter()
                .all(|&r| matches!(w.u(r).task, Task::Attack { target, .. } if target == site))
        );
    }

    #[test]
    fn a_hurt_raider_leaves_the_squad_and_goes_home() {
        let (mut w, _, b) = ready(40);
        let (hx, hy) = home(&w);
        foe_natural(&mut w);
        let riders: Vec<Id> = (0..5)
            .map(|i| w.make_unit(UnitKind::Rider, 1, hx + 40.0 + i as f64 * 20.0, hy + 40.0))
            .collect();
        w.update_fog();
        w.tend_harass(&riders, b.rally, 400.0);
        let squad = w.ai().raiders.clone();
        let hurt = squad[0];
        let max = w.u(hurt).maxhp;
        w.um(hurt).hp = max * 0.2;
        w.tend_harass(&riders, b.rally, 401.0);
        assert!(!w.ai().raiders.contains(&hurt));
        assert!(matches!(w.u(hurt).task, Task::Move { .. }), "home");
        // (and a hurt one never joins a new squad, `Wits::harass_ready`)
        assert!(
            !w.harasser(UnitKind::Trooper, false),
            "a Guard is too slow to harass"
        );
        assert!(w.harasser(UnitKind::Knight, false));
        assert!(
            w.harasser(UnitKind::Trooper, true),
            "any fighter at a site going up"
        );
        assert!(!w.harasser(UnitKind::SiegeTank, true), "never a siege gun");
    }

    #[test]
    fn a_raid_before_the_first_wave_goes_at_the_foe_s_likely_natural_then_the_one_it_knows() {
        let (mut w, army, b) = ready(40);
        let plan = Diff {
            reserve: 0.0,
            wave: 40,
            wave_margin: 0.0,
            wits: Wits {
                raid_from: 240.0,
                raid_size: 4,
                ..DIFF[2].wits
            },
            ..DIFF[2]
        };
        assert!(w.set_ai_plans(&[None, Some(plan)]));
        w.ai_mut().last_wave = -1.0; // (its first wave not out yet)
        // Before its time: no raid (and no harassment before a first wave).
        w.tend_harass(&army, b.rally, 200.0);
        assert!(w.ai().raiders.is_empty() && w.ai().harass.is_none());
        // From it: its whole squad of four, any of its fighters, at the expansion spot nearest the foe's start.
        let (fx, fy) = w.map.bases[0];
        let (fx, fy) = (fx as f64 + 2.0, fy as f64 + 2.0);
        let spot = w
            .map
            .expansions
            .iter()
            .map(|&(ex, ey)| ((ex + 2.0) * TILE, (ey + 2.0) * TILE))
            .filter(|&(ex, ey)| (ex / TILE - fx).hypot(ey / TILE - fy) > super::RAID_PAST)
            .min_by(|p, q| {
                (p.0 / TILE - fx)
                    .hypot(p.1 / TILE - fy)
                    .total_cmp(&(q.0 / TILE - fx).hypot(q.1 / TILE - fy))
            })
            .unwrap();
        assert!(w.tend_harass(&army, b.rally, 250.0));
        let h = w.ai().harass.expect("a raid");
        assert_eq!((h.phase, (h.x, h.y)), (APPROACH, spot));
        assert_eq!(w.ai().raiders.len(), 4);
        // Once it knows the foe's natural (untowered), its next raid goes there.
        let ((nx, ny), _) = foe_natural(&mut w);
        w.update_fog();
        let natural = w.bldgs.iter().find(|b| (b.x, b.y) == (nx, ny)).unwrap().id;
        w.ai_mut().known.push((natural, nx, ny, true, 0));
        assert_eq!(w.raid_target(b.rally), Some((nx, ny)));
    }

    #[test]
    fn hurt_harassers_wait_at_home_out_of_the_waves_until_mended() {
        let (mut w, army, mut b) = ready(4);
        let rally = b.rally;
        let hurt = [army[0], army[1]];
        w.ai_mut().raiders = hurt.to_vec();
        for id in hurt {
            w.damage(id, w.u(id).maxhp * 0.8, None);
        }
        w.tend_harass(&[], rally, 400.0);
        assert_eq!(w.ai().mending, vec![(hurt[0], 400.0), (hurt[1], 400.0)]);
        // (a wave leaves without them)
        w.ai_army(&mut b);
        let out = w.ai().attackers.clone().unwrap_or_default();
        assert!(out.len() >= 4, "a wave left: {out:?}");
        assert!(hurt.iter().all(|h| !out.contains(h)), "{out:?}");
        // (one pushed away walks back once idle; a unit mended past `harass_ready` is the army's again)
        let far = w.make_unit(UnitKind::Trooper, 1, rally.x + 12.0 * TILE, rally.y);
        w.damage(far, w.u(far).maxhp * 0.8, None);
        w.ai_mut().mending.push((far, 401.0));
        w.tend_harass(&[], rally, 402.0);
        assert_eq!(
            w.u(far).task,
            Task::Move {
                x: rally.x,
                y: rally.y
            }
        );
        let ready = w.wits().harass_ready;
        w.um(hurt[0]).hp = w.u(hurt[0]).maxhp * ready;
        w.tend_harass(&[], rally, 403.0);
        assert!(!w.mending(hurt[0]) && w.mending(hurt[1]) && w.mending(far));
        // (and none waits longer than `MEND_MOST`)
        w.tend_harass(&[], rally, 400.0 + super::MEND_MOST);
        assert!(!w.mending(hurt[1]) && w.mending(far));
    }

    #[test]
    fn hurt_harassers_return_to_the_rally_for_repair_and_recovery() {
        let mut w = World::with_setup(1291, 2, MapKind::Standard, false, [&HUMANS, &VAEL]);
        w.set_ai_instant(true);
        for _ in 0..crate::ai::AI_TURN {
            w.step();
        }
        let rally = w.ai().rally.unwrap();
        let drone = w.make_unit(UnitKind::Shrike, 1, rally.x + 3.0 * TILE, rally.y);
        let living = w.make_unit(UnitKind::Prism, 1, rally.x + 3.0 * TILE, rally.y);
        w.ai_mut().raiders = vec![drone, living];
        for id in [drone, living] {
            w.damage(id, w.u(id).maxhp * 0.8, None);
        }
        let (drone_hp, living_hp) = (w.u(drone).hp, w.u(living).hp);
        w.tend_harass(&[drone, living], rally, w.time);
        assert!(w.ai().raiders.is_empty());
        for id in [drone, living] {
            assert_eq!(
                w.u(id).task,
                Task::Move {
                    x: rally.x,
                    y: rally.y
                }
            );
        }
        for _ in 0..150 {
            w.step();
        }
        assert!(w.u(drone).parked_machine());
        assert!(crate::jsmath::dist(w.u(drone).x, w.u(drone).y, rally.x, rally.y) < TILE);
        assert_eq!((w.u(drone).hp, w.u(living).hp), (drone_hp, living_hp));

        // A free worker at home can now service the Drone. The Sellsword heals after its quiet delay.
        w.res[1] = [1000, 0];
        let worker = w.make_unit(UnitKind::Lumen, 1, rally.x, rally.y);
        for _ in 0..150 {
            w.step();
        }
        assert_eq!(w.u(worker).task, Task::Repair { b: drone });
        assert!(w.u(drone).hp > drone_hp);
        assert!(w.u(living).hp > living_hp);
    }

    #[test]
    fn a_set_up_cannon_under_fire_is_not_moved_and_a_plan_s_steps_are_short() {
        let (mut w, _, _) = ready(4);
        let (hx, hy) = home(&w);
        let gun = w.make_unit(UnitKind::SiegeTank, 1, hx + 200.0, hy);
        // (stepping is off on Hard, `Wits::siege_step` 0: straight on; a plan's step of five tiles)
        assert_eq!(w.siege_way(gun, hx + 900.0, hy), (hx + 900.0, hy));
        let stepped = Diff {
            wits: Wits {
                siege_step: 5.0,
                ..DIFF[2].wits
            },
            ..DIFF[2]
        };
        assert!(w.set_ai_plans(&[None, Some(stepped)]));
        w.ai_turn = 1;
        let (x, y) = w.siege_way(gun, hx + 200.0 + 40.0 * TILE, hy);
        assert!(
            ((x - (hx + 200.0)).hypot(y - hy) - 5.0 * TILE).abs() < 1e-6,
            "a short step"
        );
        let guard = w.make_unit(UnitKind::Trooper, 1, hx + 200.0, hy + 40.0);
        assert_eq!(
            w.siege_way(guard, hx + 900.0, hy),
            (hx + 900.0, hy),
            "anyone else straight there"
        );
        // (set up, an enemy in its reach: it stays; nothing in reach: it may move)
        w.set_toggle(gun, AbilityKind::Deploy, true);
        assert!(!w.siege_holds(gun), "nothing in reach");
        w.make_unit(UnitKind::Trooper, 0, hx + 200.0 + 8.0 * TILE, hy);
        w.update_fog();
        assert!(w.siege_holds(gun), "under fire: it holds");
    }

    #[test]
    fn a_reloading_archer_steps_back_from_a_guard() {
        let (mut w, _, _) = ready(4);
        let (hx, hy) = home(&w);
        let archer = w.make_unit(UnitKind::Lancer, 1, hx + 300.0, hy);
        w.make_unit(UnitKind::Trooper, 0, hx + 300.0 + 20.0, hy);
        w.update_fog();
        w.tend_kiting(&[archer]);
        assert!(
            !matches!(w.u(archer).task, Task::Move { .. }),
            "ready to shoot: it stands"
        );
        w.um(archer).cd = 1.0;
        w.tend_kiting(&[archer]);
        assert!(
            matches!(w.u(archer).task, Task::Move { .. }),
            "reloading: a step back"
        );
    }
}
