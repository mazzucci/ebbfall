//! The enemy army a commander seat has seen (sight only): each second with some in sight, its count, value, kinds and
//! middle, kept over the last `ARMY_WINDOW`, the last such sample however old, and the largest ever (by value); and its
//! last empty look, none in sight while it sees one of their headquarters or army buildings. A wave's strength check
//! reads it, and the header shows it (`enemy.army`). Plan state: hashed while on, taken in every second whoever drives.

use super::*;

/// The estimate is too old for a strength check once the enemy army was last seen this long ago (ticks, 60 s).
pub const ESTIMATE_STALE: u32 = 60 * crate::TICK_RATE;
/// The largest army ever seen counts this much (percent) toward the estimate: a floor, as an army seen does not vanish.
pub const PEAK_FLOOR: i64 = 70;

/// What a wave's strength check compares against: the enemy army's value and count, and the ticks since an army of
/// theirs was last seen (an empty look never makes it younger).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Estimate {
    pub value: i64,
    pub count: u16,
    pub age: u32,
}

impl ArmySeen {
    /// The largest army seen at once over the last `ARMY_WINDOW` (ties: the later), else the last seen however old.
    pub fn recent(&self) -> Option<&ArmyAt> {
        self.samples
            .iter()
            .max_by(|a, b| a.count.cmp(&b.count).then(a.tick.cmp(&b.tick)))
            .or(self.last.as_ref())
    }

    /// The ticks since an army of theirs was last seen at `tick`. None: none seen.
    pub fn age(&self, tick: u32) -> Option<u32> {
        self.last.as_ref().map(|l| tick.saturating_sub(l.tick))
    }

    /// The estimate at `tick`: the recent army (none once an empty look came after the last sighting: "seen nothing
    /// there") or `PEAK_FLOOR`% of the largest ever, whichever is more. None: none seen.
    pub fn estimate(&self, tick: u32) -> Option<Estimate> {
        let recent = self.recent()?;
        let last = self.last.as_ref().map_or(recent.tick, |l| l.tick);
        let (mut value, mut count) = if self.looked.is_some_and(|t| t > last) {
            (0, 0)
        } else {
            (recent.value as i64, recent.count)
        };
        if let Some(top) = &self.top {
            let floor = top.value as i64 * PEAK_FLOOR / 100;
            if floor > value {
                value = floor;
                count = (top.count as i64 * PEAK_FLOOR / 100).max(1) as u16;
            }
        }
        Some(Estimate {
            value,
            count,
            age: tick.saturating_sub(last),
        })
    }
}

impl World {
    /// Take in the enemy army seat `seat` sees now (once a second).
    pub(super) fn note_army(&self, seat: u8, c: &mut Commander) {
        let tick = self.tick;
        c.army.samples.retain(|s| s.tick + ARMY_WINDOW > tick);
        let seen: Vec<&Unit> = self
            .units
            .iter()
            .filter(|u| {
                self.enemies(seat, u.team) && !u.kind.def().worker && self.sees_unit(seat, u)
            })
            .collect();
        if seen.is_empty() {
            // (an empty look: one of their headquarters or army buildings in sight, no army about: "seen nothing
            // there"; it never makes the estimate younger)
            let looked = self.bldgs.iter().any(|b| {
                let d = b.kind.def();
                self.enemies(seat, b.team)
                    && (d.hq || d.trains.iter().any(|u| !u.def().worker))
                    && self.sees_bldg(seat, b)
            });
            if looked {
                c.army.looked = Some(tick);
            }
            return;
        }
        let mut kinds: Vec<(UnitKind, u16)> = Vec::new();
        for u in &seen {
            match kinds.iter_mut().find(|k| k.0 == u.kind) {
                Some(k) => k.1 += 1,
                None => kinds.push((u.kind, 1)),
            }
        }
        kinds.sort_by_key(|k| k.0.index());
        let n = seen.len() as f64;
        let at = ArmyAt {
            tick,
            count: seen.len() as u16,
            value: seen.iter().map(|u| u.kind.def().cost[0]).sum(),
            kinds,
            x: seen.iter().map(|u| u.x).sum::<f64>() / n,
            y: seen.iter().map(|u| u.y).sum::<f64>() / n,
        };
        c.army.samples.push(at.clone());
        if c.army.top.as_ref().is_none_or(|t| at.value >= t.value) {
            c.army.top = Some(at.clone());
        }
        c.army.last = Some(at);
    }

    /// A wave's strength check: Ok when `mine` (the pool's value, gold) is at least `vs`% of the enemy estimate; else
    /// why not, in words ("estimate 1:40 old, scout first"; "no estimate yet, scout first"; "600 vs their ~2000 (14
    /// units)"). An estimate older than `ESTIMATE_STALE` is not trusted.
    pub(super) fn strength_check(&self, c: &Commander, mine: i64, vs: u16) -> Result<(), String> {
        let Some(e) = c.army.estimate(self.tick) else {
            return Err("no estimate yet, scout first".into());
        };
        if e.age > ESTIMATE_STALE {
            let s = e.age / crate::TICK_RATE;
            return Err(format!(
                "estimate {}:{:02} old, scout first",
                s / 60,
                s % 60
            ));
        }
        if mine.saturating_mul(100) < vs as i64 * e.value {
            return Err(format!("{mine} vs their ~{} ({} units)", e.value, e.count));
        }
        Ok(())
    }
}
