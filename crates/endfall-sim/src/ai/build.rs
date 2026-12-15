//! The AI's build order and expansion: what to build next, where, and by whom; tending its sites.

use super::army::CAP_SLACK;
use super::*;

/// Unspent gold the AI counts as piling up (it then adds a factory).
const SHARD_FLOAT: i32 = 400;

/// After placing a base, how long (s) before it takes another for a passive foe (`Diff::passive_expand`).
const PASSIVE_BASE_GAP: f64 = 90.0;
/// Gold left in the mines by its main below which the AI takes its natural now (`Diff::expands_when_dry`),
/// whatever the clock says (on barren maps the home field runs dry before the difficulty's time; later it could not
/// pay for it).
const HOME_LOW: i32 = 2000;
/// How far from its center the AI looks for room for a building (tiles), and how far once there is none nearer and
/// no second base to build by: a full main pocket must not hold its factories up until the natural stands (26, not
/// 22, since a main has two vents: a cramped one filled up sooner and the room left lay just past 22).
const ROOM: f64 = 15.0;
const ROOM_FAR: f64 = 26.0;
/// How far (tiles) from the middle of another start the AI keeps its far buildings: past that start's pocket.
const POCKET_ROOM: f64 = 16.0;
/// Its own ground units on a spot or its walkway ring from which a level that keeps clear of its crowds
/// (`Diff::clear_crowds`) passes the spot over.
pub(crate) const CROWD: usize = 3;

impl World {
    pub(crate) fn find_spot(&mut self, kind: BldgKind, cx: f64, cy: f64) -> Option<(i32, i32)> {
        self.find_spot_within(kind, cx, cy, 3.5, ROOM, &|_, _, _| true)
    }

    /// A spot for `kind` in rings from `from` to `room` tiles around (cx, cy), where `ok` also allows it.
    pub(crate) fn find_spot_within(
        &mut self,
        kind: BldgKind,
        cx: f64,
        cy: f64,
        from: f64,
        room: f64,
        ok: &dyn Fn(&World, i32, i32) -> bool,
    ) -> Option<(i32, i32)> {
        let angle = self.rnd() * PI * 2.0;
        self.spot_for(self.seat(), kind, (cx, cy), from..room, angle, ok)
    }

    pub(crate) fn spot_for(
        &self,
        seat: u8,
        kind: BldgKind,
        (cx, cy): (f64, f64),
        rings: std::ops::Range<f64>,
        a0: f64,
        ok: &dyn Fn(&World, i32, i32) -> bool,
    ) -> Option<(i32, i32)> {
        let d = kind.def();
        // (its own ground units, where it keeps clear of its crowds: `Diff::clear_crowds`)
        let crowd: Vec<(f64, f64)> = if !self.is_ai(seat) || self.tuning(seat).clear_crowds {
            self.units
                .iter()
                .filter(|u| u.team == seat && !u.kind.def().air)
                .map(|u| (u.x / TILE, u.y / TILE))
                .collect()
        } else {
            Vec::new()
        };
        let crowded = |tx: i32, ty: i32| {
            let (x0, y0) = (tx as f64 - 1.0, ty as f64 - 1.0);
            let (x1, y1) = (tx as f64 + d.w as f64 + 1.0, ty as f64 + d.h as f64 + 1.0);
            crowd
                .iter()
                .filter(|&&(x, y)| x >= x0 && x < x1 && y >= y0 && y < y1)
                .count()
                >= CROWD
        };
        let mut r = rings.start;
        while r < rings.end {
            for k in 0..20 {
                let a = a0 + k as f64 / 20.0 * PI * 2.0;
                let tx = jsmath::round(cx + jsmath::cos(a) * r - d.w as f64 / 2.0) as i32;
                let ty = jsmath::round(cy + jsmath::sin(a) * r - d.h as f64 / 2.0) as i32;
                if !self.can_place(kind, tx, ty, seat)
                    || !self.walkway_for(seat, tx, ty, d.w, d.h)
                    || crowded(tx, ty)
                {
                    continue;
                }
                // Clear of the mines (not in the workers' way): a building's center this far from every mine's edge
                // (as from a 1-tile crystal's before the mines), a little farther for a big one.
                let (mx, my) = (tx as f64 + d.w as f64 / 2.0, ty as f64 + d.h as f64 / 2.0);
                let clear = 2.0 + d.w.max(d.h) as f64 / 2.0;
                if self.map.nodes.iter().all(|n| {
                    jsmath::hypot(n.x / TILE - mx, n.y / TILE - my)
                        >= clear + (n.s - 1) as f64 / 2.0
                }) && ok(self, tx, ty)
                {
                    return Some((tx, ty));
                }
            }
            r += 1.0;
        }
        None
    }

    /// When seat `e` takes its natural (s): its tuning's `expand_at`, or its people's own (`Diff::expand_at_of`, by its
    /// headquarters' kind and the map's width), moved by its style (`Diff::expand_shift`; NEVER stays NEVER).
    pub(crate) fn expand_time(&self, e: u8) -> f64 {
        let d = self.tuning(e);
        let hq = self.factions[e as usize].hq;
        let at = d
            .expand_at_of
            .iter()
            .find(|o| o.0 == hq)
            .map_or(d.expand_at, |o| if self.map.w <= 96 { o.1 } else { o.2 });
        if at < NEVER { at + d.expand_shift } else { at }
    }

    /// Room out past the main (rings `from` to `ROOM_FAR`): only where a worker can walk from the main (rings that far
    /// out can fall in a sealed pocket), clear of the natural's site (the Core it saves for goes there), of every
    /// expansion (a neighbor's natural may lie that far out) and of every other start.
    fn find_far_spot(&mut self, kind: BldgKind, cx: f64, cy: f64, from: f64) -> Option<(i32, i32)> {
        let start = self.map.nearest_passable_to(
            self.worker_foot(),
            cx as i32,
            cy as i32,
            6,
            (cx * TILE, cy * TILE),
        )?;
        let reach = self.walkable_from(start, self.worker_foot());
        let natural = self.expansion_spot(cx, cy);
        let me = self.seat() as usize;
        let ok = |w: &World, tx: i32, ty: i32| {
            let (x, y) = (tx as f64, ty as f64);
            // (the walkway tile left of it: free, so reachable if the site is)
            w.map.in_map(tx - 1, ty)
                && reach[w.map.idx(tx - 1, ty)]
                && natural.is_none_or(|(nx, ny)| (tx - nx).abs().max((ty - ny).abs()) > 7)
                && w.map
                    .expansions
                    .iter()
                    .all(|&(ex, ey)| (x - ex).abs().max((y - ey).abs()) > 7.0)
                && w.map.bases.iter().enumerate().all(|(s, &(bx, by))| {
                    s == me || jsmath::hypot(x - bx as f64 - 2.0, y - by as f64 - 2.0) > POCKET_ROOM
                })
        };
        self.find_spot_within(kind, cx, cy, from, ROOM_FAR, &ok)
    }

    /// What this seat's workers may stand on (its builders' class at the water level).
    pub(crate) fn worker_foot(&self) -> crate::map::Foot {
        self.foot(self.factions[self.seat() as usize].worker)
    }

    /// Tiles this seat's workers can reach from `start` (4-neighbor steps over ground they may stand on).
    pub(crate) fn walkable_from(&self, start: (i32, i32), foot: crate::map::Foot) -> Vec<bool> {
        let mut seen = vec![false; self.map.rock.len()];
        let mut todo = vec![start];
        seen[self.map.idx(start.0, start.1)] = true;
        while let Some((x, y)) = todo.pop() {
            for (nx, ny) in [(x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)] {
                if self.map.in_map(nx, ny)
                    && !seen[self.map.idx(nx, ny)]
                    && self.map.passable(foot, nx, ny)
                {
                    seen[self.map.idx(nx, ny)] = true;
                    todo.push((nx, ny));
                }
            }
        }
        seen
    }

    /// Whether the mines by the main (center cx, cy) are running low, on a level that then takes its natural at once.
    pub(crate) fn home_dry(&self, cx: f64, cy: f64) -> bool {
        let home: i32 = self
            .map
            .nodes
            .iter()
            .filter(|n| (n.tx as f64 - cx).abs().max((n.ty as f64 - cy).abs()) <= 12.0)
            .map(|n| n.amount)
            .sum();
        self.level().expands_when_dry && home < HOME_LOW
    }

