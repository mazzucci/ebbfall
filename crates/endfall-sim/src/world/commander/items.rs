//! The commander's plan items and edits as plain values (wire command 21's body, `codec.rs`), and their runtime state.
//! Points are world pixels, building spots are tiles, radii are tiles. Every id, kind and point is checked against the
//! world when an edit is applied (`checks.rs`): nothing from outside is trusted.

use super::*;

/// The units an item moves: explicit ids (the seat's own; members that died since are dropped), or a selector
/// resolved when the item starts (the plan's own units of `kinds`, empty meaning the item's natural kind: army units,
/// or workers for gathering; within `r` tiles of (x, y), 0 meaning anywhere; the nearest `count`, 0 meaning all).
#[derive(Clone, Debug, PartialEq)]
pub enum Group {
    Units(Vec<Id>),
    Pick {
        kinds: Vec<UnitKind>,
        x: f64,
        y: f64,
        r: f64,
        count: u16,
    },
}

/// What an attack item goes at: an enemy unit or building it sees, or an area (an attack-move).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Target {
    Unit(Id),
    Area(f64, f64),
}

/// The buildings a produce item keeps busy: every able one, every one of a kind (those finished later too), or these.
#[derive(Clone, Debug, PartialEq)]
pub enum Producers {
    Every,
    Kind(BldgKind),
    Ids(Vec<Id>),
}

/// When an item may start. Once it has held, the item has started and does not wait on it again.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum When {
    /// The seat has at least this much gold.
    Gold(i32),
    /// The seat has at least this many units of the kind.
    Ready(UnitKind, u16),
    /// The seat has a finished building of the kind.
    Built(BldgKind),
    /// Item `id` is done (its failing fails this one).
    Done(u16),
    /// The game is at this tick or later.
    Time(u32),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Body {
    /// Place `kind` with its top-left tile at (tx, ty); `builder` or the nearest of the plan's free workers.
    Build {
        kind: BldgKind,
        tx: i32,
        ty: i32,
        builder: Option<Id>,
    },
    /// Queue `count` of `kind` at building `at`, or at any able one. Done once all are queued.
    Train {
        kind: UnitKind,
        count: u16,
        at: Option<Id>,
    },
    /// The next level of `up`.
    Research { up: Upgrade },
    /// Move a group to (x, y). Done once its units are there.
    Move { group: Group, x: f64, y: f64 },
    /// Attack an enemy, or attack-move into an area. Done once the target falls or the units are there. An enemy
    /// target is chased no further than `r` tiles (default `ATTACK_LEASH`) from where the order was given.
    Attack {
        group: Group,
        target: Target,
        r: Option<f64>,
    },
    /// Send a group to mine at `mine`. Done once sent.
    Gather { group: Group, mine: Id },
    /// Keep a group holding within `r` tiles of (x, y). Standing until cancelled.
    Hold {
        group: Group,
        x: f64,
        y: f64,
        r: f64,
    },
    /// Send the free army at enemies seen within `r` tiles of (x, y), together: it gathers at the area's edge on its
    /// own side and goes in once `min` (`None`: `DEFEND_MIN`) are there, or as many as the enemy in the area;
    /// reinforcements in batches of `min`. Standing until cancelled.
    Defend {
        x: f64,
        y: f64,
        r: f64,
        min: Option<u16>,
    },
    /// Standing rules for the plan's own units: a preferred target kind (`focus`: recorded, not yet acted on), units below
    /// `retreat_below` percent of their health walk home from a fight (0: off), and `repairers` workers keep damaged
    /// buildings repaired (0: off).
    Rules {
        focus: Option<UnitKind>,
        retreat_below: u8,
        repairers: u8,
    },
    /// Place headquarters `kind` by mine `mine`: the best legal spot the site scorer finds there when the item runs (only
    /// on explored ground: it waits "needs scouting" else, a unit sent to look). As `Build` otherwise.
    BuildAt {
        kind: BldgKind,
        mine: Id,
        builder: Option<Id>,
    },
    /// Keep buildings busy with a unit mix, standing: one unit queued at a time a building, the kind furthest below its
    /// weight first; `supply`: raise supply buildings ahead of need; `cap`: stop above this many army places (0: none);
    /// `rally`: the buildings' gather point; `share`: its part of the produce items' spending (percent, 1..=100).
    /// Outside the spend order; it yields to a spend item saving gold for 20 s.
    Produce {
        at: Producers,
        mix: Vec<(UnitKind, u8)>,
        supply: bool,
        cap: u16,
        rally: Option<(f64, f64)>,
        share: Option<u8>,
    },
    /// Whenever `n` idle army units are in the pool (`None`: the home pool, idle army by the main base; or a
    /// selector), group attack-move them at `target`; again for the next `n` if `repeat`, else done after one.
    Wave {
        pool: Option<Group>,
        n: u16,
        target: Target,
        repeat: bool,
        /// `None` (wire body 11): the defaults. Else (body 15) `vs`: fire only when the pool's value is at least `vs`
        /// percent of the enemy army last seen (0: no check); `stay`: its units stay where the fight ended instead of
        /// walking home to rejoin the pool.
        extra: Option<(u16, bool)>,
    },
    /// Visit places until all are seen (explored): `places` (`None`: the mines the seat has not seen, nearest first);
    /// `group` (`None`: one free unit, the fastest army unit, else a free worker). Done once all are seen.
    Scout {
        group: Option<Group>,
        places: Option<Vec<(f64, f64)>>,
    },
    /// Destroy every enemy building the seat knows of within `r` tiles of (x, y), nearest first; `group` (`None`: the
    /// idle army and the army near the area) attack-moves between them. Done once none is known there.
    Raze {
        group: Option<Group>,
        x: f64,
        y: f64,
        r: f64,
        /// The fewest units it sends where enemy defenses are known (default `RAZE_MIN`).
        min: Option<u16>,
    },
}

