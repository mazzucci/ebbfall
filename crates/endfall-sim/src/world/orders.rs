//! Orders (what the Game API and the AI ask for) and the rules that accept or refuse them: placing, paying, training, research, rally points.

use super::*;
use crate::data::radio::needs_area;
use std::cmp::Ordering;

impl World {
    pub fn can_place(&self, kind: BldgKind, tx: i32, ty: i32, team: u8) -> bool {
        self.place_refusal(kind, tx, ty, team).is_none()
    }

    /// Why `kind` cannot go up with its top-left tile at (tx, ty) for `team`, or None where it can: the one placement
    /// check, which the order (`place_building`), the AI (`can_place`) and the client's ghost (`Game::place_refusal`)
    /// all read. Unexplored ground is said first, so a refusal tells nothing about what lies under the black.
    pub fn place_refusal(&self, kind: BldgKind, tx: i32, ty: i32, team: u8) -> Option<Refusal> {
        let d = kind.def();
        if !self.factions[team as usize].builds(kind) {
            return Some(Refusal::OtherPeople);
        }
        if !self.map.in_map(tx, ty) || !self.map.in_map(tx + d.w - 1, ty + d.h - 1) {
            return Some(Refusal::OffMap);
        }
        let tiles = || (ty..ty + d.h).flat_map(move |y| (tx..tx + d.w).map(move |x| (x, y)));
        let explored = |(x, y): (i32, i32)| self.explored[team as usize][self.map.idx(x, y)] != 0;
        if !self.is_ai(team) && !tiles().all(explored) {
            return Some(Refusal::Unexplored);
        }
        if !tiles().all(|(x, y)| self.builds_on(team, x, y)) {
            return Some(Refusal::Water); // (not this people's ground)
        }
        for (x, y) in tiles() {
            let i = self.map.idx(x, y);
            if self.map.rock[i] != 0 {
                return Some(Refusal::Rock);
            }
            match self.map.occ[i] {
                0 => {}
                o if o < 0 => return Some(Refusal::Mine),
                _ => return Some(Refusal::Building),
            }
        }
        // The ring round it: no building right against a gold mine (its workers need the room), and a headquarters
        // `HQ_MINE_GAP` tiles of ground from any (Stelian, Nov 15: no Data center in the middle of a ring of mines, and
        // every base works its mine at the walk a start's own has: the generator keeps the same gap).
        let r = if d.hq { HQ_MINE_GAP } else { 1 };
        for y in -r..d.h + r {
            for x in -r..d.w + r {
                let (xx, yy) = (tx + x, ty + y);
                let edge = x < 0 || y < 0 || x >= d.w || y >= d.h;
                if edge && self.map.in_map(xx, yy) && self.map.occ[self.map.idx(xx, yy)] < 0 {
                    return Some(if d.hq {
                        Refusal::NearMineHq
                    } else {
                        Refusal::NearMine
                    });
                }
            }
        }
        // A headquarters keeps `HQ_SPACING` from the seat's own others, standing or going up (Stelian, Nov 14: no stacked
        // headquarters multiplying the per-headquarters caps; an ally's do not count, a destroyed one is gone).
        if d.hq && self.near_own_hq(team, kind, tx, ty) {
            return Some(Refusal::NearBase);
        }
        // An Expedition building goes up only inside its side's area (a Data center's, an ally's too), its center by
        // exact distance (`in_area`); the Data center and the Uplink anywhere (Stelian, Nov 15; an Uplink's signal
        // places nothing since Nov 27). Placing only: nothing goes offline when the area is lost.
        if needs_area(self.factions[team as usize].hq, kind)
            && !self.in_area(
                team,
                (tx as f64 + d.w as f64 / 2.0) * TILE,
                (ty as f64 + d.h as f64 / 2.0) * TILE,
            )
        {
            return Some(Refusal::Area);
        }
        None
    }

    /// Whether a headquarters of `kind` at (tx, ty) would stand within `HQ_SPACING` tiles (center to center) of one of
    /// `team`'s own headquarters, standing or going up.
    pub fn near_own_hq(&self, team: u8, kind: BldgKind, tx: i32, ty: i32) -> bool {
        let d = kind.def();
        let (cx, cy) = (tx as f64 + d.w as f64 / 2.0, ty as f64 + d.h as f64 / 2.0);
        self.bldgs.iter().any(|b| {
            let bd = b.kind.def();
            b.team == team
                && bd.hq
                && jsmath::hypot(
                    b.tx as f64 + bd.w as f64 / 2.0 - cx,
                    b.ty as f64 + bd.h as f64 / 2.0 - cy,
                ) < HQ_SPACING
        })
    }

