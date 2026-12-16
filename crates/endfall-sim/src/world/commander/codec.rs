//! A plan edit as numbers (wire command 21: `[21, owner, op, ...]`, world/wire.rs). Kinds, upgrades and units by their
//! table index (the snapshot schema's order), ids as whole numbers (0: none), points in world pixels, radii in tiles,
//! a list with its length first. Decoding is total: anything malformed gives None, never a panic; whatever decodes
//! encodes back to exactly the numbers read.
//!
//! - op: 0 on; 1 off; 2 insert `[at, item]`; 3 replace `[id, item]`; 4 cancel `[id]`; 5 reorder `[id, to]`; 6 clear;
//!   7 pause; 8 resume; 9 reserved (was release: refused); 10 drive `[0 the player | 1 the commander]`.
//! - item: `[id, when, body]`.
//! - when: `[0]` none; `[1, gold]`; `[2, unit kind, count]` ready; `[3, building kind]` built; `[4, item id]` done;
//!   `[5, tick]` time.
//! - body: `[0, building kind, tx, ty, builder|0]` build; `[1, unit kind, count, building|0]` train; `[2, upgrade]`
//!   research; `[3, group, x, y]` move; `[4, group, target]` attack; `[5, group, mine]` gather; `[6, group, x, y, r]`
//!   hold; `[7, x, y, r]` defend; `[8, focus, retreat below %, repairers]` rules (focus: 0 none, else unit kind + 1);
//!   `[9, building kind, mine, builder|0]` build a headquarters by a mine; `[10, producers, mix, supply 0|1, cap, rally]`
//!   produce (producers `[0]` every able, `[1, building kind]` that kind, `[2, n, ids...]`; mix `[n, (unit kind, weight
//!   0..255)...]`; cap 0 none; rally `[0]` none or `[1, x, y]`); `[11, pool, n, target, repeat 0|1]` wave; `[12, group, x,
//!   y, r]` raze (pool and group: `[0]` the default or `[1, group]`); `[13, x, y, r, min]` defend with its group's
//!   minimum (body 7: the default, 4); `[14, group, places]` scout (places `[0]` the mines not seen, or `[1, n, (x,
//!   y)...]`); `[15, pool, n, target, repeat, vs %, stay 0|1]` wave with a strength check and its stay (body 11: none and
//!   home).
//! - when `[6, when]`: the item is in the background (spend items: it holds nothing, and buys last).
//! - group: `[0, n, ids...]` units; `[1, n, kinds..., x, y, r, count]` pick.
//! - target: `[0, id]` an enemy; `[1, x, y]` an area.

use super::super::wire::Reader;
use super::*;

impl PlanEdit {
    pub(in crate::world) fn encode(&self, out: &mut Vec<f64>) {
        match self {
            PlanEdit::On => out.push(0.),
            PlanEdit::Off => out.push(1.),
            PlanEdit::Insert { at, item } => {
                out.extend([2., *at as f64]);
                encode_item(item, out);
            }
            PlanEdit::Replace { id, item } => {
                out.extend([3., *id as f64]);
                encode_item(item, out);
            }
            PlanEdit::Cancel { id } => out.extend([4., *id as f64]),
            PlanEdit::Reorder { id, to } => out.extend([5., *id as f64, *to as f64]),
            PlanEdit::Clear => out.push(6.),
            PlanEdit::Pause => out.push(7.),
            PlanEdit::Resume => out.push(8.),
            PlanEdit::Drive { commander } => out.extend([10., *commander as u8 as f64]),
        }
    }
}

