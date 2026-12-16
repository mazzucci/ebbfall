//! Visible play: the runner announces an action (`Event::CommanderAction`: what, the units, the spot, a building's tile,
//! for the client's cursor, selection box, right-click ripple or ghost), charges it to the hands, and carries it out
//! `lead` ticks later (by its steps: mod.rs `lead`) through the ordinary checked `execute` path. Checked again then: an action whose item is gone or
//! ended, whose units all fell, or that the world refuses (no gold, the spot taken) drops, changing nothing; the item
//! tries again on a later turn. Taking control drops it (`Commander::player_takes`). One action in flight at a time: the
//! items bid on the runner's turn and the most pressing bid goes (`settle_bids`).

use super::*;

impl World {
    /// Bid `cmds` (one action) for item `item` on this turn (`settle_bids` picks the one announced): false, no bid, when
    /// an action is already in flight or the hands' budget is spent. A bid that loses drops; the item bids again on a
    /// later turn.
    pub(super) fn announce(
        &self,
        c: &mut Commander,
        item: u16,
        cmds: Vec<Command>,
        effect: Outcome,
    ) -> bool {
        if cmds.is_empty() || c.pending.is_some() || !c.can_charge(self.tick) {
            return false;
        }
        c.bids.push(Bid { item, cmds, effect });
        true
    }

    /// The turn's bids settled: the best announced (`Event::CommanderAction`), charged and in flight; the rest drop and
    /// bid again next turn. First a one-off item's first action (an order that ends: a build, train, research, move,
    /// attack, gather or raze that has announced none yet), the oldest edit first; then urgent standing work (a wave's launch, a defense going in); then routine
    /// upkeep (units walked home, produce, rally points, scouting sent again, holds), in queue order; a background
    /// item's last. A new order is never held up behind upkeep: its first action goes out within one runner turn.
    pub(super) fn settle_bids(&mut self, seat: u8, c: &mut Commander) {
        let bids = std::mem::take(&mut c.bids);
        if bids.is_empty() || c.pending.is_some() {
            return;
        }
        let rank = |b: &Bid, order: usize| -> (u8, u32, usize) {
            let Some(r) = c.items.iter().find(|r| r.item.id == b.item) else {
                return (2, 0, order); // (the runner's own: units walked home)
            };
            // (one-off: an order that ends, not standing work: a hold, a defense, the rules, produce, a wave, scouting)
            let one_off = !r.item.body.standing()
                && !matches!(r.item.body, Body::Wave { .. } | Body::Scout { .. });
            let fresh = one_off && !r.acted;
            let urgent = matches!(b.effect, Outcome::Wave(_))
                || (matches!(r.item.body, Body::Defend { .. })
                    && matches!(b.cmds[0], Command::GroupAttackMove { .. }));
            if r.item.background {
                (3, 0, order) // (never holding anything up)
            } else if fresh {
                (0, r.seq, order)
            } else if urgent {
                (1, 0, order)
            } else {
                (2, 0, order)
            }
        };
        let Some(best) = bids
            .iter()
            .enumerate()
            .min_by_key(|(order, b)| rank(b, *order))
            .map(|(order, _)| order)
        else {
            return;
        };
        if !c.charge(self.tick) {
            return;
        }
        let Bid { item, cmds, effect } = bids.into_iter().nth(best).unwrap();
        // (a produce item's training: a repeat, the button pressed again)
        let repeat = matches!(cmds[0], Command::Queue { .. })
            && c.at(item)
                .is_some_and(|i| matches!(c.items[i].item.body, Body::Produce { .. }));
        let at = self.tick + if repeat { REPEAT_LEAD } else { lead(&cmds[0]) };
        let event = self.action_event(seat, item, at, &cmds);
        self.emit(event);
        if let Some(i) = c.at(item) {
            c.items[i].acted = true;
        }
        c.pending = Some(Pending {
            item,
            at,
            cmds,
            effect,
        });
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
                // (an attack's units, a defense's going in: out, to come home later)
                let out = match c.items[i].item.body {
                    Body::Attack { .. } => true,
                    Body::Defend { .. } => matches!(p.cmds[0], Command::GroupAttackMove { .. }),
                    _ => false,
                };
                if out {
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
                let cost = match p.cmds[0] {
                    Command::Queue { kind, .. } => self.unit_cost(seat, kind)[0],
                    _ => 0,
                };
                if self.execute(seat, &p.cmds[0]).is_ok() {
                    let tick = self.tick;
                    let run = &mut c.items[i];
                    run.count += 1;
                    run.site = Some(b);
                    // (a train batch keeps its wait for gold till its last unit: produce, having yielded once, yields
                    // again at once rather than after another `SAVING_TICKS` a unit)
                    if !matches!(run.item.body, Body::Train { count, .. } if run.count < count) {
                        run.saving = None;
                    }
                    if matches!(run.item.body, Body::Produce { .. }) {
                        run.spent.push((tick, cost));
                        run.bought = Some(tick);
                        run.starved = None;
                    }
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