    /// Whether `team` may build on tile (x, y)'s ground: its builders' class decides. A Walk builder (both peoples') on
    /// land only, an Amph builder (none since the re-theme) on land and shallows; nobody in deep water. With the tide,
    /// against the level that matters: a Walk builder on what is land at high water (it stays dry), an Amph builder on
    /// what is at most shallow at low water (every such building can be reached on foot at some low tide).
    pub fn builds_on(&self, team: u8, x: i32, y: i32) -> bool {
        let amph = self.factions[team as usize].worker.def().mv == Move::Amph;
        let water = match (&self.tide, amph) {
            (None, _) => self.water,
            (Some(_), false) => WATER_HIGH,
            (Some(_), true) => WATER_LOW,
        };
        match self.map.ground(x, y, water) {
            Ground::Land => true,
            Ground::Shallow => self.factions[team as usize].worker.def().mv == Move::Amph,
            Ground::Deep => false,
        }
    }

    /// Whether `team` has what `kind` needs: its building (`req`) finished.
    pub fn has_req(&self, team: u8, kind: BldgKind) -> bool {
        kind.def().req.is_none_or(|r| {
            self.bldgs
                .iter()
                .any(|b| b.team == team && b.kind == r && b.done)
        })
    }

    /// What a refusal for want of `kind`'s requirement says.
    pub fn req_message(kind: BldgKind) -> String {
        format!("Requires {}", kind.def().req.map_or("", |r| r.def().name))
    }

    /// Whether `team` has a finished building of `kind`.
    pub fn has_bldg(&self, team: u8, kind: BldgKind) -> bool {
        self.bldgs
            .iter()
            .any(|b| b.team == team && b.kind == kind && b.done)
    }
    /// Whether `team` has room for another `kind` under its per-headquarters rule (`BldgDef::per_hq`: one Market a
    /// finished Castle, five Wind turbines a finished Data center, sites counted), or the kind has no such rule.
    pub fn hq_room(&self, team: u8, kind: BldgKind) -> bool {
        let per = kind.def().per_hq;
        if per <= 0 {
            return true;
        }
        let count = |f: &dyn Fn(&Bldg) -> bool| {
            self.bldgs.iter().filter(|b| b.team == team && f(b)).count() as i32
        };
        count(&|b| b.kind == kind) < per * count(&|b| b.kind.def().hq && b.done)
    }
    pub fn can_afford(&self, team: u8, cost: [i32; 2]) -> bool {
        self.res[team as usize][0] >= cost[0] && self.res[team as usize][1] >= cost[1]
    }
    pub(crate) fn pay(&mut self, team: u8, cost: [i32; 2], sign: i32) {
        self.res[team as usize][0] += sign * cost[0];
        self.res[team as usize][1] += sign * cost[1];
        let spent = &mut self.ledger[team as usize].spent;
        spent[0] -= (sign * cost[0]) as i64;
        spent[1] -= (sign * cost[1]) as i64;
    }

    /// Queue a unit at a building; Err carries the message to show.
    pub fn queue_unit(&mut self, bid: Id, kind: UnitKind) -> Result<(), String> {
        let Some(b) = self.bldg(bid) else {
            return Err("Gone".into());
        };
        let (team, qlen) = (b.team, b.queue.len());
        if !b.done || !b.kind.def().trains.contains(&kind) {
            return Err(format!("{} cannot train that", b.kind.def().name));
        }
        let d = kind.def();
        if let Some(r) = d.req
            && !self
                .bldgs
                .iter()
                .any(|o| o.team == team && o.kind == r && o.done)
        {
            return Err(format!("Requires {}", r.def().name));
        }
        if qlen >= crate::data::QUEUE_MAX {
            return Err("Queue is full".into());
        }
        let cost = self.unit_cost(team, kind);
        if !self.can_afford(team, cost) {
            return Err(self.factions[team as usize].not_enough());
        }
        let [used, cap] = self.sup(team);
        if used + self.takes(team, kind) > cap {
            return Err(self.sup_full(team));
        }
        self.pay(team, cost, -1);
        self.bm(bid)
            .unwrap()
            .queue
            .push(QueuedUnit { kind, paid: cost });
        self.recalc_supply(team);
        Ok(())
    }

