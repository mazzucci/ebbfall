//! Edits of a plan that is on (`PlanEdit` but On and Off). Each is checked whole before anything changes: a refused
//! edit changes nothing and says why (the client feeds the reason back to the model).

use super::*;

impl World {
    pub(super) fn edit_plan(
        &mut self,
        seat: u8,
        c: &mut Commander,
        edit: &PlanEdit,
    ) -> Result<(), String> {
        match edit {
            PlanEdit::On | PlanEdit::Off => {}
            PlanEdit::Insert { at, item } => {
                if c.items.len() >= PLAN_MAX {
                    return Err(format!("The plan is full ({PLAN_MAX} items)"));
                }
                if c.at(item.id).is_some() {
                    return Err(format!("Item #{} is in the plan already", item.id));
                }
                let item = self.checked_item(seat, item, &c.empty_mines)?;
                let mut run = self.new_run(seat, item);
                run.seq = c.next_seq;
                c.next_seq += 1;
                // (past the end: last, so a client may stay stateless)
                c.items.insert((*at as usize).min(c.items.len()), run);
            }
            PlanEdit::Replace { id, item } => {
                let i = c.at(*id).ok_or_else(|| format!("No item #{id}"))?;
                if item.id != *id && c.at(item.id).is_some() {
                    return Err(format!("Item #{} is in the plan already", item.id));
                }
                let item = self.checked_item(seat, item, &c.empty_mines)?;
                let mut run = self.new_run(seat, item);
                run.seq = c.next_seq;
                c.next_seq += 1;
                // (produce replacing produce keeps its count and its spending: "queued so far" and its share)
                let old = &c.items[i];
                if matches!(old.item.body, Body::Produce { .. })
                    && matches!(run.item.body, Body::Produce { .. })
                {
                    run.count = old.count;
                    run.spent = old.spent.clone();
                    run.bought = old.bought;
                }
                c.items[i] = run;
                c.drop_pending_of(*id);
            }
            PlanEdit::Cancel { id } => {
                let i = c.at(*id).ok_or_else(|| format!("No item #{id}"))?;
                c.items.remove(i);
                c.drop_pending_of(*id);
            }
            PlanEdit::Reorder { id, to } => {
                let i = c.at(*id).ok_or_else(|| format!("No item #{id}"))?;
                let run = c.items.remove(i);
                c.items.insert((*to as usize).min(c.items.len()), run);
            }
            PlanEdit::Clear => {
                c.items.clear();
                c.pending = None;
            }
            PlanEdit::Pause => {
                if !c.paused {
                    c.paused = true;
                    self.halt_plan(seat, c);
                }
            }
            PlanEdit::Resume => c.paused = false,
            PlanEdit::Drive { commander: true } => {
                // (a no-op if it drives already; the idle clocks of units out start afresh)
                c.player_drives = false;
                c.sent.iter_mut().for_each(|s| s.1 = 0);
            }
            PlanEdit::Drive { commander: false } => c.player_takes(self.tick),
        }
        Ok(())
    }

    /// A new item's runtime record (an attack's target's place, seen now: checked).
    fn new_run(&self, seat: u8, item: Item) -> Run {
        let point = match item.body {
            Body::Attack {
                target: Target::Unit(t),
                ..
            }
            | Body::Wave {
                target: Target::Unit(t),
                ..
            } if self.seen_by(seat, t) => self.geo(t).map(|g| g.center()),
            _ => None,
        };
        let mut run = Run::new(item);
        run.point = point;
        run.seen = self.tick;
        run
    }

    /// Pause (the player's "stop"): the action announced is dropped, and the units the plan's items under way gave
    /// their orders to stop where they are if on the move or on the attack (not charged); unit items wait, and give
    /// their orders again on resume.
    fn halt_plan(&mut self, seat: u8, c: &mut Commander) {
        c.pending = None;
        let sent: Vec<Id> = c
            .items
            .iter()
            .filter(|r| !r.state.ended())
            .flat_map(|r| r.given.iter().copied())
            .collect();
        let moving: Vec<Id> = self
            .units
            .iter()
            .filter(|u| {
                u.team == seat
                    && sent.contains(&u.id)
                    && matches!(
                        u.task,
                        Task::Move { .. } | Task::AMove { .. } | Task::Attack { .. }
                    )
            })
            .map(|u| u.id)
            .collect();
        for unit in moving {
            let _ = self.execute(seat, &Command::Stop { unit });
        }
        for run in &mut c.items {
            if run.item.body.group().is_none() {
                continue; // (a build keeps its crew, to send back to mining)
            }
            run.given.clear();
            if run.state == State::Active {
                run.state = State::Waiting(Why::Paused);
            }
        }
    }
}
