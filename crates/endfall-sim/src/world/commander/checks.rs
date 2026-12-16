//! An item checked against the world before it enters a plan: every id the seat's own (or, for an attack, an enemy it
//! sees), every kind its people's, every point on the map. Members of a group that died are dropped (as the bot adapter
//! does, world/bot/checked.rs); an id never given out, or another seat's, refuses the edit.

use super::*;

type Checked<T> = Result<T, String>;

impl World {
    /// `item` as it may enter seat `seat`'s plan, or why not.
    /// `seen_empty`: the mines the seat's plan has seen empty (`Commander::empty_mines`).
    pub(super) fn checked_item(&self, seat: u8, item: &Item, seen_empty: &[Id]) -> Checked<Item> {
        if item.id == 0 {
            return Err("Item ids start at 1".into());
        }
        let f = self.factions[seat as usize];
        if let Some(when) = item.when {
            self.check_when(seat, when)?;
        }
        let body = match &item.body {
            Body::Build {
                kind,
                tx,
                ty,
                builder,
            } => {
                if !f.builds(*kind) {
                    return Err("Not one of your buildings".into());
                }
                if !self.map.in_map(*tx, *ty) {
                    return Err("Off the map".into());
                }
                if let Some(b) = builder {
                    self.check_worker(seat, *b)?;
                }
                item.body.clone()
            }
            Body::Train { kind, count, at } => {
                if !self.trainable(seat, *kind) {
                    return Err("Your people do not train that".into());
                }
                if *count == 0 || *count > TRAIN_MAX {
                    return Err(format!("Train 1 to {TRAIN_MAX}"));
                }
                if let Some(b) = at
                    && self
                        .bldg(*b)
                        .is_none_or(|b| b.team != seat || !b.kind.def().trains.contains(kind))
                {
                    return Err("That building cannot train it".into());
                }
                item.body.clone()
            }
            Body::Research { up } => {
                if researched_at(f, *up).is_none() {
                    return Err("Your people do not research that".into());
                }
                item.body.clone()
            }
            Body::Move { group, x, y } => {
                self.check_point(*x, *y)?;
                Body::Move {
                    group: self.checked_group(seat, group)?,
                    x: *x,
                    y: *y,
                }
            }
            Body::Attack { group, target, r } => {
                self.check_target(seat, *target)?;
                if let Some(r) = r {
                    check_radius(*r)?;
                }
                Body::Attack {
                    group: self.checked_group(seat, group)?,
                    target: *target,
                    r: *r,
                }
            }
            Body::Gather { group, mine } => {
                // (refused as empty only if it saw it so: a mine that ran out unseen fails later; one not seen yet
                // waits to be: units.rs)
                if self.map.node(*mine).is_none() {
                    return Err("Unknown mine".into());
                }
                if self.seen_empty(seat, *mine, seen_empty) {
                    return Err("That mine is empty".into());
                }
                Body::Gather {
                    group: self.checked_group(seat, group)?,
                    mine: *mine,
                }
            }
            Body::Hold { group, x, y, r } => {
                self.check_point(*x, *y)?;
                check_radius(*r)?;
                Body::Hold {
                    group: self.checked_group(seat, group)?,
                    x: *x,
                    y: *y,
                    r: *r,
                }
            }
            Body::Defend { x, y, r, min } => {
                self.check_point(*x, *y)?;
                check_radius(*r)?;
                if min.is_some_and(|m| m == 0 || m > 50) {
                    return Err("A defense's group of 1 to 50".into());
                }
                item.body.clone()
            }
            Body::Scout { group, places } => {
                if let Some(ps) = places {
                    if ps.is_empty() || ps.len() > PLAN_MAX {
                        return Err("Scout 1 to 32 places".into());
                    }
                    for &(x, y) in ps {
                        self.check_point(x, y)?;
                    }
                }
                Body::Scout {
                    group: match group {
                        None => None,
                        Some(g) => Some(self.checked_group(seat, g)?),
                    },
                    places: places.clone(),
                }
            }
            Body::BuildAt {
                kind,
                mine,
                builder,
            } => {
                if !f.builds(*kind) || !kind.def().hq {
                    return Err("Build by a mine: one of your headquarters".into());
                }
                // (mine positions are public map knowledge; one it saw empty is refused)
                if self.map.node(*mine).is_none() {
                    return Err("Unknown mine".into());
                }
                if self.seen_empty(seat, *mine, seen_empty) {
                    return Err("That mine is empty".into());
                }
                if let Some(b) = builder {
                    self.check_worker(seat, *b)?;
                }
                item.body.clone()
            }
            Body::Produce {
                at,
                mix,
                cap,
                rally,
                share,
                ..
            } => {
                if share.is_some_and(|s| !(1..=100).contains(&s)) {
                    return Err("Share 1 to 100 (percent)".into());
                }
                if mix.is_empty() || mix.iter().all(|m| m.1 == 0) {
                    return Err("Produce: a mix with a weight".into());
                }
                let mut kinds: Vec<usize> = mix.iter().map(|m| m.0.index()).collect();
                kinds.sort_unstable();
                if kinds.windows(2).any(|w| w[0] == w[1]) {
                    return Err("Duplicate kind".into());
                }
                if mix.iter().any(|m| !self.trainable(seat, m.0)) {
                    return Err("Your people do not train that".into());
                }
                match at {
                    Producers::Every => {}
                    Producers::Kind(k) => {
                        if !f.builds(*k) || k.def().trains.is_empty() {
                            return Err("Produce at: one of your buildings that trains".into());
                        }
                    }
                    Producers::Ids(ids) => {
                        if ids.is_empty()
                            || ids.iter().any(|&b| {
                                self.bldg(b).is_none_or(|b| {
                                    b.team != seat || b.kind.def().trains.is_empty()
                                })
                            })
                        {
                            return Err("Produce at: buildings of yours that train".into());
                        }
                    }
                }
                if *cap > 400 {
                    return Err("Cap 0 to 400 places".into());
                }
                if let Some((x, y)) = rally {
                    self.check_point(*x, *y)?;
                }
                item.body.clone()
            }
            Body::Wave {
                pool,
                n,
                target,
                repeat,
                extra,
            } => {
                if *n == 0 || *n > WAVE_MAX {
                    return Err("A wave of 1 to 200".into());
                }
                if extra.is_some_and(|e| e.0 > 1000) {
                    return Err("A wave's strength check: 0 to 1000 percent".into());
                }
                self.check_target(seat, *target)?;
                let pool = match pool {
                    None => None,
                    Some(Group::Units(_)) => return Err("A wave's pool: home or a selector".into()),
                    Some(g) => Some(self.checked_group(seat, g)?),
                };
                Body::Wave {
                    pool,
                    n: *n,
                    target: *target,
                    repeat: *repeat,
                    extra: *extra,
                }
            }
            Body::Raze {
                group,
                x,
                y,
                r,
                min,
            } => {
                self.check_point(*x, *y)?;
                check_radius(*r)?;
                if min.is_some_and(|m| !(1..=50).contains(&m)) {
                    return Err("Raze min 1 to 50 units".into());
                }
                let group = match group {
                    None => None,
                    Some(g) => Some(self.checked_group(seat, g)?),
                };
                Body::Raze {
                    group,
                    x: *x,
                    y: *y,
                    r: *r,
                    min: *min,
                }
            }
            Body::Rules {
                retreat_below,
                repairers,
                ..
            } => {
                if *retreat_below > 99 || *repairers > 16 {
                    return Err("Retreat below 0 to 99, repairers 0 to 16".into());
                }
                item.body.clone()
            }
        };
        if item.background && !body.spends() {
            return Err("Background: spend items only".into());
        }
        Ok(Item {
            id: item.id,
            when: item.when,
            body,
            background: item.background,
        })
    }

