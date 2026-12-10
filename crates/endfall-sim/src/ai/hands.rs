//! The AI's hands (Stelian: one brain, a profile per level, never pro speed). The brain's phases propose orders here,
//! never to the world: every player-equivalent order (moves, attacks, gathering, building, training, research, rally
//! points) waits in the seat's backlog, is charged against its level's profile (`Diff::profile`: orders a rolling
//! minute and a second, attention areas) in priority order, then waits out the reaction delay, and is checked again
//! when due (its units still the seat's, its target still seen, the order still legal) before the world carries it out.
//!
//! A legal group order costs one action: orders the brain gives on one tick with one purpose, verb and target (units
//! sent to one spot, each to its own place in the group, or at one enemy) are one click. An order the units already
//! carry out (or are about to) costs nothing and is not given again; a new order for a unit replaces the one it had
//! waiting. Gold the waiting orders will spend is spoken for (`ai_afford`). Lapses (`World::lapse`) are drawn per seat
//! from the match's seeds, never the world's RNG. The state lives in the seat's brain, inside the `World`, and is hashed.

use super::*;
use crate::world::Task;

/// What an order is for: its rank when the hands are busy (the first first), and what a lapse forgets.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Why {
    /// Defense, retreats and a wave's fight.
    Fight,
    /// Waves sent off, reinforcements, the army at home.
    Army,
    /// Workers onto the gold.
    Economy,
    /// Buildings placed, built, repaired or cancelled.
    Build,
    /// Training (workers too) and research.
    Produce,
    /// Scouting.
    Scout,
}

/// An order of the brain's, in world ids and plain values.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Order {
    /// Each unit to its own spot (one group's move: its spots are its formation).
    Move(Vec<(Id, f64, f64)>),
    /// Each unit attack-moving to its own spot; `true`: its machines march at its walkers' pace (`pace_machines`).
    AttackMove(Vec<(Id, f64, f64)>, bool),
    /// Units at an enemy, and where it stood when the order was given (if it is out of sight when the order falls due,
    /// they attack-move there instead: a click on the ground where it was).
    Attack(Vec<Id>, Id, (f64, f64)),
    Gather(Vec<Id>, Id),
    Build(Id, Id),
    Repair(Id, Id),
    Place {
        kind: BldgKind,
        tx: i32,
        ty: i32,
        builder: Option<Id>,
    },
    Queue(Id, UnitKind),
    Research(Id, Upgrade),
    Rally(Id, f64, f64),
    CancelSite(Id),
}

/// An order that has waited this long (ticks) for the hands goes before the others, whatever its purpose.
const AGED_TICKS: u32 = 60;

/// Two spots this near (px) are one target: one group's click, and an order a unit already carries out.
const SAME_SPOT: f64 = 6.0 * TILE;

impl Order {
    fn code(&self) -> i32 {
        match self {
            Order::Move(_) => 0,
            Order::AttackMove(..) => 1,
            Order::Attack(..) => 2,
            Order::Gather(..) => 3,
            Order::Build(..) => 4,
            Order::Repair(..) => 5,
            Order::Place { .. } => 6,
            Order::Queue(..) => 7,
            Order::Research(..) => 8,
            Order::Rally(..) => 9,
            Order::CancelSite(_) => 10,
        }
    }

    /// Its kind as a player's hand gives it: going at the enemy (an attack or an attack-move), moving, working, or a
    /// building's order.
    fn class(&self) -> u8 {
        match self {
            Order::Attack(..) | Order::AttackMove(..) => 0,
            Order::Move(_) => 1,
            Order::Gather(..) | Order::Build(..) | Order::Repair(..) => 2,
            _ => 3,
        }
    }

    /// The units it moves, in its order (none for a building's order; a placement's builder is its own).
    fn units(&self) -> Vec<Id> {
        match self {
            Order::Move(v) | Order::AttackMove(v, _) => v.iter().map(|s| s.0).collect(),
            Order::Attack(v, ..) | Order::Gather(v, _) => v.clone(),
            Order::Build(u, _) | Order::Repair(u, _) => vec![*u],
            Order::Place { builder, .. } => builder.iter().copied().collect(),
            _ => Vec::new(),
        }
    }