    /// Whether the mines by every one of our headquarters (within 12 tiles; one going up counts, as `hqs` counts it:
    /// a dry main must not call a third base while the second is still a site) hold under `HOME_LOW` gold between them.
    pub(crate) fn bases_dry(&self, my_b: &[Id]) -> bool {
        let cores: Vec<(f64, f64)> = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .filter(|b| b.kind.def().hq)
            .map(|b| (b.x / TILE, b.y / TILE))
            .collect();
        let left: i32 = self
            .map
            .nodes
            .iter()
            .filter(|n| {
                cores
                    .iter()
                    .any(|&(cx, cy)| (n.x / TILE - cx).abs().max((n.y / TILE - cy).abs()) <= 12.0)
            })
            .map(|n| n.amount)
            .sum();
        left < HOME_LOW
    }

    /// The AI keeps a free one-tile walkway around everything it builds, so it never walls its own units in (ground
    /// its workers may stand on).
    pub(crate) fn walkway_for(&self, seat: u8, tx: i32, ty: i32, w: i32, h: i32) -> bool {
        let foot = self.foot(self.factions[seat as usize].worker);
        for y in -1..=h {
            for x in -1..=w {
                if x >= 0 && y >= 0 && x < w && y < h {
                    continue;
                }
                let (xx, yy) = (tx + x, ty + y);
                if !self.map.passable(foot, xx, yy) {
                    return false;
                }
            }
        }
        true
    }

    /// The nearest harvester that is free to build: not carrying, not already building, not just failed to reach a site.
    pub(crate) fn free_builder(&self, harv: &[Id], x: f64, y: f64) -> Option<Id> {
        // (nor a worker out on its rounds of the foe's likely expansions, `Wits::worker_scout`)
        let rounds = self.ai().rescouting.map(|r| r.0);
        let harv: Vec<Id> = harv
            .iter()
            .copied()
            .filter(|&h| Some(h) != rounds && !self.walking_to_machine(h))
            .collect();
        self.nearest_builder(&harv, x, y, self.ai().scout)
    }

    pub(crate) fn nearest_builder(
        &self,
        harv: &[Id],
        x: f64,
        y: f64,
        scout: Option<Id>,
    ) -> Option<Id> {
        let mut best: Option<(f64, Id)> = None;
        for &h in harv {
            let u = self.unit(h).unwrap();
            if matches!(self.ai_task(h), Task::Build { .. } | Task::Repair { .. })
                || u.carry != 0
                || u.no_build_until > self.time
                || Some(h) == scout
            {
                continue;
            }
            let dd = dist(u.x, u.y, x, y);
            // Both callers enumerate workers in entity ID order. Keep the first tie.
            if best.is_none_or(|(bd, _)| dd < bd) {
                best = Some((dd, h));
            }
        }
        best.map(|(_, h)| h)
    }

    /// Keep construction moving: give unattended sites a builder, cancel sites that have not advanced for a minute.
    pub(crate) fn tend_sites(&mut self, harv: &[Id]) {
        let t = self.time;
        let open: Vec<(Id, f64, f64, f64)> = self
            .bldgs
            .iter()
            .filter(|b| b.team == self.seat() && !b.done)
            .map(|b| (b.id, b.progress, b.x, b.y))
            .collect();
        let mut sites = std::mem::take(&mut self.ai_mut().sites);
        sites.retain(|s| open.iter().any(|o| o.0 == s.0));
        for &(id, progress, x, y) in &open {
            match sites.iter_mut().find(|s| s.0 == id) {
                Some(s) if progress > s.1 + 1e-9 => {
                    s.1 = progress;
                    s.2 = t;
                }
                Some(s) if t - s.2 > 60.0 => {
                    self.ai_order(Why::Build, Order::CancelSite(id));
                    continue;
                }
                Some(_) => {}
                None => sites.push((id, progress, t)),
            }
            let attended = self
                .units
                .iter()
                .any(|u| self.ai_task(u.id) == (Task::Build { b: id }));
            if !attended && let Some(h) = self.free_builder(harv, x, y) {
                self.ai_order(Why::Build, Order::Build(h, id));
            }
        }
        sites.retain(|s| self.bldg(s.0).is_some());
        self.ai_mut().sites = sites;
    }

    /// A spot for a second Core: by a gold mine with no headquarters by it, away from our main and every other seat's
    /// start, nearest to our main core. On a map of more than two starts, also nearer our start than any other seat's
    /// (the mine, or the expansion it was laid for, and the spot): a neighbor's natural may lie nearer than our own
    /// (a start nobody took is free ground).
    pub(crate) fn expansion_spot(&self, cx: f64, cy: f64) -> Option<(i32, i32)> {
        self.expansion_for(self.seat(), cx, cy, &|_, _| true)
    }

    pub(crate) fn expansion_for(
        &self,
        seat: u8,
        cx: f64,
        cy: f64,
        reachable: &dyn Fn(i32, i32) -> bool,
    ) -> Option<(i32, i32)> {
        let sp = self.tuning(seat).spend;
        let scored = (self.is_ai(seat) && sp.site_mine > 0.0).then_some(sp);
        self.expansion_scored(seat, cx, cy, reachable, scored, &|n| n.amount)
    }

    /// `expansion_for`, its spot weighed by the site scorer with `scored`'s numbers (sites.rs `best_site_by`), else the
    /// nearest mine's first spot that fits (a player's duty's rule). The commander's header weighs a person's seat's
    /// candidates with Hard's numbers (world/commander/sites.rs), and each mine's gold as its seat last saw it (`gold`;
    /// the rules' own read the mines as they are).
    pub(crate) fn expansion_scored(
        &self,
        seat: u8,
        cx: f64,
        cy: f64,
        reachable: &dyn Fn(i32, i32) -> bool,
        scored: Option<Spend>,
        gold: &dyn Fn(&crate::map::Node) -> i32,
    ) -> Option<(i32, i32)> {
        let me = seat as usize;
        let start = |s: usize| {
            let (x, y) = self.map.bases[s];
            (x as f64 + 2.0, y as f64 + 2.0)
        };
        let theirs: Vec<(f64, f64)> = (0..self.seats()).filter(|&s| s != me).map(start).collect();
        // (two starts: anywhere 22 tiles from the foe's, as always)
        let ours = |x: f64, y: f64| {
            let from = |(px, py): (f64, f64)| jsmath::hypot(x - px, y - py);
            self.map.bases.len() <= 2 || theirs.iter().all(|&p| from(p) > from(start(me)))
        };
        let mut fields: Vec<(f64, i32, i32)> = self
            .map
            .nodes
            .iter()
            .filter(|n| {
                gold(n) > 300
                    && (self.is_ai(seat) || self.explored[me][self.map.idx(n.tx, n.ty)] != 0)
            })
            .filter(|n| {
                let from = |(x, y): (f64, f64)| jsmath::hypot(n.tx as f64 - x, n.ty as f64 - y);
                // (a mine with a headquarters by it, anyone's, is taken: a compact mine leaves room round it for a
                // second Core, which a field's spread crystals did not; one `HQ_MINE_GAP` off it at its corner lies
                // 11 tiles out)
                let taken = self.bldgs.iter().any(|b| {
                    b.kind.def().hq
                        && (self.is_ai(seat) || self.sees_bldg(seat, b))
                        && from((b.tx as f64 + 2.0, b.ty as f64 + 2.0)) <= 12.0
                });
                // (an expansion's mine lies on the far side of its site from the main, and a site laid 6 tiles nearer
                // its own start can have its mine a tile nearer a neighbor's: the site decides)
                let site = self
                    .map
                    .expansions
                    .iter()
                    .copied()
                    .filter(|&p| from(p) <= 10.0)
                    .min_by(|a, b| from(*a).partial_cmp(&from(*b)).unwrap());
                from((cx, cy)) > 12.0
                    && !taken
                    && theirs.iter().all(|&p| from(p) > 22.0)
                    && (ours(n.tx as f64, n.ty as f64) || site.is_some_and(|p| ours(p.0, p.1)))
            })
            .map(|n| {
                (
                    jsmath::hypot(n.tx as f64 - cx, n.ty as f64 - cy),
                    n.tx,
                    n.ty,
                )
            })
            .collect();
        fields.sort_by(|a, b| {
            a.0.partial_cmp(&b.0)
                .unwrap()
                .then((a.1, a.2).cmp(&(b.1, b.2)))
        });
        let fits = |tx: i32, ty: i32| {
            self.can_place(self.factions[seat as usize].hq, tx, ty, seat)
                && reachable(tx, ty)
                && ours(tx as f64 + 2.0, ty as f64 + 2.0)
                && self.walkway_for(seat, tx, ty, 4, 4)
                && self.map.nodes.iter().all(|n| {
                    jsmath::hypot(
                        n.x / TILE - (tx as f64 + 2.0),
                        n.y / TILE - (ty as f64 + 2.0),
                    ) >= 3.5 + (n.s - 1) as f64 / 2.0
                })
        };
        // (the AI's own rule on a level that weighs its sites, `Spend::site_mine`: by the gold one headquarters reaches and
        // its safety; sites.rs. A player's duty keeps the nearest mine it has seen.)
        if let Some(sp) = scored {
            let mines: Vec<(f64, f64, i32)> = fields
                .iter()
                .filter_map(|&(_, nx, ny)| {
                    self.map
                        .nodes
                        .iter()
                        .find(|n| n.tx == nx && n.ty == ny)
                        .map(|n| (n.x / TILE, n.y / TILE, gold(n)))
                })
                .collect();
            return self.best_site_by(sp, seat, (cx, cy), &mines, &fits);
        }
        // (rings from 6 tiles out: a headquarters keeps `HQ_MINE_GAP` of ground from the mine, so nearer ones are refused)
        for &(_, nx, ny) in fields.iter().take(6) {
            for r in 6..13 {
                for k in 0..16 {
                    let a = k as f64 / 16.0 * PI * 2.0;
                    let tx = jsmath::round(nx as f64 + jsmath::cos(a) * r as f64 - 2.0) as i32;
                    let ty = jsmath::round(ny as f64 + jsmath::sin(a) * r as f64 - 2.0) as i32;
                    if fits(tx, ty) {
                        return Some((tx, ty));
                    }
                }
            }
        }
        None
    }

