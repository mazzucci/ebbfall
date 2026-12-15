//! The commander's stream (world/commander/): a compact line per update for the model that writes a seat's plan, in
//! that seat's own place words (landmarks.rs, `as_seen`) and from its own sight only (`World::sees_unit`). Each line is
//! prefixed with the game time and a rank: `!!` wakes the model for a decision (attacks, losses, an item failed, an
//! edit refused), `!` is news for its next turn (buildings and research done, an item done, idle army), `.` a state line
//! every `STATE_EVERY`. Repeats within a tick are gathered (checkin.rs `gather`); attacks and idle army are told again
//! only after a while. Read-only, outside the state hash, kept with the summary on the `Game`.
//!
//! The header (`header`) is for the model's start and wakes: its landmarks, its groups (the plan's army clustered by
//! place, idle and busy apart: `g1`.. naming unit ids, which later idle lines reuse), and candidate sites per building
//! kind (`World::plan_sites`, the AI's own placement), each named by landmark.

use super::checkin::{as_seen, gather};
use super::{Death, NU, Summary, Thing, attacks, landmarks};
use crate::TICK_RATE;
use crate::data::{Obj, array, *};
use crate::map::Id;
use crate::world::commander::counted;
use crate::world::{Task, World};

/// The wake when the player hands control back.
const HAND_BACK: &str = "your turn: Claude drives";
/// A state line every 30 game-seconds.
pub const STATE_EVERY: u32 = 30 * TICK_RATE;
/// Losses of units are told together over this long.
const LOSS_GAP: u32 = 5 * TICK_RATE;
/// An attack at one place, or idle army at one place, is told again only after this long.
const ATTACK_GAP: u32 = 20 * TICK_RATE;
const IDLE_GAP: u32 = 20 * TICK_RATE;
/// How often the seat's view of the mines is refreshed.
const MINES_EVERY: u32 = TICK_RATE / 2;
/// How often attacks and idle army are looked for.
const ATTACK_EVERY: u32 = TICK_RATE / 2;
const IDLE_EVERY: u32 = 2 * TICK_RATE;
/// Lines kept undrained at most (the oldest go first), and group names kept.
const LINES_MAX: usize = 200;
const GROUPS_MAX: usize = 64;

/// Groups a line names: (gN, unit ids).
type Named = Vec<(String, Vec<Id>)>;

#[derive(Clone, Debug)]
struct Line {
    tick: u32,
    rank: u8,
    text: String,
    groups: Named,
}

#[derive(Clone, Debug)]
pub(super) struct Stream {
    pub seat: u8,
    lines: Vec<Line>,
    /// The lines last drained held a `!!`.
    pub wake: bool,
    next_state: u32,
    /// Each plan item's state as last seen: (id, state code).
    items: Vec<(u16, i32)>,
    /// The seat's finished buildings, and its research levels, as last seen.
    done: Vec<Id>,
    levels: [u8; UPGRADES.len()],
    /// Places told as attacked, and when.
    attacked: Vec<(String, u32)>,
    /// Unit losses not yet told, and when the first of them fell.
    losses: Vec<Death>,
    loss_from: u32,
    /// Idle army told: (place, ids, tick).
    idle: Vec<(String, Vec<Id>, u32)>,
    /// Group names: (gN, ids).
    groups: Vec<(String, Vec<Id>)>,
    next_group: u32,
    /// The player drove at the last look.
    player_drove: bool,
    /// Each mine's gold as the seat last saw it, by id (a mine never seen since the stream began: not here).
    mines: Vec<(Id, i32)>,
}

/// Game time as "m:ss".
fn clock(tick: u32) -> String {
    let s = tick / TICK_RATE;
    format!("{}:{:02}", s / 60, s % 60)
}

/// "6 Knights 2 Archers", in table order.
fn unit_words(kinds: &[u32; NU]) -> String {
    UNIT_KINDS
        .iter()
        .filter(|k| kinds[k.index()] > 0)
        .map(|k| counted(k.def().name, kinds[k.index()] as usize))
        .collect::<Vec<_>>()
        .join(" ")
}