pub(super) fn encode_item(item: &Item, out: &mut Vec<f64>) {
    out.push(item.id as f64);
    if item.background {
        out.push(6.);
    }
    match item.when {
        None => out.push(0.),
        Some(When::Gold(n)) => out.extend([1., n as f64]),
        Some(When::Ready(k, n)) => out.extend([2., k.index() as f64, n as f64]),
        Some(When::Built(k)) => out.extend([3., k.index() as f64]),
        Some(When::Done(id)) => out.extend([4., id as f64]),
        Some(When::Time(t)) => out.extend([5., t as f64]),
    }
    let opt = |i: Option<Id>| i.map_or(0., |i| i as f64);
    match &item.body {
        Body::Build {
            kind: k,
            tx,
            ty,
            builder,
        } => out.extend([0., k.index() as f64, *tx as f64, *ty as f64, opt(*builder)]),
        Body::Train { kind: k, count, at } => {
            out.extend([1., k.index() as f64, *count as f64, opt(*at)])
        }
        Body::Research { up } => out.extend([2., up.index() as f64]),
        Body::Move { group, x, y } => {
            out.push(3.);
            encode_group(group, out);
            out.extend([*x, *y]);
        }
        Body::Attack { group, target, r } => {
            // (17: with a leash, after the rest)
            out.push(if r.is_some() { 17. } else { 4. });
            encode_group(group, out);
            encode_target(*target, out);
            if let Some(r) = r {
                out.push(*r);
            }
        }
        Body::Gather { group, mine } => {
            out.push(5.);
            encode_group(group, out);
            out.push(*mine as f64);
        }
        Body::Hold { group, x, y, r } => {
            out.push(6.);
            encode_group(group, out);
            out.extend([*x, *y, *r]);
        }
        Body::Defend { x, y, r, min: None } => out.extend([7., *x, *y, *r]),
        Body::Defend {
            x,
            y,
            r,
            min: Some(m),
        } => out.extend([13., *x, *y, *r, *m as f64]),
        Body::Scout { group, places } => {
            out.push(14.);
            encode_maybe_group(group, out);
            match places {
                None => out.push(0.),
                Some(ps) => {
                    out.extend([1., ps.len().min(MAX_UNITS) as f64]);
                    for &(x, y) in ps.iter().take(MAX_UNITS) {
                        out.extend([x, y]);
                    }
                }
            }
        }
        Body::Rules {
            focus,
            retreat_below,
            repairers,
        } => out.extend([
            8.,
            focus.map_or(0., |k| k.index() as f64 + 1.),
            *retreat_below as f64,
            *repairers as f64,
        ]),
        Body::BuildAt {
            kind: k,
            mine,
            builder,
        } => out.extend([9., k.index() as f64, *mine as f64, opt(*builder)]),
        Body::Produce {
            at,
            mix,
            supply,
            cap,
            rally,
            share,
        } => {
            // (16: with a share, after the rest)
            out.push(if share.is_some() { 16. } else { 10. });
            match at {
                Producers::Every => out.push(0.),
                Producers::Kind(k) => out.extend([1., k.index() as f64]),
                Producers::Ids(ids) => {
                    out.extend([2., ids.len().min(MAX_UNITS) as f64]);
                    out.extend(ids.iter().take(MAX_UNITS).map(|&b| b as f64));
                }
            }
            out.push(mix.len().min(UNIT_KINDS.len()) as f64);
            for &(k, w) in mix.iter().take(UNIT_KINDS.len()) {
                out.extend([k.index() as f64, w as f64]);
            }
            out.extend([*supply as u8 as f64, *cap as f64]);
            match rally {
                None => out.push(0.),
                Some((x, y)) => out.extend([1., *x, *y]),
            }
            if let Some(s) = share {
                out.push(*s as f64);
            }
        }
        Body::Wave {
            pool,
            n,
            target,
            repeat,
            extra,
        } => {
            out.push(if extra.is_some() { 15. } else { 11. });
            encode_maybe_group(pool, out);
            out.push(*n as f64);
            encode_target(*target, out);
            out.push(*repeat as u8 as f64);
            if let Some((vs, stay)) = extra {
                out.extend([*vs as f64, *stay as u8 as f64]);
            }
        }
        Body::Raze {
            group,
            x,
            y,
            r,
            min,
        } => {
            // (18: with a minimum, after the rest)
            out.push(if min.is_some() { 18. } else { 12. });
            encode_maybe_group(group, out);
            out.extend([*x, *y, *r]);
            if let Some(m) = min {
                out.push(*m as f64);
            }
        }
    }
}

fn encode_target(t: Target, out: &mut Vec<f64>) {
    match t {
        Target::Unit(t) => out.extend([0., t as f64]),
        Target::Area(x, y) => out.extend([1., x, y]),
    }
}