    /// The task it gives unit `id` (the brain counts on it once given: `World::ai_task`).
    fn task_for(&self, id: Id) -> Option<Task> {
        match self {
            Order::Move(v) => v
                .iter()
                .find(|s| s.0 == id)
                .map(|&(_, x, y)| Task::Move { x, y }),
            Order::AttackMove(v, _) => {
                v.iter()
                    .find(|s| s.0 == id)
                    .map(|&(_, x, y)| Task::AMove { x, y, rejoin: None })
            }
            Order::Attack(v, target, _) => v.contains(&id).then_some(Task::Attack {
                target: *target,
                back: None,
            }),
            Order::Gather(v, node) => v.contains(&id).then_some(Task::Gather {
                node: *node,
                phase: Phase::Go,
                timer: 0.0,
            }),
            Order::Build(u, b) => (*u == id).then_some(Task::Build { b: *b }),
            Order::Repair(u, b) => (*u == id).then_some(Task::Repair { b: *b }),
            // (the site has no id until placed)
            Order::Place { builder, .. } => (*builder == Some(id)).then_some(Task::Build { b: 0 }),
            _ => None,
        }
    }

    /// Drop unit `id` from it (a newer order took it). False once nothing is left of it.
    fn drop_unit(&mut self, id: Id) -> bool {
        match self {
            Order::Move(v) | Order::AttackMove(v, _) => {
                v.retain(|s| s.0 != id);
                !v.is_empty()
            }
            Order::Attack(v, ..) | Order::Gather(v, _) => {
                v.retain(|&u| u != id);
                !v.is_empty()
            }
            Order::Build(u, _) | Order::Repair(u, _) => *u != id,
            Order::Place { builder, .. } => {
                if *builder == Some(id) {
                    *builder = None;
                }
                true
            }
            _ => true,
        }
    }

    /// Whether `other` (a building's order) is this one's: one order in hand per building for its queue, its research,
    /// its rally and its cancelling, and one placement per kind.
    fn same_slot(&self, other: &Order) -> bool {
        match (self, other) {
            (Order::Queue(a, _), Order::Queue(b, _))
            | (Order::Research(a, _), Order::Research(b, _))
            | (Order::Rally(a, ..), Order::Rally(b, ..))
            | (Order::CancelSite(a), Order::CancelSite(b)) => a == b,
            (Order::Place { kind: a, .. }, Order::Place { kind: b, .. }) => a == b,
            _ => false,
        }
    }

    /// Whether single-unit order `other`, given on the same tick for the same purpose, is the same click as this one
    /// (`World::ai_order` adds its unit to it): the same verb at the same target.
    fn same_click(&self, other: &Order) -> bool {
        let near = |a: &[(Id, f64, f64)], b: &[(Id, f64, f64)]| {
            a.first()
                .zip(b.first())
                .is_some_and(|(p, q)| dist(p.1, p.2, q.1, q.2) <= SAME_SPOT)
        };
        match (self, other) {
            (Order::Move(a), Order::Move(b)) => near(a, b),
            (Order::AttackMove(a, _), Order::AttackMove(b, _)) => near(a, b),
            (Order::Attack(_, a, _), Order::Attack(_, b, _))
            | (Order::Gather(_, a), Order::Gather(_, b)) => a == b,
            _ => false,
        }
    }

    /// Add `other`'s units (a `same_click` order's) to this one.
    fn absorb(&mut self, other: Order) {
        match (self, other) {
            (Order::Move(a), Order::Move(b)) => a.extend(b),
            (Order::AttackMove(a, pa), Order::AttackMove(b, pb)) => {
                a.extend(b);
                *pa |= pb;
            }
            (Order::Attack(a, ..), Order::Attack(b, ..))
            | (Order::Gather(a, _), Order::Gather(b, _)) => a.extend(b),
            _ => {}
        }
    }
}

/// Whether `task` already does what `want` (an order's task for the unit) asks: the same verb at the same target.
fn already(task: Task, want: Task) -> bool {
    match (task, want) {
        (Task::Move { x, y }, Task::Move { x: wx, y: wy }) => dist(x, y, wx, wy) <= SAME_SPOT,
        (Task::AMove { x, y, .. }, Task::AMove { x: wx, y: wy, .. }) => {
            dist(x, y, wx, wy) <= SAME_SPOT
        }
        (Task::Attack { target, .. }, Task::Attack { target: w, .. }) => target == w,
        (Task::Gather { node, .. }, Task::Gather { node: w, .. }) => node == w,
        (Task::Build { b }, Task::Build { b: w }) | (Task::Repair { b }, Task::Repair { b: w }) => {
            b == w
        }
        _ => false,
    }
}

/// An order in the hands: when it was given (in the backlog) or falls due (pending), its purpose, and a number for its
/// place in the order given.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Planned {
    seq: u32,
    at: u32,
    why: Why,
    order: Order,
}