    /// How many main factories the build order wants by time `t`: the difficulty's, one more after 5 and 9 minutes (on a
    /// level that adds its producers when they are kept busy, `Spend::busy_share`, the difficulty's alone: no clock).
    pub(crate) fn rax_schedule(&self, t: f64) -> usize {
        let d = self.level();
        if d.spend.busy_share > 0.0 {
            return d.rax;
        }
        d.rax + (t > 300.0) as usize + (t > 540.0) as usize
    }

    /// How many factories of `e`'s count against that schedule: its main factories, and its vehicle bay (a side with
    /// one makes its specialists there, not at a Garrison: the same production as one more Garrison).
    pub(crate) fn factories(&self, e: u8, my_b: &[Id]) -> usize {
        let s = &self.factions[e as usize].ai;
        self.ai_count(my_b, false, s.rax) + s.heavy.map_or(0, |h| self.ai_count(my_b, false, h))
    }

    /// The grid `e`'s line takes, queued ones counted: the units its barracks (`AiScript::rax`) trains, the
    /// Expedition's mercenaries.
    pub fn line_used(&self, e: u8) -> i32 {
        let line = self.factions[e as usize].ai.rax.def().trains;
        let units = self
            .units
            .iter()
            .filter(|u| u.team == e && line.contains(&u.kind))
            .map(|u| u.kind);
        let queued = self
            .bldgs
            .iter()
            .filter(|b| b.team == e)
            .flat_map(|b| b.queued_kinds().copied())
            .filter(|k| line.contains(k));
        let held: i32 = line
            .iter()
            .map(|&k| self.takes(e, k) * self.ai_queuing(e, &|q| q == k) as i32)
            .sum();
        units.chain(queued).map(|k| self.takes(e, k)).sum::<i32>() + held
    }

    /// The most places `e`'s line takes: on a grid side (the Expedition, whose line is only part of its army) the AI's
    /// own share for its mercenaries, `line_grid`, or its level's `line_max` below it (written for 64x64: as many more
    /// on a bigger map as that share has); elsewhere the whole maximum.
    pub fn line_max(&self, e: u8) -> i32 {
        if !self.factions[e as usize].grid {
            return self.sup_max(e);
        }
        let most = line_grid(self.map.w);
        let d = self.tuning(e);
        if d.line_max > 0 {
            most.min(d.line_max * most / line_grid(64))
        } else {
            most
        }
    }

    /// Whether `e`'s line stands at its own maximum (`line_max`), within `CAP_SLACK`, on a grid side: its money then
    /// goes to its machines (from its air factory and its Portal), not to more of the line.
    pub fn line_capped(&self, e: u8) -> bool {
        self.factions[e as usize].grid
            && self.line_used(e) + self.places(e, CAP_SLACK) >= self.line_max(e)
    }

    /// The factory to add when gold piles up for want of one: a bank of `SHARD_FLOAT` with every one of a kind busy
    /// (its main factories; with its line at its maximum, `line_capped`, its air factories instead, which train what
    /// can still grow), while
    /// not supply-blocked (busy queues that cannot finish are not a factory problem) and not saving up (for an
    /// expansion or research: the bank is spoken for), and while under the difficulty's allowance of extra factories
    /// over the `schedule` (air factories: one, and half that allowance more). None: no extra factory.
    pub(crate) fn extra_rax(&self, e: u8, my_b: &[Id], schedule: usize) -> Option<BldgKind> {
        let s = &self.factions[e as usize].ai;
        let busy_all = |k: BldgKind| {
            let (busy, all) = my_b
                .iter()
                .filter_map(|&id| self.bldg(id))
                .filter(|b| b.kind == k)
                .fold((0, 0), |(busy, all), b| {
                    (busy + (b.done && !b.queue.is_empty()) as usize, all + 1)
                });
            all > 0 && busy == all
        };
        let d = self.tuning(e);
        if self.line_capped(e) {
            // (room for the air factory's units: grid to grow into, up to its maximum)
            let room = self.sup_max(e) - self.sup(e)[0];
            return (busy_all(s.air)
                && self.res[e as usize][0] >= SHARD_FLOAT
                && self.ai_count(my_b, false, s.air) < 1 + d.extra_rax / 2
                && room >= self.places(e, 4)
                && self.ai().saving_since.is_none())
            .then_some(s.air);
        }
        // (a main factory: a vehicle bay works only when the mix calls for its units)
        let kind = busy_all(s.rax).then_some(s.rax)?;
        // (room for its main factory's line: its free places, and on a grid side its line's own share)
        let room = if self.factions[e as usize].grid {
            self.room(e).min(self.line_max(e) - self.line_used(e))
        } else {
            self.room(e)
        };
        let hq = self.factions[e as usize].hq;
        let expanded = || {
            my_b.iter()
                .filter_map(|&id| self.bldg(id))
                .filter(|b| b.kind == hq && b.done)
                .count()
                >= 2
        };
        (self.res[e as usize][0] >= SHARD_FLOAT
            && self.factories(e, my_b) < schedule + d.extra_rax
            && room >= self.places(e, 4)
            && self.ai().saving_since.is_none()
            && (!d.extras_after_expanding || expanded()))
        .then_some(kind)
    }

