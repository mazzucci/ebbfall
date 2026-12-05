//! Version one standing orders. Stable keys are the same keys used by the game data.
use super::*;

pub const DUTY_VERSION: u8 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DutyKind {
    Economy,
    Production,
}

impl DutyKind {
    pub fn parse(key: &str) -> Option<Self> {
        match key {
            "economy" => Some(Self::Economy),
            "production" => Some(Self::Production),
            _ => None,
        }
    }
    pub fn key(self) -> &'static str {
        match self {
            Self::Economy => "economy",
            Self::Production => "production",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetBy {
    Player,
    Agent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Waiting {
    NeedsGold,
    AtSupplyCap,
    NeedsPrerequisite,
    NoBuilderFree,
    NoSpaceToBuild,
    ProducersBusy,
    NeedsBuilding(BldgKind),
}

impl Waiting {
    pub fn key(self) -> &'static str {
        match self {
            Self::NeedsGold => "needsGold",
            Self::AtSupplyCap => "atSupplyCap",
            Self::NeedsPrerequisite | Self::NeedsBuilding(_) => "needsPrerequisite",
            Self::NoBuilderFree => "noBuilderFree",
            Self::NoSpaceToBuild => "noSpaceToBuild",
            Self::ProducersBusy => "producersBusy",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DutyStatus {
    Active,
    Waiting(Waiting),
    Paused,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EconomyDuty {
    pub workers: i32,
    pub buffer: i32,
    pub reserve: i32,
    pub expand: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ProductionDuty {
    pub buildings: Vec<(BldgKind, i32)>,
    pub units: Vec<(UnitKind, i32)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DutyParams {
    Economy(EconomyDuty),
    Production(ProductionDuty),
}

impl DutyParams {
    pub fn kind(&self) -> DutyKind {
        match self {
            Self::Economy(_) => DutyKind::Economy,
            Self::Production(_) => DutyKind::Production,
        }
    }

    pub(crate) fn validated(&self, faction: &Faction, bases: i32) -> Result<Self, String> {
        match self {
            Self::Economy(p) => Ok(Self::Economy(EconomyDuty {
                workers: p.workers.clamp(4, 80),
                buffer: p.buffer.clamp(0, 16),
                reserve: p.reserve.clamp(0, 2000),
                expand: p.expand,
            })),
            Self::Production(p) => {
                if p.buildings.len() > BLDG_KINDS.len() || p.units.len() > UNIT_KINDS.len() {
                    return Err("Too many duty targets".into());
                }
                let mut p = p.clone();
                p.buildings.sort_by_key(|(k, _)| k.index());
                p.units.sort_by_key(|(k, _)| k.index());
                if p.buildings.windows(2).any(|w| w[0].0 == w[1].0)
                    || p.units.windows(2).any(|w| w[0].0 == w[1].0)
                {
                    return Err("Duplicate duty target".into());
                }
                for (k, n) in &mut p.buildings {
                    let d = k.def();
                    if !faction.builds(*k)
                        || d.hq
                        || (d.trains.is_empty()
                            && d.researches.is_empty()
                            && d.per_hq == 0
                            && faction.ai.relay != Some(*k))
                    {
                        return Err("Unknown production building for this people".into());
                    }
                    let limit = if d.single {
                        1
                    } else if d.per_hq > 0 {
                        (d.per_hq * bases).min(8)
                    } else {
                        8
                    };
                    *n = (*n).clamp(0, limit);
                }
                for (k, n) in &mut p.units {
                    if !faction.trains(*k) {
                        return Err("Unknown trainable unit for this people".into());
                    }
                    *n = (*n).clamp(0, 10);
                }
                p.buildings.retain(|(_, n)| *n > 0);
                p.units.retain(|(_, n)| *n > 0);
                Ok(Self::Production(p))
            }
        }
    }

    pub(crate) fn json(&self) -> String {
        match self {
            Self::Economy(p) => Obj::new()
                .num("workers", p.workers)
                .num("buffer", p.buffer)
                .num("reserve", p.reserve)
                .num("expand", p.expand)
                .done(),
            Self::Production(p) => Obj::new()
                .raw(
                    "buildings",
                    p.buildings
                        .iter()
                        .fold(Obj::new(), |o, (k, n)| o.num(k.def().key, n))
                        .done(),
                )
                .raw(
                    "units",
                    p.units
                        .iter()
                        .fold(Obj::new(), |o, (k, n)| o.num(k.def().key, n))
                        .done(),
                )
                .done(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Duty {
    pub version: u8,
    pub owner: u8,
    pub params: DutyParams,
    pub set_by: SetBy,
    pub expires: Option<u32>,
    pub status: DutyStatus,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DutyOrder {
    Set {
        version: u8,
        params: DutyParams,
        expires: Option<u32>,
    },
    Pause {
        kind: DutyKind,
        paused: bool,
    },
    Clear(DutyKind),
}

/// The two presets for each people. Expansion aims for a second base.
pub fn duty_preset(f: &Faction, greedy: bool) -> [DutyParams; 2] {
    [
        DutyParams::Economy(EconomyDuty {
            workers: if greedy { 28 } else { 14 },
            buffer: 6,
            reserve: 0,
            expand: greedy,
        }),
        DutyParams::Production(ProductionDuty {
            buildings: f.duty_buildings.to_vec(),
            units: f.duty_units.to_vec(),
        }),
    ]
}