impl Body {
    /// Whether the item spends gold (build, train, research): spend items keep their order among themselves.
    pub fn spends(&self) -> bool {
        matches!(
            self,
            Body::Build { .. } | Body::BuildAt { .. } | Body::Train { .. } | Body::Research { .. }
        )
    }
    /// Whether it stands until cancelled.
    pub fn standing(&self) -> bool {
        matches!(
            self,
            Body::Hold { .. }
                | Body::Defend { .. }
                | Body::Rules { .. }
                | Body::Produce { .. }
                | Body::Wave { repeat: true, .. }
        )
    }
    /// The group it moves, if any.
    pub fn group(&self) -> Option<&Group> {
        match self {
            Body::Move { group, .. }
            | Body::Attack { group, .. }
            | Body::Gather { group, .. }
            | Body::Hold { group, .. } => Some(group),
            _ => None,
        }
    }
    /// Its kind as a word (status, stream).
    pub fn key(&self) -> &'static str {
        match self {
            Body::Build { .. } => "build",
            Body::Train { .. } => "train",
            Body::Research { .. } => "research",
            Body::Move { .. } => "move",
            Body::Attack { .. } => "attack",
            Body::Gather { .. } => "gather",
            Body::Hold { .. } => "hold",
            Body::Defend { .. } => "defend",
            Body::Rules { .. } => "rules",
            Body::BuildAt { .. } => "build",
            Body::Produce { .. } => "produce",
            Body::Wave { .. } => "wave",
            Body::Raze { .. } => "raze",
            Body::Scout { .. } => "scout",
        }
    }
}

/// One plan item: a small id the client assigns (1..65535, unique in the queue), an optional start condition, a body.
#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub id: u16,
    pub when: Option<When>,
    pub body: Body,
    /// A spend item in the background: it never holds later items, and buys only with the gold left over once the
    /// foreground spend items have had their turn (the lowest priority). Wire: its condition as `[6, when]`.
    pub background: bool,
}

