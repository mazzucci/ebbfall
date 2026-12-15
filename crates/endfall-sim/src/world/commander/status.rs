//! A plan as JSON (`Game::planStatus`: the debug view and the model): the queue with each item's state, and which
//! units are the player's. Read-only.

use super::*;
use crate::data::{Obj, array, quote};

/// A name with its count: "6 Knights", "1 Barracks".
pub fn counted(name: &str, n: usize) -> String {
    if n == 1 || name.ends_with('s') {
        return format!("{n} {name}");
    }
    let consonant_y =
        name.ends_with('y') && !name[..name.len() - 1].ends_with(['a', 'e', 'i', 'o', 'u']);
    if consonant_y {
        format!("{n} {}ies", &name[..name.len() - 1])
    } else {
        format!("{n} {name}s")
    }
}

fn point(x: f64, y: f64) -> String {
    format!("{},{}", jsmath::to_i32(x / TILE), jsmath::to_i32(y / TILE))
}

impl Item {
    /// The item in a few words: "build Barracks 34,52", "train 6 Knights", "move 8 units to 40,12" (tiles).
    pub fn words(&self) -> String {
        let group = |g: &Group| match g {
            Group::Units(ids) => counted("unit", ids.len()),
            Group::Pick { count: 0, .. } => "units".into(),
            Group::Pick { count, .. } => counted("unit", *count as usize),
        };
        match &self.body {
            Body::Build { kind, tx, ty, .. } => format!("build {} {tx},{ty}", kind.def().name),
            Body::Train { kind, count, .. } => {
                format!("train {}", counted(kind.def().name, *count as usize))
            }
            Body::Research { up } => format!("research {}", up.def().name),
            Body::Move { group: g, x, y } => format!("move {} to {}", group(g), point(*x, *y)),
            Body::Attack { group: g, target } => match *target {
                Target::Unit(_) => format!("attack with {}", group(g)),
                Target::Area(x, y) => format!("attack {} with {}", point(x, y), group(g)),
            },
            Body::Gather { group: g, .. } => format!("gather with {}", group(g)),
            Body::Hold { group: g, x, y, .. } => {
                format!("hold {} with {}", point(*x, *y), group(g))
            }
            Body::Defend { x, y, .. } => format!("defend {}", point(*x, *y)),
            Body::Rules { .. } => "rules".into(),
        }
    }
}

fn ids(v: &[Id]) -> String {
    array(v.iter())
}

impl World {
    /// Seat `seat`'s plan as JSON: `{on: false}` while off.
    pub fn plan_json(&self, seat: u8) -> String {
        let Some(c) = self.commander_of(seat) else {
            return Obj::new().num("on", false).done();
        };
        let (minute, second) = c.recent_actions(self.tick);
        let items = c.items.iter().map(|r| {
            let mut o = Obj::new()
                .num("id", r.item.id)
                .str("kind", r.item.body.key())
                .str("what", &r.item.words())
                .str("state", r.state.key());
            if let State::Waiting(w) | State::Failed(w) = r.state {
                o = o.str("reason", &w.words());
            }
            o.raw("members", ids(&r.members))
                .raw("given", ids(&r.given))
                .raw("site", r.site.map_or("null".into(), |s| s.to_string()))
                .num("count", r.count)
                .done()
        });
        let pending = c.pending.as_ref().map_or("null".into(), |p| {
            Obj::new()
                .num("item", p.item)
                .num("at", p.at)
                .num("orders", p.cmds.len())
                .done()
        });
        let recent = array(c.recent.iter().map(|(id, what, state)| {
            let mut o = Obj::new()
                .num("id", id)
                .str("what", what)
                .str("state", state.key());
            if let State::Failed(w) = state {
                o = o.str("reason", &w.words());
            }
            o.done()
        }));
        Obj::new()
            .num("on", true)
            .str(
                "driver",
                if c.player_drives {
                    "player"
                } else {
                    "commander"
                },
            )
            .num("paused", c.paused)
            .raw("items", array(items))
            .raw("pending", pending)
            .raw("recent", recent)
            .raw(
                "actions",
                Obj::new()
                    .num("minute", minute)
                    .num("second", second)
                    .num("perMinute", hands::HANDS.apm)
                    .done(),
            )
            .raw(
                "focus",
                c.rules.focus.map_or("null".into(), |k| quote(k.def().name)),
            )
            .done()
    }
}
