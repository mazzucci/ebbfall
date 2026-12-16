//! The produce item (standing): its buildings kept busy with a unit mix, one unit queued at a time a building (the one in
//! training: the runner's turn and a train's `lead` leave a gap of under a second between units, small against a unit's
//! training), the kind furthest below its weight first; supply raised ahead of need when asked, as the AI's economy
//! does (a lead that grows with the producers running); an army cap; the buildings' rally point, set last (a rally never
//! holds up the queue), new units held at their producer while an enemy is seen near it. Outside the spend order: it blocks nothing, and yields to a spend item that has waited
//! `SAVING_TICKS`: for gold, it then spends nothing until that one is bought; for places, it queues nothing more but
//! still raises supply. One action a turn, as every item.

use super::*;

/// A background spend item waiting this long (ticks, 90 s) is yielded to as a foreground one is after `SAVING_TICKS`: a
/// floor, so a busy produce never starves it for good.
const BACKGROUND_FLOOR: u32 = 90 * crate::TICK_RATE;
/// Supply is raised while the free places are fewer than this many (Kingdom places), or twice the producers running times
/// the mix's largest unit's places if more.
const SUPPLY_LEAD: i32 = 10;
/// New units are held at their producer while an enemy is seen within this many tiles of the rally point.
const RALLY_THREAT: f64 = 8.0;
/// Produce items' spending is weighed against their shares over this window (ticks, 2 min).
const SHARE_WINDOW: u32 = 120 * crate::TICK_RATE;
/// A produce item first to buy but short of gold (its wait timed from when it fell short) holds the others while it could
/// pay within `TURN_HOLD` at the seat's income; else it yields, the others buying down to a floor that rises from nothing
/// to its unit's price over `RECLAIM` after its first `TURN_HOLD`, so it pays in the end. With too little income to pay
/// within `NEVER` from nothing, it yields with no floor: it never holds the others for gold that will not come.
pub(super) const TURN_HOLD: u32 = 10 * crate::TICK_RATE;
pub(super) const RECLAIM: u32 = 30 * crate::TICK_RATE;
pub(super) const NEVER: u32 = 120 * crate::TICK_RATE;

impl World {
    /// A produce item's turn; then whether it wanted to buy (a building free and a unit to queue), and since when it has
    /// wanted to and waited (for gold, or for another produce item's turn).
    pub(super) fn run_produce(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &mut [Run],
        i: usize,
    ) -> State {
        let tick = self.tick;
        items[i].spent.retain(|s| s.0 + SHARE_WINDOW > tick);
        let (state, want) = self.produce_turn(seat, c, items, i);
        let hungry = want.is_some();
        let run = &mut items[i];
        run.hungry = hungry;
        run.want = want.unwrap_or(0);
        if !hungry {
            run.starved = None;
        } else if matches!(state, State::Waiting(Why::Gold | Why::Turn(_))) {
            run.starved.get_or_insert(tick);
        }
        // (first to buy and short of gold: `TURN_HOLD` on, the others buy while it saves)
        if hungry && state == State::Waiting(Why::Gold) {
            run.short.get_or_insert(tick);
        } else {
            run.short = None;
        }
        state
    }

