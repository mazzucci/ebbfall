//! Resolve seat-local handles and reject orders the normal player command path would silently ignore.
use super::*;
use std::collections::BTreeSet;

impl View {
    pub fn checked(&self, w: &World, mut cmd: Command) -> Result<Command, &'static str> {
        if w.over || w.out[self.seat as usize] {
            return Err("Seat is out");
        }
        let id = |h: Id| {
            h.checked_sub(1)
                .and_then(|i| self.ids.get(i as usize))
                .copied()
        };
        let own = |h: &mut Id, building: bool| {
            *h = id(*h)
                .filter(|&i| {
                    if building {
                        w.bldg(i).is_some_and(|b| b.team == self.seat)
                    } else {
                        w.unit(i).is_some_and(|u| u.team == self.seat)
                    }
                })
                .ok_or("Unknown own entity")?;
            Ok(())
        };
        let worker = |h: &mut Id| {
            own(h, false)?;
            if !w.u(*h).kind.def().worker {
                return Err("Worker required");
            }
            Ok(())
        };
        // A gatherer retargets a depleted mine immediately, and rally filters its node
        // immediately. Both would disclose depletion through the next own-unit/building view.
        let visible_mine = |h: &mut Id| {
            let n = id(*h)
                .and_then(|i| self.mines.iter().find(|n| n.id == i))
                .ok_or("Unknown mine")?;
            if !footprint_seen(w, self.seat, [n.tx, n.ty, n.s, n.s]) {
                return Err("Mine outside sight");
            }
            if w.map.node(n.id).is_none_or(|mine| mine.amount <= 0) {
                return Err("Mine depleted");
            }
            *h = n.id;
            Ok(())
        };
        let point = |x: f64, y: f64| {
            if (0.0..w.map.w as f64 * TILE).contains(&x)
                && (0.0..w.map.h as f64 * TILE).contains(&y)
            {
                Ok(())
            } else {
                Err("Point outside map")
            }
        };
        let group = |units: &mut Vec<Id>| {
            if units.is_empty() {
                return Err("Empty selection");
            }
            // (a member that died since the bot's observation is dropped, not the whole order: a group order is checked
            // when its delay is up, and in a fight some of its units fall meanwhile; a handle never seen, or a unit not
            // the seat's, is still refused)
            let dead = |h: Id| id(h).is_some_and(|i| w.unit(i).is_none());
            units.retain(|&h| !dead(h));
            if units.is_empty() {
                return Err("Unknown own entity");
            }
            let mut seen = BTreeSet::new();
            for u in units {
                own(u, false)?;
                if !seen.insert(*u) {
                    return Err("Duplicate unit");
                }
            }
            Ok(())
        };
        use Command::*;
        match &mut cmd {
            Move { unit, x, y } | AttackMove { unit, x, y } => {
                own(unit, false)?;
                point(*x, *y)?;
            }
            Stop { unit } | Hold { unit } => own(unit, false)?,
            Attack { unit, target } => {
                own(unit, false)?;
                *target = id(*target)
                    .filter(|&i| {
                        w.team_of(i).is_some_and(|s| w.enemies(self.seat, s))
                            && w.seen_by(self.seat, i)
                    })
                    .ok_or("Enemy outside sight")?;
                if !w.can_hit(*unit, *target) {
                    return Err("Cannot hit target");
                }
            }
            Gather { unit, node } => {
                worker(unit)?;
                visible_mine(node)?;
            }
            Build { unit, bldg } => {
                worker(unit)?;
                own(bldg, true)?;
                if !w.can_build(*unit, *bldg) {
                    return Err("Unfinished building required");
                }
            }
            Repair { unit, bldg } => {
                worker(unit)?;
                *bldg = id(*bldg).ok_or("Unknown repair target")?;
                if !w.can_repair(*unit, *bldg) {
                    return Err("Cannot repair target");
                }
            }
            Place {
                kind,
                tx,
                ty,
                builder,
            } => {
                if let Some(h) = builder {
                    worker(h)?;
                }
                let d = kind.def();
                if *tx < 0 || *ty < 0 || *tx > w.map.w - d.w || *ty > w.map.h - d.h {
                    return Err("Footprint outside map");
                }
                if !(*ty..*ty + d.h).all(|y| {
                    (*tx..*tx + d.w).all(|x| w.vis[self.seat as usize][w.map.idx(x, y)] != 0)
                }) {
                    return Err("Footprint outside sight");
                }
                // Placement checks the mine clearance ring too. An unseen mine may have depleted.
                let gap = if d.hq { HQ_MINE_GAP } else { 1 };
                if self.mines.iter().any(|n| {
                    n.tx < *tx + d.w + gap
                        && n.tx + n.s > *tx - gap
                        && n.ty < *ty + d.h + gap
                        && n.ty + n.s > *ty - gap
                        && !footprint_seen(w, self.seat, [n.tx, n.ty, n.s, n.s])
                }) {
                    return Err("Mine clearance outside sight");
                }
            }
            Queue { bldg, .. } | Research { bldg, .. } => own(bldg, true)?,
            CancelQueue { bldg, index } => {
                own(bldg, true)?;
                if *index >= w.bldg(*bldg).unwrap().queue.len() {
                    return Err("No such queue entry");
                }
            }
            CancelConstruction { bldg } => {
                own(bldg, true)?;
                if w.bldg(*bldg).unwrap().done {
                    return Err("Already finished");
                }
            }
            CancelResearch { bldg } => {
                own(bldg, true)?;
                if w.bldg(*bldg).unwrap().research.is_none() {
                    return Err("No research");
                }
            }
            Rally { bldg, x, y, node } => {
                own(bldg, true)?;
                point(*x, *y)?;
                if w.bldg(*bldg).unwrap().kind.def().trains.is_empty() {
                    return Err("Cannot rally here");
                }
                if let Some(h) = node {
                    visible_mine(h)?;
                }
            }
            Formation { units, x, y } | GroupAttackMove { units, x, y } => {
                group(units)?;
                point(*x, *y)?;
            }
            Cast { units, .. } => group(units)?,
            Duty { .. } => return Err("Player duty required"),
            Plan { .. } => return Err("Bots cannot edit a commander plan"),
            Concede | SetRetreat { .. } => {}
        }
        Ok(cmd)
    }
}