/// A seat's hands (`World::ai_order`). Hashed (`World::state_hash`).
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Hands {
    /// The ticks of the actions charged within the last minute, oldest first.
    acts: Vec<u32>,
    /// The attention areas touched within the last `ATTENTION_TICKS`: (area, last tick), in the order first touched.
    areas: Vec<(i32, u32)>,
    /// Orders given and not yet charged, in the order given.
    backlog: Vec<Planned>,
    /// Orders charged, waiting out the delay, by when they fall due.
    pending: Vec<Planned>,
    seq: u32,
    /// What became of its orders (the lab's and the tests'; read by no rule).
    pub stats: HandStats,
}

/// Counts of a seat's orders (`World::ai_hands`): charged (each an action), carried out, refused when due (no longer
/// legal), and forgotten (waited past `PATIENCE_TICKS`, or dropped before their turn: their units gone).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct HandStats {
    pub charged: u32,
    pub done: u32,
    pub refused: u32,
    pub forgotten: u32,
    /// The tick its first order at the enemy was charged (`World::hostile_order`: its army sent away from its start at
    /// an enemy or at an enemy building it knows): the earliest hostile order (0: none yet).
    pub first_hostile: u32,
    /// The most actions charged in any rolling minute and in any second so far.
    pub most_minute: u32,
    pub most_second: u32,
    /// The refused and the forgotten by kind of order (`Order`'s order: move, attack-move, attack, gather, build,
    /// repair, place, train, research, rally, cancel).
    pub refused_by: [u32; 11],
    pub forgotten_by: [u32; 11],
}

impl Hands {
    /// Mix it into a state hash.
    pub(crate) fn hash(&self, mix: &mut dyn FnMut(i32)) {
        if self.seq == 0 && self.acts.is_empty() {
            return; // (never given an order: as before the hands, and with `set_ai_instant`)
        }
        mix(self.acts.len() as i32);
        if let Some(&t) = self.acts.last() {
            mix(t as i32);
        }
        mix(self.areas.len() as i32);
        for &(a, t) in &self.areas {
            mix(a);
            mix(t as i32);
        }
        mix(self.seq as i32);
        for p in self.backlog.iter().chain(&self.pending) {
            mix(p.seq as i32);
            mix(p.at as i32);
            mix(p.why as i32);
            mix(p.order.code());
            for u in p.order.units() {
                mix(u as i32);
            }
            match &p.order {
                Order::Move(v) | Order::AttackMove(v, _) => {
                    for s in v {
                        mix(jsmath::to_i32(s.1 * 16.0));
                        mix(jsmath::to_i32(s.2 * 16.0));
                    }
                }
                Order::Attack(_, t, _) | Order::Gather(_, t) => mix(*t as i32),
                Order::Build(_, b) | Order::Repair(_, b) | Order::CancelSite(b) => mix(*b as i32),
                Order::Place { kind, tx, ty, .. } => {
                    mix(kind.index() as i32);
                    mix(*tx);
                    mix(*ty);
                }
                Order::Queue(b, k) => {
                    mix(*b as i32);
                    mix(k.index() as i32);
                }
                Order::Research(b, up) => {
                    mix(*b as i32);
                    mix(up.index() as i32);
                }
                Order::Rally(b, x, y) => {
                    mix(*b as i32);
                    mix(jsmath::to_i32(x * 16.0));
                    mix(jsmath::to_i32(y * 16.0));
                }
            }
        }
    }

    fn holds(&self) -> impl Iterator<Item = &Planned> {
        self.backlog.iter().chain(&self.pending)
    }
}

/// The attention area (`ATTENTION_W` by `ATTENTION_H` tiles) a point in world px lies in, as one number.
fn area_at(x: f64, y: f64) -> i32 {
    let cx = jsmath::to_i32((x / TILE / ATTENTION_W).floor());
    let cy = jsmath::to_i32((y / TILE / ATTENTION_H).floor());
    cx * 4096 + cy
}

impl World {
    /// Carry the AI's orders out at once, as before its hands (tests of its decisions, and the lab's comparisons; never
    /// from the menus, JS or the network). Not hashed, like the lab's plans.
    #[doc(hidden)]
    pub fn set_ai_instant(&mut self, on: bool) {
        self.ai_instant = on;
    }

    /// What became of seat `seat`'s AI's orders (None: not an AI seat).
    pub fn ai_hands(&self, seat: u8) -> Option<HandStats> {
        Some(self.ai.get(seat as usize)?.as_ref()?.hands.stats)
    }