    fn produce_turn(
        &mut self,
        seat: u8,
        c: &mut Commander,
        items: &[Run],
        i: usize,
    ) -> (State, Option<i32>) {
        let Body::Produce {
            ref at,
            ref mix,
            supply,
            cap,
            rally,
            ..
        } = items[i].item.body
        else {
            return (State::Active, None);
        };
        let id = items[i].item.id;
        // (a spend item that has waited long enough comes first: for gold, until bought; for places, no new queue)
        let tick = self.tick;
        // (a spend item whose wait for gold or places has lasted `SAVING_TICKS` (a background one `BACKGROUND_FLOOR`),
        // while it still waits so, or flickers through acting: a refused or delayed attempt does not end its wait; one
        // waiting on places only stops the queue)
        let saver = items
            .iter()
            .find(|r| {
                // (a train batch under way, a unit bought already: at once, each unit as soon as its gold is there)
                let waited = if r.item.background {
                    BACKGROUND_FLOOR
                } else if matches!(r.item.body, Body::Train { .. }) && r.count > 0 {
                    0
                } else {
                    SAVING_TICKS
                };
                r.item.body.spends()
                    && !r.state.ended()
                    && matches!(
                        r.state,
                        State::Waiting(Why::Gold | Why::Places | Why::Hands) | State::Active
                    )
                    && r.saving.is_some_and(|t| tick >= t + waited)
            })
            .map(|r| (r.item.id, r.state == State::Waiting(Why::Places)));
        if let Some((g, false)) = saver {
            return (State::Waiting(Why::Saving(g)), None);
        }
        let for_places = saver.map(|s| s.0);
        let wanted = |k: UnitKind| mix.iter().any(|m| m.0 == k && m.1 > 0);
        let chosen = |b: &Bldg| match at {
            Producers::Every => true,
            Producers::Kind(k) => b.kind == *k,
            Producers::Ids(ids) => ids.contains(&b.id),
        };
        let producers: Vec<Id> = self
            .bldgs
            .iter()
            .filter(|b| {
                b.team == seat
                    && b.done
                    && chosen(b)
                    && b.kind.def().trains.iter().any(|&k| wanted(k))
            })
            .map(|b| b.id)
            .collect();
        if producers.is_empty() {
            let f = self.factions[seat as usize];
            let maker = std::iter::once(f.hq)
                .chain(f.build_basic.iter().chain(f.build_advanced).copied())
                .find(|k| {
                    k.def().trains.iter().any(|&u| wanted(u))
                        && !matches!(at, Producers::Kind(x) if x != k)
                });
            return (
                State::Waiting(maker.map_or(Why::Busy, |m| self.needs(seat, m))),
                None,
            );
        }
        let most = mix.iter().map(|m| self.takes(seat, m.0)).max().unwrap_or(1);
        if supply && let Some(state) = self.produce_supply(seat, c, id, most, producers.len()) {
            return (state, None);
        }
        let (queued, hungry) = match for_places {
            Some(g) => (State::Waiting(Why::Saving(g)), None),
            None => self.produce_queue(seat, c, (items, i), mix, cap, &producers),
        };
        // (the rally last, and only once it differs from what a rally there would leave: it never holds up the queue)
        if !self.announced_for(c, id)
            && let Some((x, y)) = rally
        {
            // (an enemy seen by the rally point: new units held at their producer, a rally on the building itself)
            let threat = self.units.iter().any(|e| {
                self.enemies(seat, e.team)
                    && e.kind.def().threat()
                    && self.sees_unit(seat, e)
                    && dist(e.x, e.y, x, y) <= RALLY_THREAT * TILE
            });
            let off: Vec<Command> = producers
                .iter()
                .filter_map(|&bldg| {
                    let (px, py) = match self.bldg(bldg) {
                        Some(b) if threat => (b.x, b.y),
                        _ => (x, y),
                    };
                    (!self.rally_set(bldg, px, py)).then_some(Command::Rally {
                        bldg,
                        x: px,
                        y: py,
                        node: None,
                    })
                })
                .collect();
            if !off.is_empty() {
                self.announce(c, id, off, Outcome::None);
            }
        }
        (queued, hungry)
    }

