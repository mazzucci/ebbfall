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
                if *at as usize > c.items.len() {
                    return Err("No such place in the plan".into());
                }
                if c.at(item.id).is_some() {
                    return Err(format!("Item #{} is in the plan already", item.id));
                }
                let item = self.checked_item(seat, item)?;
                let run = self.new_run(seat, item);
                c.items.insert(*at as usize, run);
            }
            PlanEdit::Replace { id, item } => {
                let i = c.at(*id).ok_or_else(|| format!("No item #{id}"))?;
                if item.id != *id && c.at(item.id).is_some() {
                    return Err(format!("Item #{} is in the plan already", item.id));
                }
                let item = self.checked_item(seat, item)?;
                c.items[i] = self.new_run(seat, item);
            }
            PlanEdit::Cancel { id } => {
                let i = c.at(*id).ok_or_else(|| format!("No item #{id}"))?;
                c.items.remove(i);
            }
            PlanEdit::Reorder { id, to } => {
                let i = c.at(*id).ok_or_else(|| format!("No item #{id}"))?;
                if *to as usize >= c.items.len() {
                    return Err("No such place in the plan".into());
                }
                let run = c.items.remove(i);
                c.items.insert(*to as usize, run);
            }
            PlanEdit::Clear => c.items.clear(),
            PlanEdit::Pause => {
                if !c.paused {
                    c.paused = true;
                    self.halt_plan(seat, c);
                }
            }
            PlanEdit::Resume => c.paused = false,
            PlanEdit::Release { units } => {
                if units.is_empty() || units.len() > MAX_UNITS {
                    return Err("Name 1 to 255 units".into());
                }
                for &id in units {
                    self.check_own_unit(seat, id)?;
                }
                c.claims.retain(|cl| !units.contains(&cl.id));
            }
        }
        Ok(())
    }

    /// A new item's runtime record (an attack's target's place, seen now: checked).
    fn new_run(&self, seat: u8, item: Item) -> Run {
        let point = match item.body {
            Body::Attack {
                target: Target::Unit(t),
                ..
            } if self.seen_by(seat, t) => self.geo(t).map(|g| g.center()),
            _ => None,
        };
        let mut run = Run::new(item);
        run.point = point;
        run
    }

    /// Pause (the player's "stop"): the plan's own units on the move or on the attack stop where they are (not
    /// charged); unit items wait, and give their orders again on resume. The player's units are left as they are.
    fn halt_plan(&mut self, seat: u8, c: &mut Commander) {
        let moving: Vec<Id> = self
            .units
            .iter()
            .filter(|u| {
                u.team == seat
                    && c.owns(u.id)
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
                continue;
            }
            run.given.clear();
            if run.state == State::Active {
                run.state = State::Waiting(Why::Paused);
            }
        }
    }
}
