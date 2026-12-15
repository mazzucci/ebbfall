//! Visible play: the runner announces an action (`Event::CommanderAction`: what, the units, the spot, a building's tile,
//! for the client's cursor, selection box, right-click ripple or ghost), charges it to the hands, and carries it out
//! `LEAD` ticks later through the ordinary checked `execute` path. Checked again then: an action whose item is gone or
//! ended, whose units all fell, or that the world refuses (no gold, the spot taken) drops, changing nothing; the item
//! tries again on a later turn. Taking control drops it (`Commander::player_takes`). One action in flight at a time.

use super::*;

impl World {
    /// Announce `cmds` (one action) for item `item` of seat `seat`: false, nothing announced, when an action is already
    /// in flight or the hands' budget is spent.
    pub(super) fn announce(
        &mut self,
        seat: u8,
        c: &mut Commander,
        item: u16,
        cmds: Vec<Command>,
        effect: Outcome,
    ) -> bool {
        if cmds.is_empty() || c.pending.is_some() || !c.charge(self.tick) {
            return false;
        }
        let at = self.tick + LEAD;
        let event = self.action_event(seat, item, at, &cmds);
        self.emit(event);
        c.pending = Some(Pending {
            item,
            at,
            cmds,
            effect,
        });
        true
    }

    /// The announcement the client draws: the action's kind, the data key of what it builds, trains or researches (""
    /// otherwise), its units, the spot (world px) and a building's top-left tile.
    fn action_event(&self, seat: u8, item: u16, at: u32, cmds: &[Command]) -> Event {
        let centre = |id: Id| self.geo(id).map_or((0.0, 0.0), |g| g.center());
        let mut units: Vec<Id> = Vec::new();
        for c in cmds {
            match c {
                Command::Move { unit, .. }
                | Command::AttackMove { unit, .. }
                | Command::Attack { unit, .. }
                | Command::Stop { unit }
                | Command::Hold { unit }
                | Command::Gather { unit, .. }
                | Command::Build { unit, .. }
                | Command::Repair { unit, .. } => units.push(*unit),
                Command::Place {
                    builder: Some(unit),
                    ..
                } => units.push(*unit),
                Command::Formation { units: us, .. }
                | Command::GroupAttackMove { units: us, .. } => units.extend(us),
                _ => {}
            }
        }
        let (kind, key, (x, y), tile) = match cmds[0] {
            Command::Formation { x, y, .. } => ("move", "", (x, y), None),
            Command::GroupAttackMove { x, y, .. } => ("attack", "", (x, y), None),
            Command::Attack { target, .. } => ("attack", "", centre(target), None),
            Command::Gather { node, .. } => ("gather", "", centre(node), None),
            Command::Hold { unit } => ("hold", "", centre(unit), None),
            Command::Repair { bldg, .. } => ("repair", "", centre(bldg), None),
            Command::Build { bldg, .. } => {
                let b = self.bldg(bldg);
                let key = b.map_or("", |b| b.kind.def().key);
                ("build", key, centre(bldg), b.map(|b| (b.tx, b.ty)))
            }
            Command::Place { kind, tx, ty, .. } => {
                let d = kind.def();
                let x = (tx as f64 + d.w as f64 / 2.0) * TILE;
                let y = (ty as f64 + d.h as f64 / 2.0) * TILE;
                ("build", d.key, (x, y), Some((tx, ty)))
            }
            Command::Queue { bldg, kind } => ("train", kind.def().key, centre(bldg), None),
            Command::Research { bldg, up } => ("research", up.def().key, centre(bldg), None),
            _ => ("other", "", (0.0, 0.0), None),
        };
        Event::CommanderAction {
            team: seat,
            item,
            kind,
            key,
            units,
            x,
            y,
            tile,
            at,
        }
    }

    /// Carry out an announced action, checked again now.
    pub(super) fn carry_out(&mut self, seat: u8, c: &mut Commander, p: Pending) {
        if p.item == 0 {
            // (the runner's own, on no item's account: units sent home)
            for cmd in &p.cmds {
                let _ = self.execute(seat, cmd);
            }
            return;
        }
        let Some(i) = c.at(p.item).filter(|&i| !c.items[i].state.ended()) else {
            return; // (its item cancelled, replaced or ended meanwhile)
        };
        let alive = |w: &World, ids: &[Id]| -> Vec<Id> {
            ids.iter()
                .copied()
                .filter(|&id| w.unit(id).is_some_and(|u| u.team == seat))
                .collect()
        };
        match p.effect {
            Outcome::Given(ref units) => {
                let left = alive(self, units);
                if left.is_empty() {
                    return; // (its units fell meanwhile)
                }
                for cmd in &p.cmds {
                    let _ = self.execute(seat, cmd);
                }
                if matches!(
                    c.items[i].item.body,
                    Body::Attack { .. } | Body::Defend { .. }
                ) {
                    Self::note_sent(c, &left);
                }
                let run = &mut c.items[i];
                for id in left {
                    if !run.given.contains(&id) {
                        run.given.push(id);
                    }
                }
            }
            Outcome::None => {
                for cmd in &p.cmds {
                    let _ = self.execute(seat, cmd);
                }
            }
            Outcome::Site {
                kind,
                tx,
                ty,
                worker,
            } => {
                if alive(self, &[worker]).is_empty() || self.execute(seat, &p.cmds[0]).is_err() {
                    return;
                }
                let site = self
                    .bldgs
                    .iter()
                    .find(|b| b.team == seat && b.kind == kind && (b.tx, b.ty) == (tx, ty))
                    .map(|b| b.id);
                let run = &mut c.items[i];
                run.site = site;
                run.given = vec![worker];
                run.saving = None; // (bought)
            }
            Outcome::Queued(b) => {
                if self.execute(seat, &p.cmds[0]).is_ok() {
                    let run = &mut c.items[i];
                    run.count += 1;
                    run.site = Some(b);
                    run.saving = None;
                }
            }
            Outcome::Wave(ref units) => {
                for cmd in &p.cmds {
                    let _ = self.execute(seat, cmd);
                }
                let sent = alive(self, units);
                let run = &mut c.items[i];
                run.count += 1;
                for &id in &sent {
                    if !run.members.contains(&id) {
                        run.members.push(id); // (out with the wave until home again)
                    }
                }
                run.given = sent;
            }
            Outcome::Raze(target, ref units) => {
                for cmd in &p.cmds {
                    let _ = self.execute(seat, cmd);
                }
                let sent = alive(self, units);
                Self::note_sent(c, &sent);
                let run = &mut c.items[i];
                run.site = Some(target);
                run.given = sent;
            }
            Outcome::Research(b, level) => {
                if self.execute(seat, &p.cmds[0]).is_ok() {
                    let run = &mut c.items[i];
                    run.site = Some(b);
                    run.count = level as u16;
                    run.saving = None;
                }
            }
        }
    }
}