    /// What a refusal for want of places says. At the maximum (`sup_max`) another building adds nothing: it says so
    /// rather than send the player to build one.
    fn sup_full(&self, team: u8) -> String {
        let (cap, max) = (self.sup(team)[1], self.sup_max(team));
        let f = self.factions[team as usize];
        match (f.grid, cap >= max) {
            // (the Expedition's grid: it has no population)
            (true, true) => "Grid at maximum.".into(),
            (true, false) => format!("Not enough grid: build a {}.", f.supply.def().name),
            (false, true) => format!("Population at its limit ({max}): no more until some fall"),
            (false, false) => format!("Population full. Build a {}.", f.supply.def().label()),
        }
    }

    pub fn cancel_queue(&mut self, bid: Id, i: usize) {
        let Some(b) = self.bm(bid) else { return };
        if i >= b.queue.len() {
            return;
        }
        let entry = b.queue.remove(i);
        if i == 0 {
            b.duty_training = false;
            b.prog = 0.0;
        }
        let team = b.team;
        self.pay(team, entry.paid, 1);
        self.sfx(team, "select");
        self.recalc_supply(team);
    }

    /// Start researching the next level of `up` at a finished Foundry; Err carries the message to show.
    pub fn start_research(&mut self, bid: Id, up: Upgrade) -> Result<(), String> {
        let Some(b) = self.bldg(bid) else {
            return Err("Gone".into());
        };
        let team = b.team;
        if !b.kind.def().researches.contains(&up) || !b.done {
            let f = self.factions[team as usize];
            let at: Vec<&str> = f
                .build_basic
                .iter()
                .chain(f.build_advanced)
                .filter(|k| k.def().researches.contains(&up))
                .map(|k| k.def().name)
                .collect();
            // (a retired tech, Entrenching, is offered nowhere)
            return Err(if at.is_empty() {
                format!("Cannot research {}", up.def().name)
            } else {
                format!("Research happens at a finished {}", at.join(" or "))
            });
        }
        if b.research.is_some() {
            return Err("Already researching here".into());
        }
        if let Some(r) = up.def().req
            && !self.has_bldg(team, r)
        {
            return Err(format!("Requires {}", r.def().name));
        }
        let level = self.upgrades[team as usize][up.index()] + 1;
        if level > up.levels() {
            return Err(format!("{} is fully upgraded", up.def().name));
        }
        if self
            .bldgs
            .iter()
            .any(|o| o.team == team && o.research.is_some_and(|(u, _)| u == up))
        {
            return Err(format!("{} is already being researched", up.def().name));
        }
        let cost = up.cost(level);
        if !self.can_afford(team, cost) {
            return Err(self.factions[team as usize].not_enough());
        }
        self.pay(team, cost, -1);
        self.bm(bid).unwrap().research = Some((up, 0.0));
        Ok(())
    }

    /// Stop the research at a building, refunding it in full.
    pub fn cancel_research(&mut self, bid: Id) {
        let Some(b) = self.bm(bid) else { return };
        let Some((up, _)) = b.research.take() else {
            return;
        };
        let team = b.team;
        let level = self.upgrades[team as usize][up.index()] + 1;
        self.pay(team, up.cost(level), 1);
    }

    /// A building's rally point, kept on the map (an order may carry any finite number: a point far off it would make
    /// NaN of the new units' way out, `exit_tile`); on a gold mine, its new workers mine there. A point on the building
    /// itself clears it (its new units then wait beside it).
    pub fn set_rally(&mut self, bid: Id, x: f64, y: f64, node: Option<Id>) {
        let node = node.filter(|&n| self.map.node(n).is_some());
        let (x, y) = (self.map.clamp_x(x), self.map.clamp_y(y));
        if let Some(b) = self.bm(bid)
            && !b.kind.def().trains.is_empty()
        {
            let on_itself = node.is_none()
                && x >= b.tx as f64 * TILE
                && x < (b.tx + b.w) as f64 * TILE
                && y >= b.ty as f64 * TILE
                && y < (b.ty + b.h) as f64 * TILE;
            b.rally = (!on_itself).then_some(Rally { x, y, node });
        }
    }

