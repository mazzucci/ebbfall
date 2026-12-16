//! The commander in the state hash: only seats with it on (a game without one hashes as before, the goldens' games).

use super::*;

fn mix_f(mix: &mut impl FnMut(i32), v: f64) {
    mix(jsmath::to_i32(v * 16.0));
}

/// An item: its exact wire numbers (codec.rs).
fn mix_item(mix: &mut impl FnMut(i32), item: &Item) {
    let mut words = Vec::new();
    super::codec::encode_item(item, &mut words);
    mix(words.len() as i32);
    for v in words {
        mix_f(mix, v);
    }
}

impl World {
    pub(in crate::world) fn hash_commander(&self, mix: &mut impl FnMut(i32)) {
        for (seat, c) in self.commander.iter().enumerate() {
            let Some(c) = c else { continue };
            mix(0x434d4452);
            mix(seat as i32);
            mix(c.paused as i32);
            mix(c.items.len() as i32);
            for run in &c.items {
                mix_item(mix, &run.item);
                mix(run.state.code());
                mix(run.started as i32);
                mix(run.members.len() as i32);
                run.members.iter().for_each(|&id| mix(id as i32));
                mix(run.given.len() as i32);
                run.given.iter().for_each(|&id| mix(id as i32));
                mix(run.site.unwrap_or(0) as i32);
                mix(run.count as i32);
                if let Some((x, y)) = run.point {
                    mix_f(mix, x);
                    mix_f(mix, y);
                }
                mix(run.ended as i32);
                mix(run.resolved as i32);
                mix(run.seen as i32);
                mix(run.fell.map_or(0, |f| 1 + f as i32));
                mix(run.saving.map_or(-1, |t| t as i32));
                mix(run.mark);
                mix(run.started_with as i32);
                mix(run.calm.map_or(-1, |t| t as i32));
                mix(run.seq as i32);
                mix(run.acted as i32);
                mix(run.spent.len() as i32);
                for &(t, g) in &run.spent {
                    mix(t as i32);
                    mix(g);
                }
                mix(run.bought.map_or(-1, |t| t as i32));
                mix(run.hungry as i32);
                mix(run.starved.map_or(-1, |t| t as i32));
                mix(run.short.map_or(-1, |t| t as i32));
                mix(run.want);
                if let Some((x, y)) = run.from {
                    mix(jsmath::to_i32(x * 16.0));
                    mix(jsmath::to_i32(y * 16.0));
                }
                mix(run.leashed as i32);
                mix(run.skipped.len() as i32);
                for &(b, t) in &run.skipped {
                    mix(b as i32);
                    mix(t as i32);
                }
            }
            mix(c.player_drives as i32);
            mix(c.next_seq as i32);
            mix(c.sent.len() as i32);
            for &(id, t) in &c.sent {
                mix(id as i32);
                mix(t as i32);
            }
            let army = |mix: &mut dyn FnMut(i32), a: &ArmyAt| {
                mix(a.tick as i32);
                mix(a.count as i32);
                mix(a.value);
                for &(k, n) in &a.kinds {
                    mix(k.index() as i32);
                    mix(n as i32);
                }
                mix(jsmath::to_i32(a.x * 16.0));
                mix(jsmath::to_i32(a.y * 16.0));
            };
            mix(c.army.samples.len() as i32);
            for a in &c.army.samples {
                army(mix, a);
            }
            if let Some(a) = &c.army.last {
                army(mix, a);
            }
            if let Some(a) = &c.army.top {
                army(mix, a);
            }
            mix(c.army.looked.map_or(-1, |t| t as i32));
            mix(c.pulled.len() as i32);
            for &(id, t) in &c.pulled {
                mix(id as i32);
                mix(t as i32);
            }
            mix(c.reflex.len() as i32);
            for &(id, (x, y)) in &c.reflex {
                mix(id as i32);
                mix(jsmath::to_i32(x * 16.0));
                mix(jsmath::to_i32(y * 16.0));
            }
            mix(c.mined.len() as i32);
            for &(t, g) in &c.mined {
                mix(t as i32);
                mix(jsmath::to_i32(g as f64));
            }
            mix(c.known.len() as i32);
            for k in &c.known {
                mix(k.id as i32);
                mix(k.kind.index() as i32);
                mix(k.team as i32);
                mix(k.tx);
                mix(k.ty);
            }
            mix(c.empty_mines.len() as i32);
            c.empty_mines.iter().for_each(|&id| mix(id as i32));
            if let Some(p) = &c.pending {
                mix(p.item as i32);
                mix(p.at as i32);
                mix(p.cmds.len() as i32);
                for cmd in &p.cmds {
                    for v in cmd.encode() {
                        mix_f(mix, v);
                    }
                }
                match &p.effect {
                    Outcome::None => mix(0),
                    Outcome::Given(ids) => {
                        mix(1);
                        ids.iter().for_each(|&id| mix(id as i32));
                    }
                    Outcome::Site {
                        kind,
                        tx,
                        ty,
                        worker,
                    } => {
                        mix(2);
                        mix(kind.index() as i32);
                        mix(*tx);
                        mix(*ty);
                        mix(*worker as i32);
                    }
                    Outcome::Queued(b) => {
                        mix(3);
                        mix(*b as i32);
                    }
                    Outcome::Research(b, level) => {
                        mix(4);
                        mix(*b as i32);
                        mix(*level as i32);
                    }
                    Outcome::Wave(ids) => {
                        mix(5);
                        ids.iter().for_each(|&id| mix(id as i32));
                    }
                    Outcome::Raze(b, ids) => {
                        mix(6);
                        mix(*b as i32);
                        ids.iter().for_each(|&id| mix(id as i32));
                    }
                }
            }
            mix(c.acts.len() as i32);
            if let Some(&t) = c.acts.last() {
                mix(t as i32);
            }
            mix(c.finished.len() as i32);
            for &(id, ok) in &c.finished {
                mix(id as i32);
                mix(ok as i32);
            }
            let r = c.rules;
            mix(r.focus.map_or(0, |k| k.index() as i32 + 1));
            mix(r.retreat_below as i32);
            mix(r.repairers as i32);
        }
    }
}
