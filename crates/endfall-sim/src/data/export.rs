//! The tables as JSON for the client, through one small writer (also used for the snapshot schema).

use super::*;
use std::fmt::Display;

/// A JSON object written field by field, keys in the order given.
#[derive(Default)]
pub(crate) struct Obj(String);

impl Obj {
    pub fn new() -> Obj {
        Obj::default()
    }
    /// A field whose value is already JSON.
    pub fn raw(mut self, key: &str, json: impl Display) -> Obj {
        if !self.0.is_empty() {
            self.0.push(',');
        }
        self.0 += &format!("\"{key}\":{json}");
        self
    }
    /// A number or a boolean.
    pub fn num(self, key: &str, v: impl Display) -> Obj {
        self.raw(key, v)
    }
    pub fn str(self, key: &str, v: &str) -> Obj {
        self.raw(key, quote(v))
    }
    pub fn done(self) -> String {
        format!("{{{}}}", self.0)
    }
}

/// A JSON string (the tables hold no quotes or backslashes, but a name with one stays valid).
pub(crate) fn quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// A JSON array of values that are already JSON.
pub(crate) fn array<T: Display>(items: impl IntoIterator<Item = T>) -> String {
    format!(
        "[{}]",
        items
            .into_iter()
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",")
    )
}

/// A JSON object of (key, JSON value) pairs, in order.
fn map(items: impl IntoIterator<Item = (&'static str, String)>) -> String {
    items
        .into_iter()
        .fold(Obj::new(), |o, (k, v)| o.raw(k, v))
        .done()
}

fn keys<T>(xs: &[T], key: impl Fn(&T) -> &'static str) -> String {
    array(xs.iter().map(|x| quote(key(x))))
}

/// A table field as JSON (what `def_struct!` writes for each exported field).
pub(crate) trait ToJson {
    fn to_json(&self) -> String;
}
impl ToJson for f64 {
    fn to_json(&self) -> String {
        self.to_string()
    }
}
impl ToJson for i32 {
    fn to_json(&self) -> String {
        self.to_string()
    }
}
impl ToJson for bool {
    fn to_json(&self) -> String {
        self.to_string()
    }
}
impl ToJson for &'static str {
    fn to_json(&self) -> String {
        quote(self)
    }
}
impl ToJson for [i32; 2] {
    fn to_json(&self) -> String {
        array(self)
    }
}
impl ToJson for Option<ProjKind> {
    fn to_json(&self) -> String {
        match self {
            Some(ProjKind::Bolt) => "\"bolt\"",
            Some(ProjKind::Shell) => "\"shell\"",
            Some(ProjKind::Missile) => "\"missile\"",
            None => "null",
        }
        .to_string()
    }
}
impl ToJson for Move {
    fn to_json(&self) -> String {
        quote(match self {
            Move::Walk => "walk",
            Move::Amph => "amph",
            Move::Fly => "fly",
        })
    }
}
impl ToJson for Option<Upgrade> {
    fn to_json(&self) -> String {
        self.map_or("null".to_string(), |u| quote(u.def().key))
    }
}
impl ToJson for Option<BldgKind> {
    fn to_json(&self) -> String {
        self.map_or("null".to_string(), |b| quote(b.def().key))
    }
}
impl ToJson for &'static [UnitKind] {
    fn to_json(&self) -> String {
        keys(self, |u| u.def().key)
    }
}
impl ToJson for &'static [Upgrade] {
    fn to_json(&self) -> String {
        keys(self, |u| u.def().key)
    }
}
impl ToJson for &'static [AbilityKind] {
    fn to_json(&self) -> String {
        keys(self, |a| a.def().key)
    }
}
impl ToJson for Option<Weapon> {
    fn to_json(&self) -> String {
        self.map_or("null".to_string(), |w| w.to_json())
    }
}

fn upgrade(d: &UpgradeDef) -> String {
    let (effect, of): (&str, String) = match d.effect {
        Effect::Weapons => ("weapons", String::new()),
        Effect::Armor => ("armor", String::new()),
        Effect::Shields => ("shields", String::new()),
        Effect::Unlock(a) => ("unlock", a.def().key.to_string()),
        // (its units' keys, comma-separated)
        Effect::Speed(us) => (
            "speed",
            us.iter().map(|u| u.def().key).collect::<Vec<_>>().join(","),
        ),
        Effect::BuildSpeed => ("build", String::new()),
        Effect::MineLoad => ("mine", String::new()),
        Effect::PumpRate => ("trade", String::new()),
        Effect::EnergyCost => ("energy", String::new()),
    };
    Obj::new()
        .str("name", d.name)
        .str("short", d.short)
        .str("effect", effect)
        .str("of", &of)
        .num("levels", d.levels)
        .raw("req", d.req.to_json())
        .raw("cost", array(d.cost.map(array)))
        .raw("time", array(d.time))
        .raw(
            "level_names",
            array(
                d.level_names
                    .iter()
                    .map(|(full, short)| format!("[{},{}]", quote(full), quote(short))),
            ),
        )
        .done()
}

