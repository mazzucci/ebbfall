//! Economy: supply, gold mines (workers go in, come out with a load and carry it home), and Markets paying by
//! themselves.

use super::*;
use crate::path::los;

/// A gold mine "running low": fewer than this many gold left in it.
pub const MINE_LOW: i32 = 1500;

impl World {
    /// A seat's population (the Kingdom) or grid (the Expedition): `[used, cap]`.
    pub fn sup(&self, team: u8) -> [i32; 2] {
        self.supply[team as usize]
    }

    /// The most places a seat can have, on every map: the Kingdom's population `POP_MAX`, the Expedition's grid
    /// `GRID_MAX`.
    pub fn sup_max(&self, team: u8) -> i32 {
        if self.factions[team as usize].grid {
            GRID_MAX
        } else {
            POP_MAX
        }
    }

    /// `n` places for seat `e` in its own units: the Expedition's grid counts `GRID_PER_PLACE` for a Kingdom place (the
    /// AI's margins and slacks are written in places).
    pub fn places(&self, e: u8, n: i32) -> i32 {
        if self.factions[e as usize].grid {
            n * GRID_PER_PLACE
        } else {
            n
        }
    }

    /// The places a unit could still take: the free places (the cap is never above the maximum).
    pub fn room(&self, team: u8) -> i32 {
        let [used, cap] = self.sup(team);
        cap - used
    }

    /// The places a unit of `kind` takes for `team`: its `supply` (the same whatever the side has researched since
    /// Nov 14, when Energy efficiency replaced Grid efficiency).
    pub fn takes(&self, _team: u8, kind: UnitKind) -> i32 {
        kind.def().supply
    }

    /// What a unit of `kind` costs `team`: its `cost`, a machine's (every unit of a grid side but the living ones) less
    /// by the side's Energy efficiency (`ENERGY_COST`), rounded to whole energy. A unit is paid for and refunded at
    /// this price (a cancel after a level lands refunds the new, lower price).
    pub fn unit_cost(&self, team: u8, kind: UnitKind) -> [i32; 2] {
        Self::cost_at(kind, self.effect_level(team, Effect::EnergyCost))
    }

    /// What a unit of `kind` costs at Energy efficiency `level` (`unit_cost`).
    pub fn cost_at(kind: UnitKind, level: u8) -> [i32; 2] {
        let d = kind.def();
        let level = level.min(2) as usize;
        if level == 0 || d.bio {
            d.cost
        } else {
            d.cost
                .map(|c| jsmath::round(c as f64 * ENERGY_COST[level]) as i32)
        }
    }

    /// Count a seat's places again: its units and those queued use them (`takes`), its finished buildings give them,
    /// capped at its maximum (`sup_max`); only units take places, the Expedition's grid as the Kingdom's population
    /// (its buildings drew grid too until Nov 14). A building lost can leave the use above the cap: nothing more is
    /// trained until enough fall (`queue_unit`), nothing is taken away.
    pub fn recalc_supply(&mut self, team: u8) {
        let mut p = [0; 2];
        for u in self.units.iter().filter(|u| u.team == team) {
            p[0] += self.takes(team, u.kind);
        }
        for b in self.bldgs.iter().filter(|b| b.team == team) {
            let d = b.kind.def();
            if b.done {
                p[1] += d.supply;
            }
            for &q in b.queued_kinds() {
                p[0] += self.takes(team, q);
            }
        }
        p[1] = p[1].min(self.sup_max(team));
        self.supply[team as usize] = p;
    }

    /// The nearest gold mine with gold left within `max_d` px (an empty mine takes nobody in).
    pub fn nearest_node(&self, x: f64, y: f64, max_d: f64) -> Option<Id> {
        let (mut best, mut bd) = (None, max_d);
        for n in &self.map.nodes {
            if n.amount <= 0 {
                continue;
            }
            let d = dist(n.x, n.y, x, y);
            if d < bd {
                bd = d;
                best = Some(n.id);
            }
        }
        best
    }

    /// A seat's income multiplier: an AI seat's `Diff::income` (Hard's and Brutal's above 1.0), 1.0 for a person.
    /// It applies once to everything the seat earns: each load a worker brings home (`bonus_load`) and a paying
    /// building's rate (`pay_out`); a trip takes as long as anyone's.
    pub(crate) fn income_of(&self, team: u8) -> f64 {
        if self.is_ai(team) {
            self.tuning(team).income
        } else {
            1.0
        }
    }