    /// The actions seat `seat`'s AI was charged within the last minute and the last second, as of now (tests).
    #[doc(hidden)]
    pub fn ai_recent_actions(&self, seat: u8) -> Option<(usize, usize)> {
        let h = &self.ai.get(seat as usize)?.as_ref()?.hands;
        let t = self.tick;
        let within = |n: u32| h.acts.iter().filter(|&&a| a + n > t).count();
        Some((within(MINUTE_TICKS), within(SECOND_TICKS)))
    }

    /// Seat `seat`'s AI's orders waiting out their delay: (its number, due tick, order code), by when due (tests).
    #[doc(hidden)]
    pub fn ai_pending(&self, seat: u8) -> Vec<(u32, u32, i32)> {
        self.ai
            .get(seat as usize)
            .and_then(|a| a.as_ref())
            .map_or(Vec::new(), |a| {
                a.hands
                    .pending
                    .iter()
                    .map(|p| (p.seq, p.at, p.order.code()))
                    .collect()
            })
    }

    /// The attention areas seat `seat`'s AI touched within the last `ATTENTION_TICKS`, as of now (tests).
    #[doc(hidden)]
    pub fn ai_recent_areas(&self, seat: u8) -> usize {
        self.ai
            .get(seat as usize)
            .and_then(|a| a.as_ref())
            .map_or(0, |a| {
                a.hands
                    .areas
                    .iter()
                    .filter(|&&(_, t)| t + ATTENTION_TICKS > self.tick)
                    .count()
            })
    }

    /// The task unit `id` has once the orders its seat's AI holds for it are carried out (its own task without one):
    /// what the brain counts on, so it neither gives an order twice nor takes a unit it has sent somewhere for idle.
    pub(crate) fn ai_task(&self, id: Id) -> Task {
        let held = self
            .unit(id)
            .and_then(|u| self.ai.get(u.team as usize)?.as_ref())
            .and_then(|a| a.hands.holds().find_map(|p| p.order.task_for(id)));
        held.unwrap_or_else(|| self.unit(id).map_or(Task::Idle, |u| u.task))
    }

    /// Whether the AI holds an order for unit `id`.
    pub(crate) fn ai_busy(&self, id: Id) -> bool {
        self.unit(id)
            .and_then(|u| self.ai.get(u.team as usize)?.as_ref())
            .is_some_and(|a| a.hands.holds().any(|p| p.order.task_for(id).is_some()))
    }

    /// Units of kind `k` (or every kind matching `f`) seat `e`'s AI holds orders to train (counted as queued).
    pub(crate) fn ai_queuing(&self, e: u8, f: &dyn Fn(UnitKind) -> bool) -> usize {
        self.ai
            .get(e as usize)
            .and_then(|a| a.as_ref())
            .map_or(0, |a| {
                a.hands
                    .holds()
                    .filter(|p| matches!(p.order, Order::Queue(_, k) if f(k)))
                    .count()
            })
    }

    /// Building `b`'s queue as the AI counts it: what it trains and what the AI holds an order to train there.
    pub(crate) fn ai_queue_len(&self, b: Id) -> usize {
        let Some(bl) = self.bldg(b) else { return 0 };
        bl.queue.len()
            + self
                .ai
                .get(bl.team as usize)
                .and_then(|a| a.as_ref())
                .map_or(0, |a| {
                    a.hands
                        .holds()
                        .filter(|p| matches!(p.order, Order::Queue(q, _) if q == b))
                        .count()
                })
    }

    /// Whether the AI holds a research order at building `b`, or for upgrade `up` anywhere (`None`: any).
    pub(crate) fn ai_researching(&self, e: u8, b: Option<Id>, up: Option<Upgrade>) -> bool {
        self.ai
            .get(e as usize)
            .and_then(|a| a.as_ref())
            .is_some_and(|a| {
                a.hands.holds().any(|p| {
                    matches!(p.order, Order::Research(q, u)
                        if b.is_none_or(|b| b == q) && up.is_none_or(|up| up == u))
                })
            })
    }

    /// The placements seat `e`'s AI holds orders for (sites to be: its build order counts them as sites).
    pub(crate) fn ai_places_held(&self, e: u8) -> usize {
        self.ai
            .get(e as usize)
            .and_then(|a| a.as_ref())
            .map_or(0, |a| {
                a.hands
                    .holds()
                    .filter(|p| matches!(p.order, Order::Place { .. }))
                    .count()
            })
    }

    /// What an order will spend.
    fn order_cost(&self, e: u8, o: &Order) -> [i32; 2] {
        match *o {
            Order::Queue(_, k) => self.unit_cost(e, k),
            Order::Research(_, up) => up.cost(self.upgrades[e as usize][up.index()] + 1),
            Order::Place { kind, .. } => kind.def().cost,
            _ => [0, 0],
        }
    }

