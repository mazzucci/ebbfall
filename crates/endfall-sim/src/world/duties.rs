//! Player standing orders. Only edits enter the replay log. Each tick regenerates their effects.
use super::*;

pub(super) type Work = Result<(), Waiting>;

impl World {
    pub(super) fn change_duty(
        &mut self,
        seat: u8,
        owner: u8,
        order: &DutyOrder,
    ) -> Result<(), String> {
        if owner != seat || self.is_ai(seat) || self.over {
            return Err("Duties require your own playing seat".into());
        }
        if self.commander_on(seat) {
            return Err("The commander plans for this seat: no duties while it is on".into());
        }
        let slots = &mut self.duties[seat as usize];
        match order {
            DutyOrder::Set {
                version,
                params,
                expires,
            } => {
                if *version != DUTY_VERSION {
                    return Err("Unknown duty version".into());
                }
                if expires.is_some_and(|t| t <= self.tick) {
                    return Err("Duty expiry must be in the future".into());
                }
                let bases = self
                    .bldgs
                    .iter()
                    .filter(|b| b.team == seat && b.done && b.kind.def().hq)
                    .count();
                let params = params.validated(self.factions[seat as usize], bases as i32)?;
                let slot = &mut slots[params.kind() as usize];
                let paused = slot
                    .as_ref()
                    .is_some_and(|d| d.status == DutyStatus::Paused);
                *slot = Some(Duty {
                    version: *version,
                    owner,
                    params,
                    expires: *expires,
                    set_by: SetBy::Player,
                    status: if paused {
                        DutyStatus::Paused
                    } else {
                        DutyStatus::Active
                    },
                });
            }
            DutyOrder::Pause { kind, paused } => {
                let duty = slots[*kind as usize].as_mut().ok_or("Duty is clear")?;
                if *paused {
                    duty.status = DutyStatus::Paused;
                } else if duty.status == DutyStatus::Paused {
                    duty.status = DutyStatus::Active;
                }
            }
            DutyOrder::Clear(kind) => slots[*kind as usize] = None,
        }
        Ok(())
    }

    pub(super) fn tick_duties(&mut self) {
        for seat in 0..self.seats() {
            for slot in &mut self.duties[seat] {
                if slot
                    .as_ref()
                    .is_some_and(|d| d.expires.is_some_and(|t| t <= self.tick))
                {
                    *slot = None;
                }
            }
            if self.duties[seat].iter().all(Option::is_none)
                || !self.tick.is_multiple_of(15)
                || self.over
                || self.out[seat]
                || self.is_ai(seat as u8)
            {
                continue;
            }
            let mut reserve = match &self.duties[seat][DutyKind::Economy as usize] {
                Some(Duty {
                    params: DutyParams::Economy(p),
                    ..
                }) => p.reserve,
                _ => 0,
            };
            for i in 0..2 {
                let Some(mut duty) = self.duties[seat][i].take() else {
                    continue;
                };
                if duty.status != DutyStatus::Paused {
                    let result = match &duty.params {
                        DutyParams::Economy(p) => self.run_economy(seat as u8, p, &mut reserve),
                        DutyParams::Production(p) => self.run_production(seat as u8, p, reserve),
                    };
                    duty.status = result.err().map_or(DutyStatus::Active, DutyStatus::Waiting);
                }
                self.duties[seat][i] = Some(duty);
            }
        }
    }

    pub(super) fn hash_duties(&self, mix: &mut impl FnMut(i32)) {
        for slots in &self.duties {
            for duty in slots.iter().flatten() {
                mix(0x44555459);
                mix(duty.owner as i32);
                mix(duty.version as i32);
                mix(duty.set_by as i32);
                mix(duty.params.kind() as i32);
                mix(duty.expires.is_some() as i32);
                mix(duty.expires.unwrap_or(0) as i32);
                mix(match duty.status {
                    DutyStatus::Active => 0,
                    DutyStatus::Paused => 1,
                    DutyStatus::Waiting(r) => match r {
                        Waiting::NeedsGold => 2,
                        Waiting::AtSupplyCap => 3,
                        Waiting::NeedsPrerequisite => 4,
                        Waiting::NoBuilderFree => 5,
                        Waiting::NoSpaceToBuild => 6,
                        Waiting::ProducersBusy => 7,
                        Waiting::NeedsBuilding(k) => 8 + k.index() as i32,
                    },
                });
                match &duty.params {
                    DutyParams::Economy(p) => {
                        for n in [p.workers, p.buffer, p.reserve, p.expand as i32] {
                            mix(n);
                        }
                    }
                    DutyParams::Production(p) => {
                        mix(p.buildings.len() as i32);
                        for (k, n) in &p.buildings {
                            mix(k.index() as i32);
                            mix(*n);
                        }
                        mix(p.units.len() as i32);
                        for (k, n) in &p.units {
                            mix(k.index() as i32);
                            mix(*n);
                        }
                    }
                }
            }
            if let Some(d) = slots.iter().flatten().next() {
                for u in &self.units {
                    if u.team == d.owner && self.time - u.told < 20. {
                        mix(u.id as i32);
                        mix(jsmath::round(u.told / DT) as i32);
                    }
                    if u.team == d.owner && u.manual_mine {
                        mix(u.id as i32);
                    }
                }
                for b in &self.bldgs {
                    if b.team == d.owner && (b.duty_site || b.duty_training) {
                        mix(b.id as i32);
                        mix(b.duty_site as i32);
                        mix(b.duty_training as i32);
                    }
                    if b.team == d.owner && b.manual_rally {
                        mix(b.id as i32);
                    }
                }
            }
        }
    }
}