    pub(crate) fn release_mine(&mut self, uid: Id) {
        if let Task::Gather {
            node,
            phase: Phase::Mine,
            ..
        } = self.u(uid).task
            && let Some(n) = self.map.node_mut(node)
        {
            n.miners -= 1;
            self.come_out(uid);
        }
    }

    /// A unit takes a new task: it forgets its old route (the next is planned at once) and a builder's stuck timer.
    /// Every order goes through here, so a new kind of order cannot forget a reset.
    pub(crate) fn set_task(&mut self, uid: Id, task: Task) {
        let u = self.um(uid);
        if !matches!(task, Task::Gather { .. }) {
            u.manual_mine = false;
        }
        u.task = task;
        u.finished_site = None;
        u.pace = None; // (a group order sets it again after)
        u.path = None;
        u.repath = 0.0;
        u.stuck = 0.0;
        u.anchor = (u.x, u.y);
    }

    pub fn move_to(&mut self, uid: Id, x: f64, y: f64) {
        self.release_mine(uid);
        self.pack_up_to_move(uid);
        self.set_task(uid, Task::Move { x, y });
        self.path_to(uid, x, y);
    }
    pub fn attack_move(&mut self, uid: Id, x: f64, y: f64) {
        self.release_mine(uid);
        self.pack_up_to_move(uid);
        self.set_task(uid, Task::AMove { x, y, rejoin: None });
        self.path_to(uid, x, y);
    }
    /// Back to (ax, ay), where the march left its route for a chase now let go, then on to (x, y) (combat.rs
    /// `let_go`).
    pub(crate) fn rejoin_march(&mut self, uid: Id, x: f64, y: f64, ax: f64, ay: f64) {
        self.pack_up_to_move(uid);
        self.set_task(
            uid,
            Task::AMove {
                x,
                y,
                rejoin: Some((ax, ay)),
            },
        );
        self.path_to(uid, ax, ay);
    }
    pub fn attack_ent(&mut self, uid: Id, target: Id) {
        if self
            .team_of(target)
            .is_none_or(|t| !self.enemies(t, self.u(uid).team))
            || !self.can_hit(uid, target)
        {
            return;
        }
        self.release_mine(uid);
        // An attack order means going there; a deployed siege gun stays set up for a target it can shell from here,
        // and for one inside its blind ring it holds (packing up to drive away is the player's call).
        match self.deployed_reach(uid, target) {
            Some(Ordering::Less) => {
                self.set_task(uid, Task::Hold);
                return;
            }
            Some(Ordering::Equal) => {}
            _ => self.pack_up_to_move(uid),
        }
        self.set_task(uid, Task::Attack { target, back: None });
    }
    /// Where `target` lies for `uid` if that is a deployed siege gun: inside its blind ring (Less), between the ring
    /// and its reach and seen by its side (Equal), or beyond (Greater, unseen too); None for any other unit.
    fn deployed_reach(&self, uid: Id, target: Id) -> Option<Ordering> {
        let u = self.u(uid);
        if u.mode.is_none() || !u.kind.siege() {
            return None;
        }
        let c = self.live(uid);
        let reach = c.siege.unwrap_or(0.0);
        let d = self.geo(target)?.edge_dist(u.x, u.y);
        Some(if d < c.min {
            Ordering::Less
        } else if d < reach && self.seen_by(u.team, target) {
            Ordering::Equal
        } else {
            Ordering::Greater
        })
    }
    pub fn stop_unit(&mut self, uid: Id) {
        self.release_mine(uid);
        // A deployed unit stays deployed: it holds (idle, it would chase what it cannot reach).
        let t = if self.u(uid).mode.is_some() {
            Task::Hold
        } else {
            Task::Idle
        };
        self.set_task(uid, t);
    }
    pub fn hold_unit(&mut self, uid: Id) {
        self.release_mine(uid);
        self.set_task(uid, Task::Hold);
    }