    /// The side's second tech building (`AiScript::tech2`, the Expedition's Portal) when the build order wants it: not
    /// raised yet, its own requirement standing, and either a mixed-in unit it trains (the Android) or unlocks (one
    /// another factory of its own, already placed, trains) due by the time it stands, on a level that fields it, or
    /// one of its techs of use and not yet researched, from the side's tech time on a level that uses them.
    /// While its own requirement does not stand yet, that requirement instead when it can be built and is not already
    /// going up (the Portal's Lab).
    /// Never a second of a kind its side may have only one of (`BldgDef::single`, the Portal: counted with those going
    /// up, as `World::single_room` counts them).
    pub(crate) fn tech2_due(&self, e: u8, my_b: &[Id], t: f64) -> Option<BldgKind> {
        let s = &self.factions[e as usize].ai;
        let k = s.tech2?;
        if self.ai_count(my_b, false, k) > 0 || !self.single_room(e, k) {
            return None;
        }
        let k = if self.has_req(e, k) {
            k
        } else {
            let r = k.def().req.filter(|&r| {
                self.has_req(e, r)
                    && self.factions[e as usize].builds(r)
                    && self.ai_count(my_b, false, r) == 0
            })?;
            return self.tech2_wanted(e, my_b, t, k).then_some(r);
        };
        self.tech2_wanted(e, my_b, t, k).then_some(k)
    }

    /// Whether seat `e`, the seat taking its turn, wants its Uplink (`AiScript::relay`, the signal across the whole map
    /// for its machines) now: it can build one (its Lab standing), none of its own stands or is going up, and its level
    /// fields a machine by now (`data::radio::needs_range`, `World::level_allows`: Easy's come with its mid tier, 10:00
    /// to 13:00, and its Uplink with them). Then it is the build order's next building, ahead of everything, its natural
    /// too (Stelian, Nov 27: "once its Lab stands, its next build is its Uplink, top priority"; four machines or its
    /// Portal placed called for it before), and again whenever it falls.
    pub(crate) fn uplink_due(&self, e: u8) -> bool {
        debug_assert_eq!(e, self.seat(), "its level is the seat taking its turn's");
        let Some(r) = self.factions[e as usize].ai.relay else {
            return false;
        };
        // (an opening built on its gate that raises its Uplink after it, `Diff::relay_after_gate`: not before its gate
        // trains its first elite; its machines defend at home meanwhile)
        let gate = self.factions[e as usize]
            .ai
            .tech2
            .filter(|_| self.tuning(e).relay_after_gate);
        self.factions[e as usize].builds(r)
            && self.has_req(e, r)
            && !self.bldgs.iter().any(|b| b.team == e && b.kind == r)
            && gate.is_none_or(|g| {
                self.units
                    .iter()
                    .any(|u| u.team == e && g.def().trains.contains(&u.kind))
                    || self
                        .bldgs
                        .iter()
                        .any(|b| b.team == e && b.kind == g && !b.queue.is_empty())
            })
            && UNIT_KINDS
                .iter()
                .any(|&k| crate::data::radio::needs_range(k) && self.level_allows(k))
    }

    /// Whether the side's second tech building `k` is wanted by time `t` (`tech2_due`'s terms).
    pub(crate) fn tech2_wanted(&self, e: u8, my_b: &[Id], t: f64, k: BldgKind) -> bool {
        // (a unit it unlocks: once a factory of its own that trains it is placed, or it would unlock nothing)
        let trained = |u: UnitKind| {
            my_b.iter()
                .filter_map(|&id| self.bldg(id))
                .any(|b| b.kind.def().trains.contains(&u))
        };
        let unlocks = self.ai_mix(e).into_iter().any(|(u, _, from)| {
            (k.def().trains.contains(&u) || (u.def().req == Some(k) && trained(u)))
                && self.level_allows(u)
                && t > from - k.def().build
        });
        let d = self.level();
        let techs = d.abilities
            && t > d.research_from.min(self.tech_time(e))
            && k.def().researches.iter().any(|&up| {
                self.upgrades[e as usize][up.index()] < up.levels() && self.tech_of_use(e, my_b, up)
            });
        unlocks || techs
    }

    /// Another of its barracks for its line on a grid side (the Expedition's Recruiting post), kept as the hired places
    /// kept it until Nov 14: a post a `LINE_PER_POST` of its line's grid (six mercenaries), one more when its line has
    /// run up to its posts' share less its margin (half its level's `supply_ahead`), under its line's maximum
    /// (`line_max`), with fewer than `supply_at_once` going up. None elsewhere.
    fn posts_due(&self, e: u8, my_b: &[Id], building: &[BldgKind]) -> Option<BldgKind> {
        let f = self.factions[e as usize];
        if !f.grid {
            return None;
        }
        let k = f.ai.rax;
        let d = self.level();
        let share = LINE_PER_POST * self.ai_count(my_b, false, k) as i32;
        let rising = building.iter().filter(|&&b| b == k).count();
        (share - self.line_used(e) <= self.places(e, d.supply_ahead / 2)
            && share < self.line_max(e)
            && rising < d.supply_at_once)
            .then_some(k)
    }