    /// Whether a tile of mine `n` is in `grid` (a seat's explored or visible tiles) for seat `seat`.
    pub(super) fn mine_in(&self, seat: u8, n: &crate::map::Node, grid: &[Vec<u8>]) -> bool {
        (0..n.s).any(|y| {
            (0..n.s).any(|x| {
                self.map.in_map(n.tx + x, n.ty + y)
                    && grid[seat as usize][self.map.idx(n.tx + x, n.ty + y)] != 0
            })
        })
    }

    /// Whether seat `seat` has seen mine `mine` empty: in `seen_empty`, or in its sight and empty now.
    pub(super) fn seen_empty(&self, seat: u8, mine: Id, seen_empty: &[Id]) -> bool {
        seen_empty.binary_search(&mine).is_ok()
            || self
                .map
                .node(mine)
                .is_some_and(|n| n.amount <= 0 && self.mine_in(seat, n, &self.vis))
    }

    fn check_when(&self, seat: u8, when: When) -> Checked<()> {
        match when {
            When::Gold(n) if !(0..=100_000).contains(&n) => Err("Gold 0 to 100000".into()),
            When::Ready(k, n) if !self.trainable(seat, k) || n == 0 => {
                Err("Ready: a unit of yours, at least one".into())
            }
            When::Built(k) if !self.factions[seat as usize].builds(k) => {
                Err("Built: one of your buildings".into())
            }
            When::Done(0) => Err("Item ids start at 1".into()),
            _ => Ok(()),
        }
    }

