//! The world's entities and records: tasks, units, buildings, projectiles, events, stats and the shape an entity has
//! when it is looked up (Geo).

use super::*;

/// A gather task's phase: walking to the mine, waiting at its side while it is full, inside it, carrying gold home.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Go,
    Wait,
    Mine,
    Return,
}

/// What a unit goes back to after a fight it picked up itself: (x, y), its spot (idle) or its attack-move's goal
/// (`amove`); and (ox, oy), where its leash is tied (`CHASE_LEASH`): where the fight began (the idle spot itself, or
/// where on its route the march turned to fight).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Back {
    pub x: f64,
    pub y: f64,
    pub amove: bool,
    pub ox: f64,
    pub oy: f64,
}

impl Back {
    /// Back to the spot (x, y): an idle unit's, its leash tied there.
    pub fn spot(x: f64, y: f64) -> Back {
        Back {
            x,
            y,
            amove: false,
            ox: x,
            oy: y,
        }
    }
    /// Back on the march to (x, y), the fight begun at (ox, oy): its leash tied there.
    pub fn march(x: f64, y: f64, ox: f64, oy: f64) -> Back {
        Back {
            x,
            y,
            amove: true,
            ox,
            oy,
        }
    }
}

/// A unit's effective stats for this tick, read once at its start (`World::live`): its kind's numbers, which abilities
/// and modes will change there and only there.
#[derive(Clone, Copy)]
pub(crate) struct Live {
    /// Reach (px, to the target's edge, from the shooter's center: its radius not counted); 0 while it cannot fire.
    pub range: f64,
    /// A siege gun's blind ring (px, the same measure as find_target's: plus its radius); 0 = none.
    pub min: f64,
    /// A siege gun's reach once deployed (px, plus its radius), deployed or not: where it sets up. None otherwise.
    pub siege: Option<f64>,
    /// A deployed siege gun's blind ring (px; it also fires only on what its side sees): `find_target`'s for the gun
    /// it fires now. None for every other shooter, a siege gun on its tracks included.
    pub ring: Option<f64>,
    pub combat: bool,
    pub team: u8,
    pub r: f64,
    pub sight: f64,
    pub kind: UnitKind,
    pub hits: (bool, bool),
}