    /// Item `i`'s turn among the produce items wanting to buy: Err(the id of the one that buys first), else Ok(the gold
    /// it must leave). With shares (any item has one; those without split what the shares leave, at least 1% each), the
    /// item furthest below its share of the produce items' spending over `SHARE_WINDOW` first; without, taking turns a
    /// unit each: the one that bought longest ago (or never) first. Ties: queue order. One first but short of gold holds
    /// or yields by turns (`TURN_HOLD`); while it yields the others buy down to its floor. A share counts what the gold
    /// could buy within those bounds: no item stalls the others for long, and none is starved for good.
    fn produce_order(&self, seat: u8, c: &Commander, items: &[Run], i: usize) -> Result<i32, u16> {
        let share_of = |j: usize| match items[j].item.body {
            Body::Produce { share, .. } => share,
            _ => None,
        };
        let produce: Vec<usize> = (0..items.len())
            .filter(|&j| {
                matches!(items[j].item.body, Body::Produce { .. })
                    && items[j].started
                    && !items[j].state.ended()
            })
            .collect();
        // (one short of gold holds the others while it could pay within `TURN_HOLD` at the seat's income; else it
        // yields: the others buy, leaving it a floor that rises from nothing to its unit over `RECLAIM` after its first
        // `TURN_HOLD`, so it pays in the end; no floor while the income could not pay for it within `NEVER`)
        let tick = self.tick;
        let gold = self.res[seat as usize][0] as i64;
        let soon = c.income(TURN_HOLD);
        let yielded = |j: usize| {
            let need = items[j].want as i64 - gold;
            need > 0 && items[j].short.is_some() && need > soon
        };
        let floor = produce
            .iter()
            .copied()
            .filter(|&j| j != i && items[j].hungry && yielded(j))
            .filter(|&j| c.income(NEVER) >= items[j].want as i64)
            .map(|j| {
                let waited = tick.saturating_sub(items[j].short.unwrap_or(tick) + TURN_HOLD);
                items[j].want as i64 * waited.min(RECLAIM) as i64 / RECLAIM as i64
            })
            .max()
            .unwrap_or(0) as i32;
        let rivals: Vec<usize> = produce
            .iter()
            .copied()
            .filter(|&j| j == i || (items[j].hungry && !yielded(j)))
            .collect();
        if !produce.iter().any(|&j| share_of(j).is_some()) {
            let first = rivals
                .iter()
                .copied()
                .min_by_key(|&j| (items[j].bought.map_or(0, |t| t as i64 + 1), j));
            return match first {
                Some(j) if j != i => Err(items[j].item.id),
                _ => Ok(floor),
            };
        }
        let given: i64 = produce
            .iter()
            .filter_map(|&j| share_of(j))
            .map(i64::from)
            .sum();
        let missing = produce.iter().filter(|&&j| share_of(j).is_none()).count() as i64;
        let rest = if missing > 0 {
            ((100 - given) / missing).max(1)
        } else {
            1
        };
        let target = |j: usize| share_of(j).map_or(rest, i64::from) as f64;
        let targets: f64 = produce.iter().map(|&j| target(j)).sum();
        let spent = |j: usize| items[j].spent.iter().map(|s| s.1 as i64).sum::<i64>() as f64;
        let total: f64 = produce.iter().map(|&j| spent(j)).sum();
        let behind =
            |j: usize| target(j) / targets - if total > 0.0 { spent(j) / total } else { 0.0 };
        let first = rivals
            .iter()
            .copied()
            .max_by(|&a, &b| behind(a).total_cmp(&behind(b)).then(b.cmp(&a)));
        if let Some(j) = first.filter(|&j| j != i) {
            return Err(items[j].item.id);
        }
        Ok(floor)
    }

    /// Whether item `id` bid for an action this very turn.
    fn announced_for(&self, c: &Commander, id: u16) -> bool {
        c.bids.iter().any(|b| b.item == id)
    }

    /// Whether building `b`'s rally is what a rally at (x, y) would leave it (`World::set_rally`: the point kept on the
    /// map, and none for a point on the building itself).
    fn rally_set(&self, b: Id, x: f64, y: f64) -> bool {
        let Some(b) = self.bldg(b) else { return true };
        let (x, y) = (self.map.clamp_x(x), self.map.clamp_y(y));
        let on_itself = x >= b.tx as f64 * TILE
            && x < (b.tx + b.w) as f64 * TILE
            && y >= b.ty as f64 * TILE
            && y < (b.ty + b.h) as f64 * TILE;
        match b.rally {
            None => on_itself,
            Some(r) => !on_itself && r.node.is_none() && dist(r.x, r.y, x, y) <= 1.0,
        }
    }

