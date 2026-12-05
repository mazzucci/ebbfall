//! Player-seat bindings. The wire reader checks JS numbers before converting to integer IDs or values.
use super::*;
use data::{DUTY_VERSION, DutyKind, DutyOrder, DutyStatus, Obj, SetBy, duty_preset};

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(js_name = setDuty)]
    pub fn set_duty(&mut self, kind: &str, version: f64, values: &[f64], expires: f64) -> String {
        let Some(kind) = DutyKind::parse(kind) else {
            return "Unknown duty".into();
        };
        if values.len() > 2 * (data::BLDG_KINDS.len() + UNIT_KINDS.len()) + 2 {
            return "Too many duty targets".into();
        }
        let mut wire = vec![20., self.me as f64, 0., kind as u8 as f64, version, expires];
        wire.extend_from_slice(values);
        let Some((cmd, n)) = Command::decode(&wire) else {
            return "Malformed duty".into();
        };
        if n != wire.len() {
            return "Malformed duty".into();
        }
        res(self.apply(&cmd))
    }

    #[wasm_bindgen(js_name = pauseDuty)]
    pub fn pause_duty(&mut self, kind: &str, paused: bool) -> String {
        let Some(kind) = DutyKind::parse(kind) else {
            return "Unknown duty".into();
        };
        res(self.apply(&Command::Duty {
            owner: self.me,
            order: DutyOrder::Pause { kind, paused },
        }))
    }

    #[wasm_bindgen(js_name = clearDuty)]
    pub fn clear_duty(&mut self, kind: &str) -> String {
        let Some(kind) = DutyKind::parse(kind) else {
            return "Unknown duty".into();
        };
        res(self.apply(&Command::Duty {
            owner: self.me,
            order: DutyOrder::Clear(kind),
        }))
    }

    #[wasm_bindgen(js_name = dutyStatus)]
    pub fn duty_status(&self, kind: &str) -> String {
        let duty = DutyKind::parse(kind)
            .and_then(|k| self.w.duties.get(self.me as usize)?[k as usize].as_ref());
        let Some(d) = duty else { return "null".into() };
        let status = match d.status {
            DutyStatus::Active => Obj::new().str("state", "active"),
            DutyStatus::Paused => Obj::new().str("state", "paused"),
            DutyStatus::Waiting(r) => {
                let status = Obj::new().str("state", "waiting").str("reason", r.key());
                match r {
                    data::Waiting::NeedsBuilding(k) => status.str("building", k.def().key),
                    _ => status,
                }
            }
        };
        Obj::new()
            .num("version", d.version)
            .num("owner", d.owner)
            .str("kind", d.params.kind().key())
            .str(
                "setBy",
                match d.set_by {
                    SetBy::Player => "player",
                    SetBy::Agent => "agent",
                },
            )
            .num("paused", d.status == DutyStatus::Paused)
            .raw(
                "expires",
                d.expires.map_or("null".into(), |x| x.to_string()),
            )
            .raw("params", d.params.json())
            .raw("status", status.done())
            .done()
    }

    #[wasm_bindgen(js_name = dutyPreset)]
    pub fn duty_preset(&self, name: &str) -> String {
        let greedy = match name {
            "Steady" => false,
            "Greedy" => true,
            _ => return "null".into(),
        };
        let [economy, production] = duty_preset(self.w.factions[self.me as usize], greedy);
        Obj::new()
            .num("version", DUTY_VERSION)
            .raw("economy", economy.json())
            .raw("production", production.json())
            .done()
    }
}