    /// Returns whether the order took effect (refused for non-harvesters).
    pub fn start_gather(&mut self, uid: Id, node: Id) -> bool {
        let u = self.u(uid);
        if !u.kind.def().worker {
            return false;
        }
        // A node that is gone was a depleted field; the gather update retargets from there.
        self.release_mine(uid);
        let u = self.um(uid);
        u.last_node = Some(node);
        let phase = if u.carry != 0 {
            Phase::Return
        } else {
            Phase::Go
        };
        self.set_task(
            uid,
            Task::Gather {
                node,
                phase,
                timer: 0.0,
            },
        );
        true
    }

    /// Whether `uid` may work on building `b`: a harvester of the same team, and the building is unfinished.
    pub fn can_build(&self, uid: Id, b: Id) -> bool {
        match (self.unit(uid), self.bldg(b)) {
            (Some(u), Some(bd)) => u.kind.def().worker && u.team == bd.team && !bd.done,
            _ => false,
        }
    }

    /// Buildings accept a worker from anywhere. A machine must be parked beside the worker.
    pub fn can_repair(&self, uid: Id, target: Id) -> bool {
        let Some(u) = self.unit(uid) else {
            return false;
        };
        if !u.kind.def().worker || !self.factions[u.team as usize].repairs {
            return false;
        }
        if let Some(m) = self.unit(target) {
            return uid != target
                && !u.inside()
                && self.allies(u.team, m.team)
                && m.parked_machine()
                && m.hp < m.maxhp
                && dist(u.x, u.y, m.x, m.y) <= u.r + m.r + 8.0 + SETTLE;
        }
        self.bldg(target)
            .is_some_and(|b| u.team == b.team && b.done && b.maxhp - b.hp >= 1.0)
    }

    pub fn start_repair(&mut self, uid: Id, b: Id) -> bool {
        if !self.can_repair(uid, b) {
            return false;
        }
        self.release_mine(uid);
        self.set_task(uid, Task::Repair { b });
        true
    }

    /// Send a harvester to work on an unfinished building of its team; other requests are ignored.
    pub fn start_build(&mut self, uid: Id, b: Id) -> bool {
        if !self.can_build(uid, b) {
            return false;
        }
        self.release_mine(uid);
        self.set_task(uid, Task::Build { b });
        true
    }

    /// The common Build order, including its structured refusal for a standing order.
    pub(super) fn assign_builder(&mut self, seat: u8, unit: Id, bldg: Id) -> Result<(), Waiting> {
        if self
            .unit(unit)
            .is_none_or(|u| u.team != seat || !u.kind.def().worker)
        {
            return Err(Waiting::NoBuilderFree);
        }
        self.start_build(unit, bldg)
            .then_some(())
            .ok_or(Waiting::NeedsPrerequisite)
    }

    /// Whether `team` may place another `kind` under the one-a-seat rule (`BldgDef::single`, the Portal: none of its
    /// kind standing or going up), or the kind has no such rule.
    pub fn single_room(&self, team: u8, kind: BldgKind) -> bool {
        !kind.def().single || !self.bldgs.iter().any(|b| b.team == team && b.kind == kind)
    }

    /// Cancel an unfinished building: it is removed and 75% of its cost comes back.
    pub fn cancel_construction(&mut self, bid: Id) -> bool {
        let Some(i) = self.bi(bid).filter(|&i| !self.bldgs[i].done) else {
            return false;
        };
        let b = self.bldgs.remove(i);
        self.clear_footprint(&b);
        self.ledger[b.team as usize].cancelled[b.kind.index()] += 1;
        let cost = b.kind.def().cost;
        self.pay(b.team, [cost[0] * 3 / 4, cost[1] * 3 / 4], 1);
        let crew: Vec<Id> = self
            .units
            .iter()
            .filter(|u| u.task == (Task::Build { b: bid }))
            .map(|u| u.id)
            .collect();
        for u in crew {
            self.set_task(u, Task::Idle);
        }
        self.toast(b.team, format!("{} canceled", b.kind.def().name), false);
        self.recalc_supply(b.team);
        self.check_end();
        true
    }

