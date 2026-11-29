//! Live contact is observed independently of the postgame attack record, which sees both armies.
use super::attacks::near;
use crate::world::World;

#[derive(Clone, Debug, Default)]
pub(super) struct Contact {
    wave_arrived: bool,
    under_attack: bool,
}

impl Contact {
    /// First visible building reached by this wave and first visible attacker near home.
    pub fn observe(&mut self, w: &World, me: u8) -> [Option<(f64, f64)>; 2] {
        let wave = w.ai_wave_of(me);
        if wave.is_none() {
            self.wave_arrived = false;
        }
        let arrival = wave.filter(|_| !self.wave_arrived).and_then(|ids| {
            ids.iter().filter_map(|&id| w.unit(id)).find(|u| {
                w.bldgs
                    .iter()
                    .any(|b| w.enemies(me, b.team) && near(b, u.x, u.y) && w.sees_bldg(me, b))
            })
        });
        self.wave_arrived |= arrival.is_some();
        let enemy = w.units.iter().find(|u| {
            w.enemies(me, u.team)
                && u.kind.def().threat()
                && w.sees_unit(me, u)
                && w.bldgs.iter().any(|b| b.team == me && near(b, u.x, u.y))
        });
        let incoming = enemy.filter(|_| !self.under_attack);
        self.under_attack = enemy.is_some();
        [arrival, incoming].map(|u| u.map(|u| (u.x, u.y)))
    }
}
