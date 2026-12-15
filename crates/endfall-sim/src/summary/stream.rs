//! The commander's stream (world/commander/): a compact line per update for the model that writes a seat's plan, in
//! that seat's own coarse place words (landmarks.rs, `as_seen`) and player-facing names, from its own sight only
//! (`World::sees_unit`). Each line is prefixed with the game time and a rank: `!!` wakes the model for a decision (a
//! fight, an item failed, control handed back), `!` is news for its next turn (buildings and research done, an item
//! done, idle army, the player taking control), `.` a state line every `STATE_EVERY`. A fight's first attack or loss
//! wakes at once; after that its news is gathered into one `!!` line at most every `FIGHT_GAP`. Idle army is told by
//! cluster (groups.rs), with a stable group label. Read-only, outside the state hash, kept with the summary on the
//! `Game`. The header for the model's start and wakes: stream_header.rs.

use super::checkin::{as_seen, gather};
use super::groups::{Labels, clusters};
use super::sight::Memory;
use super::{Death, NB, NU, Summary, Thing, attacks, landmarks};
use crate::TICK_RATE;
use crate::data::{Obj, array, *};
use crate::map::Id;
use crate::world::commander::{State, Why, counted};
use crate::world::{Task, World};

/// The wake when the player hands control back.
const HAND_BACK: &str = "your turn: Claude drives";
/// A state line every 30 game-seconds.
pub const STATE_EVERY: u32 = 30 * TICK_RATE;
/// A fight's news after its first wake is gathered into one line at most this often; a fight is over this long after
/// its last attack or loss.
pub const FIGHT_GAP: u32 = 20 * TICK_RATE;
/// An attack at one place, or idle army in one group, is told again only after this long.
const ATTACK_GAP: u32 = 20 * TICK_RATE;
const IDLE_GAP: u32 = 20 * TICK_RATE;
/// How often the seat's memory, attacks and idle army are looked at.
const LOOK_EVERY: u32 = TICK_RATE / 2;
const IDLE_EVERY: u32 = 2 * TICK_RATE;
/// Lines kept undrained at most (the oldest go first).
const LINES_MAX: usize = 200;

/// Groups a line names: (gN, unit ids).
type Named = Vec<(String, Vec<Id>)>;

#[derive(Clone, Debug)]
struct Line {
    tick: u32,
    rank: u8,
    text: String,
    groups: Named,
}

/// A fight's news not yet told.
#[derive(Clone, Debug, Default)]
struct Fight {
    lost_units: Vec<u32>,
    lost_bldgs: Vec<u32>,
    lost_at: Option<String>,
    attacked: Vec<String>,
    /// Its last attack or loss, and its last line.
    last: Option<u32>,
    told: u32,
}

impl Fight {
    fn pending(&self) -> bool {
        self.lost_at.is_some() || !self.attacked.is_empty()
    }

    /// The news as one line, and cleared.
    fn line(&mut self) -> String {
        let mut parts = Vec::new();
        if let Some(at) = self.lost_at.take() {
            let units = UNIT_KINDS
                .iter()
                .filter(|k| self.lost_units[k.index()] > 0)
                .map(|k| counted(k.def().name, self.lost_units[k.index()] as usize));
            let bldgs = BLDG_KINDS
                .iter()
                .filter(|k| self.lost_bldgs[k.index()] > 0)
                .map(|k| counted(k.def().name, self.lost_bldgs[k.index()] as usize));
            parts.push(format!(
                "lost: {} at {at}",
                units.chain(bldgs).collect::<Vec<_>>().join(" ")
            ));
        }
        if !self.attacked.is_empty() {
            parts.push(format!("attacked: {}", self.attacked.join("; ")));
        }
        self.lost_units = vec![0; NU];
        self.lost_bldgs = vec![0; NB];
        self.attacked.clear();
        parts.join("; ")
    }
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
    fight: Fight,
    /// Idle army told: (group label, ids, tick).
    idle: Vec<(String, Vec<Id>, u32)>,
    pub(super) labels: Labels,
    /// The player drove at the last look.
    player_drove: bool,
    pub(super) memory: Memory,
}