    /// Place and pay for a building; Err carries the message to show.
    pub fn place_building(
        &mut self,
        team: u8,
        kind: BldgKind,
        tx: i32,
        ty: i32,
        builder: Option<Id>,
    ) -> Result<Id, String> {
        let d = kind.def();
        if let Some(why) = self.place_refusal(kind, tx, ty, team) {
            return Err(why.message().into());
        }
        if !self.has_req(team, kind) {
            return Err(Self::req_message(kind));
        }
        if !self.hq_room(team, kind) {
            let hq = self.factions[team as usize].hq.def().name;
            return Err(match d.per_hq {
                1 => format!("One {} per {hq}", d.name),
                // (the Wind turbine: what is reached, never a hint to build another Data center; Stelian, Nov 14)
                n => format!(
                    "Maximum of {n} {}s per {hq} reached.",
                    d.label().to_lowercase()
                ),
            });
        }
        if !self.single_room(team, kind) {
            return Err(format!("Only one {}.", d.name));
        }
        if !self.can_afford(team, d.cost) {
            return Err(self.factions[team as usize].not_enough());
        }
        self.pay(team, d.cost, -1);
        let b = self.make_building(kind, team, tx, ty, false);
        if let Some(h) = builder {
            self.start_build(h, b);
        }
        for u in self.units.iter_mut() {
            if u.team == team && u.path.is_some() {
                u.repath = u.repath.min(0.1);
            }
        }
        Ok(b)
    }

    /// Spread a group around a point in a loose square.
    pub fn formation(&mut self, ids: &[Id], x: f64, y: f64) {
        let mut us: Vec<(f64, Id)> = ids
            .iter()
            .filter_map(|&id| self.unit(id).map(|u| (u.x, u.id)))
            .collect();
        let n = us.len();
        if n == 0 {
            return;
        }
        let cols = (n as f64).sqrt().ceil();
        let sp = 28.0;
        us.sort_by(|p, q| p.0.total_cmp(&q.0).then(p.1.cmp(&q.1)));
        for (i, &(_, id)) in us.iter().enumerate() {
            let i = i as f64;
            let ox = (i % cols - (cols - 1.0) / 2.0) * sp;
            let oy = ((i / cols).floor() - ((n as f64 / cols).ceil() - 1.0) / 2.0) * sp;
            self.move_to(
                id,
                clamp(x + ox, 16.0, self.map.ww() - 16.0),
                clamp(y + oy, 16.0, self.map.wh() - 16.0),
            );
        }
        let ids: Vec<Id> = us.iter().map(|&(_, id)| id).collect();
        self.set_pace(&ids);
    }

    /// Attack-move for a group: every unit to the point, at the pace of the slowest (healers a little slower still,
    /// so they trail the fighters instead of leading them in).
    pub fn attack_move_group(&mut self, ids: &[Id], x: f64, y: f64) {
        for &id in ids {
            self.attack_move(id, x, y);
        }
        self.set_pace(ids);
    }

    /// Marching pace for a group given one order: its slowest member's speed (healers at 90% of it), flyers and
    /// walkers each by their own (flyers go straight while walkers path round, so they cannot march together). A
    /// unit alone in its layer keeps its own speed. Fixed at the order (a fight keeps it: see `resume_back`).
    fn set_pace(&mut self, ids: &[Id]) {
        for air in [false, true] {
            let mut layer: Vec<Id> = ids
                .iter()
                .copied()
                .filter(|&id| self.unit(id).is_some_and(|u| u.kind.def().air == air))
                .collect();
            layer.sort_unstable();
            layer.dedup();
            if layer.len() < 2 {
                continue;
            }
            let slowest = layer
                .iter()
                .map(|&id| self.base_speed(id))
                .fold(f64::INFINITY, f64::min);
            for id in layer {
                let d = self.u(id).kind.def();
                let healer = d.heal > 0.0 && d.weapon.is_none();
                self.um(id).pace = Some(if healer { slowest * 0.9 } else { slowest });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::data::*;
    use crate::world::{Task, World};

    #[test]
    fn a_fight_lifts_the_marching_pace() {
        let mut w = World::new(5, 1);
        let t = w.make_unit(UnitKind::Trooper, PLAYER, 600.0, 900.0);
        let v = w.make_unit(UnitKind::SiegeTank, PLAYER, 600.0, 940.0);
        w.attack_move_group(&[t, v], 1200.0, 900.0);
        assert_eq!(w.live_speed(t), 62.0, "on the march: the Cannon's pace");
        w.um(t).task = Task::Attack {
            target: v,
            back: None,
        };
        assert_eq!(w.live_speed(t), 99.0, "in a fight: its own speed");
    }
}