impl Stream {
    pub fn new(seat: u8, w: &World) -> Stream {
        let s = seat as usize;
        Stream {
            seat,
            lines: Vec::new(),
            wake: false,
            next_state: (w.tick / STATE_EVERY + 1) * STATE_EVERY,
            items: Vec::new(),
            done: own_done(w, seat),
            levels: w.upgrades.get(s).copied().unwrap_or([0; UPGRADES.len()]),
            attacked: Vec::new(),
            losses: Vec::new(),
            loss_from: 0,
            idle: Vec::new(),
            groups: Vec::new(),
            next_group: 1,
            player_drove: w.commander_of(seat).is_some_and(|c| c.player_drives),
            mines: Vec::new(),
        }
    }

    /// A line from outside the world's tick (an edit refused).
    pub fn note(&mut self, tick: u32, rank: u8, text: String) {
        self.push(tick, rank, text, Vec::new());
    }

    /// The player handed control back (a drive edit): the wake at once, even when the player took it in the same frame.
    pub fn handed_back(&mut self, tick: u32) {
        self.push(tick, 2, HAND_BACK.into(), Vec::new());
        self.player_drove = false;
    }

    fn push(&mut self, tick: u32, rank: u8, text: String, groups: Named) {
        self.lines.push(Line {
            tick,
            rank,
            text,
            groups,
        });
        if self.lines.len() > LINES_MAX {
            self.lines.remove(0);
        }
    }

    /// The lines not yet drained, as JSON: `[{tick, rank, line, groups?}]` (`line` is the whole text, "3:42 !! ...";
    /// `groups` names the units of a group a line introduces). Marks whether they held a `!!`.
    pub fn take(&mut self) -> String {
        let lines = std::mem::take(&mut self.lines);
        self.wake = lines.iter().any(|l| l.rank == 2);
        array(lines.iter().map(|l| {
            let rank = [".", "!", "!!"][l.rank as usize];
            let mut o = Obj::new()
                .num("tick", l.tick)
                .str("rank", rank)
                .str("line", &format!("{} {rank} {}", clock(l.tick), l.text));
            if !l.groups.is_empty() {
                o = o.raw(
                    "groups",
                    l.groups
                        .iter()
                        .fold(Obj::new(), |g, (name, ids)| g.raw(name, array(ids.iter())))
                        .done(),
                );
            }
            o.done()
        }))
    }

    /// The name of the group of `ids`: one named before holding them all, else a new one.
    fn label(&mut self, ids: &[Id]) -> (String, bool) {
        if let Some((name, _)) = self
            .groups
            .iter()
            .rev()
            .find(|(_, g)| ids.iter().all(|id| g.contains(id)))
        {
            return (name.clone(), false);
        }
        let name = format!("g{}", self.next_group);
        self.next_group += 1;
        self.groups.push((name.clone(), ids.to_vec()));
        if self.groups.len() > GROUPS_MAX {
            self.groups.remove(0);
        }
        (name, true)
    }

