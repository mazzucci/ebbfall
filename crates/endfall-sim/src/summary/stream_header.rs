//! The commander's header, for the model's start and wakes (`Game::commanderHeader`): the map and every seat's start
//! (public map knowledge, as the bot adapter's static map), its landmarks, every mine with its gold as last seen, its
//! buildings, its counts, the enemy it sees now and the enemy buildings it remembers, its army in groups (stable labels,
//! groups.rs), and candidate sites per building kind it can raise now (`World::plan_sites`: the AI's own placement and
//! site scorer, apart from each other and from the builds already planned). Player-facing names throughout; coarse place
//! words; the seat's own sight and memory only. Read-only, outside the hash.

use super::checkin::as_seen;
use super::groups::clusters;
use super::stream::{Stream, clock, coarse, kinds_of, middle, unit_words};
use super::{Summary, landmarks};
use crate::data::{Obj, array, quote, *};
use crate::map::Id;
use crate::world::{Task, World};

impl Stream {
    /// The header as JSON (see ARCHITECTURE.md, "Commander", for its shape).
    pub fn header(&mut self, s: &Summary, w: &World) -> String {
        let me = self.seat;
        let seat = me as usize;
        let tick = w.tick;
        let bases = landmarks::known(s, w, me);
        let place = |x: f64, y: f64| coarse(&as_seen(&landmarks::words(&bases, tick, x, y), me, w));
        self.memory.look(w, me);
        // landmarks: its bases and those it has seen (a second of one name numbered)
        let mut names: Vec<String> = Vec::new();
        let marks = array(bases.iter().map(|b| {
            let base = as_seen(&format!("seat {}'s {}", b.2, b.3), me, w);
            let n = names.iter().filter(|x| x.starts_with(&base)).count();
            let name = if n == 0 {
                base
            } else {
                format!("{base} {}", n + 1)
            };
            names.push(name.clone());
            Obj::new()
                .str("name", &name)
                .num("tx", crate::jsmath::to_i32(b.0))
                .num("ty", crate::jsmath::to_i32(b.1))
                .done()
        }));
        let starts = array(
            w.map
                .bases
                .iter()
                .take(w.seats())
                .enumerate()
                .map(|(s, &(tx, ty))| {
                    let who = if s == seat {
                        "you"
                    } else if w.allies(me, s as u8) {
                        "ally"
                    } else {
                        "enemy"
                    };
                    Obj::new()
                        .num("seat", s)
                        .str("who", who)
                        .str("people", w.factions[s].name)
                        .num("tx", tx)
                        .num("ty", ty)
                        .done()
                }),
        );
        // every mine (positions are public), its gold as last seen (null: not seen since the stream began); one seen
        // empty left out
        let table = self
            .mine_table
            .get_or_insert_with(|| super::mines::MineTable::new(w, me))
            .clone();
        let mines = array(
            w.map
                .nodes
                .iter()
                .filter(|n| self.memory.gold(n).is_none_or(|g| g > 0))
                .map(|n| {
                    let gold = self.memory.gold(n).map_or("null".into(), |g| g.to_string());
                    let (role, walk) = table.of(n.id).map_or((None, -1), |(r, d)| (r.clone(), d));
                    let workers = w
                        .units
                        .iter()
                        .filter(|u| {
                            u.team == me
                                && matches!(u.task, Task::Gather { node, .. } if node == n.id)
                        })
                        .count();
                    let mut o = Obj::new().num("id", n.id);
                    if let Some(role) = role {
                        o = o.str("role", &role);
                    }
                    o = o
                        .str("at", &place(n.x, n.y))
                        .num("tx", n.tx)
                        .num("ty", n.ty)
                        .num("walk", walk)
                        .raw("gold", gold);
                    if workers > 0 {
                        o = o.num("workers", workers);
                    }
                    o.done()
                }),
        );
        let research = array(
            UPGRADES
                .iter()
                .enumerate()
                .filter(|(i, _)| w.upgrades[seat][*i] > 0)
                .map(|(i, up)| quote(&up.level_name(w.upgrades[seat][i]))),
        );
        let buildings = array(w.bldgs.iter().filter(|b| b.team == me).map(|b| {
            let o = Obj::new()
                .num("id", b.id)
                .str("name", b.kind.def().name)
                .num("tx", b.tx)
                .num("ty", b.ty)
                .num("done", b.done);
            let o = if b.done {
                o
            } else {
                o.num("progress", crate::jsmath::round(b.progress * 100.0) / 100.0)
            };
            o.num("queue", b.queue.len()).done()
        }));
        let workers = w
            .units
            .iter()
            .filter(|u| u.team == me && u.kind.def().worker)
            .count();
        let army: Vec<Id> = w
            .units
            .iter()
            .filter(|u| u.team == me && !u.kind.def().worker)
            .map(|u| u.id)
            .collect();
        // the enemy: units in sight now, buildings as remembered
        let foe_units = array(
            w.units
                .iter()
                .filter(|u| w.enemies(me, u.team) && w.sees_unit(me, u))
                .map(|u| {
                    Obj::new()
                        .num("id", u.id)
                        .str("name", u.kind.def().name)
                        .num("seat", u.team)
                        .num("tx", crate::jsmath::to_i32(u.x / TILE))
                        .num("ty", crate::jsmath::to_i32(u.y / TILE))
                        .done()
                }),
        );
        let foe_bldgs = array(self.memory.bldgs.iter().map(|b| {
            let now = w.bldg(b.id).is_some_and(|x| w.sees_bldg(me, x));
            Obj::new()
                .num("id", b.id)
                .str("name", b.kind.def().name)
                .num("seat", b.seat)
                .num("tx", b.tx)
                .num("ty", b.ty)
                .num("done", b.done)
                .str("seen", &if now { "now".into() } else { clock(b.tick) })
                .done()
        }));
        // the enemy army, the plan's own memory (army.rs): the largest seen at once in the last 2 minutes (else the last
        // seen) and its age in seconds; the largest ever seen (`peak`: a floor, an army seen does not vanish); and the
        // enemy production buildings the seat knows of, by kind (sight only: their income is never shown)
        let foe_army = w.commander_of(me).map_or("null".into(), |c| {
            let age = |t: u32| (w.tick.saturating_sub(t) / crate::TICK_RATE) as i64;
            let mut production: Vec<(BldgKind, u32)> = Vec::new();
            for k in c
                .known
                .iter()
                .filter(|k| k.kind.def().trains.iter().any(|u| !u.def().worker))
            {
                match production.iter_mut().find(|p| p.0 == k.kind) {
                    Some(p) => p.1 += 1,
                    None => production.push((k.kind, 1)),
                }
            }
            production.sort_by_key(|p| p.0.index());
            let recent = c.army.recent();
            if recent.is_none() && production.is_empty() {
                return "null".into();
            }
            // (`now`: the army shown is in sight now, sampled this second; `partial`: part of their base is known but
            // none of their army buildings, so the estimate is low-confidence)
            let now = recent.is_some_and(|a| a.tick + crate::TICK_RATE > w.tick);
            let partial = !c.known.is_empty() && production.is_empty();
            let mut o = match recent {
                Some(a) => {
                    let units = a
                        .kinds
                        .iter()
                        .fold(Obj::new(), |o, &(k, n)| o.num(k.def().name, n));
                    Obj::new()
                        .num("count", a.count)
                        .num("value", a.value)
                        .raw("units", units.done())
                        .str("at", &place(a.x, a.y))
                        .str("seen", &clock(a.tick))
                        .raw("now", if now { "true" } else { "false" })
                        .num("ago", age(a.tick))
                        // (since an army of theirs was last seen: what a wave's strength check reads)
                        .num("age", age(w.tick - c.army.age(w.tick).unwrap_or(0)))
                }
                None => Obj::new()
                    .num("count", 0)
                    .num("value", 0)
                    .raw("units", "{}")
                    .raw("seen", "null")
                    .raw("now", "false")
                    .raw("age", "null"),
            };
            o = o.raw("partial", if partial { "true" } else { "false" });
            o = o.raw(
                "peak",
                c.army.top.as_ref().map_or("null".into(), |t| {
                    Obj::new()
                        .num("count", t.count)
                        .num("value", t.value)
                        .str("seen", &clock(t.tick))
                        .num("age", age(t.tick))
                        .done()
                }),
            );
            let made = production
                .iter()
                .fold(Obj::new(), |o, &(k, n)| o.num(k.def().name, n));
            o.raw("production", made.done()).done()
        });
        // groups: the army clustered by distance, labels kept while a group lives
        self.labels.prune(w);
        let home = w.home_army(me);
        let away: Vec<Id> = army
            .iter()
            .copied()
            .filter(|id| home.binary_search(id).is_err())
            .collect();
        let mut groups = clusters(w, &away);
        let mut labels = self.labels.assign(&groups);
        if !home.is_empty() {
            labels.insert(0, super::stream::HOME.to_string());
            groups.insert(0, home);
        }
        let mut named = Obj::new();
        for (name, ids) in labels.iter().zip(&groups) {
            let idle = ids
                .iter()
                .filter(|&&id| w.unit(id).is_some_and(|u| u.task == Task::Idle))
                .count();
            let (x, y) = middle(w, ids);
            named = named.raw(
                name,
                Obj::new()
                    .raw("units", array(ids.iter()))
                    .str("what", &unit_words(&kinds_of(w, ids)))
                    .str("at", &place(x, y))
                    .num("idle", idle)
                    .done(),
            );
        }
        // candidate sites per kind it can raise now: apart from each other and from the builds planned
        let f = w.factions[seat];
        let mut kinds: Vec<BldgKind> = Vec::new();
        for &k in f.build_basic.iter().chain(f.build_advanced) {
            if !kinds.contains(&k) {
                kinds.push(k);
            }
        }
        // (the economy's first, on the little explored ground of a young base: a kind limited per headquarters, the
        // Wind turbine, then the supply building, then the rest; each kind's sites apart from those listed before)
        kinds.sort_by_key(|k| (k.def().per_hq == 0, *k != f.supply));
        let mut avoid = w.commander_of(me).map_or(Vec::new(), |c| c.planned_sites());
        let mut sites = Obj::new();
        for k in kinds {
            let gold = |n: &crate::map::Node| self.memory.gold(n).unwrap_or(0);
            // (a kind limited per headquarters, the Wind turbine: as many sites as its cap still allows, up to 5)
            let per = k.def().per_hq;
            let n = if per > 0 {
                let hqs = w
                    .bldgs
                    .iter()
                    .filter(|b| b.team == me && b.kind.def().hq && b.done)
                    .count() as i32;
                let standing = w
                    .bldgs
                    .iter()
                    .filter(|b| b.team == me && b.kind == k)
                    .count() as i32;
                (per * hqs - standing).clamp(0, 5) as usize
            } else {
                3
            };
            let spots = w.plan_sites(me, k, n, &gold, &avoid);
            if spots.is_empty() {
                continue;
            }
            let d = k.def();
            avoid.extend(spots.iter().map(|&(tx, ty)| (tx, ty, d.w, d.h)));
            sites = sites.raw(
                d.name,
                array(spots.iter().map(|&(tx, ty)| {
                    let x = (tx as f64 + d.w as f64 / 2.0) * TILE;
                    let y = (ty as f64 + d.h as f64 / 2.0) * TILE;
                    Obj::new()
                        .num("tx", tx)
                        .num("ty", ty)
                        .str("at", &place(x, y))
                        .done()
                })),
            );
        }
        Obj::new()
            .num("seat", me)
            .str("at", &clock(tick))
            .num("tick", tick)
            .str("people", f.name)
            .str("money", f.money)
            .num("gold", w.res[seat][0])
            .num("income", self.income())
            .str(
                "places",
                &format!("{}/{}", w.supply[seat][0], w.supply[seat][1]),
            )
            .num("workers", workers)
            .num("army", army.len())
            .raw("research", research)
            .raw("map", Obj::new().num("w", w.map.w).num("h", w.map.h).done())
            .raw("starts", starts)
            .raw("landmarks", marks)
            .raw("mines", mines)
            .raw("buildings", buildings)
            .raw(
                "enemy",
                Obj::new()
                    .raw("units", foe_units)
                    .raw("buildings", foe_bldgs)
                    .raw("army", foe_army)
                    .done(),
            )
            .raw("groups", named.done())
            .raw("sites", sites.done())
            .raw("plan", w.plan_json(me))
            .done()
    }
}