/// Game time as "m:ss".
pub(super) fn clock(tick: u32) -> String {
    let s = tick / TICK_RATE;
    format!("{}:{:02}", s / 60, s % 60)
}

/// Place words made coarse: "open ground 23 tiles south-east of your main base" reads "~25 tiles SE of your main base".
pub(super) fn coarse(words: &str) -> String {
    let Some(rest) = words.strip_prefix("open ground ") else {
        return words.into();
    };
    let mut it = rest.splitn(4, ' ');
    let (Some(n), Some("tiles"), Some(dir), Some(of)) =
        (it.next(), it.next(), it.next(), it.next())
    else {
        return words.into();
    };
    let Ok(n) = n.parse::<i32>() else {
        return words.into();
    };
    let short = match dir {
        "north" => "N",
        "north-east" => "NE",
        "east" => "E",
        "south-east" => "SE",
        "south" => "S",
        "south-west" => "SW",
        "west" => "W",
        "north-west" => "NW",
        d => d,
    };
    format!("~{} tiles {short} {of}", (n + 2) / 5 * 5)
}

/// "6 Knights 2 Archers", in table order.
pub(super) fn unit_words(kinds: &[u32; NU]) -> String {
    UNIT_KINDS
        .iter()
        .filter(|k| kinds[k.index()] > 0)
        .map(|k| counted(k.def().name, kinds[k.index()] as usize))
        .collect::<Vec<_>>()
        .join(" ")
}

/// The kinds of `ids` (living units), counted.
pub(super) fn kinds_of(w: &World, ids: &[Id]) -> [u32; NU] {
    let mut kinds = [0u32; NU];
    for u in ids.iter().filter_map(|&id| w.unit(id)) {
        kinds[u.kind.index()] += 1;
    }
    kinds
}

/// The middle of `ids` (living units), world px.
pub(super) fn middle(w: &World, ids: &[Id]) -> (f64, f64) {
    let us: Vec<(f64, f64)> = ids
        .iter()
        .filter_map(|&id| w.unit(id))
        .map(|u| (u.x, u.y))
        .collect();
    let n = us.len().max(1) as f64;
    (
        us.iter().map(|p| p.0).sum::<f64>() / n,
        us.iter().map(|p| p.1).sum::<f64>() / n,
    )
}