    /// The gold a load of `carry` banks for `team` at multiplier `income`: `carry × income`, rounded (`jsmath::round`),
    /// with what the rounding left (at most half a gold either way) kept for the seat's next load (`income_frac`,
    /// hashed). So over many loads a seat banks exactly its multiplier's share, with no step: x1.05 on a Villager's 7 is
    /// 7.35 a load on average, where rounding each load alone (before Dec 2) kept it at 7. At 1.0 the load as it is.
    pub fn bonus_load(&mut self, team: u8, carry: i32, income: f64) -> i32 {
        let frac = &mut self.income_frac[team as usize];
        let exact = carry as f64 * income + *frac;
        let gain = jsmath::round(exact);
        *frac = exact - gain;
        gain as i32
    }

    /// A finished building that pays (`BldgDef::pays`: the Kingdom's Market, the Expedition's Wind turbine) pays its
    /// owner with no workers, its rate a second, banked a whole gold (or energy) at a time from its own fraction
    /// (`Bldg::earned`, hashed). An AI's income multiplier counts here as at a mine (`income_of`: Brutal's x1.3 is its
    /// whole economy's).
    pub(crate) fn pay_out(&mut self, bid: Id, dt: f64) {
        let (team, rate) = {
            let b = self.bldg(bid).unwrap();
            (b.team, b.kind.def().pays)
        };
        let income = self.income_of(team);
        // (Trade: the Kingdom's Market research, `TRADE_RATE` by level)
        let trade = TRADE_RATE[self.effect_level(team, Effect::PumpRate).min(2) as usize];
        let b = self.bm(bid).unwrap();
        // (Trade raises the Market's pay only: the Expedition, which builds no Market, never researches it)
        b.earned += rate * income * trade * dt;
        // (sixty ticks of 1/60 sum to a hair under 1: the tolerance pays on the 60th, not the 61st)
        let whole = (b.earned + 1e-9).floor();
        if whole >= 1.0 {
            b.earned = (b.earned - whole).max(0.0);
            self.res[team as usize][0] += whole as i32;
            self.ledger[team as usize].mined[0] += whole as i64;
        }
    }

    pub(crate) fn resume_after(&mut self, uid: Id) {
        let u = self.u(uid);
        if u.kind.def().worker {
            let (x, y) = (u.x, u.y);
            let last = u
                .last_node
                .filter(|&n| self.map.node(n).is_some_and(|n| n.amount > 0));
            if let Some(nd) = last.or_else(|| self.nearest_node(x, y, 500.0))
                && self.start_gather(uid, nd)
            {
                return;
            }
        }
        self.set_idle(uid);
    }

