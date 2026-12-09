//! Building over time: construction and repair by harvesters, research and training in buildings.

use super::*;

impl World {
    /// A builder or repairer that stays put (walled in, site cut off, jammed on a corner) gives up instead of waiting
    /// forever: it goes idle and returns true. The position includes last tick's separation push.
    pub(crate) fn gave_up(&mut self, uid: Id, team: u8, dt: f64, what: &str) -> bool {
        let time = self.time;
        let u = self.um(uid);
        if dist(u.x, u.y, u.anchor.0, u.anchor.1) > STUCK_RADIUS {
            u.anchor = (u.x, u.y);
            u.stuck = 0.0;
        } else {
            u.stuck += dt;
        }
        if u.stuck <= BUILDER_PATIENCE {
            return false;
        }
        u.stuck = 0.0;
        u.no_build_until = time + 30.0;
        let worker = self.factions[team as usize].worker.def().name;
        self.toast(team, format!("A {worker} cannot reach {what}"), true);
        self.set_idle(uid);
        true
    }

    /// A repairer walks to its building and restores hp at construction speed, paying REPAIR_COST of the price
    /// for a full repair as it goes. Short of resources or done, it goes back to mining.
    pub(crate) fn update_repair(&mut self, uid: Id, b: Id, r: f64, team: u8, dt: f64) {
        let Some(g) = self
            .bldg(b)
            .filter(|bd| bd.done && bd.hp < bd.maxhp)
            .and_then(|_| self.geo(b))
        else {
            self.resume_after(uid);
            return;
        };
        if !self.approach_settled(uid, g, r + 8.0, SETTLE, dt) {
            self.gave_up(uid, team, dt, "the building to repair it");
            return;
        }
        self.um(uid).stuck = 0.0;
        let bd = self.bldg(b).unwrap();
        let (maxhp, hp, cost, build, debt) = (
            bd.maxhp,
            bd.hp,
            bd.kind.def().cost,
            bd.kind.def().build,
            bd.repair_debt,
        );
        let heal = (dt / build * maxhp).min(maxhp - hp);
        let owed = [0, 1].map(|k| debt[k] + cost[k] as f64 * REPAIR_COST * heal / maxhp);
        let charge = owed.map(|o| o.floor() as i32);
        if !self.can_afford(team, charge) {
            let msg = format!("{} to repair", self.factions[team as usize].not_enough());
            self.toast(team, msg, true);
            let time = self.time;
            self.um(uid).no_build_until = time + 30.0; // the AI does not send it straight back
            self.resume_after(uid);
            return;
        }
        self.pay(team, charge, -1);
        let bd = self.bm(b).unwrap();
        bd.repair_debt = [0, 1].map(|k| owed[k] - charge[k] as f64);
        bd.hp = (bd.hp + heal).min(bd.maxhp);
        let (bx, by, br, full) = (bd.x, bd.y, bd.r, bd.hp >= bd.maxhp);
        // Welding sparks now and then, on the side the repairer works from.
        let u = self.um(uid); // (update_unit counts cd down)
        if u.cd <= 0.0 {
            u.cd = 0.6;
            let (ux, uy) = (u.x, u.y);
            let d = dist(ux, uy, bx, by).max(1.0);
            let k = (d - br * 0.6).max(0.0) / d;
            self.emit(Event::Hit {
                x: ux + (bx - ux) * k,
                y: uy + (by - uy) * k,
                big: false,
                shot: None,
                air: None,
            });
        }
        if full {
            let crew: Vec<Id> = self
                .units
                .iter()
                .filter(|o| o.task == (Task::Repair { b }))
                .map(|o| o.id)
                .collect();
            for o in crew {
                self.resume_after(o);
            }
        }
    }

    pub(crate) fn update_building(&mut self, bid: Id, dt: f64) {
        let b = self.bm(bid).unwrap();
        b.flash -= dt;
        b.cd -= dt;
        if !b.done {
            return; // (it rises only while a builder works on it: `update_build`)
        }
        let d = b.kind.def();
        if d.pays > 0.0 {
            self.pay_out(bid, dt);
        }
        let b = self.bm(bid).unwrap();
        if let Some(w) = d.weapon
            && b.cd <= 0.0
        {
            let (bx, by, team) = (b.x, b.y, b.team);
            if let Some(t) = self.find_target(
                bx,
                by,
                team,
                w.range * TILE,
                None, // (no tower is a siege gun)
                false,
                w.hits(),
                false, // (buildings stand on the ground)
            ) {
                let (tx, ty) = self.geo(t).unwrap().center();
                self.bm(bid).unwrap().aim = jsmath::atan2(ty - by, tx - bx);
                self.fire(bid, t);
            }
        }
        let b = self.bm(bid).unwrap();
        if let Some(q) = b.queue.first().map(|entry| entry.kind) {
            b.prog += dt / q.def().build;
            if b.prog >= 1.0 {
                b.prog = 0.0;
                b.queue.remove(0);
                b.duty_training = false;
                self.spawn_from(bid, q);
            }
        }
        let b = self.bm(bid).unwrap();
        if let Some((up, p)) = b.research {
            let team = b.team;
            let level = self.upgrades[team as usize][up.index()] + 1;
            let p = p + dt / up.time(level);
            if p >= 1.0 {
                self.bm(bid).unwrap().research = None;
                self.upgrades[team as usize][up.index()] = level;
                self.toast(team, format!("{} researched", up.level_name(level)), false);
                self.sfx(team, "researched");
                let (bx, by) = (self.bldg(bid).unwrap().x, self.bldg(bid).unwrap().y);
                self.ping(team, bx, by);
            } else {
                self.bm(bid).unwrap().research = Some((up, p));
            }
        }
    }

