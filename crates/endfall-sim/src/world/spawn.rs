//! Making units and buildings, and units leaving a production building.

use super::*;

impl World {
    /// A building is gone (destroyed or cancelled): its tiles are free again.
    pub(crate) fn clear_footprint(&mut self, b: &Bldg) {
        for y in 0..b.h {
            for x in 0..b.w {
                let i = self.map.idx(b.tx + x, b.ty + y);
                self.map.occ[i] = 0;
            }
        }
        self.terrain_changed();
    }

    /// Which way a new unit of `team` faces: towards the map's center from its start (two starts: seat 0 east, the
    /// rest west, as always).
    fn home_face(&self, team: u8) -> f64 {
        match self.map.bases.get(team as usize) {
            Some(&(bx, by)) if self.map.bases.len() > 2 => {
                let (cx, cy) = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
                jsmath::atan2(self.map.wh() / 2.0 - cy, self.map.ww() / 2.0 - cx)
            }
            _ if team != 0 => PI,
            _ => 0.0,
        }
    }

    // ---- entities ----
    pub fn make_unit(&mut self, kind: UnitKind, team: u8, x: f64, y: f64) -> Id {
        let d = kind.def();
        let id = self.next_id;
        self.next_id += 1;
        self.units.push(Unit {
            id,
            kind,
            team,
            x,
            y,
            hp: d.hp,
            maxhp: d.hp,
            sh: d.shields,
            maxsh: d.shields,
            hit_at: f64::NEG_INFINITY,
            struck: f64::NEG_INFINITY,
            combat_tick: self.tick,
            repair_debt: [0.0; 2],
            told: f64::NEG_INFINITY,
            gather_told: f64::NEG_INFINITY,
            manual_mine: false,
            r: d.r,
            task: Task::Idle,
            finished_site: None,
            path: None,
            cd: 0.0,
            face: self.home_face(team),
            carry: 0,
            last_node: None,
            repath: 0.0,
            flash: 0.0,
            aggro_cd: 0.0,
            stuck: 0.0,
            anchor: (x, y),
            no_build_until: 0.0,
            heal_fx: 0.0,
            healed_at: u32::MAX,
            ab_cd: [0.0; ABILITY_SLOTS],
            mode: None,
            swap: 0.0,
            stun: 0.0,
            pace: None,
        });
        id
    }

    pub fn make_building(&mut self, kind: BldgKind, team: u8, tx: i32, ty: i32, done: bool) -> Id {
        let d = kind.def();
        let id = self.next_id;
        self.next_id += 1;
        let b = Bldg {
            id,
            kind,
            team,
            tx,
            ty,
            w: d.w,
            h: d.h,
            x: (tx as f64 + d.w as f64 / 2.0) * TILE,
            y: (ty as f64 + d.h as f64 / 2.0) * TILE,
            hp: if done { d.hp } else { (d.hp * 0.1).max(10.0) },
            maxhp: d.hp,
            sh: d.shields, // a site is shielded from the start
            maxsh: d.shields,
            hit_at: f64::NEG_INFINITY,
            progress: if done { 1.0 } else { 0.0 },
            done,
            queue: Vec::new(),
            prog: 0.0,
            rally: None,
            manual_rally: false,
            duty_site: false,
            duty_training: false,
            cd: 0.0,
            flash: 0.0,
            r: d.w.max(d.h) as f64 * TILE / 2.0,
            aim: 0.0,
            research: None,
            repair_debt: [0.0, 0.0],
            earned: 0.0,
        };
        for y in 0..d.h {
            for x in 0..d.w {
                let i = self.map.idx(tx + x, ty + y);
                self.map.occ[i] = id as i32;
            }
        }
        self.terrain_changed();
        // Nudge units standing in the footprint.
        for k in 0..self.units.len() {
            let (tx2, ty2) = (
                jsmath::to_i32(self.units[k].x / TILE),
                jsmath::to_i32(self.units[k].y / TILE),
            );
            if !self.units[k].kind.def().air
                && tx2 >= tx
                && tx2 < tx + d.w
                && ty2 >= ty
                && ty2 < ty + d.h
                && let Some(f) = self.map.nearest_passable_to(
                    self.foot(self.units[k].kind),
                    tx2,
                    ty2,
                    4,
                    (self.units[k].x, self.units[k].y),
                )
            {
                // (several land on one point; separate() parts them, see the zero-distance case there)
                self.units[k].x = f.0 as f64 * TILE + 16.0;
                self.units[k].y = f.1 as f64 * TILE + 16.0;
            }
        }
        self.bldgs.push(b);
        if d.hq {
            self.default_rally(id);
        }
        self.recalc_supply(team);
        self.refresh_radio(false); // (a finished source: range at once)
        id
    }

    /// A headquarters' rally point from the start (Stelian, Nov 27): on its nearest gold mine (by distance between
    /// centers, ties on the mine's id), so its new workers go mining by themselves (`spawn_from`); none on a map with
    /// no mine left. Its player may set it elsewhere, or clear it (`set_rally` on the building itself).
    fn default_rally(&mut self, bid: Id) {
        let Some((bx, by)) = self.bldg(bid).map(|b| (b.x, b.y)) else {
            return;
        };
        let mine = self
            .map
            .nodes
            .iter()
            .filter(|n| !n.vent && n.amount > 0)
            .min_by(|p, q| {
                dist(p.x, p.y, bx, by)
                    .total_cmp(&dist(q.x, q.y, bx, by))
                    .then(p.id.cmp(&q.id))
            })
            .map(|n| (n.id, n.x, n.y));
        if let Some((n, x, y)) = mine {
            self.set_rally(bid, x, y, Some(n));
        }
    }

