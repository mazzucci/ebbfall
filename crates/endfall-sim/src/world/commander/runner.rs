//! The runner, each tick for each seat with the commander on: the announced action carried out once due (pending.rs);
//! then every `RUN_EVERY` ticks its turn: ended items dropped once reported and, while the commander drives and the plan
//! is not paused, the items in queue order. An item starts once its condition holds; a waiting item never blocks the
//! others, except that spend items keep their order among themselves: once one waits for gold, no later one spends
//! (moves and attacks go on past it).

use super::*;

/// An item ends (done or failed): recorded for the items that wait on it.
pub(super) fn end(finished: &mut Vec<(u16, bool)>, run: &mut Run, state: State, tick: u32) {
    run.state = state;
    run.ended = tick;
    finished.push((run.item.id, state == State::Done));
    if finished.len() > FINISHED_KEPT {
        finished.remove(0);
    }
}

impl World {
    pub(in crate::world) fn tick_commander(&mut self) {
        if self.over {
            return;
        }
        for s in 0..self.seats() {
            let seat = s as u8;
            if self.commander[s].is_none() || self.out[s] || self.is_ai(seat) {
                continue;
            }
            let mut c = self.commander[s].take().unwrap();
            let tick = self.tick;
            if c.pending.as_ref().is_some_and(|p| p.at <= tick) {
                let p = c.pending.take().unwrap();
                self.carry_out(seat, &mut c, p);
            }
            if tick.is_multiple_of(RUN_EVERY) {
                self.note_empty_mines(seat, &mut c);
                self.note_known(seat, &mut c);
                if tick.is_multiple_of(crate::TICK_RATE) {
                    self.note_army(seat, &mut c);
                    let total = self.ledger.get(s).map_or(0, |l| l.mined[0] + l.mined[1]);
                    c.mined.push((tick, total));
                    c.mined.retain(|m| m.0 + 60 * crate::TICK_RATE >= tick);
                }
                let (gone, kept): (Vec<Run>, Vec<Run>) = std::mem::take(&mut c.items)
                    .into_iter()
                    .partition(|r| r.state.ended() && tick >= r.ended + KEEP_ENDED);
                c.items = kept;
                for r in gone {
                    c.recent.push((r.item.id, r.item.words(), r.state));
                }
                let over = c.recent.len().saturating_sub(RECENT_KEPT);
                c.recent.drain(..over);
                if !c.paused && !c.player_drives {
                    self.run_items(seat, &mut c);
                }
            }
            self.commander[s] = Some(c);
        }
    }

    /// The mines in seat `seat`'s sight that are empty, remembered (in id order).
    fn note_empty_mines(&self, seat: u8, c: &mut Commander) {
        for n in &self.map.nodes {
            if n.amount <= 0
                && let Err(i) = c.empty_mines.binary_search(&n.id)
                && self.mine_in(seat, n, &self.vis)
            {
                c.empty_mines.insert(i, n.id);
            }
        }
    }

    /// The standing rules in force this turn: the last rules item started, or starting now (before any item runs, so
    /// an item ahead of it in the queue reads them too).
    fn standing_rules(&self, seat: u8, c: &Commander) -> Rules {
        let mut rules = Rules::default();
        for r in c.items.iter().filter(|r| !r.state.ended()) {
            if let Body::Rules {
                focus,
                retreat_below,
                repairers,
            } = r.item.body
                && (r.started || self.condition(seat, c, r.item.when) == Ok(true))
            {
                rules = Rules {
                    focus,
                    retreat_below,
                    repairers,
                };
            }
        }
        rules
    }

    fn run_items(&mut self, seat: u8, c: &mut Commander) {
        c.rules = self.standing_rules(seat, c);
        let mut items = std::mem::take(&mut c.items);
        let mut gold_wait: Option<u16> = None;
        // (background spend items last, with what the foreground leaves: never holding anything)
        let mut background = Vec::new();
        for i in 0..items.len() {
            if items[i].state.ended() {
                continue;
            }
            if items[i].item.background && items[i].item.body.spends() {
                background.push(i);
                continue;
            }
            self.item_turn(seat, c, &mut items, i, &mut gold_wait);
        }
        for i in background {
            let mut own = gold_wait;
            self.item_turn(seat, c, &mut items, i, &mut own);
        }
        c.items = items;
        if c.pending.is_none() {
            self.reflex(seat, c);
            self.send_home(seat, c);
        }
        self.settle_bids(seat, c);
    }

    /// One item's turn: its condition, then its body. `gold_wait`: the first spend item waiting for gold so far (later
    /// spend items wait behind it).
    fn item_turn(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
        gold_wait: &mut Option<u16>,
    ) {
        let id = items[i].item.id;
        if !items[i].started {
            match self.condition(seat, c, items[i].item.when) {
                Ok(true) => items[i].started = true,
                Ok(false) => {
                    items[i].state = State::Waiting(Why::Condition);
                    return;
                }
                Err(why) => {
                    end(
                        &mut c.finished,
                        &mut items[i],
                        State::Failed(why),
                        self.tick,
                    );
                    return;
                }
            }
        }
        let body = items[i].item.body.clone();
        self.refresh_target(seat, &mut items[i]);
        if c.pending.as_ref().is_some_and(|p| p.item == id) {
            items[i].state = State::Active; // (its action is on its way)
            return;
        }
        if body.spends() {
            if let Some(first) = *gold_wait {
                items[i].state = State::Waiting(Why::After(first));
                return;
            }
            let state = self.run_spend(seat, c, items, i);
            if state == State::Waiting(Why::Gold) {
                *gold_wait = Some(id);
            }
            // (the wait for gold or places is timed from its start until the item buys: a refused or delayed attempt
            // does not start it again; a produce item yields to it after a while)
            // (a wait for anything else, a producer or a worker, ends it: nothing for produce to yield to)
            match state {
                State::Waiting(Why::Gold | Why::Places) => {
                    items[i].saving.get_or_insert(self.tick);
                }
                State::Waiting(Why::Hands) | State::Active => {}
                // (a train batch under way, its buildings full: its wait goes on, the next unit is bought at once)
                State::Waiting(Why::Busy)
                    if matches!(items[i].item.body, Body::Train { .. }) && items[i].count > 0 => {}
                _ => items[i].saving = None,
            }
            self.settle(c, &mut items[i], state);
            return;
        }
        let state = match body {
            Body::Rules { .. } => {
                self.apply_rules(seat, c, id);
                State::Active
            }
            Body::Defend { x, y, r, min } => {
                let min = min.unwrap_or(DEFEND_MIN).max(1);
                self.run_defend(seat, c, items, i, (x, y, r), min)
            }
            Body::Produce { .. } => self.run_produce(seat, c, items, i),
            Body::Wave { .. } => self.run_wave(seat, c, items, i),
            Body::Raze { .. } => self.run_raze(seat, c, items, i),
            Body::Scout { .. } => self.run_scout(seat, c, items, i),
            _ => self.run_units(seat, c, items, i),
        };
        self.settle(c, &mut items[i], state);
    }

    /// Whether condition `when` holds for seat `seat` now; Err when it never will (the item it waits on failed).
    pub(super) fn condition(
        &self,
        seat: u8,
        c: &Commander,
        when: Option<When>,
    ) -> Result<bool, Why> {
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
            end(&mut c.finished, run, state, self.tick);
        } else {
            run.state = state;
        }
    }
}