    /// A harvester building a site: walk to it, then raise it; when it is done, the crew waits beside it (a site lost or
    /// cancelled sends it back to work).
    pub(crate) fn update_build(&mut self, uid: Id, b: Id, r: f64, team: u8, dt: f64) {
        let Some(g) = self.bldg(b).filter(|bd| !bd.done).and_then(|_| self.geo(b)) else {
            self.resume_after(uid);
            return;
        };
        let reached = self.approach_settled(uid, g, r + 8.0, SETTLE, dt);
        if !reached && self.gave_up(uid, team, dt, "its building site") {
            if self.bldg(b).is_some_and(|site| site.duty_site)
                && !self.units.iter().any(|u| u.task == (Task::Build { b }))
            {
                self.cancel_construction(b);
            }
            return;
        }
        if reached {
            self.um(uid).stuck = 0.0;
            if self.advance_construction(b, dt) {
                self.finish_construction(b);
            }
        }
    }

    /// Construction progress for `dt` (a builder at work, of either people), at its side's rate
    /// (a `BuildSpeed` tech). True when it is done.
    pub(crate) fn advance_construction(&mut self, b: Id, dt: f64) -> bool {
        let team = self.bldg(b).unwrap().team;
        let rate = self.build_rate(team);
        let bd = self.bm(b).unwrap();
        let build = bd.kind.def().build;
        bd.progress += dt * rate / build;
        bd.hp = bd.maxhp.min(bd.hp + dt * rate / build * bd.maxhp * 0.9);
        if bd.progress < 1.0 {
            return false;
        }
        bd.done = true;
        bd.duty_site = false;
        bd.progress = 1.0;
        // Snap to full unless it really took damage while going up (the per-tick sum lands an ulp short).
        bd.hp = if bd.maxhp - bd.hp < 0.5 {
            bd.maxhp
        } else {
            bd.maxhp.min(bd.hp)
        };
        true
    }

    /// How fast `team`'s buildings go up, as a multiple: `TECH_BUILD` with its construction tech, else 1.
    pub fn build_rate(&self, team: u8) -> f64 {
        if self.effect_level(team, Effect::BuildSpeed) > 0 {
            TECH_BUILD
        } else {
            1.0
        }
    }

    /// A released builder's place on the adjacent ring. Rank the front edge first, then the
    /// flanks, then the back. Within a side take the nearest tile center, ties by map index.
    fn builder_exit(&self, uid: Id, b: &Bldg) -> Option<Pt> {
        let u = self.u(uid);
        let foot = self.foot(u.kind);
        let (sx, sy) = self.map.tile_of(u.x, u.y);
        let start = self.map.nearest_passable(foot, sx, sy, 3)?;
        let reachable = self.map.reach_from(start, foot);
        let mut occupied = Vec::new();
        for other in &self.units {
            if other.id == uid || other.kind.def().air || other.inside() {
                continue;
            }
            occupied.push(self.map.tile_of(other.x, other.y));
            if let Task::Move { x, y } = other.task {
                occupied.push(self.map.tile_of(x, y));
            }
        }
        let mut spots = Vec::new();
        let (right, front) = (b.tx + b.w, b.ty + b.h);
        for y in b.ty - 1..=front {
            for x in b.tx - 1..=right {
                let flank = x < b.tx || x == right;
                if !flank && (b.ty..front).contains(&y) {
                    continue;
                }
                if !self.map.passable(foot, x, y)
                    || !reachable[self.map.idx(x, y)]
                    || occupied.contains(&(x, y))
                {
                    continue;
                }
                let side = if y == front && !flank {
                    0
                } else if y < b.ty {
                    2
                } else {
                    1
                };
                let p = Pt {
                    x: (x as f64 + 0.5) * TILE,
                    y: (y as f64 + 0.5) * TILE,
                };
                spots.push((side, dist(u.x, u.y, p.x, p.y), self.map.idx(x, y), p));
            }
        }
        spots
            .into_iter()
            .min_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)))
            .map(|s| s.3)
    }

    /// Give the normal order cycle first pick of a released worker. An idle builder
    /// still waiting after that cycle walks off with the usual move order.
    pub(crate) fn step_off_site(&mut self, uid: Id, b: Id) {
        self.um(uid).finished_site = None;
        let Some(p) = self.bldg(b).and_then(|site| self.builder_exit(uid, site)) else {
            return;
        };
        let u = self.u(uid);
        if (u.x, u.y) == (p.x, p.y) {
            return;
        }
        let same_tile = self.map.tile_of(u.x, u.y) == self.map.tile_of(p.x, p.y);
        self.move_to(uid, p.x, p.y);
        // A* returns an empty path within a tile. Walk to its center to clear the art.
        if same_tile {
            self.um(uid).path = Some(vec![p]);
        }
    }

    fn finish_construction(&mut self, b: Id) {
        let bd = self.bldg(b).unwrap();
        let (bteam, bx, by) = (bd.team, bd.x, bd.y);
        self.recalc_supply(bteam);
        self.ping(bteam, bx, by);
        self.sfx(bteam, "done");
        let crew: Vec<Id> = self
            .units
            .iter()
            .filter(|u| u.task == (Task::Build { b }))
            .map(|u| u.id)
            .collect();
        for uid in crew {
            self.set_idle(uid);
            self.um(uid).finished_site = Some((b, self.tick));
        }
    }
}