fn diff(d: &Diff) -> String {
    Obj::new()
        .num("income", d.income)
        .num("wave", d.wave)
        .num("waveGrow", d.wave_grow)
        .num("harv", d.harv)
        .num("rax", d.rax)
        .num("first", d.first)
        .num("gap", d.gap)
        .done()
}

fn faction(f: &Faction) -> String {
    Obj::new()
        .str("name", f.name)
        .str("hq", f.hq.def().key)
        .str("worker", f.worker.def().key)
        .raw("buildBasic", keys(f.build_basic, |k| k.def().key))
        .raw("buildAdvanced", keys(f.build_advanced, |k| k.def().key))
        .str("supply", f.supply.def().key)
        .raw(
            "market",
            f.market.map_or("null".to_string(), |k| quote(k.def().key)),
        )
        .num("repairs", f.repairs)
        .num("grid", f.grid)
        .str("money", f.money)
        .str("ore", f.ore)
        .done()
}

/// The tables as JSON: build:wasm writes them to src/engine/pkg/data.js, the client's single source of game numbers.
pub fn data_json() -> String {
    let consts = Obj::new()
        .num("tile", TILE)
        .num("mw", crate::map::MapSize::DEFAULT.w) // (the default map's; a game's own is Game.mapW/mapH)
        .num("mh", crate::map::MapSize::DEFAULT.h)
        .num("dt", DT)
        .num("player", PLAYER)
        .num("enemy", ENEMY)
        .num("tech_speed", TECH_SPEED)
        .num("tech_build", TECH_BUILD)
        .num("recovery_delay", RECOVERY_DELAY)
        .num("recovery_rate", RECOVERY_RATE)
        .num("pump_rate", PUMP_RATE)
        .num("turbine_rate", TURBINE_RATE)
        .raw("energy_cost", array(ENERGY_COST))
        .num("pop_max", POP_MAX)
        .num("grid_max", GRID_MAX)
        .raw("drill_load", array(DRILL_LOAD))
        .raw("trade_rate", array(TRADE_RATE))
        .done();
    Obj::new()
        .raw("consts", consts)
        .raw(
            "units",
            map(UNIT_KINDS.map(|k| (k.def().key, k.def().to_json()))),
        )
        .raw(
            "buildings",
            map(BLDG_KINDS.map(|k| (k.def().key, k.def().to_json()))),
        )
        .raw(
            "upgrades",
            map(UPGRADES.map(|u| (u.def().key, upgrade(u.def())))),
        )
        .raw(
            "abilities",
            map(ABILITIES.map(|a| (a.def().key, a.def().to_json()))),
        )
        .raw("diff", array(DIFF.iter().map(diff)))
        .raw("factions", map(FACTIONS.map(|f| (f.key, faction(f)))))
        .raw("radio", radio_json())
        .done()
}

/// The Data center's area and the signal (data/radio.rs): the machines the signal speeds up, the area each building
/// gives (tiles, `areas`), the buildings that give the signal across the whole map (`wide`), the machines' speed with it
/// and without it (multiples), and the buildings placed only inside the area (`within`).
fn radio_json() -> String {
    let machines = UNIT_KINDS
        .iter()
        .filter(|&&k| radio::needs_range(k))
        .map(|k| quote(k.def().key));
    let areas = BLDG_KINDS
        .iter()
        .filter(|&&k| radio::area_of(k) > 0.0)
        .map(|k| (k.def().key, radio::area_of(*k).to_string()));
    let wide = BLDG_KINDS
        .iter()
        .filter(|&&k| radio::map_wide(k))
        .map(|k| quote(k.def().key));
    let within = BLDG_KINDS
        .iter()
        .filter(|&&k| {
            FACTIONS
                .iter()
                .any(|f| f.builds(k) && radio::needs_area(f.hq, k))
        })
        .map(|k| quote(k.def().key));
    Obj::new()
        .raw("machines", array(machines))
        .raw("areas", map(areas))
        .raw("wide", array(wide))
        .raw("within", array(within))
        .num("boost", radio::IN_RANGE_SPEED)
        .num("slow", radio::OUT_OF_RANGE_SPEED)
        .done()
}