    /// After a tick, with its deaths.
    pub fn observe(&mut self, s: &Summary, w: &World, deaths: &[Death]) {
        let me = self.seat;
        let seat = me as usize;
        if w.out.get(seat).is_none_or(|&o| o) {
            return;
        }
        let tick = w.tick;
        let bases = landmarks::known(s, w, me);
        let place = |x: f64, y: f64| as_seen(&landmarks::words(&bases, tick, x, y), me, w);
        let mut out: Vec<(u8, String)> = Vec::new();
        let mut grouped: Vec<(u8, String, Named)> = Vec::new();
        // losses: a building at once, units gathered over `LOSS_GAP`
        for d in deaths.iter().filter(|d| d.team == me) {
            match d.thing {
                Thing::Bldg(k) => {
                    out.push((2, format!("lost: {} at {}", k.def().name, place(d.x, d.y))))
                }
                Thing::Unit(_) => {
                    if self.losses.is_empty() {
                        self.loss_from = tick;
                    }
                    self.losses.push(*d);
                }
            }
        }
        if !self.losses.is_empty() && tick >= self.loss_from + LOSS_GAP {
            let mut kinds = [0u32; NU];
            for d in &self.losses {
                if let Thing::Unit(k) = d.thing {
                    kinds[k.index()] += 1;
                }
            }
            let first = self.losses[0];
            out.push((
                2,
                format!(
                    "lost: {} at {}",
                    unit_words(&kinds),
                    place(first.x, first.y)
                ),
            ));
            self.losses.clear();
        }
        // buildings finished, research done
        let done = own_done(w, me);
        for b in done.iter().filter_map(|&id| w.bldg(id)) {
            if self.done.binary_search(&b.id).is_err() {
                out.push((
                    1,
                    format!(
                        "done: {} {},{} at {}",
                        b.kind.def().name,
                        b.tx,
                        b.ty,
                        place(b.x, b.y)
                    ),
                ));
            }
        }
        self.done = done;
        for (i, up) in UPGRADES.iter().enumerate() {
            let now = w.upgrades[seat][i];
            if now > self.levels[i] {
                out.push((1, format!("done: research {}", up.level_name(now))));
            }
            self.levels[i] = now;
        }
        if tick.is_multiple_of(MINES_EVERY) || self.mines.is_empty() {
            self.look_at_mines(w);
        }
        // who drives: the player took control (news), or handed back (a wake: the model replans from here)
        let plan = w.commander_of(me);
        let drives = plan.is_some_and(|c| c.player_drives);
        if drives != self.player_drove {
            out.push(if drives {
                (1, "you drive".into())
            } else {
                (2, HAND_BACK.into())
            });
            self.player_drove = drives;
        }
        // plan items ended (an item failed when control was taken is news: the player chose it)
        let mut items = Vec::new();
        for r in plan.map_or(&[][..], |c| &c.items) {
            let code = r.state.code();
            let before = self.items.iter().find(|i| i.0 == r.item.id).map(|i| i.1);
            if before != Some(code) {
                match r.state {
                    crate::world::commander::State::Done => {
                        out.push((1, format!("done: #{} {}", r.item.id, r.item.words())))
                    }
                    crate::world::commander::State::Failed(why) => out.push((
                        if why == crate::world::commander::Why::ControlTaken {
                            1
                        } else {
                            2
                        },
                        format!("failed: #{} {}: {}", r.item.id, r.item.words(), why.words()),
                    )),
                    _ => {}
                }
            }
            items.push((r.item.id, code));
        }
        self.items = items;
        // attacks on its buildings, by place
        if tick.is_multiple_of(ATTACK_EVERY) {
            let mut at: Vec<(String, f64, f64)> = Vec::new();
            for u in w.units.iter().filter(|u| {
                w.enemies(me, u.team)
                    && u.kind.def().threat()
                    && w.sees_unit(me, u)
                    && w.bldgs
                        .iter()
                        .any(|b| b.team == me && attacks::near(b, u.x, u.y))
            }) {
                let p = place(u.x, u.y);
                if !at.iter().any(|a| a.0 == p) {
                    at.push((p, u.x, u.y));
                }
            }
            for (p, x, y) in at {
                if self
                    .attacked
                    .iter()
                    .any(|a| a.0 == p && tick < a.1 + ATTACK_GAP)
                {
                    continue;
                }
                let reach = attacks::CONTACT * TILE;
                let mut kinds = [0u32; NU];
                for u in w.units.iter().filter(|u| {
                    w.enemies(me, u.team)
                        && u.kind.def().threat()
                        && w.sees_unit(me, u)
                        && (u.x - x) * (u.x - x) + (u.y - y) * (u.y - y) <= reach * reach
                }) {
                    kinds[u.kind.index()] += 1;
                }
                out.push((2, format!("attacked: {p}, {}", unit_words(&kinds))));
                self.attacked.retain(|a| a.0 != p);
                self.attacked.push((p, tick));
            }
        }
        // the plan's army idle, by place
        if tick.is_multiple_of(IDLE_EVERY) {
            let mut idle: Vec<(String, Vec<Id>, [u32; NU])> = Vec::new();
            for u in w
                .units
                .iter()
                .filter(|u| u.team == me && !u.kind.def().worker && u.task == Task::Idle)
            {
                let p = place(u.x, u.y);
                let i = match idle.iter().position(|g| g.0 == p) {
                    Some(i) => i,
                    None => {
                        idle.push((p, Vec::new(), [0; NU]));
                        idle.len() - 1
                    }
                };
                idle[i].1.push(u.id);
                idle[i].2[u.kind.index()] += 1;
            }
            for (p, ids, kinds) in idle {
                let told = self.idle.iter().find(|t| t.0 == p);
                let fresh = told.is_none_or(|t| ids.iter().any(|id| !t.1.contains(id)));
                if !fresh || told.is_some_and(|t| tick < t.2 + IDLE_GAP) {
                    continue;
                }
                let (name, new) = self.label(&ids);
                let groups = if new {
                    vec![(name.clone(), ids.clone())]
                } else {
                    Vec::new()
                };
                grouped.push((
                    1,
                    format!("idle: {name} {} at {p}", unit_words(&kinds)),
                    groups,
                ));
                self.idle.retain(|t| t.0 != p);
                self.idle.push((p, ids, tick));
            }
        }
        // the state line
        if tick >= self.next_state {
            while self.next_state <= tick {
                self.next_state += STATE_EVERY;
            }
            let workers = w
                .units
                .iter()
                .filter(|u| u.team == me && u.kind.def().worker)
                .count();
            let army = w
                .units
                .iter()
                .filter(|u| u.team == me && !u.kind.def().worker)
                .count();
            let mut line = format!(
                "{} {} places {}/{} workers {workers} army {army}",
                w.factions[seat].money.to_lowercase(),
                w.res[seat][0],
                w.supply[seat][0],
                w.supply[seat][1]
            );
            if let Some(c) = plan {
                let active = c
                    .items
                    .iter()
                    .filter(|r| r.state == crate::world::commander::State::Active)
                    .count();
                let waiting = c
                    .items
                    .iter()
                    .filter(|r| matches!(r.state, crate::world::commander::State::Waiting(_)))
                    .count();
                line += &format!(" plan {active} active {waiting} waiting");
                if c.paused {
                    line += " paused";
                }
            }
            out.push((0, line));
        }
        for rank in [2, 1, 0] {
            let texts: Vec<String> = out
                .iter()
                .filter(|o| o.0 == rank)
                .map(|o| o.1.clone())
                .collect();
            for text in gather(texts) {
                self.push(tick, rank, text, Vec::new());
            }
        }
        for (rank, text, groups) in grouped {
            self.push(tick, rank, text, groups);
        }
    }