/// An edit of a seat's plan: the only way plan state enters the log (`Command::Plan`). A refused edit changes nothing.
#[derive(Clone, Debug, PartialEq)]
pub enum PlanEdit {
    /// The commander on for the issuing seat (its duties cleared; nothing else changes if it is on already).
    On,
    /// The commander off: its plan dropped.
    Off,
    /// An item at position `at` (0 first; the queue's length: last).
    Insert {
        at: u8,
        item: Item,
    },
    /// Item `id` replaced in its place (the new item keeps `id` or takes an unused one), from its start.
    Replace {
        id: u16,
        item: Item,
    },
    Cancel {
        id: u16,
    },
    /// Item `id` moved to position `to`.
    Reorder {
        id: u16,
        to: u8,
    },
    Clear,
    /// The runner stops giving orders, and the units on its orders stop where they are.
    Pause,
    Resume,
    /// Who drives the seat: the commander (true: the player's hand-back, "your turn") or the player (false: the client
    /// sends it when the player selects something; any ordinary order the player gives takes control as well).
    Drive {
        commander: bool,
    },
}

/// Why an item waits, or why it failed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Why {
    /// Its start condition does not hold yet.
    Condition,
    Gold,
    /// An earlier spend item (this id) waits for gold.
    After(u16),
    /// The player took control while it was under way.
    ControlTaken,
    /// Its selector finds no units yet.
    NoUnits,
    NoWorker,
    /// A building of this kind is needed (finished).
    Needs(BldgKind),
    /// A building of the first kind is needed, and it needs one of the second.
    NeedsChain(BldgKind, BldgKind),
    Places,
    /// Its producers or labs are busy.
    Busy,
    /// Its order waits its turn: another action is in flight (one at a time), or the hands' budget is spent for now.
    Hands,
    Paused,
    /// Its units are gone.
    Lost,
    BuilderLost,
    /// Its site, building or research building is gone.
    SiteLost,
    /// The spot is refused.
    Refused(Refusal),
    /// The seat's limit for the kind (one Portal, one Market a headquarters, ...).
    Limit,
    /// Its target is gone, or out of reach.
    TargetGone,
    /// Item `id`, which it waits on, failed.
    ItemFailed(u16),
    Maxed,
    /// Its research was cancelled.
    Canceled,
    /// The world refused the order.
    Order,
    /// A later item (this id) took all its units: the newest word wins.
    Taken(u16),
    /// Its mine was seen empty.
    MineEmpty,
    /// Its spot lies on ground the seat has not explored.
    NeedsScouting,
    /// No legal spot by its mine.
    NoSite,
    /// Its army cap is reached.
    Capped,
    /// It yields to spend item `id`, saving gold for long enough.
    Saving(u16),
    /// Every target left is one it could not get at lately.
    Unreachable,
    /// Its mine (this id) has not been seen yet.
    Unseen(Id),
    /// A produce item: produce item `id` buys first (taking turns, or by shares).
    Turn(u16),
    /// Its target fled past its leash.
    Fled,
    /// A raze: it waits for this many units, enemy defenses being known there.
    Fewer(u16),
}

impl Why {
    /// A small number for the state hash.
    pub(crate) fn code(self) -> i32 {
        match self {
            Why::Condition => 0,
            Why::Gold => 1,
            Why::After(id) => 2 + 64 * id as i32,
            Why::ControlTaken => 3,
            Why::NoUnits => 4,
            Why::NoWorker => 5,
            Why::Needs(k) => 6 + 64 * k.index() as i32,
            Why::Places => 7,
            Why::Busy => 8,
            Why::Hands => 9,
            Why::Paused => 10,
            Why::Lost => 11,
            Why::BuilderLost => 12,
            Why::SiteLost => 13,
            Why::Refused(r) => 14 + 64 * r as i32,
            Why::Limit => 15,
            Why::TargetGone => 16,
            Why::ItemFailed(id) => 17 + 64 * id as i32,
            Why::Maxed => 18,
            Why::Canceled => 19,
            Why::Order => 20,
            Why::Taken(id) => 21 + 64 * id as i32,
            Why::MineEmpty => 22,
            Why::NeedsChain(a, b) => 23 + 64 * (a.index() as i32 * 64 + b.index() as i32),
            Why::NeedsScouting => 24,
            Why::NoSite => 25,
            Why::Capped => 26,
            Why::Saving(id) => 27 + 64 * id as i32,
            Why::Unreachable => 28,
            Why::Unseen(mine) => 29 + 64 * mine as i32,
            Why::Turn(id) => 30 + 64 * id as i32,
            Why::Fled => 31,
            Why::Fewer(n) => 32 + 64 * n as i32,
        }
    }