impl Stream {
    pub fn new(seat: u8, w: &World) -> Stream {
        let s = seat as usize;
        let mut memory = Memory::default();
        memory.look(w, seat);
        Stream {
            seat,
            lines: Vec::new(),
            wake: false,
            next_state: (w.tick / STATE_EVERY + 1) * STATE_EVERY,
            items: Vec::new(),
            done: own_done(w, seat),
            levels: w.upgrades.get(s).copied().unwrap_or([0; UPGRADES.len()]),
            attacked: Vec::new(),
            fight: Fight {
                lost_units: vec![0; NU],
                lost_bldgs: vec![0; NB],
                ..Fight::default()
            },
            idle: Vec::new(),
            labels: Labels::default(),
            player_drove: w.commander_of(seat).is_some_and(|c| c.player_drives),
            memory,
        }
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

    /// After a tick, with its deaths.
    pub fn observe(&mut self, s: &Summary, w: &World, deaths: &[Death]) {
        let me = self.seat;
        let seat = me as usize;
        if w.out.get(seat).is_none_or(|&o| o) {
            return;
        }
        let tick = w.tick;
        let bases = landmarks::known(s, w, me);
        let place = |x: f64, y: f64| coarse(&as_seen(&landmarks::words(&bases, tick, x, y), me, w));
        let mut out: Vec<(u8, String)> = Vec::new();
        let mut grouped: Vec<(u8, String, Named)> = Vec::new();
        let mut fought = false;
        // the fight: losses and attacks
        for d in deaths.iter().filter(|d| d.team == me) {
            match d.thing {
                Thing::Bldg(k) => self.fight.lost_bldgs[k.index()] += 1,
                Thing::Unit(k) => self.fight.lost_units[k.index()] += 1,
            }
            self.fight.lost_at.get_or_insert_with(|| place(d.x, d.y));
            fought = true;
        }
        if tick.is_multiple_of(LOOK_EVERY) {
            self.memory.look(w, me);
            fought |= self.look_for_attacks(w, me, &place);
        }
        let quiet = self.fight.last.is_none_or(|t| tick >= t + FIGHT_GAP);
        if fought {
            self.fight.last = Some(tick);
        }
        if self.fight.pending() && ((fought && quiet) || tick >= self.fight.told + FIGHT_GAP) {
            out.push((2, self.fight.line()));
            self.fight.told = tick;
        }
        // buildings finished, research done
        let done = own_done(w, me);
        for b in done.iter().filter_map(|&id| w.bldg(id)) {
            if self.done.binary_search(&b.id).is_err() {
                let d = b.kind.def();
                out.push((
                    1,
                    format!("done: {} {},{} at {}", d.name, b.tx, b.ty, place(b.x, b.y)),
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
                    State::Done => {
                        out.push((1, format!("done: #{} {}", r.item.id, r.item.words())))
                    }
                    State::Failed(why) => out.push((
                        if why == Why::ControlTaken { 1 } else { 2 },
                        format!("failed: #{} {}: {}", r.item.id, r.item.words(), why.words()),
                    )),
                    _ => {}
                }
            }
            items.push((r.item.id, code));
        }
        self.items = items;
        // the army idle, by group
        if tick.is_multiple_of(IDLE_EVERY) {
            self.labels.prune(w);
            let idle: Vec<Id> = w
                .units
                .iter()
                .filter(|u| u.team == me && !u.kind.def().worker && u.task == Task::Idle)
                .map(|u| u.id)
                .collect();
            for ids in clusters(w, &idle) {
                let (name, new) = self.labels.of(&ids);
                let told = self.idle.iter().find(|t| t.0 == name);
                let fresh = told.is_none_or(|t| ids.iter().any(|id| !t.1.contains(id)));
                if !fresh || told.is_some_and(|t| tick < t.2 + IDLE_GAP) {
                    continue;
                }
                let (x, y) = middle(w, &ids);
                let what = unit_words(&kinds_of(w, &ids));
                let groups = if new {
                    vec![(name.clone(), ids.clone())]
                } else {
                    Vec::new()
                };
                grouped.push((1, format!("idle: {name} {what} at {}", place(x, y)), groups));
                self.idle.retain(|t| t.0 != name);
                self.idle.push((name, ids, tick));
            }
        }
        // the state line
        if tick >= self.next_state {
            while self.next_state <= tick {
                self.next_state += STATE_EVERY;
            }
            out.push((0, state_line(w, me)));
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

    /// Armed enemies it sees by its buildings, by place (each place again only after `ATTACK_GAP`): into the fight's
    /// news. Whether there were any.
    fn look_for_attacks(&mut self, w: &World, me: u8, place: &dyn Fn(f64, f64) -> String) -> bool {
        let tick = w.tick;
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
        let any = !at.is_empty();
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
            self.fight
                .attacked
                .push(format!("{p} by {}", unit_words(&kinds)));
            self.attacked.retain(|a| a.0 != p);
            self.attacked.push((p, tick));
        }
        any
    }
}

/// ". gold 45 places 34/40 workers 14 army 12 plan 1 active 2 waiting"
fn state_line(w: &World, me: u8) -> String {
    let seat = me as usize;
    let mine = |worker: bool| {
        w.units
            .iter()
            .filter(|u| u.team == me && u.kind.def().worker == worker)
            .count()
    };
    let mut line = format!(
        "{} {} places {}/{} workers {} army {}",
        w.factions[seat].money.to_lowercase(),
        w.res[seat][0],
        w.supply[seat][0],
        w.supply[seat][1],
        mine(true),
        mine(false)
    );
    if let Some(c) = w.commander_of(me) {
        let active = c.items.iter().filter(|r| r.state == State::Active).count();
        let waiting = c
            .items
            .iter()
            .filter(|r| matches!(r.state, State::Waiting(_)))
            .count();
        line += &format!(" plan {active} active {waiting} waiting");
        if c.paused {
            line += " paused";
        }
    }
    line
}

/// Seat `me`'s finished buildings, by id.
fn own_done(w: &World, me: u8) -> Vec<Id> {
    w.bldgs
        .iter()
        .filter(|b| b.team == me && b.done)
        .map(|b| b.id)
        .collect()
}