    /// Supply ahead of need: a worker to a supply site nobody works on, else a new supply building at the header's
    /// site once the free places fall under `most` (the mix's largest unit) times one more than the producers running.
    /// Some state when it acted or must wait; None to go on.
    fn produce_supply(
        &mut self,
        seat: u8,
        c: &mut Commander,
        id: u16,
        most: i32,
        producers: usize,
    ) -> Option<State> {
        let f = self.factions[seat as usize];
        let lead = self
            .places(seat, SUPPLY_LEAD)
            .max(2 * producers as i32 * most);
        let [used, cap_now] = self.sup(seat);
        let rising: Vec<(Id, f64, f64, i32, bool)> = self
            .bldgs
            .iter()
            .filter(|b| b.team == seat && !b.done && b.kind.def().supply > 0)
            .map(|b| {
                let worked = self.units.iter().any(|u| u.task == Task::Build { b: b.id });
                (b.id, b.x, b.y, b.kind.def().supply, worked)
            })
            .collect();
        let future = cap_now + rising.iter().map(|r| r.3).sum::<i32>();
        if let Some(&(site, x, y, _, _)) = rising.iter().find(|r| !r.4) {
            // (a site with nobody at work: a worker to it)
            let w = self.free_worker(seat, x, y)?;
            let build = vec![Command::Build {
                unit: w,
                bldg: site,
            }];
            return self
                .announce(c, id, build, Outcome::None)
                .then_some(State::Active);
        }
        if future - used >= lead || cap_now >= self.sup_max(seat) || !rising.is_empty() {
            return None;
        }
        if !self.can_afford(seat, f.supply.def().cost) {
            return Some(State::Waiting(Why::Gold));
        }
        let avoid = c.planned_sites();
        let &(tx, ty) = self
            .plan_sites(seat, f.supply, 1, &|n| n.amount, &avoid)
            .first()?;
        let d = f.supply.def();
        let (cx, cy) = (
            (tx as f64 + d.w as f64 / 2.0) * TILE,
            (ty as f64 + d.h as f64 / 2.0) * TILE,
        );
        let w = self.free_worker(seat, cx, cy)?;
        let place = vec![Command::Place {
            kind: f.supply,
            tx,
            ty,
            builder: Some(w),
        }];
        Some(if self.announce(c, id, place, Outcome::None) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        })
    }

    /// A unit at an idle building: the kind furthest below its weight; the army cap first.
    fn produce_queue(
        &mut self,
        seat: u8,
        c: &mut Commander,
        (items, i): (&[Run], usize),
        mix: &[(UnitKind, u8)],
        cap: u16,
        producers: &[Id],
    ) -> (State, Option<i32>) {
        let id = items[i].item.id;
        let army: i32 = self
            .units
            .iter()
            .filter(|u| u.team == seat && !u.kind.def().worker)
            .map(|u| self.takes(seat, u.kind))
            .chain(self.bldgs.iter().filter(|b| b.team == seat).flat_map(|b| {
                b.queued_kinds()
                    .filter(|k| !k.def().worker)
                    .map(|&k| self.takes(seat, k))
                    .collect::<Vec<_>>()
            }))
            .sum();
        if cap > 0 && army >= self.places(seat, cap as i32) {
            return (State::Waiting(Why::Capped), None);
        }
        let count = |k: UnitKind| {
            self.units
                .iter()
                .filter(|u| u.team == seat && u.kind == k)
                .count()
                + self
                    .bldgs
                    .iter()
                    .filter(|b| b.team == seat)
                    .map(|b| b.queued_kinds().filter(|&&q| q == k).count())
                    .sum::<usize>()
        };
        let idle = producers
            .iter()
            .copied()
            .find(|&b| self.bldg(b).is_some_and(|b| b.queue.is_empty()));
        let Some(b) = idle else {
            return (State::Active, None); // (every building busy)
        };
        let trains = self.bldg(b).unwrap().kind.def().trains;
        let kind = mix
            .iter()
            .filter(|m| {
                m.1 > 0
                    && trains.contains(&m.0)
                    && m.0.def().req.is_none_or(|r| self.has_bldg(seat, r))
            })
            .map(|m| (count(m.0) as f64 / m.1 as f64, m.0))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map(|m| m.1);
        let Some(kind) = kind else {
            return (State::Waiting(Why::Busy), None);
        };
        if self.room(seat) < self.takes(seat, kind) {
            return (State::Waiting(Why::Places), None);
        }
        // (wanting to buy: in turn with the other produce items wanting to)
        let cost = self.unit_cost(seat, kind);
        let want = Some(cost[0]);
        let floor = match self.produce_order(seat, c, items, i) {
            Err(first) => return (State::Waiting(Why::Turn(first)), want),
            Ok(floor) => floor,
        };
        if !self.can_afford(seat, [cost[0] + floor, cost[1]]) {
            return (State::Waiting(Why::Gold), want);
        }
        let queue = vec![Command::Queue { bldg: b, kind }];
        let state = if self.announce(c, id, queue, Outcome::Queued(b)) {
            State::Active
        } else {
            State::Waiting(Why::Hands)
        };
        (state, want)
    }
}