    /// The reason in a few words (status and stream, read by the model).
    pub fn words(self) -> String {
        match self {
            Why::Condition => "its condition".into(),
            Why::Gold => "needs gold".into(),
            Why::After(id) => format!("after #{id}"),
            Why::ControlTaken => "control taken".into(),
            Why::NoUnits => "no units".into(),
            Why::NoWorker => "no worker free".into(),
            Why::Needs(k) => format!("needs a {}", k.def().name),
            Why::NeedsChain(a, b) => {
                format!("needs a {}, which needs a {}", a.def().name, b.def().name)
            }
            Why::Places => "needs places".into(),
            Why::Busy => "busy".into(),
            Why::Hands => "acting".into(),
            Why::Paused => "paused".into(),
            Why::Lost => "units lost".into(),
            Why::BuilderLost => "builder lost".into(),
            Why::SiteLost => "building lost".into(),
            Why::Refused(r) => r.message().to_lowercase(),
            Why::Limit => "limit reached".into(),
            Why::TargetGone => "target lost".into(),
            Why::ItemFailed(id) => format!("#{id} failed"),
            Why::Maxed => "fully upgraded".into(),
            Why::Canceled => "research canceled".into(),
            Why::Order => "order refused".into(),
            Why::Taken(id) => format!("units taken by #{id}"),
            Why::MineEmpty => "mine empty".into(),
            Why::NeedsScouting => "needs scouting".into(),
            Why::NoSite => "no spot by the mine".into(),
            Why::Capped => "army cap reached".into(),
            Why::Saving(id) => format!("saving for #{id}"),
            Why::Unreachable => "can't reach".into(),
            Why::Unseen(mine) => format!("mine #{mine} not seen yet"),
            Why::Turn(id) => format!("#{id}'s turn"),
            Why::Fled => "target fled past the leash".into(),
            Why::Fewer(n) => format!("needs {n} units, defenses there"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum State {
    Waiting(Why),
    Active,
    Done,
    Failed(Why),
}

impl State {
    pub fn ended(self) -> bool {
        matches!(self, State::Done | State::Failed(_))
    }
    pub fn key(self) -> &'static str {
        match self {
            State::Waiting(_) => "waiting",
            State::Active => "active",
            State::Done => "done",
            State::Failed(_) => "failed",
        }
    }
    pub(crate) fn code(self) -> i32 {
        match self {
            State::Waiting(w) => 1 + 4 * w.code(),
            State::Active => 2,
            State::Done => 3,
            State::Failed(w) => 4 + 4 * w.code(),
        }
    }
}

/// An item in the queue and how far it got.
#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub item: Item,
    pub state: State,
    /// Its start condition has held.
    pub started: bool,
    /// Its units (resolved when it started), and those it has given their order to.
    pub members: Vec<Id>,
    pub given: Vec<Id>,
    /// Build: its site; research: the building researching it; train: its producer last used.
    pub site: Option<Id>,
    /// Train: the units queued so far; research: the level it aims at.
    pub count: u16,
    /// An attack's target's last place seen; a defense's last threat.
    pub point: Option<(f64, f64)>,
    /// The tick it ended (done or failed): it leaves the queue `KEEP_ENDED` ticks later.
    pub ended: u32,
    /// Its group is resolved (once: units a later item takes leave it for good).
    pub resolved: bool,
    /// An attack's target: the tick it was last seen, and once it is gone, whether the seat saw it fall.
    pub seen: u32,
    pub fell: Option<bool>,
    /// A spend item: the tick it began waiting for gold, or for places (a produce item yields to it after
    /// `SAVING_TICKS`).
    pub saving: Option<u32>,
    /// A raze: its target's health when its last action went out (in sixteenths; -1 out of sight), and the targets it
    /// gave up on for a while: (building, until tick).
    pub mark: i32,
    pub skipped: Vec<(Id, u32)>,
    /// A raze: the size of the group it last started with (0: not started yet).
    pub started_with: u16,
    /// A wave: since when no enemy has been seen near its units out (it brings them home after `CALM_TICKS`).
    pub calm: Option<u32>,
    /// Its place in the order of edits (`Commander::next_seq`), and whether any action of its has been announced: a
    /// one-off item's first action goes before any other (pending.rs `settle_bids`).
    pub seq: u32,
    pub acted: bool,
    /// A produce item: what it spent over the last `SHARE_WINDOW` (tick, gold), when it last bought, whether it wanted
    /// to buy at its last turn (a building free, a unit to queue), and since when it has wanted to and not bought.
    pub spent: Vec<(u32, i32)>,
    pub bought: Option<u32>,
    pub hungry: bool,
    pub starved: Option<u32>,
    /// An attack on an enemy: where its order was given (its leash's middle), and whether it was called back.
    pub from: Option<(f64, f64)>,
    pub leashed: bool,
    /// A produce item: since when it has been first to buy and short of gold, and the gold the unit it wants costs (it
    /// holds the others while it could pay within `TURN_HOLD` at the seat's income, for `TURN_HOLD` at most).
    pub short: Option<u32>,
    pub want: i32,
}

/// An action an item bids for on the runner's turn (pending.rs `settle_bids`: the best is announced).
#[derive(Clone, Debug, PartialEq)]
pub struct Bid {
    pub item: u16,
    pub cmds: Vec<Command>,
    pub effect: Outcome,
}

impl Run {
    pub fn new(item: Item) -> Run {
        Run {
            item,
            state: State::Waiting(Why::Condition),
            started: false,
            members: Vec::new(),
            given: Vec::new(),
            site: None,
            count: 0,
            point: None,
            ended: 0,
            resolved: false,
            seen: 0,
            fell: None,
            saving: None,
            mark: -1,
            skipped: Vec::new(),
            started_with: 0,
            calm: None,
            seq: 0,
            acted: false,
            spent: Vec::new(),
            bought: None,
            hungry: false,
            starved: None,
            short: None,
            from: None,
            leashed: false,
            want: 0,
        }
    }
}

/// An action the runner announced (`Event::CommanderAction`) and carries out `LEAD` ticks later, checked again then.
#[derive(Clone, Debug, PartialEq)]
pub struct Pending {
    /// The item it is for, and the tick it is carried out.
    pub item: u16,
    pub at: u32,
    /// Its orders (one action: a group's), given then through the ordinary checked path.
    pub cmds: Vec<Command>,
    pub effect: Outcome,
}

/// What a pending action does to its item once carried out.
#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    None,
    /// These units were given the item's order (those still alive).
    Given(Vec<Id>),
    /// A site placed: its kind and tiles, and its builder.
    Site {
        kind: BldgKind,
        tx: i32,
        ty: i32,
        worker: Id,
    },
    /// One more unit queued at this building.
    Queued(Id),
    /// Research started at this building, aiming at this level.
    Research(Id, u8),
    /// A wave sent: these units.
    Wave(Vec<Id>),
    /// A raze's group sent at this building.
    Raze(Id, Vec<Id>),
}

/// The standing rules in force (`Body::Rules`, the last such item active).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rules {
    pub focus: Option<UnitKind>,
    pub retreat_below: u8,
    pub repairers: u8,
}