    /// The build order: one wanted building at a time, placed by a free harvester.
    pub(crate) fn ai_build(&mut self, brain: &mut Brain) {
        let Brain {
            e,
            t,
            harv,
            my_b,
            cx,
            cy,
            building,
            payers,
            cores,
            ..
        } = brain.clone();
        let d = self.level();
        let [used, cap] = self.sup(e);
        let f = self.factions[e as usize];
        let s = &f.ai;
        // (its producers' busy shares, on a level that adds one when they are kept busy: spend.rs)
        self.tend_busy(&my_b);
        // Its Market (the Kingdom's, one a finished Castle; the Expedition's Wind turbines, five a Data center:
        // `World::hq_room`), one site at a time: its main's once it has seven workers, the next (at an expansion) from
        // the level's `markets_from`; a lost one is
        // built again on the same terms. (Not in the guided first game: its opponent's income stays as the guide was
        // tuned with. Only once its requirement stands, the barracks: wanted before then it would hold the rest of the
        // build order, the barracks too, behind a building it cannot place.)
        let market_ok = f.market.filter(|&m| {
            !building.contains(&m)
                && harv.len() >= 7
                && !self.guided
                && self.has_req(e, m)
                && self.hq_room(e, m)
        });
        let several = market_ok.is_some_and(|m| m.def().per_hq > 1);
        // (the Expedition's Wind turbines, five a Data center, not before its first wave's time, whose army they would
        // thin (each pays back in about four minutes): the first in the Market's place, the others after its
        // factories, tech and towers; at an expansion from `markets_from`)
        let first_wave = self.tuning(e).first;
        let market = market_ok.filter(|_| {
            (payers == 0 && (!several || t > first_wave)) || (!several && t > d.markets_from)
        });
        let more_turbines = market_ok.filter(|&m| {
            several
                && payers > 0
                && t > first_wave
                && (payers < m.def().per_hq as usize || t > d.markets_from)
        });
        let rax_schedule = self.rax_schedule(t);
        // Free supply that calls for more: the difficulty's margin, plus room for a capital unit while one is due.
        // (and the grid kept for its elite: the Portal and an Android, `elite_reserve`)
        let supply_margin = self.places(e, d.supply_ahead)
            + self
                .capital_due(e, &my_b, t)
                .map_or(0, |k| self.takes(e, k))
            + self.elite_reserve(e, &my_b, t);
        let supply_rising = building.iter().filter(|&&k| k == f.supply).count();
        // Its army first (`Diff::army_first`): with less army than the foe's it last saw, nothing but supply (and its
        // Uplink, first of all) until it
        // has caught up (Hard's Kingdom, its army beaten at home, spent its income on a fifth Barracks, a Workshop, the
        // Stables and a tower, and stood six minutes with no army while Medium's waves came).
        let behind = self.behind_on_army(e, t);
        // Its towers by the clock (its plan's times, else `Diff::towers`), sites counted.
        let tower_times = self.tower_times(e);
        let towers_wanted = (tower_times.iter().filter(|&&a| t > a).count()
            + if tower_times.is_empty() {
                0
            } else {
                s.towers_more.iter().filter(|&&a| t > a).count()
            })
        .min(
            d.tower_max
                .iter()
                .find(|m| m.0 == s.tower)
                .map_or(usize::MAX, |m| m.1),
        );
        let tower_due = self.ai_count(&my_b, false, s.tower) < towers_wanted;
        // (its tech building waits for a finished barracks, and the Kingdom's for its Market)
        let tech_ready = self.ai_count(&my_b, true, s.rax) >= 1
            && (payers > 0 || f.market.is_none_or(|m| m.def().per_hq > 1));
        // Its air factory before its tech building (`Diff::air_first`): only where it fields its raiders (the
        // Factory's Drones) and may raise the factory (its requirement standing).
        let air_first = d.air_first
            && d.air_at < NEVER
            && self.level_allows(s.raider)
            && self.has_req(e, s.air);
        // Its Uplink first (`uplink_due`: once its Lab stands, and whenever it falls), before supply, its army and its
        // natural: its machines stay at home until it stands (`World::held_machines`).
        let uplink = s.relay.filter(|_| self.uplink_due(e));
        // Its air factory due by its tech (or its line at its maximum) and its clock (the build order's step below).
        let air_due = (self.ai_count(&my_b, true, s.tech) >= 1 || self.line_capped(e))
            && self.ai_count(&my_b, false, s.air) < d.air_factories
            && d.air_at < NEVER
            // (or sooner, with its line at its maximum, its tech or not: what it trains is all that can still grow)
            && (t > d.air_at - s.air_lead || self.line_capped(e))
            // (its raiders must be in its level's mix: it would otherwise stand there training nothing)
            && (self.level_allows(s.raider)
                // (a plan's dare that bars its raider still raises the factory for its other units)
                || (self.ai_banned(e, s.raider)
                    && s.air.def().trains.iter().any(|&u| self.level_allows(u))))
            // (and its requirement standing: the Kingdom's Stables need its Market)
            && self.has_req(e, s.air);
        let answer_building = self.answer_building(e, &my_b);
        // (or by a base past its main, `Spend::base_towers`: its natural held as it goes up; crews.rs)
        let tower_base = self
            .answer_tower_base(e, &my_b)
            .or_else(|| self.base_tower_spot(e, &my_b))
            .filter(|_| self.ai_count(&my_b, true, s.rax) >= 1 && !self.guided);
        let want = if let Some(r) = uplink {
            Some(r)
        } else if cap - used <= supply_margin
            && cap < self.sup_max(e)
            && supply_rising < d.supply_at_once
            && !self.late_supply(e, t, &my_b, supply_margin - self.places(e, d.supply_ahead))
        {
            Some(f.supply)
        } else if behind {
            None
        // (an alarm's answer, `Answer`: the buildings its unit needs, then its towers by every base; answer.rs)
        } else if let Some((k, _)) = answer_building {
            Some(k)
        } else if tower_base.is_some() {
            Some(s.tower)
        } else if let Some(m) = market {
            Some(m)
        } else if let Some(k) = self.posts_due(e, &my_b, &building) {
            Some(k) // (its line's share: another Recruiting post)
        } else if self.factories(e, &my_b) < rax_schedule {
            Some(s.rax)
        } else if let Some(k) = if d.spend.busy_share > 0.0 {
            // (another of a kind kept busy, its gold piling up: `Spend::busy_share`, spend.rs; no barracks more while its
            // air factory is due)
            self.busy_producer(e, &my_b, rax_schedule, air_due, true)
        } else {
            self.extra_rax(e, &my_b, rax_schedule)
        } {
            Some(k)
        } else if d.towers_first
            && self.ai_count(&my_b, true, s.rax) >= 1
            && tower_due
            && !self.guided
        {
            Some(s.tower) // (its towers first, `Diff::towers_first`: an opening built on its watch)
        } else if air_first
            && tech_ready
            && self.ai_count(&my_b, false, s.air) == 0
            && t > d.tech_at.min(d.air_at - s.air_lead)
        {
            // (its air factory first, `Diff::air_first`: the Expedition's Factory at the sooner of its Lab's time and its
            // own, not waiting for the Lab, which waits for it: a machine by the time its Uplink stands)
            Some(s.air)
        } else if tech_ready
            // (the Kingdom's after its Market; the Expedition's turbines, cheap and several, hold nothing back)
            && self.ai_count(&my_b, false, s.tech) == 0
            && t > d.tech_at
            // (and after its air factory, placed, when that comes first)
            && (!air_first || self.ai_count(&my_b, false, s.air) >= 1)
        {
            Some(s.tech)
        } else if let Some(k) = self.tech2_due(e, &my_b, t).filter(|_| d.gate_first) {
            Some(k) // (its gate right after its tech, `Diff::gate_first`)
        } else if let Some(heavy) = s.heavy
            && self.ai_count(&my_b, true, s.rax) >= 1
            && self.ai_count(&my_b, true, s.tech) >= 1
            && self.ai_count(&my_b, false, heavy) == 0
            && t > d.heavy_at
        {
            Some(heavy) // (once its vehicles' tech stands)
        // Its towers by the clock (`Diff::towers`; two on every level, sites counted): a bank it cannot spend must not go
        // into towers (under the cap of 40, a detector by every unseen hit came to 13 a seat, and multi-seat games
        // stalled).
        } else if self.ai_count(&my_b, true, s.rax) >= 1 && tower_due && !self.guided
        // (the guided first game: none; `guided_hold`)
        {
            Some(s.tower)
        // (the rules let air follow the first factory; this AI chooses ground tech first)
        } else if air_due {
            Some(s.air)
        } else if let Some(k) = (d.spend.busy_share > 0.0)
            .then(|| self.busy_producer(e, &my_b, rax_schedule, air_due, false))
            .flatten()
        {
            Some(k) // (another of its tech producers kept busy: `Spend::busy_share`, spend.rs)
        } else if let Some(m) = more_turbines {
            Some(m)
        } else {
            self.tech2_due(e, &my_b, t) // (its second tech: the Portal)
        };
        // (since when its build order has wanted its tech building, none placed yet, on a level that ramps its hold up:
        // `Diff::tech_ramp`, spend.rs)
        let tech_wanted = self.ai_count(&my_b, false, s.tech) == 0
            && (want == Some(s.tech) || self.ai().tech_since.is_some());
        self.tend_tech_since(tech_wanted);
        // The natural is due (its Core is being saved for): building far out must not spend that bank.
        let hq_cost = f.hq.def().cost;
        // (or its home field saturated, `Spend::natural_crew`)
        let expansion_due = (t > self.expand_time(e)
            || self.home_dry(cx, cy)
            || self.natural_by_crew(e, &my_b, harv.len()))
            && self.ai_count(&my_b, false, f.hq) < 2;
        // Workers first (`Diff::workers_first`): while its crew is short, a worker's price stays in the bank, so a
        // building waits a moment rather than leave the Castle idle for want of gold.
        // Only while a worker can be trained now (a Core, room in supply): the reserve must never hold back the Depot
        // a supply-capped side needs to train the very worker it saves for.
        let can_train = !cores.is_empty() && self.room(e) >= self.takes(e, f.worker);
        let hold = if d.workers_first && can_train && harv.len() < self.harv_target(cores.len()) {
            f.worker.def().cost
        } else {
            [0, 0]
        };
        // (its natural first, `Diff::natural_first`: the Core's price held from every building but supply and its Uplink;
        // so too once its home field is saturated, `Spend::natural_crew`: its units already wait for it, saving up)
        let natural_first = d.natural_first || self.natural_by_crew(e, &my_b, harv.len());
        let hold = if natural_first && expansion_due && want != Some(f.supply) && uplink.is_none() {
            [0, 1].map(|i| hold[i] + hq_cost[i])
        } else {
            hold
        };
        // (an opening built on its gate, `Diff::gate_first`: until its first wave its buildings but supply wait for its idle
        // Portal's elite too)
        let opening = self.ai().last_wave < 0.0;
        let hold = if d.gate_first && opening && want != Some(f.supply) && uplink.is_none() {
            [hold[0] + self.gate_hold(e, &my_b), hold[1]]
        } else {
            hold
        };
        // (a wave returning from a recall waits for its heavy, `World::recall_due`: its buildings but supply hold its price)
        let hold = match self.recall_due(e) {
            Some(k) if want != Some(f.supply) && uplink.is_none() => {
                [hold[0] + self.unit_cost(e, k)[0], hold[1]]
            }
            _ => hold,
        };
        let placeable = want.filter(|&w| {
            building.len() + self.ai_places_held(e) < d.supply_at_once + 1 // (two at once; three where supply goes up in pairs)
                && self.has_req(e, w)
                && self.ai_afford(e, [0, 1].map(|i| w.def().cost[i] + hold[i]))
        });
        let spot = match placeable {
            Some(w) => {
                // (a tower an alarm wants by a base of its: round that base, `answer_tower_base`)
                let (fx, fy) = tower_base.filter(|_| w == s.tower).unwrap_or((cx, cy));
                // A full main (a walled pocket fills up): by the second base instead, if there is one, else farther out.
                let second = cores.get(1).and_then(|&c| self.bldg(c)).map(|b| {
                    (
                        b.tx as f64 + b.w as f64 / 2.0,
                        b.ty as f64 + b.h as f64 / 2.0,
                    )
                });
                match self.find_spot(w, fx, fy) {
                    None => {
                        second
                            .and_then(|(ex, ey)| self.find_spot(w, ex, ey))
                            .or_else(|| {
                                // (not while the natural is due and the bank cannot pay for both; its Uplink
                                // comes before the natural)
                                // (never out past its main's room on a level that builds at home, `Diff::home_only`)
                                (!d.home_only
                                    && (!expansion_due
                                        || uplink.is_some()
                                        || self.ai_afford(
                                            e,
                                            [0, 1].map(|i| w.def().cost[i] + hq_cost[i]),
                                        )))
                                .then(|| self.find_far_spot(w, fx, fy, 3.5))
                                .flatten()
                            })
                    }
                    spot => spot,
                }
            }
            None => None,
        };
        if let (Some(w), Some(spot)) = (placeable, spot) {
            let (sx, sy) = (spot.0 as f64 * TILE, spot.1 as f64 * TILE);
            if let Some(b) = self.free_builder(&harv, sx, sy) {
                self.ai_order(
                    Why::Build,
                    Order::Place {
                        kind: w,
                        tx: spot.0,
                        ty: spot.1,
                        builder: Some(b),
                    },
                );
            }
        }
        // (the summary's notes: what holds its tech building and its next tower, once due)
        let slip = |w: &World, k: BldgKind, missing: Option<BldgKind>| {
            use crate::world::Slip;
            if let Some(m) = missing {
                Some(Slip::Needs(m))
            } else if behind {
                Some(Slip::ArmyFirst)
            } else if want == Some(k) {
                if let Some(r) = k.def().req.filter(|_| !w.has_req(e, k)) {
                    Some(Slip::Needs(r))
                } else if building.len() > d.supply_at_once {
                    Some(Slip::Sites)
                } else if placeable.is_none() {
                    Some(Slip::NoGold)
                } else if spot.is_none() {
                    Some(Slip::NoSpot)
                } else {
                    None
                }
            } else {
                want.map(Slip::Busy)
            }
        };
        let tech_due = self.ai_count(&my_b, false, s.tech) == 0 && t > d.tech_at;
        let tech = tech_due
            .then(|| {
                slip(
                    self,
                    s.tech,
                    (!tech_ready).then(|| {
                        if self.ai_count(&my_b, true, s.rax) < 1 {
                            s.rax
                        } else {
                            f.market.unwrap_or(s.rax)
                        }
                    }),
                )
            })
            .flatten();
        let tower = (tower_due && !self.guided)
            .then(|| {
                slip(
                    self,
                    s.tower,
                    (self.ai_count(&my_b, true, s.rax) < 1).then_some(s.rax),
                )
            })
            .flatten();
        let workers_short = harv.len() < self.harv_target(cores.len())
            && cores.iter().all(|&c| self.ai_queue_len(c) == 0);
        let notes = &mut self.ai_mut().notes;
        notes.tech = tech;
        notes.tower = tower;
        // (the lab's note, `SpendNote`: read by no rule)
        notes.spend = crate::world::SpendNote {
            want,
            placed: placeable.is_some() && spot.is_some(),
            build_hold: hold[0],
            workers_short,
            ..Default::default()
        };
        // (Held back from unit production only if it can be built at all: its requirement stands.)
        brain.want = want.filter(|&w| self.has_req(e, w));
    }