    /// The gold the orders seat `e`'s AI holds will spend.
    pub(crate) fn ai_committed(&self, e: u8) -> [i32; 2] {
        let Some(a) = self.ai.get(e as usize).and_then(|a| a.as_ref()) else {
            return [0, 0];
        };
        a.hands.holds().fold([0, 0], |acc, p| {
            let c = self.order_cost(e, &p.order);
            [acc[0] + c[0], acc[1] + c[1]]
        })
    }

    /// Whether seat `e`'s AI can pay `cost` with what its held orders leave it.
    pub(crate) fn ai_afford(&self, e: u8, cost: [i32; 2]) -> bool {
        let c = self.ai_committed(e);
        let r = self.res[e as usize];
        r[0] - c[0] >= cost[0] && r[1] - c[1] >= cost[1]
    }

    /// The lapse seat `seat` is in at game time `t`, if any (`Profile::slip`): what it forgets for a while (training
    /// and research, or scouting). Drawn per minute from the match's seeds and the seat (`seat_draw`): no state, the
    /// world's RNG untouched.
    pub(crate) fn lapse(&self, seat: u8, t: f64) -> Option<Why> {
        let p = self.tuning(seat).profile;
        if p.slip <= 0.0 || t < SLIP_WINDOW {
            return None; // (never in the first minute)
        }
        let w = jsmath::to_i32((t / SLIP_WINDOW).floor()).max(0) as u32;
        let draw = |k: u32| seat_draw(self.seed, self.game_seed, seat, DRAW_SLIP, w * 4 + k);
        if draw(0) >= p.slip {
            return None;
        }
        let (lo, hi) = p.slip_s;
        let len = lo + draw(1) * (hi - lo);
        let start = w as f64 * SLIP_WINDOW + draw(2) * (SLIP_WINDOW - hi);
        let why = if draw(3) < 1.0 / 3.0 {
            Why::Scout
        } else {
            Why::Produce
        };
        (t >= start && t < start + len).then_some(why)
    }

