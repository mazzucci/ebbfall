// Ordinary maps admit every seed. A mapped build uses maps/measure.rs instead.
use crate::{json::Json, trace::Setup};
use endfall_sim::map::MapKind;

pub fn feasible(_: MapKind, _: i32, _: u32, _: u32) -> bool {
    true
}

pub fn single(_: &Setup) -> bool {
    true
}

pub fn metadata() -> Option<Json> {
    None
}

pub fn markdown() -> String {
    String::new()
}