impl Live {
    /// For `find_target`, looking for where to set up: a siege gun's blind ring whether it is deployed or not (what
    /// it will deploy for must be outside it, and seen), None for other shooters.
    pub fn setup_ring(&self) -> Option<f64> {
        self.siege.map(|_| self.min)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Task {
    Idle,
    Hold,
    Move {
        x: f64,
        y: f64,
    },
    /// Walk to (x, y), fighting what is met on the way. `rejoin`: first walking back to where it left its route
    /// (a chase let go at its leash), picking no fight on the way, then on.
    AMove {
        x: f64,
        y: f64,
        rejoin: Option<(f64, f64)>,
    },
    Attack {
        target: Id,
        back: Option<Back>,
    },
    Gather {
        node: Id,
        phase: Phase,
        timer: f64,
    },
    Build {
        b: Id,
    },
    /// Restore a damaged, finished building of our team (harvesters).
    Repair {
        b: Id,
    },
    /// A worker running from an armed enemy (world/flee.rs): to (x, y), back to `node` once `calm` reaches its mark.
    Flee {
        node: Option<Id>,
        x: f64,
        y: f64,
        calm: f64,
    },
}

impl Task {
    /// A small number per kind of task (for the state hash; the snapshot uses the same order).
    pub fn code(&self) -> i32 {
        match self {
            Task::Idle => 0,
            Task::Hold => 1,
            Task::Move { .. } => 2,
            Task::AMove { .. } => 3,
            Task::Attack { .. } => 4,
            Task::Gather { .. } => 5,
            Task::Build { .. } => 6,
            Task::Repair { .. } => 7,
            Task::Flee { .. } => 8,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Unit {
    pub id: Id,
    pub kind: UnitKind,
    pub team: u8,
    pub x: f64,
    pub y: f64,
    pub hp: f64,
    pub maxhp: f64,
    /// Shields over the hull (0 for a race without them), and when it was last hit (s; shields wait to regenerate).
    pub sh: f64,
    pub maxsh: f64,
    pub hit_at: f64,
    /// Last time this unit took damage, in sim seconds.
    pub struck: f64,
    /// Tick of the last hit taken or attack made. Recovery starts after a full quiet delay.
    pub(crate) combat_tick: u32,
    pub(crate) repair_debt: [f64; 2],
    /// Last direct player order to this worker, in sim seconds.
    pub told: f64,
    /// Last direct gather order. The worker stays at that field briefly even under fire.
    pub(crate) gather_told: f64,
    /// A direct gather or explicit mine rally owns this mining assignment.
    pub(crate) manual_mine: bool,
    pub r: f64,
    pub task: Task,
    /// The site this idle builder finished and the tick it finished. Cleared by any new order.
    pub(crate) finished_site: Option<(Id, u32)>,
    pub path: Option<Vec<Pt>>,
    pub cd: f64,
    pub face: f64,
    pub carry: i32,
    pub last_node: Option<Id>,
    pub repath: f64,
    pub flash: f64,
    pub aggro_cd: f64,
    /// Seconds a builder has stayed within STUCK_RADIUS of `anchor` without reaching its site, or a unit on a move, a
    /// march or its gathering round within half its radius of it (`World::count_stuck`).
    pub stuck: f64,
    pub anchor: (f64, f64),
    /// Game time before which this harvester is not picked as a builder again (it just failed to reach a site).
    pub no_build_until: f64,
    /// Medic: seconds until the next heal effect event.
    pub heal_fx: f64,
    /// The tick a Medic last healed this unit: one Medic per patient per tick (heals do not stack).
    pub healed_at: u32,
    /// Ability cooldowns left (s), by slot in the kind's `abilities` order.
    pub ab_cd: [f64; ABILITY_SLOTS],
    /// The toggle that is on (Deploy), and the seconds left settling in or packing up (no moving or firing then).
    pub mode: Option<AbilityKind>,
    pub swap: f64,
    /// Seconds left stunned (a walker swept by the flood): it cannot move, fire or heal, but can be hit.
    pub stun: f64,
    /// A group's marching pace (px/s): set by a group order to its slowest member's speed, so the group arrives
    /// together; it only caps a unit on the move (not in a fight), and any new order clears it.
    pub pace: Option<f64>,
}

impl Unit {
    pub(crate) fn recovering(&self, tick: u32) -> bool {
        self.kind.def().living
            && self.hp < self.maxhp
            && f64::from(tick.saturating_sub(self.combat_tick)) * DT > RECOVERY_DELAY
    }

    pub(crate) fn parked_machine(&self) -> bool {
        !self.kind.def().living && matches!(self.task, Task::Idle | Task::Hold)
    }

    /// Inside a gold mine (a gather task's `Phase::Mine`): not drawn, not targeted, not hit, pushing nobody.
    pub fn inside(&self) -> bool {
        matches!(
            self.task,
            Task::Gather {
                phase: Phase::Mine,
                ..
            }
        )
    }
}

/// The tide's state (`World::set_tide`): the current cycle's first tick, its phases' lengths in ticks (high water,
/// the ebb, low water, the flood: the cycle's spread drawn as it starts), and whether its warning has gone out.
#[derive(Clone, Debug, PartialEq)]
pub struct Tide {
    pub start: u32,
    pub phases: [u32; 4],
    pub warned: bool,
}

/// A builder that stays within STUCK_RADIUS px of one spot for BUILDER_PATIENCE seconds without reaching its
/// site gives up. Walking (even away from the site, around an obstacle) leaves the radius within a fraction of a
/// second; jittering against a corner or being walled in does not.
pub const BUILDER_PATIENCE: f64 = 6.0;
pub const STUCK_RADIUS: f64 = 12.0;
/// A unit on a move or a march held up this long (s) within two bodies of a waypoint of its route passes it by
/// (`World::walks_by`).
pub const WAYPOINT_PATIENCE: f64 = 2.0;
/// ... and held up this long (s) within two bodies of where it is sent, it has arrived (`World::crowded_out`).
pub const ARRIVE_PATIENCE: f64 = 3.0;
/// ... and a worker on its gathering round held up this long (s) by units within two bodies of touching its mine or
/// drop-off is there (`World::reach_work`): stopped workers or units on hold standing against it never freeze the
/// round. Never through ground it may not walk (`World::crowded_at_work`).
pub const WORK_PATIENCE: f64 = 1.0;
/// How far (px) a worker that has stopped at its work (a field, a drop-off, a site) may be nudged out of reach and
/// still count as there: it stays put instead of stepping back in and turning to and fro (movement.rs
/// `approach_settled`).
pub const SETTLE: f64 = 6.0;
/// A full repair costs this share of the building or machine price, charged as hp return.
/// One worker restores the full hp in the time it takes to build or train the target.
pub const REPAIR_COST: f64 = 0.25;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rally {
    pub x: f64,
    pub y: f64,
    pub node: Option<Id>,
}

#[derive(Clone, Copy, Debug)]
pub struct QueuedUnit {
    pub kind: UnitKind,
    pub paid: [i32; 2],
}

#[derive(Clone, Debug)]
pub struct Bldg {
    pub id: Id,
    pub kind: BldgKind,
    pub team: u8,
    pub tx: i32,
    pub ty: i32,
    pub w: i32,
    pub h: i32,
    pub x: f64,
    pub y: f64,
    pub hp: f64,
    pub maxhp: f64,
    pub sh: f64,
    pub maxsh: f64,
    pub hit_at: f64,
    pub progress: f64,
    pub done: bool,
    pub queue: Vec<QueuedUnit>,
    pub prog: f64,
    pub rally: Option<Rally>,
    pub(crate) manual_rally: bool,
    pub(crate) duty_site: bool,
    pub(crate) duty_training: bool,
    pub cd: f64,
    pub flash: f64,
    pub r: f64,
    pub aim: f64,
    /// Upgrade being researched here and its progress (0..1).
    pub research: Option<(Upgrade, f64)>,
    /// Fractions of gold owed for repairs, charged a whole unit at a time (the second slot, a second resource once, 0).
    pub repair_debt: [f64; 2],
    /// A paying building's gold earned and not yet banked (below 1: `World::pay_out` banks whole gold).
    pub earned: f64,
}

impl Bldg {
    pub fn queued_kinds(&self) -> impl Iterator<Item = &UnitKind> {
        self.queue.iter().map(|entry| &entry.kind)
    }

    /// A finished producer with an empty training queue. Research occupies a separate slot.
    pub(crate) fn idle_producer(&self) -> bool {
        self.done && self.queue.is_empty() && !self.kind.def().trains.is_empty()
    }

    /// Its footprint, for approach and edge distances.
    pub fn geo(&self) -> Geo {
        Geo::Rect {
            tx: self.tx,
            ty: self.ty,
            w: self.w,
            h: self.h,
            x: self.x,
            y: self.y,
            r: self.r,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Proj {
    pub x: f64,
    pub y: f64,
    pub target: Id,
    pub speed: f64,
    pub dmg: f64,
    pub kind: ProjKind,
    pub by: Id,
    /// The shooter's kind as `World::lost_to` counts it, fixed when it was fired (the shooter may die before it lands).
    pub by_slot: usize,
    pub team: u8,
    /// The shooter's splash (share of the damage, radius in px), fixed when it was fired.
    pub splash: f64,
    pub splash_r: f64,
}

#[derive(Clone, Debug, PartialEq)]
/// Events are for one seat (`team`: whose player sees or hears it) or, with no team, for whoever can see the spot;
/// `Game::drain_events` passes on those of its own seat.
pub enum Event {
    /// The commander's runner announces an action for its seat (world/commander/pending.rs), carried out at tick `at`:
    /// its kind ("move", "attack", "gather", "hold", "build", "repair", "train", "research"), the data key of what it
    /// builds, trains or researches ("" otherwise), its units, the spot (world px) and a building's top-left tile. For the
    /// client's cursor, selection box, right-click ripple or ghost.
    CommanderAction {
        team: u8,
        item: u16,
        kind: &'static str,
        key: &'static str,
        units: Vec<Id>,
        x: f64,
        y: f64,
        tile: Option<(i32, i32)>,
        at: u32,
    },
    Placement {
        team: u8,
        tx: i32,
        ty: i32,
        accepted: bool,
    },
    /// Something of `team`'s was hit by another seat (throttled: one per fight, see ALERT_*).
    Attacked {
        team: u8,
        x: f64,
        y: f64,
        building: bool,
    },
    /// A Medic healing: from (x, y) to the patient at (tx, ty).
    Heal {
        x: f64,
        y: f64,
        tx: f64,
        ty: f64,
        /// A Halo mending shields (a Medic healing otherwise).
        mend: bool,
        /// The seats that see both the healer and its patient, bit `t` for seat `t` (as `Fire::seen`).
        seen: u8,
    },
    Sfx {
        team: u8,
        name: &'static str,
    },
    /// A mark on one seat's minimap (something of theirs finished, or wants their attention).
    Ping {
        team: u8,
        x: f64,
        y: f64,
    },
    Toast {
        team: u8,
        msg: String,
        bad: bool,
    },
    /// Something destroyed at (x, y), `r` its size: a unit (`unit`: its kind, for the client to draw a fighter's fall
    /// apart from a machine's) or a building (None). Presentation only: no event enters the state hash.
    Burst {
        x: f64,
        y: f64,
        r: f64,
        team: u8,
        n: u32,
        unit: Option<UnitKind>,
    },
    /// Something struck at (x, y): `big` a shell; `shot` the projectile that landed (its kind, the shooter's kind as
    /// `Proj::by_slot` has it, usize::MAX for a building's, and its seat), for the client to draw each shot's impact
    /// its own way; None for a repairer's welding sparks. `air`: the struck unit's kind when it flies (the client
    /// draws the impact up on its body, not at its ground point). Presentation only: no event enters the state hash.
    Hit {
        x: f64,
        y: f64,
        big: bool,
        shot: Option<(ProjKind, usize, u8)>,
        air: Option<UnitKind>,
    },
    /// A shot: where, the weapon ("bolt", "shell", "missile", "melee") and which seats see it (bit `t` for seat `t`:
    /// their own shots, or the shooter in their sight).
    Fire {
        x: f64,
        y: f64,
        weapon: &'static str,
        seen: u8,
    },
    /// An ability used where the caster stands (after a Blink: where it landed), for the seats that see it.
    Cast {
        x: f64,
        y: f64,
        ability: &'static str,
        seen: u8,
    },
}

/// Ticks between samples of `World::army_log` (10 s).
pub const ARMY_LOG_EVERY: u32 = 300;

#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub built: u32,
    pub lost: u32,
    pub killed: u32,
    pub razed: u32,
}

/// A seat's gold since the game began (`[gold, 0]`: the second slot, a second resource once, stays 0): mined (delivered
/// to a drop-off) and spent (paid out, less refunds); and its construction sites cancelled, by building kind
/// (`BLDG_KINDS`). For the balance lab (crates/endfall-lab); not world state (derived, not hashed, read by no rule).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Ledger {
    pub mined: [i64; 2],
    pub spent: [i64; 2],
    pub cancelled: [u32; BLDG_KINDS.len()],
}

/// Why a building cannot go up where it was placed (`World::place_refusal`): what the ghost and the refused order say.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The other people's building.
    OtherPeople,
    /// Not all of it on the map.
    OffMap,
    /// A person's seat builds only on ground it has explored.
    Unexplored,
    /// Not this people's ground (water: deep for anyone, shallows for a walking builder).
    Water,
    /// Trees or a rocky hill.
    Rock,
    /// A building stands there.
    Building,
    /// A gold mine stands there.
    Mine,
    /// Right against a gold mine (the ring round a building keeps clear of mines).
    NearMine,
    /// A headquarters (a Castle, a Data center) within `HQ_MINE_GAP` tiles of ground of a gold mine.
    NearMineHq,
    /// A headquarters within `HQ_SPACING` of another of the seat's own, standing or going up.
    NearBase,
    /// An Expedition building (not a Data center or an Uplink) whose center lies outside its side's area.
    Area,
}

impl Refusal {
    /// What the player reads: one short line.
    pub fn message(self) -> &'static str {
        match self {
            Refusal::OtherPeople => "Not one of your buildings",
            Refusal::OffMap => "Off the map",
            Refusal::Unexplored => "Cannot build on unexplored ground",
            Refusal::Water => "Cannot build on water",
            Refusal::Rock => "Blocked by trees or rocks",
            Refusal::Building => "Blocked by a building",
            Refusal::Mine => "Blocked by a mine",
            Refusal::NearMine => "Too close to a mine",
            Refusal::NearMineHq => "Too close to a mine for a headquarters",
            Refusal::NearBase => "Too close to your other base.",
            Refusal::Area => "Build near a Data center",
        }
    }
}

/// Out of the game (`World::out_why`, per seat): why, for the end screen's words. Not hashed: it follows from the
/// state at the moment the seat went out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutWhy {
    /// Still in.
    In,
    /// It gave up.
    Conceded,
    /// Its last building fell (a person's: with no worker left either).
    Buildings,
    /// No headquarters, worker or fighter left, and no factory training a unit or with the gold to train one: nothing
    /// left to fight with, and no gold to train more.
    Helpless,
}

impl OutWhy {
    /// The code names, by `OutWhy as u8` (the snapshot's seat record carries the index; the client reads the names).
    pub const NAMES: [&'static str; 4] = ["", "conceded", "buildings", "helpless"];
}

/// Why an AI's last wave went (`World::ai_launch_check`; PRD: the AI breaks a defense). For the balance lab; not world
/// state (not hashed, read by no rule).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaunchWhy {
    /// Its level waits for no strength (`Diff::wave_margin` 0).
    NoMargin,
    /// Full supply, or `Diff::all_in_after` since its last wave.
    AllIn,
    /// It has never seen the foe's army.
    NeverSeen,
    /// Against a fresh sighting.
    Fresh,
    /// Against a stale sighting grown by its own army's growth since (after a look, if it looked).
    Stale,
}

/// Why a step of an AI's plan waits, as of its last turn (the game summary's "plan vs what happened" and the check-in
/// digest; read by no rule, not hashed).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slip {
    /// Not enough money for it.
    NoGold,
    /// A building it needs first is not standing.
    Needs(crate::data::BldgKind),
    /// Its build order wants another building first (one at a time).
    Busy(crate::data::BldgKind),
    /// As many of its buildings going up at once as it raises.
    Sites,
    /// Behind the foe's army it last saw, it builds nothing but supply (`Diff::army_first`).
    ArmyFirst,
    /// Too few workers yet for a second base.
    Workers,
    /// No place it can put it.
    NoSpot,
    /// Its next wave waits for its count.
    WaveSize,
    /// Its next wave waits to be strong enough against the army it expects (`Diff::wave_margin`).
    Strength,
    /// It sent a unit to look at the foe's army first.
    Looking,
    /// The foe is at its buildings.
    UnderAttack,
    /// Held: a plan's hold, or the guided first game's.
    Held,
    /// The least gap after its last wave (`Diff::gap`).
    Gap,
}

impl Slip {
    /// In a few words for a reader.
    pub fn words(self) -> String {
        match self {
            Slip::NoGold => "no money".into(),
            Slip::Needs(k) => format!("needs a {}", k.def().name),
            Slip::Busy(k) => format!("a {} first", k.def().name),
            Slip::Sites => "other buildings going up".into(),
            Slip::ArmyFirst => "army first (behind)".into(),
            Slip::Workers => "too few workers".into(),
            Slip::NoSpot => "no spot".into(),
            Slip::WaveSize => "wave count".into(),
            Slip::Strength => "strength".into(),
            Slip::Looking => "scouting".into(),
            Slip::UnderAttack => "under attack".into(),
            Slip::Held => "held".into(),
            Slip::Gap => "gap".into(),
        }
    }
}

/// Why an AI's wave went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WaveWhy {
    /// Its count reached.
    Count,
    /// At its places' cap or its most fighters: as big as it gets.
    AtCap,
    /// Short of its count, but crushing the army it expected.
    Crushing,
    /// A stalled game's push.
    StallPush,
    /// A plan's intent (attack now).
    Ordered,
    /// Half its count or more, to join its allies' attack (ai/team.rs, `joins_ally`).
    Joined,
}

/// Why an AI's wave ended (came home or fell).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WaveEnd {
    /// Every unit of it fell.
    AllFell,
    /// Fewer than `Diff::give_up` tenths of it left: the survivors came home.
    GaveUp,
    /// Outmatched on contact (`Diff::retreat_below`): back to its rally.
    Outmatched,
    /// Nothing to fight for a while, or nothing of the foe it knew of: home.
    Quiet,
    /// Called home to meet a raid at its base.
    CalledHome,
    /// A plan's intent (pull back).
    PulledBack,
    /// Turned to help an ally under attack (ai/team.rs, `divert_wave`).
    Helped,
}

