//! Who owns each of a seat's units while its commander is on: the plan, unless a direct player order (an ordinary
//! command applied by `World::apply` for that seat) took it. Plan items never take a unit, whoever wrote them. A unit
//! goes back to the plan by a release edit, or by itself once idle `RELEASE_TICKS` after the player's last order to it
//! (a finished move or attack); a standing order (hold, stop) keeps it the player's until released.

use super::*;

impl World {
    /// After a direct order of seat `seat`'s player was carried out: the units it named are the player's.
    pub(in crate::world) fn claim_units(&mut self, seat: u8, cmd: &Command) {
        let Some(c) = self
            .commander
            .get_mut(seat as usize)
            .and_then(Option::as_mut)
        else {
            return;
        };
        let standing = matches!(cmd, Command::Stop { .. } | Command::Hold { .. });
        let named: &[Id] = match cmd {
            Command::Move { unit, .. }
            | Command::AttackMove { unit, .. }
            | Command::Attack { unit, .. }
            | Command::Stop { unit }
            | Command::Hold { unit }
            | Command::Build { unit, .. }
            | Command::Gather { unit, .. }
            | Command::Repair { unit, .. } => std::slice::from_ref(unit),
            Command::Place {
                builder: Some(unit),
                ..
            } => std::slice::from_ref(unit),
            Command::Formation { units, .. }
            | Command::GroupAttackMove { units, .. }
            | Command::Cast { units, .. } => units,
            _ => &[],
        };
        let tick = self.tick;
        for &id in named {
            if !self
                .units
                .binary_search_by_key(&id, |u| u.id)
                .is_ok_and(|i| self.units[i].team == seat)
            {
                continue;
            }
            let claim = Claim {
                id,
                at: tick,
                standing,
            };
            match c.claims.binary_search_by_key(&id, |cl| cl.id) {
                Ok(i) => c.claims[i] = claim,
                Err(i) => c.claims.insert(i, claim),
            }
        }
    }

    /// The runner's turn: claims of units gone are dropped, and units the player sent off that are idle again and
    /// `RELEASE_TICKS` past the player's last order go back to the plan (not a deployed gun: deploying stands).
    pub(super) fn release_idle(&self, c: &mut Commander) {
        let tick = self.tick;
        c.claims.retain(|cl| {
            let Some(u) = self.unit(cl.id) else {
                return false;
            };
            cl.standing || tick < cl.at + RELEASE_TICKS || u.task != Task::Idle || u.mode.is_some()
        });
    }
}