    /// Whether seat `seat`'s people train `k` (its worker included).
    pub(super) fn trainable(&self, seat: u8, k: UnitKind) -> bool {
        let f = self.factions[seat as usize];
        f.trains(k) || f.hq.def().trains.contains(&k)
    }

    /// An enemy it sees, or a point on the map.
    fn check_target(&self, seat: u8, target: Target) -> Checked<()> {
        match target {
            Target::Unit(t) => {
                if !self
                    .team_of(t)
                    .is_some_and(|s| self.enemies(seat, s) && self.seen_by(seat, t))
                {
                    return Err("Enemy outside sight".into());
                }
                Ok(())
            }
            Target::Area(x, y) => self.check_point(x, y),
        }
    }

    fn check_point(&self, x: f64, y: f64) -> Checked<()> {
        if (0.0..self.map.ww()).contains(&x) && (0.0..self.map.wh()).contains(&y) {
            Ok(())
        } else {
            Err("Point off the map".into())
        }
    }

    /// Unit `id`: Ok(true) the seat's and alive, Ok(false) dead (an id given out before, no longer anything), Err another
    /// seat's, not a unit, or never given out.
    pub(super) fn check_own_unit(&self, seat: u8, id: Id) -> Checked<bool> {
        if let Some(u) = self.unit(id) {
            return if u.team == seat {
                Ok(true)
            } else {
                Err("Not your unit".into())
            };
        }
        if id == 0 || id >= self.next_id || self.bldg(id).is_some() || self.map.node(id).is_some() {
            return Err("Unknown unit".into());
        }
        Ok(false)
    }

    fn check_worker(&self, seat: u8, id: Id) -> Checked<()> {
        if !self.check_own_unit(seat, id)? {
            return Err("That worker is gone".into());
        }
        if !self.u(id).kind.def().worker {
            return Err("Worker required".into());
        }
        Ok(())
    }

    fn checked_group(&self, seat: u8, group: &Group) -> Checked<Group> {
        match group {
            Group::Units(ids) => {
                if ids.is_empty() || ids.len() > MAX_UNITS {
                    return Err("Name 1 to 255 units".into());
                }
                let mut sorted = ids.clone();
                sorted.sort_unstable();
                if sorted.windows(2).any(|w| w[0] == w[1]) {
                    return Err("Duplicate unit".into());
                }
                let mut alive = Vec::with_capacity(ids.len());
                for &id in ids {
                    if self.check_own_unit(seat, id)? {
                        alive.push(id);
                    }
                }
                if alive.is_empty() {
                    return Err("Those units are gone".into());
                }
                Ok(Group::Units(alive))
            }
            Group::Pick {
                kinds,
                x,
                y,
                r,
                count,
            } => {
                let mut sorted: Vec<usize> = kinds.iter().map(|k| k.index()).collect();
                sorted.sort_unstable();
                if sorted.windows(2).any(|w| w[0] == w[1]) {
                    return Err("Duplicate kind".into());
                }
                if kinds.iter().any(|&k| !self.trainable(seat, k)) {
                    return Err("Your people do not train that".into());
                }
                self.check_point(*x, *y)?;
                check_radius(*r)?;
                if *count as usize > MAX_UNITS {
                    return Err("Pick 0 to 255 units".into());
                }
                Ok(group.clone())
            }
        }
    }
}

fn check_radius(r: f64) -> Checked<()> {
    if (0.0..=RADIUS_MAX).contains(&r) {
        Ok(())
    } else {
        Err("Radius 0 to 128 tiles".into())
    }
}

/// The first of people `f`'s buildings that researches `up`, if any.
pub(super) fn researched_at(f: &Faction, up: Upgrade) -> Option<BldgKind> {
    f.build_basic
        .iter()
        .chain(f.build_advanced)
        .copied()
        .find(|k| k.def().researches.contains(&up))
}
