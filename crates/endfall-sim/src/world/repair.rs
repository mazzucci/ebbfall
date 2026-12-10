//! Worker repairs. The price, fractional debt and sparks follow the same rules for both targets.
use super::*;

struct RepairStep {
    hp: f64,
    debt: [f64; 2],
    charge: [i32; 2],
    full: bool,
}

impl RepairStep {
    fn new(hp: f64, maxhp: f64, cost: [i32; 2], build: f64, debt: [f64; 2], dt: f64) -> Self {
        let heal = (dt / build * maxhp).min(maxhp - hp);
        let owed = [0, 1].map(|k| debt[k] + cost[k] as f64 * REPAIR_COST * heal / maxhp);
        let charge = owed.map(|o| o.floor() as i32);
        let hp = (hp + heal).min(maxhp);
        Self {
            hp,
            debt: [0, 1].map(|k| owed[k] - charge[k] as f64),
            charge,
            full: hp >= maxhp,
        }
    }
}

impl World {
    pub(crate) fn update_repair(&mut self, uid: Id, b: Id, r: f64, team: u8, dt: f64) {
        let Some(g) = self.geo(b) else {
            self.resume_after(uid);
            return;
        };
        let (step, air) = if let Some(m) = self.unit(b) {
            if !self.can_repair(uid, b) {
                self.resume_after(uid);
                return;
            }
            let d = m.kind.def();
            let cost = self.unit_cost(m.team, m.kind);
            (
                RepairStep::new(m.hp, m.maxhp, cost, d.build, m.repair_debt, dt),
                d.air.then_some(m.kind),
            )
        } else if let Some(bd) = self.bldg(b).filter(|bd| bd.done && bd.hp < bd.maxhp) {
            let d = bd.kind.def();
            let step = RepairStep::new(bd.hp, bd.maxhp, d.cost, d.build, bd.repair_debt, dt);
            if !self.approach_settled(uid, g, r + 8.0, SETTLE, dt) {
                self.gave_up(uid, team, dt, "the building to repair it");
                return;
            }
            (step, None)
        } else {
            self.resume_after(uid);
            return;
        };
        self.um(uid).stuck = 0.0;
        if !self.can_afford(team, step.charge) {
            let msg = format!("{} to repair", self.factions[team as usize].not_enough());
            self.toast(team, msg, true);
            let time = self.time;
            self.um(uid).no_build_until = time + 30.0; // the AI does not send it straight back
            self.resume_after(uid);
            return;
        }
        self.pay(team, step.charge, -1);
        let (bx, by) = g.center();
        if let Some(i) = self.ui(b) {
            self.units[i].hp = step.hp;
            self.units[i].repair_debt = step.debt;
            let u = self.um(uid);
            u.face = jsmath::atan2(by - u.y, bx - u.x);
        } else if let Some(bd) = self.bm(b) {
            bd.hp = step.hp;
            bd.repair_debt = step.debt;
        }
        // Welding sparks now and then, on the side the repairer works from.
        let u = self.um(uid); // (update_unit counts cd down)
        if u.cd <= 0.0 {
            u.cd = 0.6;
            let (ux, uy) = (u.x, u.y);
            let d = dist(ux, uy, bx, by).max(1.0);
            let k = (d - g.r() * 0.6).max(0.0) / d;
            self.emit(Event::Hit {
                x: ux + (bx - ux) * k,
                y: uy + (by - uy) * k,
                big: false,
                shot: None,
                air,
            });
        }
        if step.full {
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
}