/// What an AI notes about its plan as it plays (`World::ai_notes`): why each step waits, why its last wave went and
/// why its last ended. Read by no rule, not hashed.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AiNotes {
    pub tech: Option<Slip>,
    pub tower: Option<Slip>,
    pub expand: Option<Slip>,
    pub wave: Option<Slip>,
    /// Its last wave: why it went, its units and the count it needed.
    pub left: Option<(WaveWhy, usize, usize)>,
    pub ended: Option<WaveEnd>,
    /// What its last turn did with its gold (the lab's `early`: where a bank floats).
    pub spend: SpendNote,
}

/// What an AI's last turn did with its gold (`AiNotes::spend`; the lab's, read by no rule, not hashed): the building
/// its build order wanted and whether it was placed, the gold its buildings and its factories held back, whether it
/// saved, and its production buildings by what each did.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SpendNote {
    pub want: Option<crate::data::BldgKind>,
    pub placed: bool,
    /// Held back from its buildings (`ai_build`'s hold) and from its units (the want's price, a capital unit's, and the
    /// gate's, siege's and dive's holds).
    pub build_hold: i32,
    pub unit_hold: i32,
    pub gate_hold: i32,
    pub saving: bool,
    /// Its finished production buildings (headquarters left out): queued to its depth, waiting for gold held back (it
    /// could pay the unit's own price), short of the unit's own price, short of places, with nothing to train, or
    /// queued this turn.
    pub factories: u8,
    pub busy: u8,
    pub held: u8,
    pub poor: u8,
    pub no_room: u8,
    pub nothing: u8,
    pub queued: u8,
    /// Its crew short of its target with every headquarters' queue empty.
    pub workers_short: bool,
}