    /// A mine near `n` with clearly fewer workers on it than `n`: at least two fewer, counting this one, so moving
    /// always evens the load and nobody shuttles back and forth. The least crowded wins, then the nearest.
    pub(crate) fn less_crowded_field(&self, uid: Id, n: &Node, team: u8) -> Option<Id> {
        // Only mines served by the same drop-off and not much farther from it: a hop never strays from the base
        // toward a mine out in the open.
        let drop = self.nearest_dropoff(team, n.x, n.y)?;
        let reach = drop.edge_dist(n.x, n.y) + 2.5 * TILE;
        let cands: Vec<Id> = self
            .map
            .nodes
            .iter()
            .filter(|m| {
                m.id != n.id
                    && m.amount > 0
                    && dist(m.x, m.y, n.x, n.y) <= SPREAD_RANGE * TILE
                    && drop.edge_dist(m.x, m.y) <= reach
            })
            .map(|m| m.id)
            .collect();
        if cands.is_empty() {
            return None;
        }
        let mut on = vec![0usize; cands.len()];
        let mut here = 0;
        for u in &self.units {
            if let (true, Task::Gather { node, .. }) = (u.team == team, u.task) {
                if node == n.id {
                    here += 1;
                } else if let Some(i) = cands.iter().position(|&c| c == node) {
                    on[i] += 1;
                }
            }
        }
        let (ux, uy) = (self.u(uid).x, self.u(uid).y);
        cands
            .iter()
            .zip(on)
            .filter(|&(_, k)| k + 2 <= here)
            .map(|(&c, k)| {
                let m = self.map.node(c).unwrap();
                (k, dist(m.x, m.y, ux, uy), c)
            })
            .min_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)))
            .map(|(_, _, c)| c)
    }

    /// The finished drop-off of `team` nearest (by edge) to (x, y); the first in building order on a tie.
    pub(crate) fn nearest_dropoff(&self, team: u8, x: f64, y: f64) -> Option<Geo> {
        self.bldgs
            .iter()
            .filter(|b| b.team == team && b.done && b.kind.def().dropoff)
            .map(|b| b.geo())
            .min_by(|a, b| a.edge_dist(x, y).total_cmp(&b.edge_dist(x, y)))
    }

    /// A worker's gather task, phase by phase: walk to the mine (or wait at its side while it is full), go inside
    /// (`Phase::Mine`: hidden, `Unit::inside`), come out with a load and carry it home.
    pub(crate) fn update_gather(&mut self, uid: Id, node: Id, phase: Phase, timer: f64, dt: f64) {
        let n = self.map.node(node).cloned();
        let usable = n.as_ref().is_some_and(|n| n.amount > 0);
        let Some(n) = n.filter(|_| usable) else {
            return self.gather_elsewhere(uid, node, phase, timer);
        };
        match phase {
            Phase::Go | Phase::Wait => self.gather_arrive(uid, &n, phase, timer, dt),
            Phase::Mine => self.gather_mine(uid, &n, timer - dt),
            Phase::Return => self.gather_return(uid, node, timer, dt),
        }
    }

    /// The mine is gone or empty: the nearest other mine, carrying home first if loaded; idle when there is none. A
    /// worker inside comes out with nothing.
    fn gather_elsewhere(&mut self, uid: Id, node: Id, phase: Phase, timer: f64) {
        if phase == Phase::Mine
            && let Some(nm) = self.map.node_mut(node)
        {
            nm.miners -= 1;
            self.come_out(uid);
        }
        let (ux, uy, carry) = {
            let u = self.u(uid);
            (u.x, u.y, u.carry)
        };
        let nd = self.nearest_node(ux, uy, 900.0);
        match nd {
            Some(nd) => {
                let u = self.um(uid);
                u.manual_mine = false;
                u.last_node = Some(nd);
                u.task = Task::Gather {
                    node: nd,
                    phase: if carry != 0 { Phase::Return } else { Phase::Go },
                    timer,
                };
            }
            None => self.set_idle(uid),
        }
    }

    /// Walking to the mine, or waiting at its side: in when there is room (fewer inside, whoever they are, than its own
    /// kind's `UnitDef::mine_cap`: eight Villagers or five Bots), else try a less crowded mine nearby. Inside for its
    /// kind's `mine_time`, whoever it plays for (an AI's income multiplier shortened it too before Dec 2: `income_of`).
    fn gather_arrive(&mut self, uid: Id, n: &Node, phase: Phase, timer: f64, dt: f64) {
        let team = self.u(uid).team;
        let node = n.id;
        if !self.reach_work(uid, n.geo(), dt) {
            return;
        }
        let cap = self.u(uid).kind.def().mine_cap;
        let nm = self.map.node_mut(node).unwrap();
        let task = if nm.miners < cap {
            nm.miners += 1;
            Task::Gather {
                node,
                phase: Phase::Mine,
                timer: self.u(uid).kind.mine_time(),
            }
        } else if phase == Phase::Go || timer <= 0.0 {
            // Full: try a less crowded mine close by (checked on arrival, then every half second while waiting).
            match self.less_crowded_field(uid, n, team) {
                Some(m) => {
                    let u = self.um(uid);
                    u.manual_mine = false;
                    u.last_node = Some(m);
                    Task::Gather {
                        node: m,
                        phase: Phase::Go,
                        timer: 0.0,
                    }
                }
                None => Task::Gather {
                    node,
                    phase: Phase::Wait,
                    timer: 0.5,
                },
            }
        } else {
            Task::Gather {
                node,
                phase: Phase::Wait,
                timer: timer - dt,
            }
        };
        self.um(uid).task = task;
    }

    /// Inside the mine (`timer`: what is left of the time): when done, come out with a load and head home. A mine
    /// taken to nothing stays where it stands, empty (its last gold said once).
    fn gather_mine(&mut self, uid: Id, n: &Node, timer: f64) {
        let node = n.id;
        if timer > 0.0 {
            self.um(uid).task = Task::Gather {
                node,
                phase: Phase::Mine,
                timer,
            };
            return;
        }
        let team = self.u(uid).team;
        let drills = self.effect_level(team, Effect::MineLoad).min(2) as usize;
        let load = self.u(uid).kind.def().mine_load + DRILL_LOAD[drills];
        let nm = self.map.node_mut(node).unwrap();
        nm.miners -= 1;
        let take = nm.amount.min(load);
        nm.amount -= take;
        let left = nm.amount;
        // A mine crossing into its last MINE_LOW gold: time to expand.
        if left < MINE_LOW && left + take >= MINE_LOW {
            let ore = self.factions[team as usize].ore;
            self.toast(
                team,
                format!("A {ore} mine is running low: time to expand"),
                true,
            );
            self.ping(team, n.x, n.y);
        }
        let u = self.um(uid);
        u.carry = take;
        u.task = Task::Gather {
            node,
            phase: Phase::Return,
            timer,
        };
        self.come_out(uid);
        if left == 0 && take > 0 {
            // Told to the miner's seat and to the enemies who see it, not to its allies (who see it through its eyes:
            // not their mine).
            let i = self.map.idx(n.tx, n.ty);
            let miner = self.u(uid).team;
            for t in 0..self.seats() as u8 {
                if self.vis[t as usize][i] != 0 && (t == miner || self.enemies(t, miner)) {
                    let ore = self.factions[t as usize].ore;
                    self.toast(t, format!("A {ore} mine is mined out"), false);
                    if t == miner {
                        self.ping(t, n.x, n.y);
                    }
                }
            }
        }
    }

    /// Out of a mine where it went in; where that ground is no longer ground it may stand on (the tide came over it
    /// while the worker was inside, out of the sweep's reach), at the nearest that is.
    pub(crate) fn come_out(&mut self, uid: Id) {
        let (x, y, kind) = (self.u(uid).x, self.u(uid).y, self.u(uid).kind);
        let foot = self.foot(kind);
        let (tx, ty) = self.map.tile_of(x, y);
        if !self.map.passable(foot, tx, ty)
            && let Some((dx, dy)) = self.map.nearest_passable_to(foot, tx, ty, 8, (x, y))
        {
            let u = self.um(uid);
            u.x = dx as f64 * TILE + 16.0;
            u.y = dy as f64 * TILE + 16.0;
            u.path = None;
        }
    }

    /// A worker on its round coming to its mine or a drop-off (`target`): there once it touches it (`approach_settled`),
    /// or once held up near it by a crowd (`crowded_at_work`), as near as the crowd there lets it (a move's
    /// `crowded_out`). Else units holding along its side, or idle ones the round itself pushes against it (straight in,
    /// never aside), freeze the round for good: before Dec 15, two starting workers stopped on their way left the other
    /// two carrying gold that never came in.
    fn reach_work(&mut self, uid: Id, target: Geo, dt: f64) -> bool {
        let reach = self.u(uid).r + 6.0;
        let there = self.approach_settled(uid, target, reach, SETTLE, dt)
            || self.crowded_at_work(uid, target, reach, dt);
        if there {
            let u = self.um(uid);
            u.path = None;
            u.stuck = 0.0;
            u.anchor = (u.x, u.y);
        }
        there
    }

    /// Whether a worker short of `reach` of its work is held up there by units, not by the ground: on its way (a route,
    /// if only the last straight step), it has made no way for `WORK_PATIENCE` (`count_stuck`; not counted while it
    /// waits for a route or has none) within two bodies of touching it, and the straight way from where it stands to a
    /// point `reach` out from where it would touch is ground it may walk (`los`: a sliver of rock or a strip of deep
    /// water between is a wall, not a crowd).
    fn crowded_at_work(&mut self, uid: Id, target: Geo, reach: f64, dt: f64) -> bool {
        if self.u(uid).path.is_none() {
            return false;
        }
        self.count_stuck(uid, dt);
        let u = self.u(uid);
        let edge = target.edge_dist(u.x, u.y);
        if u.stuck <= WORK_PATIENCE || edge > reach + 4.0 * u.r {
            return false;
        }
        // (the point `reach` out from where it would touch, on its line in: a building's side is the aim point itself,
        // a round target's lies its radius out from the center)
        let (ax, ay) = target.aim_point(u.x, u.y);
        let d = dist(u.x, u.y, ax, ay);
        let out = d - edge + reach;
        let to = Pt {
            x: ax + (u.x - ax) / d * out,
            y: ay + (u.y - ay) / d * out,
        };
        los(&self.map, self.foot(u.kind), Pt { x: u.x, y: u.y }, to)
    }

    /// Carrying a load to the nearest drop-off (idle without one), then back to the mine. The load banks with the
    /// seat's income multiplier (`bonus_load`).
    fn gather_return(&mut self, uid: Id, node: Id, timer: f64, dt: f64) {
        let (ux, uy, team) = {
            let u = self.u(uid);
            (u.x, u.y, u.team)
        };
        let Some(drop) = self.nearest_dropoff(team, ux, uy) else {
            self.set_idle(uid);
            return;
        };
        if self.reach_work(uid, drop, dt) {
            let income = self.income_of(team);
            let gain = self.bonus_load(team, self.u(uid).carry, income);
            let u = self.um(uid);
            u.carry = 0;
            u.task = Task::Gather {
                node,
                phase: Phase::Go,
                timer,
            };
            self.res[team as usize][0] += gain;
            self.ledger[team as usize].mined[0] += gain as i64;
            self.sfx(team, "coin");
        }
    }
}