/// `[0]` the item's default, or `[1, group]`.
fn encode_maybe_group(g: &Option<Group>, out: &mut Vec<f64>) {
    match g {
        None => out.push(0.),
        Some(g) => {
            out.push(1.);
            encode_group(g, out);
        }
    }
}

fn encode_group(g: &Group, out: &mut Vec<f64>) {
    match g {
        Group::Units(ids) => {
            out.extend([0., ids.len().min(MAX_UNITS) as f64]);
            out.extend(ids.iter().take(MAX_UNITS).map(|&u| u as f64));
        }
        Group::Pick {
            kinds,
            x,
            y,
            r,
            count,
        } => {
            out.extend([1., kinds.len().min(UNIT_KINDS.len()) as f64]);
            out.extend(
                kinds
                    .iter()
                    .take(UNIT_KINDS.len())
                    .map(|k| k.index() as f64),
            );
            out.extend([*x, *y, *r, *count as f64]);
        }
    }
}

impl Reader<'_> {
    fn small_id(&mut self) -> Option<u16> {
        self.whole(u16::MAX as u64).map(|v| v as u16)
    }
    fn unit_kind(&mut self) -> Option<UnitKind> {
        UNIT_KINDS.get(self.whole(u64::MAX)? as usize).copied()
    }
    fn bldg_kind(&mut self) -> Option<BldgKind> {
        BLDG_KINDS.get(self.whole(u64::MAX)? as usize).copied()
    }

    pub(in crate::world) fn plan(&mut self) -> Option<PlanEdit> {
        Some(match self.whole(10)? {
            0 => PlanEdit::On,
            1 => PlanEdit::Off,
            2 => PlanEdit::Insert {
                at: self.whole(u8::MAX as u64)? as u8,
                item: self.item()?,
            },
            3 => PlanEdit::Replace {
                id: self.small_id()?,
                item: self.item()?,
            },
            4 => PlanEdit::Cancel {
                id: self.small_id()?,
            },
            5 => PlanEdit::Reorder {
                id: self.small_id()?,
                to: self.whole(u8::MAX as u64)? as u8,
            },
            6 => PlanEdit::Clear,
            7 => PlanEdit::Pause,
            8 => PlanEdit::Resume,
            9 => return None, // (reserved: the release of per-unit ownership, gone)
            _ => PlanEdit::Drive {
                commander: self.whole(1)? == 1,
            },
        })
    }

    fn item(&mut self) -> Option<Item> {
        let id = self.small_id()?;
        let background = self.w.get(self.at) == Some(&6.);
        if background {
            self.next()?;
        }
        let when = match self.whole(5)? {
            0 => None,
            1 => Some(When::Gold(self.whole(i32::MAX as u64)? as i32)),
            2 => Some(When::Ready(
                self.unit_kind()?,
                self.whole(u16::MAX as u64)? as u16,
            )),
            3 => Some(When::Built(self.bldg_kind()?)),
            4 => Some(When::Done(self.small_id()?)),
            _ => Some(When::Time(self.id()?)),
        };
        let code = self.whole(18)?;
        let body = match code {
            0 => Body::Build {
                kind: self.bldg_kind()?,
                tx: self.int()?,
                ty: self.int()?,
                builder: self.opt_id()?,
            },
            1 => Body::Train {
                kind: self.unit_kind()?,
                count: self.whole(u16::MAX as u64)? as u16,
                at: self.opt_id()?,
            },
            2 => Body::Research {
                up: *UPGRADES.get(self.whole(u64::MAX)? as usize)?,
            },
            3 => Body::Move {
                group: self.group()?,
                x: self.num()?,
                y: self.num()?,
            },
            4 | 17 => {
                let group = self.group()?;
                let target = self.target()?;
                let r = match code {
                    17 => Some(self.num()?),
                    _ => None,
                };
                Body::Attack { group, target, r }
            }
            5 => Body::Gather {
                group: self.group()?,
                mine: self.id()?,
            },
            6 => Body::Hold {
                group: self.group()?,
                x: self.num()?,
                y: self.num()?,
                r: self.num()?,
            },
            7 => Body::Defend {
                x: self.num()?,
                y: self.num()?,
                r: self.num()?,
                min: None,
            },
            13 => Body::Defend {
                x: self.num()?,
                y: self.num()?,
                r: self.num()?,
                min: Some(self.whole(u16::MAX as u64)? as u16),
            },
            14 => Body::Scout {
                group: self.maybe_group()?,
                places: match self.whole(1)? {
                    0 => None,
                    _ => {
                        let n = self.whole(MAX_UNITS as u64)?;
                        Some(
                            (0..n)
                                .map(|_| Some((self.num()?, self.num()?)))
                                .collect::<Option<Vec<_>>>()?,
                        )
                    }
                },
            },
            15 => Body::Wave {
                pool: self.maybe_group()?,
                n: self.whole(u16::MAX as u64)? as u16,
                target: self.target()?,
                repeat: self.whole(1)? == 1,
                extra: Some((self.whole(u16::MAX as u64)? as u16, self.whole(1)? == 1)),
            },
            9 => Body::BuildAt {
                kind: self.bldg_kind()?,
                mine: self.id()?,
                builder: self.opt_id()?,
            },
            10 | 16 => {
                let at = match self.whole(2)? {
                    0 => Producers::Every,
                    1 => Producers::Kind(self.bldg_kind()?),
                    _ => Producers::Ids(self.ids()?),
                };
                let n = self.whole(UNIT_KINDS.len() as u64)?;
                let mix = (0..n)
                    .map(|_| Some((self.unit_kind()?, self.whole(u8::MAX as u64)? as u8)))
                    .collect::<Option<Vec<_>>>()?;
                let supply = self.whole(1)? == 1;
                let cap = self.whole(u16::MAX as u64)? as u16;
                let rally = match self.whole(1)? {
                    0 => None,
                    _ => Some((self.num()?, self.num()?)),
                };
                let share = match code {
                    16 => Some(self.whole(u8::MAX as u64)? as u8),
                    _ => None,
                };
                Body::Produce {
                    at,
                    mix,
                    supply,
                    cap,
                    rally,
                    share,
                }
            }
            11 => Body::Wave {
                pool: self.maybe_group()?,
                n: self.whole(u16::MAX as u64)? as u16,
                target: self.target()?,
                repeat: self.whole(1)? == 1,
                extra: None,
            },
            12 | 18 => Body::Raze {
                group: self.maybe_group()?,
                x: self.num()?,
                y: self.num()?,
                r: self.num()?,
                min: match code {
                    18 => Some(self.whole(u16::MAX as u64)? as u16),
                    _ => None,
                },
            },
            8 => {
                let focus = match self.whole(UNIT_KINDS.len() as u64)? {
                    0 => None,
                    k => Some(UNIT_KINDS[k as usize - 1]),
                };
                Body::Rules {
                    focus,
                    retreat_below: self.whole(u8::MAX as u64)? as u8,
                    repairers: self.whole(u8::MAX as u64)? as u8,
                }
            }
            _ => return None,
        };
        Some(Item {
            id,
            when,
            body,
            background,
        })
    }

    fn target(&mut self) -> Option<Target> {
        Some(match self.whole(1)? {
            0 => Target::Unit(self.id()?),
            _ => Target::Area(self.num()?, self.num()?),
        })
    }

    fn maybe_group(&mut self) -> Option<Option<Group>> {
        Some(match self.whole(1)? {
            0 => None,
            _ => Some(self.group()?),
        })
    }

    fn group(&mut self) -> Option<Group> {
        Some(match self.whole(1)? {
            0 => Group::Units(self.ids()?),
            _ => {
                let n = self.whole(UNIT_KINDS.len() as u64)?;
                let kinds = (0..n)
                    .map(|_| self.unit_kind())
                    .collect::<Option<Vec<_>>>()?;
                Group::Pick {
                    kinds,
                    x: self.num()?,
                    y: self.num()?,
                    r: self.num()?,
                    count: self.whole(u16::MAX as u64)? as u16,
                }
            }
        })
    }
}