    /// The mines in the seat's sight: their gold as it sees it now.
    fn look_at_mines(&mut self, w: &World) {
        let vis = &w.vis[self.seat as usize];
        for n in &w.map.nodes {
            let seen = (0..n.s).any(|y| {
                (0..n.s).any(|x| {
                    w.map.in_map(n.tx + x, n.ty + y) && vis[w.map.idx(n.tx + x, n.ty + y)] != 0
                })
            });
            if seen {
                match self.mines.binary_search_by_key(&n.id, |m| m.0) {
                    Ok(i) => self.mines[i].1 = n.amount,
                    Err(i) => self.mines.insert(i, (n.id, n.amount)),
                }
            }
        }
    }

    /// Mine `id`'s gold as the seat last saw it (None: not seen since the stream began).
    fn gold_seen(&self, id: Id) -> Option<i32> {
        self.mines
            .binary_search_by_key(&id, |m| m.0)
            .ok()
            .map(|i| self.mines[i].1)
    }

    /// The header for the model's start and wakes, as JSON. Names the groups afresh (g1 on).
    pub fn header(&mut self, s: &Summary, w: &World) -> String {
        let me = self.seat;
        let seat = me as usize;
        let tick = w.tick;
        let bases = landmarks::known(s, w, me);
        let place = |x: f64, y: f64| as_seen(&landmarks::words(&bases, tick, x, y), me, w);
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
        let explored = |n: &crate::map::Node| {
            (0..n.s).any(|y| {
                (0..n.s).any(|x| {
                    w.map.in_map(n.tx + x, n.ty + y)
                        && w.explored[seat][w.map.idx(n.tx + x, n.ty + y)] != 0
                })
            })
        };
        // (each explored mine with its gold as last seen: one seen empty left out, one not seen since the stream began
        // null; nothing read through the fog)
        self.look_at_mines(w);
        let mines = array(
            w.map
                .nodes
                .iter()
                .filter(|n| explored(n) && self.gold_seen(n.id).is_none_or(|g| g > 0))
                .map(|n| {
                    let gold = self
                        .gold_seen(n.id)
                        .map_or("null".into(), |g| g.to_string());
                    Obj::new()
                        .num("id", n.id)
                        .str("at", &place(n.x, n.y))
                        .num("tx", n.tx)
                        .num("ty", n.ty)
                        .raw("gold", gold)
                        .done()
                }),
        );
        // groups: the army by place, idle and busy apart
        let mut groups: Vec<(String, bool, Vec<Id>, [u32; NU])> = Vec::new();
        for u in w
            .units
            .iter()
            .filter(|u| u.team == me && !u.kind.def().worker)
        {
            let (p, idle) = (place(u.x, u.y), u.task == Task::Idle);
            let i = match groups.iter().position(|g| g.0 == p && g.1 == idle) {
                Some(i) => i,
                None => {
                    groups.push((p, idle, Vec::new(), [0; NU]));
                    groups.len() - 1
                }
            };
            groups[i].2.push(u.id);
            groups[i].3[u.kind.index()] += 1;
        }
        self.groups.clear();
        self.idle.clear();
        self.next_group = 1;
        let mut named = Obj::new();
        for (p, idle, ids, kinds) in groups {
            let (name, _) = self.label(&ids);
            if idle {
                self.idle.push((p.clone(), ids.clone(), tick));
            }
            named = named.raw(
                &name,
                Obj::new()
                    .raw("units", array(ids.iter()))
                    .str("what", &unit_words(&kinds))
                    .str("at", &p)
                    .str("state", if idle { "idle" } else { "busy" })
                    .done(),
            );
        }
        // candidate sites per kind it can raise now
        let f = w.factions[seat];
        let mut kinds: Vec<BldgKind> = Vec::new();
        for &k in f.build_basic.iter().chain(f.build_advanced) {
            if !kinds.contains(&k) {
                kinds.push(k);
            }
        }
        let sites = kinds.iter().fold(Obj::new(), |o, &k| {
            let spots = w.plan_sites(me, k, 3, &|n| self.gold_seen(n.id).unwrap_or(0));
            if spots.is_empty() {
                return o;
            }
            let d = k.def();
            o.raw(
                d.key,
                array(spots.iter().map(|&(tx, ty)| {
                    let (x, y) = (
                        (tx as f64 + d.w as f64 / 2.0) * TILE,
                        (ty as f64 + d.h as f64 / 2.0) * TILE,
                    );
                    Obj::new()
                        .num("tx", tx)
                        .num("ty", ty)
                        .str("at", &place(x, y))
                        .done()
                })),
            )
        });
        Obj::new()
            .num("seat", me)
            .str("at", &clock(tick))
            .num("tick", tick)
            .str("people", w.factions[seat].name)
            .str("money", w.factions[seat].money)
            .num("gold", w.res[seat][0])
            .str(
                "places",
                &format!("{}/{}", w.supply[seat][0], w.supply[seat][1]),
            )
            .raw("landmarks", marks)
            .raw("mines", mines)
            .raw("groups", named.done())
            .raw("sites", sites.done())
            .raw("plan", w.plan_json(me))
            .done()
    }
}

/// Seat `me`'s finished buildings, by id.
fn own_done(w: &World, me: u8) -> Vec<Id> {
    w.bldgs
        .iter()
        .filter(|b| b.team == me && b.done)
        .map(|b| b.id)
        .collect()
}
