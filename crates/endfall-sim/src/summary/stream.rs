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

/// The standing label of the home pool: idle army by the main base (`World::home_army`), which new units join.
pub(super) const HOME: &str = "home";
/// The wake when the player hands control back.
const HAND_BACK: &str = "your turn: the commander drives";
/// A spending hold is told once it has lasted this long, and again this often while it lasts.
const HOLD_TOLD: u32 = 20 * TICK_RATE;
const HOLD_AGAIN: u32 = 60 * TICK_RATE;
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
/// A produce item that has bought nothing this long while another bought is told.
const STARVED_TOLD: u32 = 45 * TICK_RATE;
/// Enemies seen within this many tiles of a group out, worth at least `NEAR_SHARE`% of it, wake the model (once a
/// group a `NEAR_AGAIN`).
const NEAR_TILES: f64 = 12.0;
const NEAR_SHARE: i64 = 80;
const NEAR_AGAIN: u32 = 60 * TICK_RATE;
/// A fight wakes the model (`!!`) only for a building lost, this many units lost, or an enemy side seen worth at
/// least `FIGHT_WORTH` (gold); else it is news (`!`): a poke, a straggler picked off.
const FIGHT_LOST: u32 = 3;
const FIGHT_WORTH: i64 = 150;
/// At its own bases the bar is higher (a raid there is the idle-home reflex's): an enemy side seen at once by its
/// buildings worth this much, or one of its buildings below half its health.
const BASE_WORTH: i64 = 300;
/// A `!!` within this long of the last wake joins it, told as `!` (every wake is a model call); the hand-back and the
/// end always wake.
const WAKE_MERGE: u32 = 10 * TICK_RATE;
/// Produce items waiting this long with gold banked for one of their units, nothing bought: a stall, told as `!!`.
const STALL_TOLD: u32 = 20 * TICK_RATE;
/// Enemies seen within this many tiles of one of its own that fell are the fight's enemy side too.
const LOSS_SEEN: f64 = 8.0;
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
    /// Enemy units a fight line names (in sight when told).
    foes: Vec<Id>,
}

/// What fell at one place (coarse place words): units and buildings, by kind.
#[derive(Clone, Debug)]
struct Fallen {
    at: String,
    units: Vec<u32>,
    bldgs: Vec<u32>,
}