/// An AI's check as its last wave went: why, its wave's armed worth and the foe's army it expected (0 when it expected
/// none). Lab only, like `Ledger`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LaunchCheck {
    pub why: LaunchWhy,
    pub mine: f64,
    pub expected: f64,
}

/// Shape of an entity at the moment it is looked up: what approach/edge-distance/closest-point need.
#[derive(Clone, Copy, Debug)]
pub enum Geo {
    Round {
        x: f64,
        y: f64,
        r: f64,
    },
    Rect {
        tx: i32,
        ty: i32,
        w: i32,
        h: i32,
        x: f64,
        y: f64,
        r: f64,
    },
}

impl crate::map::Node {
    /// A mine's (or vent's) footprint, as a building's.
    pub fn geo(&self) -> Geo {
        Geo::Rect {
            tx: self.tx,
            ty: self.ty,
            w: self.s,
            h: self.s,
            x: self.x,
            y: self.y,
            r: self.r,
        }
    }
}

impl Geo {
    pub fn center(&self) -> (f64, f64) {
        match *self {
            Geo::Round { x, y, .. } | Geo::Rect { x, y, .. } => (x, y),
        }
    }
    pub fn r(&self) -> f64 {
        match *self {
            Geo::Round { r, .. } | Geo::Rect { r, .. } => r,
        }
    }
    /// Closest point to p (the center for round things), as JS closestPt/target selection does.
    pub fn aim_point(&self, px: f64, py: f64) -> (f64, f64) {
        match *self {
            Geo::Round { x, y, .. } => (x, y),
            Geo::Rect { tx, ty, w, h, .. } => (
                clamp(px, tx as f64 * TILE, (tx + w) as f64 * TILE),
                clamp(py, ty as f64 * TILE, (ty + h) as f64 * TILE),
            ),
        }
    }
    pub fn edge_dist(&self, px: f64, py: f64) -> f64 {
        match *self {
            Geo::Round { x, y, r } => dist(x, y, px, py) - r,
            Geo::Rect { .. } => {
                let (cx, cy) = self.aim_point(px, py);
                dist(cx, cy, px, py)
            }
        }
    }
    pub fn is_rect(&self) -> bool {
        matches!(self, Geo::Rect { .. })
    }
}
