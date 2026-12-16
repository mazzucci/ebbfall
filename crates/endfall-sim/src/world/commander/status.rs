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
        self.words_with(None)
    }

    /// `words`, its group counted as `units` living members once resolved (a group's size now, not at its start).
    pub fn words_with(&self, units: Option<usize>) -> String {
        let group = |g: &Group| match (units, g) {
            (Some(n), _) => counted("unit", n),
            (None, Group::Units(ids)) => counted("unit", ids.len()),
            (None, Group::Pick { count: 0, .. }) => "units".into(),
            (None, Group::Pick { count, .. }) => counted("unit", *count as usize),
        };
        match &self.body {
            Body::Build { kind, tx, ty, .. } => format!("build {} {tx},{ty}", kind.def().name),
            Body::Train { kind, count, .. } => {
                format!("train {}", counted(kind.def().name, *count as usize))
            }
            Body::Research { up } => format!("research {}", up.def().name),
            Body::Move { group: g, x, y } => format!("move {} to {}", group(g), point(*x, *y)),
            Body::Attack {
                group: g, target, ..
            } => match *target {
                Target::Unit(_) => format!("attack with {}", group(g)),
                Target::Area(x, y) => format!("attack {} with {}", point(x, y), group(g)),
            },
            Body::Gather { group: g, .. } => format!("gather with {}", group(g)),
            Body::Hold { group: g, x, y, .. } => {
                format!("hold {} with {}", point(*x, *y), group(g))
            }
            Body::Defend { x, y, .. } => format!("defend {}", point(*x, *y)),
            Body::Rules { .. } => "rules".into(),
            Body::BuildAt { kind, mine, .. } => format!("build {} by mine {mine}", kind.def().name),
            Body::Produce { mix, share, .. } => {
                let kinds: Vec<&str> = mix
                    .iter()
                    .filter(|m| m.1 > 0)
                    .map(|m| m.0.def().name)
                    .collect();
                let share = share.map_or(String::new(), |s| format!(" ({s}% share)"));
                format!("produce {}{share}", kinds.join(", "))
            }
            Body::Wave {
                n, target, repeat, ..
            } => {
                let at = match *target {
                    Target::Unit(_) => "an enemy".into(),
                    Target::Area(x, y) => point(x, y),
                };
                let every = if *repeat { "waves" } else { "a wave" };
                format!("{every} of {n} at {at}")
            }
            Body::Raze { x, y, r, .. } => format!("raze {} within {r}", point(*x, *y)),
            Body::Scout { places: None, .. } => "scout the mines not seen".into(),
            Body::Scout {
                places: Some(ps), ..
            } => format!("scout {}", counted("place", ps.len())),
        }
    }
}

impl World {
    /// What a spend item's next purchase costs seat `seat` (gold), if it is one.
    pub fn item_cost(&self, seat: u8, body: &Body) -> Option<i32> {
        Some(match *body {
            Body::Build { kind, .. } | Body::BuildAt { kind, .. } => kind.def().cost[0],
            Body::Train { kind, .. } => self.unit_cost(seat, kind)[0],
            Body::Research { up } => up.cost(self.upgrades[seat as usize][up.index()] + 1)[0],
            _ => return None,
        })
    }

    /// An item in words as it stands now: a group's living members, a produce's units queued, a wave's waves sent and
    /// its pool now.
    fn run_words(&self, seat: u8, r: &Run) -> String {
        let alive = r
            .members
            .iter()
            .filter(|&&id| self.unit(id).is_some())
            .count();
        let words = r.item.words_with(r.resolved.then_some(alive));
        let scout = || {
            r.members
                .iter()
                .find_map(|&id| self.unit(id))
                .map(|u| format!(", scouting with a {}", u.kind.def().name))
                .unwrap_or_default()
        };
        match &r.item.body {
            Body::Produce { .. } => {
                let minute = r
                    .spent
                    .iter()
                    .filter(|s| s.0 + 60 * crate::TICK_RATE > self.tick)
                    .count();
                format!(
                    "{words}: {} queued so far, {minute} in the last minute",
                    r.count
                )
            }
            Body::Wave { pool, extra, .. } => {
                let mut w = format!("{words}: {} sent", r.count);
                if pool.is_none() {
                    w += &format!(", {} at home", self.home_army(seat).len());
                }
                // (the strength check, while it holds the wave: the home pool's value against the estimate; army.rs)
                if let Some((vs, _)) = extra
                    && *vs > 0
                    && let Some(c) = self.commander_of(seat)
                {
                    let mine: i64 = match pool {
                        None => self
                            .home_army(seat)
                            .iter()
                            .map(|&id| self.u(id).kind.def().cost[0] as i64)
                            .sum(),
                        Some(_) => i64::MAX, // (a selector's pool: only a missing or stale estimate told)
                    };
                    if let Err(why) = self.strength_check(c, mine, *vs) {
                        w += &format!(", waiting: {why}");
                    }
                }
                w
            }
            Body::Raze { .. } if r.resolved => format!("{words} with {}", counted("unit", alive)),
            Body::Scout { .. } => format!("{words}{}", scout()),
            Body::BuildAt { .. } if r.state == State::Waiting(Why::NeedsScouting) => {
                format!("{words}{}", scout())
            }
            _ => words,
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
                .str("what", &self.run_words(seat, r))
                .str("state", r.state.key());
            if let State::Waiting(w) | State::Failed(w) = r.state {
                // (an item waiting behind a spend item says what that one saves for)
                let words = match w {
                    Why::After(n) => c
                        .items
                        .iter()
                        .find(|s| s.item.id == n)
                        .map_or(w.words(), |s| {
                            format!("{} (saving for {})", w.words(), s.item.words())
                        }),
                    _ => w.words(),
                };
                o = o.str("reason", &words);
            }
            // (its start condition: met already, or not yet; a `when built` counts the buildings standing)
            if r.item.when.is_some() {
                let met = r.started || self.condition(seat, c, r.item.when) == Ok(true);
                o = o.str("when", if met { "met" } else { "waiting" });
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
