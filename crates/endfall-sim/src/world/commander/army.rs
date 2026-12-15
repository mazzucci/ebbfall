//! The enemy army a commander seat has seen (sight only): each second with some in sight, its count, value, kinds and
//! middle, kept over the last `ARMY_WINDOW`, and the last such sample however old. A wave's strength check reads it, and
//! the header shows it (`enemy.army`). Plan state: hashed while on, taken in every second whoever drives.

use super::*;

impl ArmySeen {
    /// The largest army seen at once over the last `ARMY_WINDOW` (ties: the later), else the last seen however old.
    pub fn peak(&self) -> Option<&ArmyAt> {
        self.samples
            .iter()
            .max_by(|a, b| a.count.cmp(&b.count).then(a.tick.cmp(&b.tick)))
            .or(self.last.as_ref())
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
        c.army.last = Some(at);
    }
}