/// One clause a place: "4 Guards 1 Castle at your expansion".
fn fallen_words(list: &[Fallen]) -> String {
    list.iter()
        .map(|f| {
            let units = UNIT_KINDS
                .iter()
                .filter(|k| f.units[k.index()] > 0)
                .map(|k| counted(k.def().name, f.units[k.index()] as usize));
            let bldgs = BLDG_KINDS
                .iter()
                .filter(|k| f.bldgs[k.index()] > 0)
                .map(|k| counted(k.def().name, f.bldgs[k.index()] as usize));
            format!(
                "{} at {}",
                units.chain(bldgs).collect::<Vec<_>>().join(" "),
                f.at
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// A thing that fell, counted at its place.
fn fell(list: &mut Vec<Fallen>, at: String, thing: Thing) {
    let i = match list.iter().position(|f| f.at == at) {
        Some(i) => i,
        None => {
            list.push(Fallen {
                at,
                units: vec![0; NU],
                bldgs: vec![0; NB],
            });
            list.len() - 1
        }
    };
    match thing {
        Thing::Unit(k) => list[i].units[k.index()] += 1,
        Thing::Bldg(k) => list[i].bldgs[k.index()] += 1,
    }
}

/// A place attacked during a fight's window: its words, where first, and every attacker seen near it (id, kind).
type Attacked = (String, f64, f64, Vec<(Id, UnitKind)>);

/// A fight's news not yet told.
#[derive(Clone, Debug, Default)]
struct Fight {
    /// Its own losses, and what of the enemy fell in its sight, by place; the attacks on its buildings; the attackers it
    /// saw (ids, as the header's `enemy.units`).
    lost: Vec<Fallen>,
    killed: Vec<Fallen>,
    /// The places attacked during the window: (place, where first, every attacker seen near it, by id and kind).
    attacked: Vec<Attacked>,
    foes: Vec<Id>,
    /// What its enemy side seen at once is worth at most (gold): by its buildings, and about one of its own that fell
    /// away from them; and whether one of its buildings was seen attacked below half its health.
    base_worth: i64,
    foes_worth: i64,
    hurt_bldg: bool,
    /// Its last attack or loss, and its last line.
    last: Option<u32>,
    told: u32,
}

impl Fight {
    fn pending(&self) -> bool {
        !self.lost.is_empty() || !self.attacked.is_empty() || !self.killed.is_empty()
    }

    /// The news as one line: its rank (`!!` for a building lost, `FIGHT_LOST` units lost (workers too), an enemy side
    /// seen worth `FIGHT_WORTH` away from its buildings or `BASE_WORTH` by them, or a building of its below half its
    /// health; else `!`), the text, the attackers' ids; then cleared.
    /// `window`: its own units lost over the last `FIGHT_GAP`, told or not.
    fn rank(&self, window: u32) -> u8 {
        let units: u32 = self
            .lost
            .iter()
            .flat_map(|f| f.units.iter())
            .sum::<u32>()
            .max(window);
        let bldgs: u32 = self.lost.iter().flat_map(|f| f.bldgs.iter()).sum();
        if bldgs > 0
            || units >= FIGHT_LOST
            || self.foes_worth >= FIGHT_WORTH
            || self.base_worth >= BASE_WORTH
            || self.hurt_bldg
        {
            2
        } else {
            1
        }
    }

    fn line(&mut self, window: u32) -> (u8, String, Vec<Id>) {
        let rank = self.rank(window);
        self.foes_worth = 0;
        self.base_worth = 0;
        self.hurt_bldg = false;
        let mut parts = Vec::new();
        if !self.lost.is_empty() {
            parts.push(format!("lost: {}", fallen_words(&self.lost)));
        }
        if !self.killed.is_empty() {
            parts.push(format!("killed: {}", fallen_words(&self.killed)));
        }
        if !self.attacked.is_empty() {
            let each: Vec<String> = self
                .attacked
                .iter()
                .map(|(p, _, _, seen)| {
                    let mut kinds = [0u32; NU];
                    for (_, k) in seen {
                        kinds[k.index()] += 1;
                    }
                    format!("{p} by {}", unit_words(&kinds))
                })
                .collect();
            parts.push(format!("attacked: {}", each.join("; ")));
        }
        self.lost.clear();
        self.killed.clear();
        self.attacked.clear();
        (rank, parts.join("; "), std::mem::take(&mut self.foes))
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
    /// The end told.
    ended: bool,
    /// The production-saving pairs told: (item waiting, the spend item it waits on).
    saving_told: Vec<(u16, u16)>,
    /// The seat's gold mined so far, sampled: (tick, total), the last minute's.
    mined: Vec<(u32, i64)>,
    /// The spending hold last told: (the item holding, when told).
    held_told: Option<(u16, u32)>,
    /// The largest enemy army told as out of sight (its tick), while it is.
    estimate_told: Option<u32>,
    /// Produce items told as starved: (item, since when).
    starved_told: Vec<(u16, u32)>,
    /// Groups told as faced by a large enemy group: (label, when); the enemies of the fight's lines told lately.
    near_told: Vec<(String, u32)>,
    told_foes: Vec<(Id, u32)>,
    /// The last line that woke the model (and whether a fight's), and the fight's last such line.
    last_wake: Option<u32>,
    last_wake_fight: bool,
    fight_woke: Option<u32>,
    /// Wakes held within the merge window (`push_foes`), told when it ends.
    held: Vec<Line>,
    /// Its own units lost over the last `FIGHT_GAP` (ticks): the fight's losses counted over its window.
    lost_at: Vec<u32>,
    /// Since when production has stalled, and whether that was told.
    stalled: Option<(u32, bool)>,
    /// The mines' roles and walks (mines.rs), worked out at the first header.
    pub(super) mine_table: Option<super::mines::MineTable>,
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
            fight: Fight::default(),
            idle: Vec::new(),
            labels: Labels::default(),
            player_drove: w.commander_of(seat).is_some_and(|c| c.player_drives),
            memory,
            ended: false,
            saving_told: Vec::new(),
            mined: Vec::new(),
            mine_table: None,
            held_told: None,
            estimate_told: None,
            starved_told: Vec::new(),
            near_told: Vec::new(),
            told_foes: Vec::new(),
            last_wake: None,
            last_wake_fight: false,
            fight_woke: None,
            held: Vec::new(),
            lost_at: Vec::new(),
            stalled: None,
        }
    }

    /// The player handed control back (a drive edit): the wake at once, even when the player took it in the same frame.
    pub fn handed_back(&mut self, tick: u32) {
        self.push(tick, 2, HAND_BACK.into(), Vec::new());
        self.player_drove = false;
    }

    fn push(&mut self, tick: u32, rank: u8, text: String, groups: Named) {
        self.push_foes(tick, rank, text, groups, Vec::new(), false);
    }

    /// A line told. A `!!` within `WAKE_MERGE` of the last wake is held, to be told with the next one (or when the
    /// window ends: `release`), never dropped: unless it is a fight's after a wake that was not a fight's (an attack is
    /// never held behind other news), the hand-back or the end, which wake at once and bring what was held with them.
    fn push_foes(
        &mut self,
        tick: u32,
        rank: u8,
        text: String,
        groups: Named,
        foes: Vec<Id>,
        fight: bool,
    ) {
        let line = Line {
            tick,
            rank,
            text,
            groups,
            foes,
        };
        if rank == 2 {
            let always = line.text == HAND_BACK || self.ended;
            let within = self.last_wake.is_some_and(|t| tick < t + WAKE_MERGE);
            if within && !always && (!fight || self.last_wake_fight) {
                self.held.push(line);
                return;
            }
            self.wake_at(tick, fight);
        }
        self.add(line);
    }

    /// A wake told at `tick`: what was held goes with it.
    fn wake_at(&mut self, tick: u32, fight: bool) {
        self.last_wake = Some(tick);
        self.last_wake_fight = fight;
        if fight {
            self.fight_woke = Some(tick);
            self.lost_at.clear(); // (losses count again from this wake)
        }
        for l in std::mem::take(&mut self.held) {
            self.add(l);
        }
    }

    /// The wakes held, told once the merge window has ended: one wake.
    fn release(&mut self, tick: u32) {
        if !self.held.is_empty() && self.last_wake.is_none_or(|t| tick >= t + WAKE_MERGE) {
            self.wake_at(tick, false);
        }
    }

    fn add(&mut self, line: Line) {
        self.lines.push(line);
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
            if !l.foes.is_empty() {
                o = o.raw("enemies", array(l.foes.iter()));
            }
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
        if w.over && !self.ended {
            self.ended = true;
            let line = end_line(w, me);
            self.push(w.tick, 2, line, Vec::new());
            return;
        }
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
            fell(&mut self.fight.lost, place(d.x, d.y), d.thing);
            if matches!(d.thing, Thing::Unit(_)) {
                self.lost_at.push(tick);
            }
            fought = true;
            // (the enemy seen about it: the fight's enemy side at once; by its buildings, the base's bar)
            let at_base = w
                .bldgs
                .iter()
                .any(|b| b.team == me && attacks::near(b, d.x, d.y));
            let mut about = 0;
            let fresh = |id: Id| !self.told_foes.iter().any(|t| t.0 == id);
            for u in w.units.iter().filter(|u| {
                w.enemies(me, u.team)
                    && u.kind.def().threat()
                    && w.sees_unit(me, u)
                    && ((u.x - d.x).powi(2) + (u.y - d.y).powi(2)).sqrt() <= LOSS_SEEN * 32.0
            }) {
                if fresh(u.id) {
                    about += u.kind.def().cost[0] as i64;
                }
                if !self.fight.foes.contains(&u.id) {
                    self.fight.foes.push(u.id);
                }
            }
            if at_base {
                self.fight.base_worth = self.fight.base_worth.max(about);
            } else {
                self.fight.foes_worth = self.fight.foes_worth.max(about);
            }
        }
        // (what of the enemy fell where it could see: told with the fight's next line)
        for d in deaths.iter().filter(|d| w.enemies(me, d.team)) {
            let (tx, ty) = w.map.tile_of(d.x, d.y);
            if w.vis[seat][w.map.idx(tx, ty)] != 0 {
                fell(&mut self.fight.killed, place(d.x, d.y), d.thing);
            }
        }
        if tick.is_multiple_of(LOOK_EVERY) {
            self.memory.look(w, me);
            fought |= self.look_for_attacks(w, me, &place);
        }
        let quiet = self.fight.last.is_none_or(|t| tick >= t + FIGHT_GAP);
        if fought {
            self.fight.last = Some(tick);
        }
        let mut fight_line = None;
        // (a fight grown to a wake goes at once, unless one was told within `FIGHT_GAP`)
        self.lost_at.retain(|&t| tick < t + FIGHT_GAP);
        let window = self.lost_at.len() as u32;
        let grown =
            self.fight.rank(window) == 2 && self.fight_woke.is_none_or(|t| tick >= t + FIGHT_GAP);
        if self.fight.pending()
            && ((fought && (quiet || grown)) || tick >= self.fight.told + FIGHT_GAP)
        {
            let line = self.fight.line(self.lost_at.len() as u32);
            self.told_foes.extend(line.2.iter().map(|&id| (id, tick)));
            fight_line = Some(line);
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
                    // (control taken, or its units lost: news; the rest needs a decision)
                    State::Failed(why) => out.push((
                        if matches!(
                            why,
                            Why::ControlTaken
                                | Why::Lost
                                | Why::Taken(_)
                                | Why::BuilderLost
                                | Why::TargetGone
                                | Why::Fled
                        ) {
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
        // the army idle: the home pool under its standing label, the rest by cluster; one line a place
        if tick.is_multiple_of(IDLE_EVERY) {
            self.labels.prune(w);
            let home = w.home_army(me);
            let idle: Vec<Id> = w
                .units
                .iter()
                .filter(|u| {
                    u.team == me
                        && !u.kind.def().worker
                        && u.task == Task::Idle
                        && home.binary_search(&u.id).is_err()
                })
                .map(|u| u.id)
                .collect();
            let mut found: Vec<(String, Vec<Id>)> = Vec::new();
            if !home.is_empty() {
                found.push((HOME.into(), home));
            }
            for ids in clusters(w, &idle) {
                found.push((self.labels.of(&ids), ids));
            }
            // (each place's news in one line)
            let mut lines: Vec<(String, Vec<String>, Named)> = Vec::new();
            for (name, ids) in found {
                let told = self.idle.iter().find(|t| t.0 == name);
                let fresh = told.is_none_or(|t| ids.iter().any(|id| !t.1.contains(id)));
                if !fresh || told.is_some_and(|t| tick < t.2 + IDLE_GAP) {
                    continue;
                }
                let (x, y) = middle(w, &ids);
                let at = place(x, y);
                let part = format!("{name} {}", unit_words(&kinds_of(w, &ids)));
                // (its units named each time: a group's membership moves as units join it)
                let named = vec![(name.clone(), ids.clone())];
                match lines.iter_mut().find(|l| l.0 == at) {
                    Some(l) => {
                        l.1.push(part);
                        l.2.extend(named);
                    }
                    None => lines.push((at, vec![part], named)),
                }
                self.idle.retain(|t| t.0 != name);
                self.idle.push((name, ids, tick));
            }
            for (at, parts, named) in lines {
                grouped.push((1, format!("idle: {} at {at}", parts.join(", ")), named));
            }
        }
        // spending held: a spend item waiting for gold has held every later one more than `HOLD_TOLD` (again each minute)
        if tick.is_multiple_of(IDLE_EVERY) {
            match spending_held(w, me) {
                Some((id, line)) => {
                    let due = self
                        .held_told
                        .is_none_or(|(i, t)| i != id || tick >= t + HOLD_AGAIN);
                    if due {
                        out.push((1, line));
                        self.held_told = Some((id, tick));
                    }
                }
                None => self.held_told = None,
            }
        }
        // a large enemy group near one of ours out (a wake), and the largest enemy army out of sight
        if tick.is_multiple_of(LOOK_EVERY) {
            for (text, named) in self.near_lines(w, me, &place) {
                grouped.push((2, text, named));
            }
            if let Some(line) = self.estimate_line(w, me) {
                out.push((1, line));
            }
        }
        // production stalled with gold banked (a wake)
        if tick.is_multiple_of(IDLE_EVERY)
            && let Some(line) = self.stall_line(w, me)
        {
            out.push((2, line));
        }
        // a produce item starved while another buys
        if tick.is_multiple_of(IDLE_EVERY) {
            for line in self.starved_lines(w, me) {
                out.push((1, line));
            }
        }
        // production idle while a spend item saves for gold
        if tick.is_multiple_of(IDLE_EVERY) {
            let pairs = saving_pairs(w, me);
            for &(item, saver, ref line) in &pairs {
                if !self.saving_told.contains(&(item, saver)) {
                    out.push((1, line.clone()));
                }
            }
            self.saving_told = pairs.into_iter().map(|p| (p.0, p.1)).collect();
        }
        if tick.is_multiple_of(LOOK_EVERY) {
            let total = w.ledger.get(seat).map_or(0, |l| l.mined[0] + l.mined[1]);
            self.mined.push((tick, total));
            self.mined.retain(|m| m.0 + 60 * TICK_RATE >= tick);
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
        if let Some((rank, text, foes)) = fight_line {
            self.push_foes(tick, rank, text, Vec::new(), foes, true);
        }
        self.release(tick);
        for (rank, text, groups) in grouped {
            self.push(tick, rank, text, groups);
        }
    }

    /// Each group out (away from home, labelled as in the header) with enemies seen within `NEAR_TILES` of it worth at
    /// least `NEAR_SHARE`% of it (by value): "18 enemy units (2580) near g11 at the enemy's natural", once a group a
    /// `NEAR_AGAIN`.
    fn near_lines(
        &mut self,
        w: &World,
        me: u8,
        place: &dyn Fn(f64, f64) -> String,
    ) -> Vec<(String, Named)> {
        let tick = w.tick;
        self.near_told.retain(|t| tick < t.1 + NEAR_AGAIN);
        self.told_foes.retain(|t| tick < t.1 + FIGHT_GAP);
        let home = w.home_army(me);
        let away: Vec<Id> = w
            .units
            .iter()
            .filter(|u| u.team == me && !u.kind.def().worker && home.binary_search(&u.id).is_err())
            .map(|u| u.id)
            .collect();
        if away.is_empty() {
            return Vec::new();
        }
        let foes: Vec<&crate::world::Unit> = w
            .units
            .iter()
            .filter(|u| w.enemies(me, u.team) && !u.kind.def().worker && w.sees_unit(me, u))
            .collect();
        let mut lines = Vec::new();
        for ids in clusters(w, &away) {
            let label = self.labels.of(&ids);
            if self.near_told.iter().any(|t| t.0 == label) {
                continue;
            }
            let ours: Vec<&crate::world::Unit> = ids.iter().filter_map(|&id| w.unit(id)).collect();
            let value: i64 = ours.iter().map(|u| u.kind.def().cost[0] as i64).sum();
            let near: Vec<&&crate::world::Unit> = foes
                .iter()
                .filter(|e| {
                    ours.iter().any(|u| {
                        ((u.x - e.x).powi(2) + (u.y - e.y).powi(2)).sqrt() <= NEAR_TILES * 32.0
                    })
                })
                .collect();
            let theirs: i64 = near.iter().map(|e| e.kind.def().cost[0] as i64).sum();
            if near.is_empty() || theirs < FIGHT_WORTH || theirs * 100 < NEAR_SHARE * value {
                continue;
            }
            // (a group at home, or in a fight told or under way: the fight's news says it)
            let (gx, gy) = middle(w, &ids);
            let fighting = near.iter().any(|e| {
                self.fight.foes.contains(&e.id) || self.told_foes.iter().any(|t| t.0 == e.id)
            });
            if w.at_home(me, gx, gy) || fighting {
                continue;
            }
            let n = near.len() as f64;
            let (x, y) = (
                near.iter().map(|e| e.x).sum::<f64>() / n,
                near.iter().map(|e| e.y).sum::<f64>() / n,
            );
            lines.push((
                format!(
                    "{} near {label} at {}",
                    counted_value(near.len(), theirs),
                    place(x, y)
                ),
                vec![(label.clone(), ids.clone())],
            ));
            self.near_told.push((label, tick));
            self.told_foes.extend(near.iter().map(|e| (e.id, tick)));
        }
        lines
    }

    /// The largest enemy army ever seen, once the last 2 minutes show under half of it: "their largest army seen, ~2400
    /// (18 units) at 4:10, is out of sight: the last 2 min show at most 600". Once until it is seen again (or a larger).
    fn estimate_line(&mut self, w: &World, me: u8) -> Option<String> {
        let c = w.commander_of(me)?;
        let top = c.army.top.as_ref()?;
        let recent = c.army.samples.iter().map(|s| s.value).max().unwrap_or(0);
        if recent * 2 >= top.value {
            self.estimate_told = None;
            return None;
        }
        if self.estimate_told == Some(top.tick) {
            return None;
        }
        self.estimate_told = Some(top.tick);
        Some(format!(
            "their largest army seen, ~{} ({}) at {}, is out of sight: the last 2 min show at most {recent}",
            top.value,
            counted("unit", top.count as usize),
            clock(top.tick)
        ))
    }

    /// Production stalled: produce items waiting (for gold, places, their turn or a hand) with gold banked for one of
    /// their units, and no produce item bought, for `STALL_TOLD`: "production stalled: 260 gold banked, nothing bought
    /// for 20 s (#1 needs places, #2 #1's turn)". Once a stall.
    fn stall_line(&mut self, w: &World, me: u8) -> Option<String> {
        use crate::world::commander::Body;
        let c = w.commander_of(me)?;
        let tick = w.tick;
        let gold = w.res[me as usize][0] as i64;
        let produce = || {
            c.items.iter().filter(|r| {
                r.started && !r.state.ended() && matches!(r.item.body, Body::Produce { .. })
            })
        };
        let waiting: Vec<_> = produce()
            .filter(|r| {
                matches!(
                    r.state,
                    State::Waiting(Why::Gold | Why::Places | Why::Turn(_) | Why::Hands)
                )
            })
            .filter(|r| match &r.item.body {
                Body::Produce { mix, .. } => mix
                    .iter()
                    .filter(|m| m.1 > 0)
                    .any(|m| w.unit_cost(me, m.0)[0] as i64 <= gold),
                _ => false,
            })
            .collect();
        let bought = produce().filter_map(|r| r.bought).max();
        let stuck = !waiting.is_empty() && bought.is_none_or(|b| tick >= b + STALL_TOLD);
        if !stuck {
            self.stalled = None;
            return None;
        }
        let (since, told) = *self.stalled.get_or_insert((tick, false));
        let quiet = tick - bought.map_or(since, |b| b.max(since));
        if told || tick < since + STALL_TOLD {
            return None;
        }
        self.stalled = Some((since, true));
        let each: Vec<String> = waiting
            .iter()
            .map(|r| match r.state {
                State::Waiting(why) => format!("#{} {}", r.item.id, why.words()),
                _ => format!("#{}", r.item.id),
            })
            .collect();
        Some(format!(
            "production stalled: {gold} gold banked, nothing bought for {} s ({})",
            quiet / TICK_RATE,
            each.join(", ")
        ))
    }

    /// Produce items that have wanted to buy and bought nothing for `STARVED_TOLD` while another produce item bought:
    /// "#5 produce Knight bought nothing in 45 s (needs gold) while #3 produce Guard bought 6". Once a wait.
    fn starved_lines(&mut self, w: &World, me: u8) -> Vec<String> {
        let Some(c) = w.commander_of(me) else {
            return Vec::new();
        };
        let tick = w.tick;
        let produce = || {
            c.items
                .iter()
                .filter(|r| matches!(r.item.body, crate::world::commander::Body::Produce { .. }))
        };
        let mut lines = Vec::new();
        for r in produce() {
            let Some(since) = r.starved.filter(|&t| tick >= t + STARVED_TOLD) else {
                continue;
            };
            if self.starved_told.contains(&(r.item.id, since)) {
                continue;
            }
            let bought = produce()
                .filter(|o| o.item.id != r.item.id)
                .map(|o| (o, o.spent.iter().filter(|s| s.0 > since).count()))
                .find(|(_, n)| *n > 0);
            if let Some((o, n)) = bought {
                let why = match r.state {
                    State::Waiting(why) => format!(" ({})", why.words()),
                    _ => String::new(),
                };
                lines.push(format!(
                    "#{} {} bought nothing in {} s{why} while #{} {} bought {n}",
                    r.item.id,
                    r.item.words(),
                    (tick - since) / TICK_RATE,
                    o.item.id,
                    o.item.words()
                ));
                self.starved_told.push((r.item.id, since));
            }
        }
        // (told waits kept while they last)
        self.starved_told.retain(|t| {
            c.items
                .iter()
                .any(|r| r.item.id == t.0 && r.starved == Some(t.1))
        });
        lines
    }

    /// Armed enemies it sees by its buildings, by place (each place again only after `ATTACK_GAP`): into the fight's
    /// news. Whether there were any.
    fn look_for_attacks(&mut self, w: &World, me: u8, place: &dyn Fn(f64, f64) -> String) -> bool {
        let tick = w.tick;
        let armed = |u: &&crate::world::Unit| {
            w.enemies(me, u.team) && u.kind.def().threat() && w.sees_unit(me, u)
        };
        let mut any = false;
        for u in w.units.iter().filter(armed).filter(|u| {
            w.bldgs
                .iter()
                .any(|b| b.team == me && attacks::near(b, u.x, u.y))
        }) {
            any = true;
            let p = place(u.x, u.y);
            if !self.fight.attacked.iter().any(|a| a.0 == p) {
                self.fight.attacked.push((p.clone(), u.x, u.y, Vec::new()));
            }
            if !self
                .attacked
                .iter()
                .any(|a| a.0 == p && tick < a.1 + ATTACK_GAP)
            {
                self.attacked.retain(|a| a.0 != p);
                self.attacked.push((p, tick));
            }
        }
        // (every attacker seen near each place over the window, each once: the force, not its first unit)
        let reach = attacks::CONTACT * TILE;
        for entry in &mut self.fight.attacked {
            for u in w.units.iter().filter(armed).filter(|u| {
                (u.x - entry.1) * (u.x - entry.1) + (u.y - entry.2) * (u.y - entry.2)
                    <= reach * reach
            }) {
                if !entry.3.iter().any(|s| s.0 == u.id) {
                    entry.3.push((u.id, u.kind));
                }
                if !self.fight.foes.contains(&u.id) {
                    self.fight.foes.push(u.id);
                }
            }
        }
        // (the enemy side seen at once: the attackers by its buildings now; a building of its below half its health
        // with attackers by it)
        let by: Vec<&crate::world::Unit> = w
            .units
            .iter()
            .filter(armed)
            .filter(|u| {
                w.bldgs
                    .iter()
                    .any(|b| b.team == me && attacks::near(b, u.x, u.y))
            })
            .collect();
        // (enemies told lately, in a fight's line or a group's alarm, weigh nothing new)
        let now: i64 = by
            .iter()
            .filter(|u| !self.told_foes.iter().any(|t| t.0 == u.id))
            .map(|u| u.kind.def().cost[0] as i64)
            .sum();
        self.fight.base_worth = self.fight.base_worth.max(now);
        if w.bldgs.iter().any(|b| {
            b.team == me && b.hp < b.maxhp * 0.5 && by.iter().any(|u| attacks::near(b, u.x, u.y))
        }) {
            self.fight.hurt_bldg = true;
        }
        any
    }
}

impl Stream {
    /// The gold mined over the last minute (scaled up while the stream is younger than that).
    pub(super) fn income(&self) -> i64 {
        match (self.mined.first(), self.mined.last()) {
            (Some(a), Some(b)) if b.0 > a.0 => {
                (b.1 - a.1) * (60 * TICK_RATE) as i64 / (b.0 - a.0) as i64
            }
            _ => 0,
        }
    }
}

/// "18 enemy units (2580)", "an enemy unit (150)".
fn counted_value(n: usize, value: i64) -> String {
    format!("{} ({value})", counted("enemy unit", n))
}

fn enemies_of(w: &World, me: u8) -> usize {
    (0..w.seats()).filter(|&e| w.enemies(me, e as u8)).count()
}

/// A foreground spend item waiting for gold that has held every later spend item more than `HOLD_TOLD`: its id, and
/// "spending held 40 s by #27 research Weapons II (needs 150, have 60)".
fn spending_held(w: &World, me: u8) -> Option<(u16, String)> {
    let c = w.commander_of(me)?;
    let held = c.items.iter().find(|r| {
        r.item.body.spends()
            && !r.item.background
            && r.state == State::Waiting(Why::Gold)
            && r.saving.is_some_and(|t| w.tick >= t + HOLD_TOLD)
            && c.items
                .iter()
                .any(|l| l.state == State::Waiting(Why::After(r.item.id)))
    })?;
    let secs = (w.tick - held.saving?) / TICK_RATE;
    let needs = w.item_cost(me, &held.item.body)?;
    Some((
        held.item.id,
        format!(
            "spending held {secs} s by #{} {} (needs {needs}, have {})",
            held.item.id,
            held.item.words(),
            w.res[me as usize][0]
        ),
    ))
}

/// The game's end as the seat reads it: won or lost, and why.
fn end_line(w: &World, me: u8) -> String {
    use crate::world::OutWhy;
    let why = |o: OutWhy| match o {
        OutWhy::Buildings => "every building razed",
        OutWhy::Helpless => "nothing left to fight with or to train it",
        OutWhy::Conceded => "conceded",
        OutWhy::In => "still in",
    };
    let won = w.winner >= 0 && w.teams[me as usize] as i32 == w.winner;
    if won {
        let beaten: Vec<String> = (0..w.seats())
            .filter(|&e| w.enemies(me, e as u8) && w.out[e])
            .map(|e| {
                let who = if enemies_of(w, me) == 1 {
                    "the enemy".to_string()
                } else {
                    format!("seat {e}")
                };
                format!("{who}: {}", why(w.out_why[e]))
            })
            .collect();
        format!("game over: you won ({})", beaten.join("; "))
    } else {
        format!("game over: you lost ({})", why(w.out_why[me as usize]))
    }
}

/// The production idling while a spend item saves for gold: (the waiting item, the saver, the line), for a train item
/// after a saver ("after #n") and a produce item yielding ("saving for #n"), each idle building that would train for it.
fn saving_pairs(w: &World, me: u8) -> Vec<(u16, u16, String)> {
    use crate::world::commander::{Body, Producers};
    let Some(c) = w.commander_of(me) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for r in &c.items {
        let (saver, kinds, at): (u16, Vec<UnitKind>, Option<&Producers>) =
            match (&r.state, &r.item.body) {
                (State::Waiting(Why::After(g)), Body::Train { kind, .. }) => {
                    (*g, vec![*kind], None)
                }
                (State::Waiting(Why::Saving(g)), Body::Produce { mix, at, .. }) => (
                    *g,
                    mix.iter().filter(|m| m.1 > 0).map(|m| m.0).collect(),
                    Some(at),
                ),
                _ => continue,
            };
        let Some(what) = c
            .items
            .iter()
            .find(|s| s.item.id == saver)
            .map(|s| s.item.words())
        else {
            continue;
        };
        let mut idle: Vec<&'static str> = Vec::new();
        for b in w.bldgs.iter().filter(|b| {
            b.team == me
                && b.done
                && b.queue.is_empty()
                && b.kind.def().trains.iter().any(|k| kinds.contains(k))
                && match at {
                    Some(Producers::Kind(k)) => b.kind == *k,
                    Some(Producers::Ids(ids)) => ids.contains(&b.id),
                    _ => true,
                }
        }) {
            if !idle.contains(&b.kind.def().name) {
                idle.push(b.kind.def().name);
            }
        }
        if !idle.is_empty() {
            out.push((
                r.item.id,
                saver,
                format!("{} idle: saving for #{saver} {what}", idle.join(", ")),
            ));
        }
    }
    out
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