    /// Whether seat `e` puts its army first now (`Diff::army_first`): with less army than the foe's it last saw, from its
    /// stalled game's time on Hard and up, at any time on Medium (`Diff::cover_mine`'s level: Dec 2, Medium's mirrors of
    /// slow openings spent minutes on bases and turbines with no army after their first trade). Where its natural may come
    /// before its first wave (`Spend::natural_crew` without `natural_after_first`: Medium's Expedition), never while it
    /// has no barracks of its own to catch up with (Dec 9, the medium pass: a Medium Expedition whose natural came before
    /// its first Recruiting post, and whose scout then saw a few Guards, held that Recruiting post back for good, its bank
    /// growing and no army ever).
    pub(crate) fn behind_on_army(&self, e: u8, t: f64) -> bool {
        let d = self.tuning(e);
        let early_natural = d.spend.natural_crew > 0 && !d.spend.natural_after_first;
        let rax = self.factions[e as usize].ai.rax;
        d.army_first
            && (t >= d.stall_from || d.cover_mine)
            && self.own_army_worth(e) < self.ai().army_seen.0
            && (!early_natural || self.bldgs.iter().any(|b| b.team == e && b.kind == rax))
    }

    /// Whether seat `e`'s supply building, due now, comes late (`Profile::late_supply`, Easy: a newcomer's supply
    /// block). Drawn per supply building from the match's seeds and the seat (`seat_draw`; the k-th it has, standing
    /// or going up): a late one waits until its places have run out (all but `kept`), then up to `late_s` seconds more,
    /// and the build order goes on to its next want meanwhile. Through its opening only, to 12:00 (`Diff::clumsy_until`),
    /// never in the guided first game.
    pub(crate) fn late_supply(&mut self, e: u8, t: f64, my_b: &[Id], kept: i32) -> bool {
        let p = self.tuning(e).profile;
        let k = self.ai_count(my_b, false, self.factions[e as usize].supply) as u32;
        let draw =
            |w: &World, j: u32| seat_draw(w.seed, w.game_seed, e, DRAW_LATE_SUPPLY, k * 2 + j);
        if p.late_supply <= 0.0
            || self.guided
            || t >= self.tuning(e).clumsy_until
            || draw(self, 0) >= p.late_supply
        {
            return false;
        }
        // (out of places: none free beyond those it keeps for its elite or its capital unit, `kept`, which nothing else
        // would ever fill)
        if self.room(e) > kept {
            self.ai_mut().blocked_since = None;
            return true; // (not out of places yet: it waits)
        }
        let since = match self.ai().blocked_since {
            Some((n, at)) if n == k => at,
            _ => {
                self.ai_mut().blocked_since = Some((k, t));
                t
            }
        };
        let (lo, hi) = p.late_s;
        t - since < lo + draw(self, 1) * (hi - lo)
    }

