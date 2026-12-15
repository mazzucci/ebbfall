//! The runner's turn, every `RUN_EVERY` ticks for each seat with the commander on: claims released, ended items
//! dropped once reported, then the items in queue order. An item starts once its condition holds; a waiting item never
//! blocks the others, except that spend items keep their order among themselves: once one waits for gold, no later one
//! spends (moves and attacks go on past it).

use super::*;

impl World {
    pub(in crate::world) fn tick_commander(&mut self) {
        if !self.tick.is_multiple_of(RUN_EVERY) || self.over {
            return;
        }
        for s in 0..self.seats() {
            let seat = s as u8;
            if self.commander[s].is_none() || self.out[s] || self.is_ai(seat) {
                continue;
            }
            let mut c = self.commander[s].take().unwrap();
            self.release_idle(&mut c);
            let tick = self.tick;
            c.items
                .retain(|r| !r.state.ended() || tick < r.ended + KEEP_ENDED);
            if !c.paused {
                self.run_items(seat, &mut c);
            }
            self.commander[s] = Some(c);
        }
    }

    fn run_items(&mut self, seat: u8, c: &mut Commander) {
        let mut items = std::mem::take(&mut c.items);
        c.rules = Rules::default();
        let mut gold_wait: Option<u16> = None;
        for i in 0..items.len() {
            if items[i].state.ended() {
                continue;
            }
            if !items[i].started {
                match self.condition(seat, c, items[i].item.when) {
                    Ok(true) => items[i].started = true,
                    Ok(false) => {
                        items[i].state = State::Waiting(Why::Condition);
                        continue;
                    }
                    Err(why) => {
                        self.end(c, &mut items[i], State::Failed(why));
                        continue;
                    }
                }
            }
            let body = items[i].item.body.clone();
            if body.spends() {
                if let Some(first) = gold_wait {
                    items[i].state = State::Waiting(Why::After(first));
                    continue;
                }
                let state = self.run_spend(seat, c, &mut items[i]);
                if state == State::Waiting(Why::Gold) {
                    gold_wait = Some(items[i].item.id);
                }
                self.settle(c, &mut items[i], state);
                continue;
            }
            let state = match body {
                Body::Rules {
                    focus,
                    retreat_below,
                    repairers,
                } => {
                    c.rules = Rules {
                        focus,
                        retreat_below,
                        repairers,
                    };
                    self.apply_rules(seat, c);
                    State::Active
                }
                Body::Defend { x, y, r } => self.run_defend(seat, c, &items, i, (x, y, r)),
                _ => self.run_units(seat, c, &mut items, i),
            };
            self.settle(c, &mut items[i], state);
        }
        c.items = items;
    }

    /// Whether condition `when` holds for seat `seat` now; Err when it never will (the item it waits on failed).
    fn condition(&self, seat: u8, c: &Commander, when: Option<When>) -> Result<bool, Why> {
        let s = seat as usize;
        Ok(match when {
            None => true,
            Some(When::Gold(n)) => self.res[s][0] >= n,
            Some(When::Ready(k, n)) => {
                self.units
                    .iter()
                    .filter(|u| u.team == seat && u.kind == k)
                    .count()
                    >= n as usize
            }
            Some(When::Built(k)) => self.has_bldg(seat, k),
            Some(When::Done(id)) => match c.finished.iter().rev().find(|f| f.0 == id) {
                Some(&(_, true)) => true,
                Some(_) => return Err(Why::ItemFailed(id)),
                None => false,
            },
            Some(When::Time(t)) => self.tick >= t,
        })
    }

    /// An item's new state; an end is recorded for the items that wait on it.
    fn settle(&self, c: &mut Commander, run: &mut Run, state: State) {
        if state.ended() {
            self.end(c, run, state);
        } else {
            run.state = state;
        }
    }

    fn end(&self, c: &mut Commander, run: &mut Run, state: State) {
        run.state = state;
        run.ended = self.tick;
        c.finished.push((run.item.id, state == State::Done));
        if c.finished.len() > FINISHED_KEPT {
            c.finished.remove(0);
        }
    }

    /// Seat `seat`'s plan gives an order through the ordinary checked path, charged to its hands: None when the hands
    /// are busy, else the world's answer.
    pub(super) fn plan_order(
        &mut self,
        seat: u8,
        c: &mut Commander,
        cmd: &Command,
    ) -> Option<Result<(), String>> {
        if !c.charge(self.tick) {
            return None;
        }
        Some(self.execute(seat, cmd))
    }

    /// Several orders given as one action (one group's: each unit at one target).
    pub(super) fn plan_orders(&mut self, seat: u8, c: &mut Commander, cmds: &[Command]) -> bool {
        if cmds.is_empty() || !c.charge(self.tick) {
            return false;
        }
        for cmd in cmds {
            let _ = self.execute(seat, cmd);
        }
        true
    }
}
