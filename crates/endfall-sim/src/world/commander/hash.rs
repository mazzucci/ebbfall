//! The commander in the state hash: only seats with it on (a game without one hashes as before, the goldens' games).

use super::*;

fn mix_f(mix: &mut impl FnMut(i32), v: f64) {
    mix(jsmath::to_i32(v * 16.0));
}

fn mix_group(mix: &mut impl FnMut(i32), g: &Group) {
    match g {
        Group::Units(ids) => {
            mix(0);
            mix(ids.len() as i32);
            ids.iter().for_each(|&id| mix(id as i32));
        }
        Group::Pick {
            kinds,
            x,
            y,
            r,
            count,
        } => {
            mix(1);
            mix(kinds.len() as i32);
            kinds.iter().for_each(|k| mix(k.index() as i32));
            mix_f(mix, *x);
            mix_f(mix, *y);
            mix_f(mix, *r);
            mix(*count as i32);
        }
    }
}

fn mix_item(mix: &mut impl FnMut(i32), item: &Item) {
    mix(item.id as i32);
    match item.when {
        None => mix(0),
        Some(When::Gold(n)) => {
            mix(1);
            mix(n);
        }
        Some(When::Ready(k, n)) => {
            mix(2);
            mix(k.index() as i32);
            mix(n as i32);
        }
        Some(When::Built(k)) => {
            mix(3);
            mix(k.index() as i32);
        }
        Some(When::Done(id)) => {
            mix(4);
            mix(id as i32);
        }
        Some(When::Time(t)) => {
            mix(5);
            mix(t as i32);
        }
    }
    match &item.body {
        Body::Build {
            kind,
            tx,
            ty,
            builder,
        } => {
            mix(10);
            mix(kind.index() as i32);
            mix(*tx);
            mix(*ty);
            mix(builder.unwrap_or(0) as i32);
        }
        Body::Train { kind, count, at } => {
            mix(11);
            mix(kind.index() as i32);
            mix(*count as i32);
            mix(at.unwrap_or(0) as i32);
        }
        Body::Research { up } => {
            mix(12);
            mix(up.index() as i32);
        }
        Body::Move { group, x, y } => {
            mix(13);
            mix_group(mix, group);
            mix_f(mix, *x);
            mix_f(mix, *y);
        }
        Body::Attack { group, target } => {
            mix(14);
            mix_group(mix, group);
            match *target {
                Target::Unit(t) => mix(t as i32),
                Target::Area(x, y) => {
                    mix_f(mix, x);
                    mix_f(mix, y);
                }
            }
        }
        Body::Gather { group, mine } => {
            mix(15);
            mix_group(mix, group);
            mix(*mine as i32);
        }
        Body::Hold { group, x, y, r } => {
            mix(16);
            mix_group(mix, group);
            mix_f(mix, *x);
            mix_f(mix, *y);
            mix_f(mix, *r);
        }
        Body::Defend { x, y, r } => {
            mix(17);
            mix_f(mix, *x);
            mix_f(mix, *y);
            mix_f(mix, *r);
        }
        Body::Rules {
            focus,
            retreat_below,
            repairers,
        } => {
            mix(18);
            mix(focus.map_or(0, |k| k.index() as i32 + 1));
            mix(*retreat_below as i32);
            mix(*repairers as i32);
        }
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
            }
            mix(c.player_drives as i32);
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