    /// A second base (saved up for), then tending sites and the scout; drops buildings that are gone.
    pub(crate) fn ai_expand(&mut self, brain: &mut Brain) {
        let Brain {
            e,
            t,
            harv,
            my_b,
            cx,
            cy,
            ..
        } = brain.clone();
        let d = self.level();
        // A second base, outside the build order above: the AI saves up for it (see research) and places it
        // even while supply depots go up. Sooner if the home field is running dry.
        let dry = self.home_dry(cx, cy);
        brain.dry = dry;
        let hqs = self.ai_count(&my_b, false, self.factions[e as usize].hq);
        // Out-expanding a passive foe (`Diff::passive_expand`): its natural taken, nothing of the enemy's armed at its
        // buildings for a while and its last base not just placed, it takes another, up to `max_bases`.
        let ai = self.ai();
        // (not before its opening's first wave, `Diff::first_by`: a quiet map then is its own plan's, not a passive foe)
        let passive = hqs >= 2
            && hqs < d.max_bases
            && t - ai.attacked_at > d.passive_expand
            && t - ai.last_base_at > PASSIVE_BASE_GAP
            && (d.first_by == NEVER || ai.last_wave >= 0.0);
        // Every base's mines running dry: another base, up to `max_bases` (a mine pays out faster than a field's
        // crystals did at the AI's crews, and two bases' gold ran out with the game still on).
        let all_dry = hqs >= 2
            && hqs < d.max_bases
            && t - ai.last_base_at > PASSIVE_BASE_GAP
            && self.bases_dry(&my_b);
        // (its natural also once its home field is saturated, `Spend::natural_crew`: spend.rs)
        let by_crew = self.natural_by_crew(e, &my_b, harv.len());
        // (another base once every mine it works has its crew, `Spend::base_at_knee`: crews.rs)
        let knee = d.spend.base_at_knee > 0.0
            && hqs >= 2
            && hqs < d.max_bases
            && hqs == brain.cores.len()
            && ai.last_wave >= 0.0
            && t - ai.attacked_at > d.spend.base_at_knee
            && t >= d.spend.base_after
            && t - ai.last_base_at > PASSIVE_BASE_GAP
            && harv.len() >= self.knee_crew(e, false);
        // (its crew before a base: its level's, or at the knee one mine's, `Spend::mine_crew`)
        let crew_ready = if d.spend.mine_crew > 0 {
            harv.len() + 2 >= d.spend.mine_crew
        } else {
            harv.len() + 2 >= self.crew_of(e, d.harv)
        };
        let exp_spot = if ((t > self.expand_time(e) || dry || by_crew) && hqs < 2
            || passive
            || all_dry
            || knee)
            && crew_ready
        {
            self.expansion_spot(cx, cy)
        } else {
            None
        };
        let expand = exp_spot.is_some(); // nowhere to go: no saving, research carries on
        // (due by its crew alone, on a level that holds a share of its price from its units meanwhile,
        // `Spend::natural_hold`: no saving up, its army keeps training; spend.rs)
        let by_clock = (t > self.expand_time(e) || dry) && hqs < 2 || passive || all_dry || knee;
        brain.natural_hold = if expand && by_crew && !by_clock && d.spend.natural_hold > 0.0 {
            (self.factions[e as usize].hq.def().cost[0] as f64 * d.spend.natural_hold) as i32
        } else {
            0
        };
        // (its Uplink before its natural, `uplink_due`: the Core only with the bank for both while it is due)
        let hq_cost = self.factions[e as usize].hq.def().cost;
        let natural_cost = match self.factions[e as usize].ai.relay {
            Some(r) if self.uplink_due(e) => [0, 1].map(|i| hq_cost[i] + r.def().cost[i]),
            _ => hq_cost,
        };
        // (the summary's note: what holds its natural, once due)
        let natural_due = (t > self.expand_time(e) || dry || by_crew) && hqs < 2;
        self.ai_mut().notes.expand = natural_due
            .then(|| {
                use crate::world::Slip;
                if !crew_ready {
                    Some(Slip::Workers)
                } else if exp_spot.is_none() {
                    Some(Slip::NoSpot)
                } else if !self.ai_afford(e, natural_cost) {
                    Some(Slip::NoGold)
                } else {
                    None
                }
            })
            .flatten();
        if let Some(spot) = exp_spot
            && self.ai_afford(e, natural_cost)
        {
            let (sx, sy) = (spot.0 as f64 * TILE, spot.1 as f64 * TILE);
            if let Some(b) = self.free_builder(&harv, sx, sy)
                && self.ai_order(
                    Why::Build,
                    Order::Place {
                        kind: self.factions[e as usize].hq,
                        tx: spot.0,
                        ty: spot.1,
                        builder: Some(b),
                    },
                )
            {
                self.ai_mut().last_base_at = t;
            }
        }
        self.tend_sites(&harv);
        self.tend_scout(&harv);
        // tend_sites may have cancelled sites: every building id from here on must still exist.
        let my_b: Vec<Id> = my_b
            .iter()
            .copied()
            .filter(|&id| self.bldg(id).is_some())
            .collect();

        brain.expand = expand;
        brain.my_b = my_b;
    }
}

#[cfg(test)]
mod tests {
    use super::CROWD;
    use crate::data::*;
    use crate::map::{MapKind, MapSize};