    /// What seat `seat`'s AI forgets at game time `t` (`lapse`): "produce" (training and research), "scout", or None.
    pub fn ai_lapse(&self, seat: u8, t: f64) -> Option<&'static str> {
        self.lapse(seat, t)
            .map(|w| if w == Why::Scout { "scout" } else { "produce" })
    }

    /// The seat taking its turn's AI gives an order (`why`: its purpose). False: refused at once (not its units or
    /// building, no gold for it beside what its held orders spend, or forgotten in a lapse); true: given (or already
    /// given, or already carried out). With `set_ai_instant`, carried out at once as before the hands.
    pub(crate) fn ai_order(&mut self, why: Why, order: Order) -> bool {
        let e = self.seat();
        if self.ai_instant {
            return self.carry(e, order, false);
        }
        if self.lapse(e, self.time) == Some(why) {
            return false;
        }
        let mut order = order;
        let mine = |w: &World, id: Id| w.unit(id).is_some_and(|u| u.team == e);
        let unit_order = !matches!(
            order,
            Order::Place { .. }
                | Order::Queue(..)
                | Order::Research(..)
                | Order::Rally(..)
                | Order::CancelSite(_)
        );
        let mut keep = Vec::new();
        if unit_order {
            // (its own units only, alive; of those, the ones not already doing it)
            let ours: Vec<Id> = order
                .units()
                .into_iter()
                .filter(|&id| mine(self, id))
                .collect();
            if ours.is_empty() {
                return false;
            }
            // (nor those whose charged order of the same kind is about to land: a target changed in the meantime is
            // looked at again once it has; a different kind of order, a retreat say, takes them at once)
            let class = order.class();
            let charged = |id: Id| {
                self.ai()
                    .hands
                    .pending
                    .iter()
                    .any(|p| p.order.class() == class && p.order.task_for(id).is_some())
            };
            // (nor those a more urgent order took this tick: a wave sent off does not take the defenders from the fight
            // at home they were just sent to)
            let tick = self.tick;
            let urgent = |id: Id| {
                self.ai()
                    .hands
                    .backlog
                    .iter()
                    .any(|p| p.at == tick && p.why < why && p.order.task_for(id).is_some())
            };
            keep = ours
                .into_iter()
                .filter(|&id| {
                    !charged(id)
                        && !urgent(id)
                        && order
                            .task_for(id)
                            .is_some_and(|want| !already(self.ai_task(id), want))
                })
                .collect();
            for id in order.units() {
                if !keep.contains(&id) {
                    order.drop_unit(id);
                }
            }
            if keep.is_empty() {
                return true;
            }
        } else {
            let bldg = match order {
                Order::Queue(b, _)
                | Order::Research(b, _)
                | Order::Rally(b, ..)
                | Order::CancelSite(b) => Some(b),
                _ => None,
            };
            if bldg.is_some_and(|b| self.bldg(b).is_none_or(|b| b.team != e)) {
                return false;
            }
            if self.ai().hands.holds().any(|p| p.order.same_slot(&order)) {
                return true;
            }
            if let Order::Place { builder, .. } = &mut order
                && builder.is_some_and(|b| !mine(self, b) || self.ai_busy(b))
            {
                *builder = None;
            }
            if let Order::Place {
                builder: Some(b), ..
            } = order
            {
                keep.push(b);
            }
            if !self.ai_afford(e, self.order_cost(e, &order)) {
                return false;
            }
        }
        let tick = self.tick;
        let hands = &mut self.ai_mut().hands;
        // (a newer order takes its units from the older ones: an order left with none is dropped)
        for id in &keep {
            for list in [&mut hands.backlog, &mut hands.pending] {
                list.retain_mut(|p| p.order.drop_unit(*id));
            }
        }
        // (the same click: a single-unit order on the same tick with the same purpose, verb and target joins it)
        if unit_order
            && let Some(p) = hands
                .backlog
                .iter_mut()
                .find(|p| p.at == tick && p.why == why && p.order.same_click(&order))
        {
            p.order.absorb(order);
            return true;
        }
        hands.seq += 1;
        let seq = hands.seq;
        hands.backlog.push(Planned {
            seq,
            at: tick,
            why,
            order,
        });
        true
    }

    /// One unit's move, attack-move, attack and gathering (`ai_order`; one tick's orders at one target are one action).
    pub(crate) fn ai_move(&mut self, why: Why, a: Id, x: f64, y: f64) -> bool {
        self.ai_order(why, Order::Move(vec![(a, x, y)]))
    }
    pub(crate) fn ai_amove(&mut self, why: Why, a: Id, x: f64, y: f64) -> bool {
        self.ai_order(why, Order::AttackMove(vec![(a, x, y)], false))
    }
    pub(crate) fn ai_attack(&mut self, why: Why, a: Id, target: Id) -> bool {
        let at = self.geo(target).map_or((0.0, 0.0), |g| g.center());
        self.ai_order(why, Order::Attack(vec![a], target, at))
    }
    pub(crate) fn ai_gather(&mut self, why: Why, a: Id, node: Id) -> bool {
        self.ai_order(why, Order::Gather(vec![a], node))
    }

    /// Mark the attack-moves the AI holds for `group` (units sent off together) to pace its machines when carried out
    /// (`pace_machines`); with `set_ai_instant`, pace them now.
    pub(crate) fn ai_pace(&mut self, group: &[Id]) {
        if self.ai_instant {
            self.pace_machines(group);
            return;
        }
        let hands = &mut self.ai_mut().hands;
        for p in hands.backlog.iter_mut().chain(hands.pending.iter_mut()) {
            if let Order::AttackMove(v, pace) = &mut p.order
                && v.iter().any(|s| group.contains(&s.0))
            {
                *pace = true;
            }
        }
    }

    /// The seat taking its turn's hands, each tick: the orders that fall due are carried out (checked again first).
    pub(crate) fn ai_carry_out(&mut self) {
        let e = self.seat();
        let tick = self.tick;
        loop {
            let hands = &mut self.ai_mut().hands;
            if hands.pending.first().is_none_or(|p| p.at > tick) {
                break;
            }
            let p = hands.pending.remove(0);
            let code = p.order.code() as usize;
            let ok = self.carry(e, p.order, true);
            let stats = &mut self.ai_mut().hands.stats;
            if ok {
                stats.done += 1;
            } else {
                stats.refused += 1;
                stats.refused_by[code] += 1;
            }
        }
    }

    /// The seat taking its turn's hands, each tick: charge the orders in its backlog, the first purpose first (then
    /// in the order given), while its profile allows (`Profile::apm` a rolling minute, `burst` a second, `areas` at
    /// once), the orders that have waited `AGED_TICKS` before any other, oldest first; each then waits out `delay`. An order whose area is not attended while its areas are full waits (the
    /// orders after it that touch no area may go; none that touches one: the hands turn to it once an area frees).
    /// An order that waited `PATIENCE_TICKS` is forgotten, one whose units are gone dropped.
    pub(crate) fn ai_charge(&mut self) {
        let e = self.seat();
        let tick = self.tick;
        let p = self.tuning(e).profile;
        // (what it knows of the enemy, and the foe's start: `hostile_order`)
        let (fx, fy) = self.foe_base();
        let foe_known: Vec<(f64, f64)> = self
            .ai()
            .known
            .iter()
            .map(|k| (k.1, k.2))
            .chain([(fx * TILE, fy * TILE)])
            .collect();
        // (forget what waited too long or lost every unit or building it named)
        let gone = |w: &World, o: &Order| match *o {
            Order::Queue(b, _)
            | Order::Research(b, _)
            | Order::Rally(b, ..)
            | Order::CancelSite(b) => w.bldg(b).is_none_or(|b| b.team != e),
            Order::Place { .. } => false,
            _ => o
                .units()
                .iter()
                .all(|&u| w.unit(u).is_none_or(|u| u.team != e)),
        };
        let stale: Vec<bool> = self
            .ai()
            .hands
            .backlog
            .iter()
            .map(|q| tick.saturating_sub(q.at) >= PATIENCE_TICKS || gone(self, &q.order))
            .collect();
        {
            let hands = &mut self.ai_mut().hands;
            for (q, _) in hands.backlog.iter().zip(&stale).filter(|(_, s)| **s) {
                hands.stats.forgotten_by[q.order.code() as usize] += 1;
            }
            let mut i = 0;
            hands.backlog.retain(|_| {
                i += 1;
                !stale[i - 1]
            });
            hands.stats.forgotten += stale.iter().filter(|&&s| s).count() as u32;
            hands.acts.retain(|&a| a + MINUTE_TICKS > tick);
            hands.areas.retain(|&(_, t)| t + ATTENTION_TICKS > tick);
        }
        loop {
            let hands = &self.ai().hands;
            if hands.backlog.is_empty() || hands.acts.len() >= p.apm {
                break;
            }
            if p.burst > 0
                && hands.acts.len() >= p.burst
                && hands.acts[hands.acts.len() - p.burst] + SECOND_TICKS > tick
            {
                break;
            }
            // (the orders that have waited `AGED_TICKS` first, oldest first; then the first purpose, then the order given:
            // a fight does not starve its base for good)
            let mut ranked: Vec<usize> = (0..hands.backlog.len()).collect();
            ranked.sort_by_key(|&i| {
                let q = &hands.backlog[i];
                let aged = tick.saturating_sub(q.at) >= AGED_TICKS;
                (!aged, if aged { Why::Fight } else { q.why }, q.seq)
            });
            let mut pick = None;
            let mut blocked = false;
            for i in ranked {
                let area = self.order_area(&hands.backlog[i].order);
                let attended = area.is_none_or(|a| {
                    hands.areas.iter().any(|&(b, _)| b == a) || hands.areas.len() < p.areas
                });
                if attended && !(blocked && area.is_some()) {
                    pick = Some((i, area));
                    break;
                }
                blocked |= !attended;
            }
            let Some((i, area)) = pick else { break };
            let hostile = self.hostile_order(&self.ai().hands.backlog[i], &foe_known);
            let hands = &mut self.ai_mut().hands;
            let mut q = hands.backlog.remove(i);
            hands.acts.push(tick);
            if let Some(a) = area {
                match hands.areas.iter_mut().find(|(b, _)| *b == a) {
                    Some(s) => s.1 = tick,
                    None => hands.areas.push((a, tick)),
                }
            }
            q.at = tick + p.delay;
            let at = hands.pending.partition_point(|o| o.at <= q.at);
            hands.pending.insert(at, q);
            let st = &mut hands.stats;
            st.charged += 1;
            if hostile && st.first_hostile == 0 {
                st.first_hostile = tick;
            }
            st.most_minute = st.most_minute.max(hands.acts.len() as u32);
            let second = hands
                .acts
                .iter()
                .filter(|&&a| a + SECOND_TICKS > tick)
                .count();
            st.most_second = st.most_second.max(second as u32);
        }
    }

    /// Whether an order goes at the enemy (`HandStats::first_hostile`): its army (a fight's or a wave's order, no scout's
    /// and no worker's) sent more than `AWAY` tiles from its start, at an enemy or to within that of an enemy building it
    /// knows or the foe's start. Defending its own base is not one.
    fn hostile_order(&self, p: &Planned, known: &[(f64, f64)]) -> bool {
        const AWAY: f64 = 24.0 * TILE;
        let (bx, by) = self.map.bases[self.seat() as usize];
        let home = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
        let army = p.order.units().iter().any(|&u| {
            self.unit(u)
                .is_some_and(|u| !u.kind.def().worker && u.kind.def().armed())
        });
        if !matches!(p.why, Why::Fight | Why::Army) || !army {
            return false;
        }
        let at = match &p.order {
            Order::Attack(_, t, at) => self.geo(*t).map_or(*at, |g| g.center()),
            Order::Move(v) | Order::AttackMove(v, _) => match v.first() {
                Some(s) if known.iter().any(|&(x, y)| dist(x, y, s.1, s.2) < AWAY) => (s.1, s.2),
                _ => return false,
            },
            _ => return false,
        };
        dist(at.0, at.1, home.0, home.1) > AWAY
    }

    /// The attention area an order touches (the host's `attentionMap`): where it sends its units, its target, the mine,
    /// the site, the rally point; none for training, research or cancelling.
    fn order_area(&self, o: &Order) -> Option<i32> {
        match *o {
            Order::Move(ref v) | Order::AttackMove(ref v, _) => {
                v.first().map(|s| area_at(s.1, s.2))
            }
            Order::Attack(_, t, _) => self.geo(t).map(|g| {
                let (x, y) = g.center();
                area_at(x, y)
            }),
            Order::Gather(_, n) => self.map.node(n).map(|n| area_at(n.x, n.y)),
            Order::Build(_, b) | Order::Repair(_, b) => self.geo(b).map(|g| {
                let (x, y) = g.center();
                area_at(x, y)
            }),
            Order::Place { tx, ty, .. } => Some(area_at(tx as f64 * TILE, ty as f64 * TILE)),
            Order::Rally(_, x, y) => Some(area_at(x, y)),
            Order::Queue(..) | Order::Research(..) | Order::CancelSite(_) => None,
        }
    }

    /// Carry an order out for seat `e`, checking it first: its units still the seat's (the others left out), an enemy
    /// target still seen (`due`: a unit in sight, a building in sight or known), the rest as the world's own rules check
    /// it. Whether it took effect.
    fn carry(&mut self, e: u8, order: Order, due: bool) -> bool {
        let mine = |w: &World, id: Id| w.unit(id).is_some_and(|u| u.team == e);
        let own_b = |w: &World, id: Id| w.bldg(id).is_some_and(|b| b.team == e);
        match order {
            Order::Move(v) => {
                let v: Vec<_> = v.into_iter().filter(|s| mine(self, s.0)).collect();
                for &(id, x, y) in &v {
                    self.move_to(id, x, y);
                }
                !v.is_empty()
            }
            Order::AttackMove(v, pace) => {
                let v: Vec<_> = v.into_iter().filter(|s| mine(self, s.0)).collect();
                for &(id, x, y) in &v {
                    self.attack_move(id, x, y);
                }
                if pace && due {
                    let ids: Vec<Id> = v.iter().map(|s| s.0).collect();
                    self.pace_machines(&ids);
                }
                !v.is_empty()
            }
            Order::Attack(v, target, (x, y)) => {
                let seen = !due
                    || self.unit(target).is_some_and(|u| self.sees_unit(e, u))
                    || self.bldg(target).is_some_and(|b| {
                        self.sees_bldg(e, b)
                            || self.ai[e as usize]
                                .as_ref()
                                .is_some_and(|a| a.known.iter().any(|k| k.0 == target))
                    });
                let v: Vec<Id> = v.into_iter().filter(|&id| mine(self, id)).collect();
                for &id in &v {
                    if seen {
                        self.attack_ent(id, target);
                    } else {
                        self.attack_move(id, x, y); // (out of sight: where it was)
                    }
                }
                !v.is_empty()
            }
            Order::Gather(v, node) => {
                let v: Vec<Id> = v.into_iter().filter(|&id| mine(self, id)).collect();
                let mut any = false;
                for &id in &v {
                    any |= self.start_gather(id, node);
                }
                any
            }
            Order::Build(u, b) => mine(self, u) && own_b(self, b) && self.start_build(u, b),
            Order::Repair(u, b) => mine(self, u) && self.start_repair(u, b),
            Order::Place {
                kind,
                tx,
                ty,
                builder,
            } => {
                let builder = builder.filter(|&b| mine(self, b));
                self.place_building(e, kind, tx, ty, builder).is_ok()
            }
            Order::Queue(b, k) => own_b(self, b) && self.queue_unit(b, k).is_ok(),
            Order::Research(b, up) => own_b(self, b) && self.start_research(b, up).is_ok(),
            Order::Rally(b, x, y) => {
                if own_b(self, b) {
                    self.set_rally(b, x, y, None);
                }
                own_b(self, b)
            }
            Order::CancelSite(b) => {
                own_b(self, b)
                    && self.bldg(b).is_some_and(|b| !b.done)
                    && self.cancel_construction(b)
            }
        }
    }
}