    /// A new unit from a building, stepping out beside it.
    pub(crate) fn spawn_from(&mut self, bid: Id, kind: UnitKind) -> Id {
        let b = self.bldg(bid).unwrap().clone();
        let f = self.exit_tile(&b, kind);
        let (x, y) = (f.0 as f64 * TILE + 16.0, f.1 as f64 * TILE + 16.0);
        let u = self.make_unit(kind, b.team, x, y);
        self.stats[b.team as usize].built += 1;
        self.sfx(b.team, "ready");
        // A new worker waits where it stepped out, or walks to its rally point; a rally on a gold mine (a
        // headquarters' from the start, `default_rally`) sets it mining there (Stelian, Nov 27: before, it waited beside
        // the mine for an order). Only as it comes out: a worker idle after any other order waits for the next.
        if let Some(rl) = b.rally {
            match rl.node {
                // (a mine run dry since: the gather update retargets from there, as for any worker)
                Some(n) if kind.def().worker => {
                    self.start_gather(u, n);
                    self.um(u).manual_mine = b.manual_rally;
                }
                _ => self.move_to(u, rl.x, rl.y),
            }
        }
        self.recalc_supply(b.team);
        u
    }

    /// Whether a unit of the layer (flyers or walkers) already stands on tile (x, y).
    fn crowded(&self, x: i32, y: i32, air: bool) -> bool {
        let (cx, cy) = (x as f64 * TILE + 16.0, y as f64 * TILE + 16.0);
        self.units
            .iter()
            .any(|u| u.kind.def().air == air && dist(u.x, u.y, cx, cy) < 22.0)
    }

    /// The free tile around the building a new unit steps out onto: an uncrowded one if there is any (so a batch
    /// stands side by side instead of on one spot), nearest the building, towards the rally point (or the far side of
    /// the map, or its center with more than two starts). With more than two starts it steps out on the building's
    /// front, the south side facing the camera, so it is seen leaving (Stelian, Nov 15): a free tile south of the
    /// building, if any in reach, before any other, then the rule above among them; it walks to its rally from there.
    fn exit_tile(&self, b: &Bldg, kind: UnitKind) -> (i32, i32) {
        let air = kind.def().air;
        // (two starts keep their old side, seat 0 south and the rest north: the goldens pin it)
        let front = self.map.bases.len() > 2;
        let rf = match b.rally {
            Some(rl) => (rl.x, rl.y),
            // (more than two starts: the map's center; two: seat 0 south, the rest north, as always)
            None if self.map.bases.len() > 2 => (self.map.ww() / 2.0, self.map.wh() / 2.0),
            None => (
                b.x,
                b.y + self.map.wh() * if b.team != 0 { -1.0 } else { 1.0 },
            ),
        };
        // (crowded, off the front, ring, distance to the rally side, clockwise of the line from the building to it,
        // along that line, y, x): compared in that order, smaller better but the side and the along (higher better).
        // From tile centers, so a half turn of the map (the starts' symmetry) gives the turned choice
        // (`Map::nearest_passable_to`'s rule).
        let (bx, by) = (b.x, b.y);
        type Spot = (bool, bool, i32, f64, f64, f64, i32, i32);
        let mut best: Option<Spot> = None;
        for r in 0..4 {
            for y in (b.ty - r - 1)..=(b.ty + b.h + r) {
                for x in (b.tx - r - 1)..=(b.tx + b.w + r) {
                    let inner =
                        x >= b.tx - r && x < b.tx + b.w + r && y >= b.ty - r && y < b.ty + b.h + r;
                    // (only the ring r tiles out, and ground the new unit may stand on: a flyer any open tile)
                    let open = if air {
                        !self.map.blocked(x, y)
                    } else {
                        self.map.passable(self.foot(kind), x, y)
                    };
                    if inner || !open {
                        continue;
                    }
                    let (tcx, tcy) = (x as f64 * TILE + 16.0, y as f64 * TILE + 16.0);
                    let (ux, uy) = (rf.0 - bx, rf.1 - by);
                    let side = ux * (tcy - by) - uy * (tcx - bx);
                    let along = ux * (tcx - bx) + uy * (tcy - by);
                    let key = (
                        self.crowded(x, y, air),
                        front && y < b.ty + b.h,
                        r,
                        dist(tcx, tcy, rf.0, rf.1),
                        side,
                        along,
                        y,
                        x,
                    );
                    if best.is_none_or(|k| {
                        (key.0, key.1, key.2)
                            .cmp(&(k.0, k.1, k.2))
                            .then(fcmp(key.3, k.3))
                            .then(fcmp(k.4, key.4))
                            .then(fcmp(k.5, key.5))
                            .then((key.6, key.7).cmp(&(k.6, k.7)))
                            .is_lt()
                    }) {
                        best = Some(key);
                    }
                }
            }
        }
        best.map_or((b.tx, b.ty + b.h), |k| (k.7, k.6))
    }
}

/// Two keys of `exit_tile` compared: a NaN (never, now a rally point is kept on the map: `set_rally`) ties instead of
/// panicking, and -0 ties with 0 as it always did (`total_cmp` would part them, and move the goldens).
fn fcmp(a: f64, b: f64) -> std::cmp::Ordering {
    a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal)
}