    /// Seat 1's Medium AI on a 96x96 duel with its natural taken, fourteen workers and money in hand, at 10:00, its
    /// last attack at `attacked`: how many bases it has once it has taken its turn at expanding.
    fn bases_after(attacked: f64) -> usize {
        use crate::ai::Brain;
        let mut w = World::with_size(
            5,
            1,
            MapKind::Standard,
            MapSize::DEFAULT,
            0,
            &[&HUMANS, &HUMANS],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = 1;
        let core = w
            .bldgs
            .iter()
            .find(|b| b.team == 1 && b.kind == BldgKind::Core)
            .unwrap();
        let (cx, cy) = (
            core.tx as f64 + core.w as f64 / 2.0,
            core.ty as f64 + core.h as f64 / 2.0,
        );
        let spot = w.expansion_spot(cx, cy).expect("a natural");
        w.make_building(BldgKind::Core, 1, spot.0, spot.1, true);
        let harv: Vec<_> = (0..14)
            .map(|i| {
                w.make_unit(
                    UnitKind::Harvester,
                    1,
                    (cx + 3.0) * TILE + i as f64 * 8.0,
                    cy * TILE,
                )
            })
            .collect();
        w.res[1] = [5000, 5000];
        let ai = w.ai_mut();
        ai.attacked_at = attacked;
        ai.last_base_at = 300.0;
        let my_b: Vec<_> = w
            .bldgs
            .iter()
            .filter(|b| b.team == 1)
            .map(|b| b.id)
            .collect();
        let mut b = Brain {
            e: 1,
            t: 660.0, // (11:00: Medium out-expands a foe quiet for 10 minutes since Dec 2, 3 before)
            my_b,
            harv,
            cx,
            cy,
            ..Brain::default()
        };
        w.ai_expand(&mut b);
        w.bldgs
            .iter()
            .filter(|b| b.team == 1 && b.kind == BldgKind::Core)
            .count()
    }

    /// What seat 1's build order wants at time `t` on a 96x96 duel at `level`, its Castle and Barracks standing, gold
    /// in hand, with an army worth `mine` of Guards against a foe whose army it last saw worth `seen`.
    fn wanted(level: usize, t: f64, mine: usize, seen: f64) -> Option<BldgKind> {
        use crate::ai::Brain;
        let mut w = World::with_size(
            5,
            level,
            MapKind::Standard,
            MapSize::DEFAULT,
            0,
            &[&HUMANS, &HUMANS],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = 1;
        let (bx, by) = w.map.bases[1];
        w.make_building(BldgKind::Barracks, 1, bx + 5, by, true);
        w.make_building(BldgKind::Depot, 1, bx - 3, by, true); // room for either army
        for i in 0..mine {
            w.make_unit(
                UnitKind::Trooper,
                1,
                (bx as f64 - 2.0) * TILE,
                (by as f64 + i as f64) * TILE,
            );
        }
        w.recalc_supply(1);
        w.res[1] = [5000, 0];
        w.time = t;
        w.ai_mut().army_seen = (seen, t - 10.0, 0.0);
        let my_b: Vec<_> = w
            .bldgs
            .iter()
            .filter(|b| b.team == 1)
            .map(|b| b.id)
            .collect();
        let harv: Vec<_> = w
            .units
            .iter()
            .filter(|u| u.team == 1 && u.kind.def().worker)
            .map(|u| u.id)
            .collect();
        let mut b = Brain {
            e: 1,
            t,
            my_b,
            harv,
            cx: bx as f64 + 2.0,
            cy: by as f64 + 2.0,
            ..Brain::default()
        };
        w.ai_build(&mut b);
        b.want
    }

    #[test]
    fn duty_expansion_only_counts_headquarters_in_sight() {
        let mut w = World::new(17, 1);
        w.explored[0].fill(1);
        w.vis[0].fill(0);
        let b = &w.bldgs[0];
        let center = (b.x / TILE, b.y / TILE);
        let choose = |w: &World| w.expansion_for(0, center.0, center.1, &|_, _| true);
        let site = choose(&w).unwrap();
        let mine = w
            .map
            .nodes
            .iter()
            .min_by_key(|n| (site.0 + 2 - n.tx).pow(2) + (site.1 + 2 - n.ty).pow(2))
            .unwrap();
        let x = mine.tx + if site.0 < mine.tx { 4 } else { -5 };
        let y = mine.ty;
        w.make_building(BldgKind::Core, 1, x, y, true);
        assert_eq!(choose(&w), Some(site));
        w.vis[0][w.map.idx(x, y)] = 1;
        assert_ne!(choose(&w), Some(site));
    }

    #[test]
    fn duty_crowd_clearance_is_the_same_at_every_difficulty() {
        let mut w = World::new(17, 0);
        w.explored[0].fill(1);
        let b = &w.bldgs[0];
        let center = (b.x / TILE, b.y / TILE);
        let choose =
            |w: &World| w.spot_for(0, BldgKind::Barracks, center, 3.5..26., 0., &|_, _, _| true);
        let (x, y) = choose(&w).unwrap();
        for _ in 0..CROWD {
            w.make_unit(
                UnitKind::Trooper,
                0,
                (x as f64 + 1.) * TILE,
                (y as f64 + 1.) * TILE,
            );
        }
        let next = choose(&w).unwrap();
        assert_ne!((x, y), next);
        for diff in [1, 2] {
            w.diff = diff;
            assert_eq!(choose(&w), Some(next));
        }
    }

    #[test]
    fn hard_behind_on_army_builds_nothing_but_supply_until_it_has_caught_up() {
        // The PM, Nov 15 (Hard against Medium must end): Hard's Kingdom, its army beaten at home, spent its income on
        // buildings and stood six minutes with no army. From its stalled game's time (`Diff::stall_from`; 15:00 here,
        // undrawn), behind the foe's army it last saw, Hard's build order wants nothing (but supply) and its units take
        // the gold; before then its build order goes on as ever. Medium the same at any time.
        let guard = UnitKind::Trooper.def().cost[0] as f64;
        let late = DIFF[2].stall_from + 60.0;
        assert_eq!(
            wanted(2, late, 2, 10.0 * guard),
            None,
            "Hard, behind: its army first"
        );
        assert!(
            wanted(2, late, 12, 10.0 * guard).is_some(),
            "Hard, caught up: its build order again"
        );
        assert!(
            wanted(2, 360.0, 2, 10.0 * guard).is_some(),
            "Hard, behind before its stall time: its build order"
        );
        // (Medium puts its army first at any time since Dec 2, its slow openings' mirrors: `behind_on_army`)
        assert_eq!(
            wanted(1, 360.0, 2, 10.0 * guard),
            None,
            "Medium, behind: its army first"
        );
        assert!(
            wanted(1, 360.0, 12, 10.0 * guard).is_some(),
            "Medium, caught up: its build order"
        );
    }

    #[test]
    fn a_foe_that_never_comes_is_out_expanded() {
        assert_eq!(
            bases_after(0.0),
            3,
            "no enemy at its buildings for ten minutes: a third base"
        );
        assert_eq!(
            bases_after(550.0),
            2,
            "attacked a minute ago: its natural is enough"
        );
    }
    use crate::world::World;

    #[test]
    fn on_a_map_of_many_starts_each_ai_expands_on_its_own_side() {
        // Eight starts round a 128x128 map, neighbors 44 tiles apart: a neighbor's natural can lie nearer than our
        // own, and no start's 22 tiles keep the AI off it. Each seat's spot is nearer its own start than any other.
        for seed in 0..12 {
            for (n, seats) in [(128, 8), (128, 6), (96, 4)] {
                let kind = MapKind::ALL[seed as usize % MapKind::ALL.len()];
                let mut w = World::with_size(
                    seed,
                    1,
                    kind,
                    MapSize::square(n),
                    seed,
                    &vec![&HUMANS; seats],
                );
                w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
                w.set_ai_seats(vec![true; seats]);
                let starts: Vec<(f64, f64)> = w.map.bases[..seats]
                    .iter()
                    .map(|b| (b.0 as f64 + 2.0, b.1 as f64 + 2.0))
                    .collect();
                for s in 0..seats {
                    w.ai_turn = s as u8;
                    let (cx, cy) = starts[s];
                    let (tx, ty) = w.expansion_spot(cx, cy).unwrap_or_else(|| {
                        panic!("{n}x{n} {seats} seats seed {seed} seat {s}: a spot")
                    });
                    let d = |p: (f64, f64)| {
                        ((tx as f64 + 2.0 - p.0).powi(2) + (ty as f64 + 2.0 - p.1).powi(2)).sqrt()
                    };
                    let theirs = (0..seats)
                        .filter(|&o| o != s)
                        .map(|o| d(starts[o]))
                        .fold(f64::MAX, f64::min);
                    assert!(
                        d(starts[s]) < theirs,
                        "{n}x{n} {seats} seats seed {seed} seat {s}: ({tx}, {ty}) is {:.1} from home, {theirs:.1} from another start",
                        d(starts[s])
                    );
                }
            }
        }
    }

    #[test]
    fn gold_piling_up_with_every_factory_busy_calls_for_one_more() {
        // Medium: one factory on the schedule, up to three extra.
        let mut w = World::new(17, 1);
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = ENEMY;
        let rax = w.make_building(BldgKind::Barracks, ENEMY, 40, 12, true);
        let site = w.make_building(BldgKind::Barracks, ENEMY, 44, 12, false);
        let mut my_b = vec![rax];
        w.res[ENEMY as usize] = [500, 0];
        assert!(
            w.extra_rax(ENEMY, &my_b, 1).is_none(),
            "an idle factory spends them first"
        );
        w.bm(rax).unwrap().queue.push(crate::world::QueuedUnit {
            kind: UnitKind::Trooper,
            paid: UnitKind::Trooper.def().cost,
        });
        assert_eq!(
            w.extra_rax(ENEMY, &my_b, 1),
            Some(BldgKind::Barracks),
            "busy, and gold in the bank"
        );
        my_b.push(site);
        assert!(
            w.extra_rax(ENEMY, &my_b, 1).is_none(),
            "one is still going up"
        );
        my_b.pop();
        w.res[ENEMY as usize] = [300, 0];
        assert!(w.extra_rax(ENEMY, &my_b, 1).is_none(), "not piling up");
        w.res[ENEMY as usize] = [500, 0];
        w.supply[ENEMY as usize] = [10, 12];
        assert!(
            w.extra_rax(ENEMY, &my_b, 1).is_none(),
            "supply-blocked: a factory would not help"
        );
        w.recalc_supply(ENEMY);
        w.ai_mut().saving_since = Some(0.0);
        assert!(
            w.extra_rax(ENEMY, &my_b, 1).is_none(),
            "saving up: the bank is spoken for"
        );
        w.ai_mut().saving_since = None;
        assert_eq!(w.extra_rax(ENEMY, &my_b, 1), Some(BldgKind::Barracks));
        // Easy: its extras wait for a second base.
        w.diff = 0;
        assert!(w.extra_rax(ENEMY, &my_b, 1).is_none(), "Easy expands first");
        let hq = w.factions[ENEMY as usize].hq;
        my_b.push(w.make_building(hq, ENEMY, 20, 40, true));
        my_b.push(w.make_building(hq, ENEMY, 50, 40, true));
        assert!(
            w.extra_rax(ENEMY, &my_b, 1).is_some(),
            "and then adds factories"
        );
        // A vehicle bay counts as one; busy or not, the factory added is a main one (a bay works only when the mix
        // calls for its units).
        w.diff = 1;
        let bay = w.make_building(BldgKind::Factory, ENEMY, 40, 20, true);
        my_b.push(bay);
        assert_eq!(w.extra_rax(ENEMY, &my_b, 1), Some(BldgKind::Barracks));
        w.bm(bay).unwrap().queue.push(crate::world::QueuedUnit {
            kind: UnitKind::SiegeTank,
            paid: UnitKind::SiegeTank.def().cost,
        });
        assert_eq!(w.extra_rax(ENEMY, &my_b, 1), Some(BldgKind::Barracks));
        w.make_building(BldgKind::Barracks, ENEMY, 44, 20, true);
        let full = w
            .bldgs
            .iter()
            .filter(|b| b.team == ENEMY)
            .map(|b| b.id)
            .collect::<Vec<_>>();
        assert_eq!(
            w.extra_rax(ENEMY, &full, 0),
            None,
            "no more than the allowance: three factories over a schedule of none"
        );
    }
}
