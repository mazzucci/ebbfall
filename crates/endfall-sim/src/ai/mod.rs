//! The scripted opponent. Runs twice a second (every `AI_TURN` ticks, each brain on a tick of its own): assigns
//! workers, follows a build order, keeps supply ahead, expands, defends its base, raids with its raiders and attacks in
//! growing waves. It plays under fog of war: it scouts, remembers the player buildings it has seen and sweeps the map
//! when it knows of none. Draws only from the world RNG.

mod answer;
mod army;
mod build;
mod control;
mod crews;
mod economy;
mod ffa;
mod hands;
mod press;
mod produce;
mod repair;
mod research;
mod scouting;
mod sites;
mod spend;
mod team;
mod wits;

use crate::data::*;
use crate::jsmath::{self, PI, dist};
use crate::map::Id;
use crate::path::Pt;
use crate::world::{Phase, Task, World};
pub use hands::HandStats;
pub(crate) use hands::{Hands, Order, Why};

/// Ticks between an AI's turns (about half a second).
pub(crate) const AI_TURN: u32 = 16;
/// Free supply below which the specialists' factories train first (produce.rs).
pub(crate) const SUPPLY_TIGHT: i32 = 8;
/// The grid of its line a grid side keeps a barracks for (`World::posts_due`): six mercenaries a Recruiting post, the
/// hired places one gave until Nov 14 (12 before the grid was halved, Nov 14).
pub(crate) const LINE_PER_POST: i32 = 6;
/// The grid a grid side's line (the Expedition's mercenaries) takes at most, the AI's own share of its `GRID_MAX`, by
/// the map's width: the hired places' maximum before Nov 14 (25, 30 and 35) at one grid a place (two before the grid
/// was halved), so its line and its machines keep the shares they had. Past it its money goes to its machines.
pub(crate) fn line_grid(map_w: i32) -> i32 {
    if map_w <= 64 {
        25
    } else if map_w <= 96 {
        30
    } else {
        35
    }
}

/// How many ticks after the first brain's turns the k-th of m brains takes its own: spread evenly over `AI_TURN`, so up
/// to `AI_TURN` brains each have a tick of their own.
fn turn_offset(k: u32, m: u32) -> u32 {
    k * AI_TURN / m.max(1)
}

/// The most enemy units of an answer's class (`data::Threat`) the AI saw at once lately: their worth (by price), how
/// many, and when (`World::update_knowledge`; read by `World::alarmed`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Seen {
    pub worth: f64,
    pub count: usize,
    pub when: f64,
}

pub(crate) struct Ai {
    /// The seat it plays.
    pub team: u8,
    /// Ticks until its next turn, and the turns it has taken.
    pub wait: u32,
    pub turns: u32,
    pub wave: usize,
    pub last_wave: f64,
    pub attacking: bool,
    pub attackers: Option<Vec<Id>>,
    pub rally: Option<Pt>,
    /// Own buildings under construction: (id, progress last seen, time it last advanced).
    pub sites: Vec<(Id, f64, f64)>,
    /// When the current saving-for-research streak began, and the time before which it may not save again.
    pub saving_since: Option<f64>,
    pub no_save_until: f64,
    /// Enemy buildings the AI has seen and not yet seen gone: (id, x, y, is a core, seat). The AI plays with fog.
    pub known: Vec<(Id, f64, f64, bool, u8)>,
    /// Until when the AI keeps preparing for player flyers it has seen.
    pub seen_air_until: f64,
    /// The early scout (a harvester), and whether it has been sent.
    pub scout: Option<Id>,
    pub scouted: bool,
    /// When its last worker scout left (`Diff::scout_again`).
    pub scout_at: f64,
    /// The raiders (the race's raider kind: Riders, Buggies) out raiding the player's harvesters.
    pub raiders: Vec<Id>,
    /// With no player building known: which point of the sweep (the player's start, then the shard fields
    /// nearest it) the army heads for next.
    pub sweep: usize,
    pub sweep_since: f64,
    /// How many units the current attack wave started with (it retreats below 40%).
    pub wave_size: usize,
    /// The most enemy infantry (walking, bio) and heavy walkers (armor 2+) seen at once lately: (count, when).
    /// Its mix answers: splash against massed infantry, fewer heavies of its own against heavies.
    pub infantry_seen: (usize, f64),
    pub heavy_seen: (usize, f64),
    /// The most enemy siege units (the Cannon, the Rover) seen at once lately, and when: its answer (`AiScript::dive`).
    pub siege_seen: (usize, f64),
    /// Per answer of its tuning (`Diff::reacts`, by index): the most of that class it saw at once lately (`Seen`), what
    /// alarms it (`World::alarmed`). Only a level with answers fills it.
    pub seen: Vec<Seen>,
    /// Its style's draws at its first turn (`data::StyleDraws`), kept for a switch of opening (`Wits::switch`).
    pub draws: [f64; 6],
    /// Units kept home at its own expansion (out of the waves).
    pub guards: Vec<Id>,
    /// Its home reserve (`Diff::reserve`): fighters kept out of the waves.
    pub reserve: Vec<Id>,
    /// The second prong of the wave out (its fastest third, sent at a known expansion), if it split.
    pub prong: Vec<Id>,
    /// The most enemy army (armed units, workers left out) seen at once lately, by value (`army_worth`), when, and
    /// its own army's value then (a stale sighting grows by what its own army has grown since): what a wave must
    /// beat (`Diff::wave_margin`).
    pub army_seen: (f64, f64, f64),
    /// The enemy units of that sighting: as they fall (to its army or towers, mostly), what it expects falls with them
    /// (a wave it wiped out at home no longer holds its counterattack back).
    pub army_seen_ids: Vec<Id>,
    /// The unit it sent to look at the foe's army (a stale sighting), and since when.
    pub looking: Option<(Id, f64)>,
    /// When an armed enemy last came at its buildings, and when it last placed a base (`Diff::passive_expand`).
    pub attacked_at: f64,
    pub last_base_at: f64,
    /// When the foe last came at its buildings other than chasing its wave home (`World::passive_foe`).
    pub came_at: f64,
    /// When its next wave was first ready by count and time (it may wait for strength), if it is.
    pub ready_since: Option<f64>,
    /// The wave out is gathering here before it goes in (`Diff::stage`): the point, and since when.
    pub staging: Option<(f64, f64, f64)>,
    /// Whether a wave of its has reached the foe (a unit within `REACHED` of a building of the foe it knows): a clumsy
    /// level's waves do not grow until then, whatever the clock (`Diff::clumsy_until`), so a newcomer's first hit is
    /// three or four units.
    pub reached: bool,
    /// Its check as its last wave went (`World::ai_launch_check`; the lab's, read by no rule).
    pub check: Option<crate::world::LaunchCheck>,
    /// The enemy buildings its side had razed when it last saw the count grow, and when (`Diff::stall_from`).
    pub razed: (u32, f64),
    /// Whether its game has stalled (`World::stalled`), as of its last turn, and whether the wave out is a stalled
    /// game's push (it fights to its last unit).
    pub stall: bool,
    pub push: bool,
    /// Its style for the game and its tuning played in it (`data::style`), drawn at its first turn (None until then: its
    /// level's tuning). Never shown to the player.
    pub style: Option<Style>,
    /// Its opening (`data::opening`, an index into `OPENINGS`), drawn at its first turn on a level that has openings.
    pub opening: Option<usize>,
    /// The opening it drew (or was forced to) at its first turn, kept when a switch (`Wits::switch`) changes `opening`:
    /// what a replay forces (`Game::aiOpenings`, `setAiOpening`), the switch then happening again by itself. Not hashed.
    pub drawn: Option<usize>,
    /// Its tuning once its first wave has left, for an opening that lasts until then (`Opening::until_first`): its
    /// level's own in its style. Taken at that wave.
    pub after: Option<Diff>,
    pub tuned: Option<Diff>,
    /// Its level's tuning as its style plays it, before a plan's fields (`World::plan_delta` applies a changed plan
    /// over it). None until its first turn.
    pub styled: Option<Diff>,
    /// A plan's intents (`data::Intent`): its next wave goes now; no wave before this time; its wave out comes home.
    pub force: bool,
    pub hold_until: f64,
    pub pull: bool,
    /// What it notes about its plan as it plays (the summary's; read by no rule).
    pub notes: crate::world::AiNotes,
    /// Its scout's rounds of the foe's likely expansions (`Diff::rescout`): when its last trip left, how many it has
    /// made, and the trip out (its scout, where it goes, since when).
    pub rescout_at: f64,
    pub rescout_n: usize,
    pub rescouting: Option<(Id, f64, f64, f64)>,
    /// Its hunt (`Diff::hunt`): the units out at an enemy expansion, the expansion (its id, where it stands, since
    /// when), and the expansions it has hunted (one hunt each).
    pub hunters: Vec<Id>,
    pub hunting: Option<(Id, f64, f64, f64)>,
    pub hunted: Vec<Id>,
    /// When it last sent fighters to reinforce a winning wave (`Diff::reinforce_every`).
    pub reinforced_at: f64,
    /// Since when it covers its mine after a regroup (`Diff::cover_mine`; None: not covering).
    pub cover: Option<f64>,
    /// Since when its last wave was recalled (`Diff::recall_at`; None: its next wave is no return from a recall).
    pub recalled: Option<f64>,
    /// Since when its places have run out while its supply building comes late (`World::late_supply`), and which
    /// supply building that is (the count it had).
    pub blocked_since: Option<(u32, f64)>,
    /// Its hands (hands.rs): the orders its phases gave, charged against its level's profile and carried out after its
    /// reaction delay. Hashed.
    pub hands: Hands,
    /// With an ally still in (team.rs): the team's foe as of this turn (`World::team_foe_of`; None: `foe_of` as in a
    /// duel), and its helpers out at an ally's base (hashed).
    pub team_foe: Option<u8>,
    pub helping: Option<team::Help>,
    /// In a free-for-all (ffa.rs): its foe as of this turn (`World::ffa_foe_of`; None in any other game), the enemy
    /// whose fighters last came at its buildings and when, and each enemy's army as it last saw it, by seat (worth,
    /// when). The last two hashed, and only ever set in a free-for-all.
    pub ffa_foe: Option<u8>,
    pub hit_by: Option<(u8, f64)>,
    pub sightings: Vec<(f64, f64)>,
    /// How it spends early (spend.rs; only on a level that does, `Diff::spend`, `tech_ramp`; hashed once set): its
    /// producers' busy share by kind over about the last minute (`World::busy_share`), the field its surplus workers
    /// mine far from home (`Spend::far_tiles`; None: none), when it last looked for one, until when it sends none after a
    /// raid there, and since when its tech building has been due (`Diff::tech_ramp`).
    pub busy: Vec<(BldgKind, f64)>,
    pub far: Option<Id>,
    pub far_looked: f64,
    pub far_rest: f64,
    pub tech_since: Option<f64>,
    /// Taking control (control.rs; only on a level whose `Wits` take it, hashed once set): since when its army regroups at
    /// its rally after a wave pulled back (`Wits::regroup_wait`), the most an attack at its buildings was worth lately
    /// and when the last such attack broke (`Wits::recover_for`), and its harass squad's errand (`Wits::harass`).
    pub regroup: Option<f64>,
    pub raid_peak: f64,
    pub broke_at: f64,
    pub harass: Option<control::Harass>,
    /// Its harassers sent home hurt and when (`Wits::harass_hurt`): out of its squads and waves at its rally until they
    /// have `Wits::harass_ready` of their health again (living units recover, machines are repaired there).
    pub mending: Vec<(Id, f64)>,
}

impl Ai {
    /// Take a plan's intent at game time `t` (carried out at its next turn).
    pub(crate) fn intend(&mut self, i: Intent, t: f64) {
        match i {
            Intent::Attack => {
                self.force = true;
                self.hold_until = 0.0;
            }
            Intent::Hold => {
                self.hold_until = t + HOLD_FOR;
                self.force = false;
            }
            Intent::PullBack => self.pull = true,
            Intent::Mass => {
                self.wave = (self.wave * 3 / 2)
                    .max(self.wave + 4)
                    .min(LATER_MIN.1 as usize)
            }
        }
    }
}

impl World {
    /// Switch the opponents off (tests of the player's own abilities should not race the AI's attacks). The seats
    /// stay AI seats (`is_ai`): only their play stops.
    pub fn disable_ai(&mut self) {
        self.ai.iter_mut().for_each(|a| *a = None);
    }

    /// Choose which seats the scripted opponent plays (a flag per seat; false, and nothing changes, for a wrong length),
    /// with fresh brains (tests and tools; the menu offers one AI).
    pub fn set_ai_seats(&mut self, seats: impl AsRef<[bool]>) -> bool {
        let seats = seats.as_ref();
        if seats.len() != self.seats() {
            return false;
        }
        self.ai_seats = seats.to_vec();
        self.init_ai();
        true
    }

    /// The units of an AI's current attack wave, if one is out (tests and tools).
    pub fn ai_wave(&self) -> Option<Vec<Id>> {
        self.ai
            .iter()
            .flatten()
            .find(|a| a.attacking)
            .and_then(|a| a.attackers.clone())
    }

    /// The units of `seat`'s current attack wave, if its AI has one out (the balance lab counts waves per seat).
    pub fn ai_wave_of(&self, seat: u8) -> Option<&[Id]> {
        let a = self.ai.get(seat as usize)?.as_ref()?;
        if a.attacking {
            a.attackers.as_deref()
        } else {
            None
        }
    }

    /// What seat `seat`'s AI notes about its plan as it plays (`AiNotes`: the summary's; read by no rule).
    pub fn ai_notes(&self, seat: u8) -> Option<crate::world::AiNotes> {
        Some(self.ai.get(seat as usize)?.as_ref()?.notes)
    }

    /// The count seat `seat`'s AI's next wave waits for (units before its people's `wave_scale`), if it is an AI.
    pub fn ai_next_wave(&self, seat: u8) -> Option<usize> {
        let a = self.ai.get(seat as usize)?.as_ref()?;
        let d = self.tuning(seat);
        Some(if a.last_wave >= 0.0 {
            a.wave.max(d.later_min)
        } else {
            a.wave
        })
    }

    /// Seat `seat`'s AI's check as its last wave went (the balance lab: `LaunchCheck`), if it has sent one.
    pub fn ai_launch_check(&self, seat: u8) -> Option<crate::world::LaunchCheck> {
        self.ai.get(seat as usize)?.as_ref()?.check
    }

    /// Seat `seat`'s AI's state in one line (the balance lab's `trace`: why a game stalls; read by no rule): its wave
    /// count, whether one is out and how many of it stand, its last wave's time, since when the next is ready, the
    /// enemy army it expects (`army_seen`: worth, when), its reserve, guards and raiders.
    #[doc(hidden)]
    pub fn ai_trace(&self, seat: u8) -> Option<String> {
        let a = self.ai.get(seat as usize)?.as_ref()?;
        let left = a.attackers.as_ref().map_or(0, |v| {
            v.iter().filter(|&&id| self.unit(id).is_some()).count()
        });
        Some(format!(
            "wave {} out {} ({left}/{}) last {:.0} ready {} seen {:.0}@{:.0} res {} grd {} raid {} siege {} known {}",
            a.wave,
            a.attacking,
            a.wave_size,
            a.last_wave,
            a.ready_since.map_or("-".into(), |r| format!("{r:.0}")),
            a.army_seen.0,
            a.army_seen.1,
            a.reserve.len(),
            a.guards.len(),
            a.raiders.len(),
            a.siege_seen.0,
            a.known.len(),
        ))
    }

    /// The turns each seat's AI has taken (0 for a person's seat; tests and tools).
    pub fn ai_turns(&self) -> Vec<u32> {
        self.ai
            .iter()
            .map(|a| a.as_ref().map_or(0, |a| a.turns))
            .collect()
    }

    /// A fresh brain for every AI seat. Each thinks on a tick of its own: the k-th of m brains (in seat order) takes its
    /// turns `k * AI_TURN / m` ticks after the first one's, so up to sixteen never think on the same tick (eight
    /// thinking together cost a 128x128 game its worst tick). A lone AI thinks as it always did (first after
    /// `AI_TURN` ticks).
    pub(crate) fn init_ai(&mut self) {
        let m = self.ai_seats.iter().filter(|&&a| a).count() as u32;
        let mut k = 0;
        self.ai = (0..self.seats() as u8)
            .map(|team| {
                self.is_ai(team).then(|| {
                    k += 1;
                    self.new_brain(team, AI_TURN + turn_offset(k - 1, m))
                })
            })
            .collect();
    }

    fn new_brain(&self, team: u8, wait: u32) -> Ai {
        Ai {
            team,
            wait,
            turns: 0,
            wave: self.tuning(team).wave,
            last_wave: -20.0,
            attacking: false,
            attackers: None,
            rally: None,
            sites: Vec::new(),
            saving_since: None,
            no_save_until: 0.0,
            known: Vec::new(),
            seen_air_until: -1.0,
            scout: None,
            scouted: false,
            scout_at: 0.0,
            raiders: Vec::new(),
            wave_size: 0,
            infantry_seen: (0, 0.0),
            heavy_seen: (0, 0.0),
            siege_seen: (0, 0.0),
            seen: Vec::new(),
            draws: [0.0; 6],
            guards: Vec::new(),
            reserve: Vec::new(),
            prong: Vec::new(),
            army_seen: (0.0, 0.0, 0.0),
            army_seen_ids: Vec::new(),
            looking: None,
            attacked_at: 0.0,
            came_at: 0.0,
            last_base_at: 0.0,
            ready_since: None,
            staging: None,
            check: None,
            razed: (0, 0.0),
            stall: false,
            push: false,
            reached: false,
            style: None,
            opening: None,
            drawn: None,
            after: None,
            tuned: None,
            sweep: 0,
            sweep_since: 0.0,
            styled: None,
            force: false,
            hold_until: 0.0,
            pull: false,
            notes: crate::world::AiNotes::default(),
            rescout_at: 0.0,
            rescout_n: 0,
            rescouting: None,
            hunters: Vec::new(),
            hunting: None,
            hunted: Vec::new(),
            reinforced_at: -1.0e9,
            blocked_since: None,
            cover: None,
            recalled: None,
            hands: Hands::default(),
            team_foe: None,
            helping: None,
            ffa_foe: None,
            hit_by: None,
            sightings: Vec::new(),
            busy: Vec::new(),
            far: None,
            far_looked: -1.0e9,
            far_rest: 0.0,
            tech_since: None,
            regroup: None,
            raid_peak: 0.0,
            broke_at: -1.0,
            harass: None,
            mending: Vec::new(),
        }
    }

    /// The opening or style of the seat taking its turn (PRD: AI styles and the level ladder), and its tuning played in
    /// it, at its first turn. On a level with openings (`data::opening`; not the guided first game, whose opponent stays
    /// as the guide was tuned with) the seat's own draw from the match's seeds and its seat (`seat_opening`) picks one,
    /// each as likely, and its style is the opening's; elsewhere the draw picks the style (`style_of`). So one seat's draw
    /// never moves another's; the world's RNG still gives the six draws it always did (`data::style::StyleDraws`, in
    /// their order: the order is part of the rules), the first now unused, the others its leaning unit, Easy's army and
    /// tiers and the stalled game's push. A seat the balance lab gave a plan (`set_ai_plans`) plays that plan as it is; a
    /// style or an opening the lab forced (`set_ai_styles`, `set_ai_openings`) replaces the drawn one. Nothing is
    /// emitted: the player never learns the opening or the style.
    fn draw_style(&mut self) {
        let e = self.seat();
        let mut r = [0.0; 6];
        for v in r.iter_mut() {
            *v = self.rnd();
        }
        let level = self.diff_of(e);
        let rows = if self.guided {
            Vec::new()
        } else {
            Opening::eligible(self.factions[e as usize].hq, level)
        };
        // (its draw among those not held out of it, `Opening::drawn`; a held row still played when forced)
        let drawn: Vec<&'static Opening> = rows
            .iter()
            .copied()
            .filter(|o| !HELD.contains(&(o.name, level)))
            .collect();
        let forced = self
            .ai_openings
            .get(e as usize)
            .copied()
            .flatten()
            // (by its name among the rows its level may draw: Medium and Hard each have a Motor pool and a Portal)
            .and_then(|i| rows.iter().copied().find(|r| r.name == OPENINGS[i].name));
        let opening = forced.or_else(|| Opening::pick(&drawn, self.seat_opening(e)));
        let st = self
            .ai_styles
            .get(e as usize)
            .copied()
            .flatten()
            .or(opening.map(|o| o.style))
            .unwrap_or_else(|| style_of(level, self.seat_opening(e)));
        self.settle_opening(opening, st, r);
        self.ai_mut().drawn = opening.map(|o| o.index());
    }

    /// Seat taking its turn: play `opening` (None: its level's own) in style `st` with its style's draws `r`: its tuning,
    /// its play after its first wave, and its first wave's size (`draw_style` at its first turn, and a switch of
    /// opening from what it scouted, `Wits::switch`).
    pub(crate) fn settle_opening(
        &mut self,
        opening: Option<&'static Opening>,
        st: Style,
        r: [f64; 6],
    ) {
        let e = self.seat();
        let level = self.diff_of(e);
        // (its people's own opening at its level first, `Diff::people`; its drawn opening over that; its style over both)
        let plain = self.level_of_people(e);
        let own = opening.map_or(plain, |o| (o.tune)(plain));
        let mix = self.mix_of(e, &own);
        let base = styled(own, level, st, &mix, &StyleDraws(r));
        // (an opening that lasts until its first wave, `Opening::until_first`: its level's own play after it, in its style)
        // (and its own follow-up over that, `Opening::then`)
        let after = opening.filter(|o| o.until_first).map(|o| {
            let then = (o.then)(plain);
            let mix = self.mix_of(e, &then);
            styled(then, level, st, &mix, &StyleDraws(r))
        });
        // (a plan's fields over its style: what the plan leaves out is Hard as its style plays it)
        let tuned = self.plan_of(e).map_or(base, |p| p.apply(base));
        let planned = self.ai_plans.get(e as usize).copied().flatten().is_some();
        let a = self.ai_mut();
        a.style = Some(st);
        a.draws = r;
        a.opening = opening.map(|o| o.index());
        a.styled = Some(base);
        a.tuned = Some(tuned);
        a.after = after;
        if !planned {
            a.wave = tuned.wave; // (its first wave's size as its style plays it: no wave has gone yet)
        }
    }

    /// Seat `seat`'s opening draw, a float in [0, 1) (`data::seat_draw`): from the match's seeds (the map's and the game
    /// seed's) and the seat alone, never the world's RNG. It picks the seat's opening (`data::opening`), or its style
    /// on a level without openings (`style_of`).
    pub fn seat_opening(&self, seat: u8) -> f64 {
        seat_draw(self.seed, self.game_seed, seat, DRAW_OPENING, 0)
    }

    /// The seat whose AI is taking its turn (set by `ai_tick` for the length of the turn).
    pub(crate) fn seat(&self) -> u8 {
        self.ai_turn
    }
    /// The tuning of the AI taking its turn (each AI seat may have its own level, `World::diff_of`, or a lab's plan:
    /// `World::tuning`).
    pub(crate) fn level(&self) -> Diff {
        self.tuning(self.seat())
    }
    /// The enemy seat it plays against (scouts, sweeps from, rallies towards): the one whose base is nearest its own,
    /// among those still in (then among all). Seats sit round the map in order, so on a ring of starts each has two
    /// neighbors as near: ties go to its partner (seats 0 and 1, 2 and 3, ...), then to the next seat after its own.
    /// Partners pick each other, so their waves meet on the way as in a duel (each seat going for the next one round
    /// the ring, every wave would find a base whose army is out, and every economy would fall at once). With two
    /// seats, the other one.
    /// With an ally still in, the team's foe instead (team.rs, `team_foe_of`: the same for every ally), and in a
    /// free-for-all its own (ffa.rs, `ffa_foe_of`), as of the seat's turn.
    pub(crate) fn foe(&self) -> u8 {
        let t = self.ai_turn;
        self.ai
            .get(t as usize)
            .and_then(Option::as_ref)
            .and_then(|a| a.team_foe.or(a.ffa_foe))
            .unwrap_or_else(|| self.foe_of(t))
    }
    /// `foe` of seat `me` (tests: whom its scout and waves look for).
    #[doc(hidden)]
    pub fn foe_of(&self, me: u8) -> u8 {
        if self.has_ally(me)
            && let Some(s) = self.team_foe_of(me)
        {
            return s;
        }
        self.ffa_foe_of(me).unwrap_or_else(|| self.nearest_foe(me))
    }
    /// The enemy whose start lies nearest seat `me`'s (`foe` in a duel; see there).
    pub(crate) fn nearest_foe(&self, me: u8) -> u8 {
        let n = self.seats() as u8;
        let (mx, my) = self.map.bases[me as usize];
        (0..n)
            .filter(|&s| self.enemies(me, s))
            .min_by_key(|&s| {
                let (x, y) = self.map.bases[s as usize];
                let after = if s == me ^ 1 {
                    0
                } else {
                    1 + (s + n - me - 1) % n
                };
                (
                    self.out[s as usize],
                    (x - mx).pow(2) + (y - my).pow(2),
                    after,
                )
            })
            .unwrap_or(me)
    }
    /// Where the foe's headquarters started (tile, its center).
    pub(crate) fn foe_base(&self) -> (f64, f64) {
        let (x, y) = self.map.bases[self.foe() as usize];
        (x as f64 + 2.0, y as f64 + 2.0)
    }
    /// Whether `team` is an enemy of the seat taking its turn (any enemy: it defends against all and hunts what it
    /// sees; it plans against `foe`).
    pub(crate) fn hostile(&self, team: u8) -> bool {
        self.enemies(self.ai_turn, team)
    }
    /// The brain of the seat taking its turn.
    pub(crate) fn ai(&self) -> &Ai {
        self.ai[self.ai_turn as usize].as_ref().unwrap()
    }
    pub(crate) fn ai_mut(&mut self) -> &mut Ai {
        self.ai[self.ai_turn as usize].as_mut().unwrap()
    }

    /// Every AI seat, each tick (seat order): the orders of its that fall due are carried out, its half-second turn when
    /// its own is due, then its hands charge what it ordered (hands.rs).
    pub(crate) fn ai_tick(&mut self) {
        for i in 0..self.seats() {
            if let Some(team) = self.ai[i].as_ref().map(|a| a.team) {
                self.ai_turn = team;
                if self.over || self.out[team as usize] {
                    continue; // (a seat that is out plays no more)
                }
                self.ai_carry_out();
                self.ai_turn_of_seat();
                self.ai_charge();
            }
        }
    }

    /// One AI's turn: what it has and knows, then its phases in a fixed order (the order of RNG draws and of orders
    /// is part of the rules: keep it).
    fn ai_turn_of_seat(&mut self) {
        if self.over || self.out[self.seat() as usize] {
            return; // (a seat that is out plays no more)
        }
        let a = self.ai_mut();
        a.wait -= 1;
        if a.wait > 0 {
            return;
        }
        a.wait = AI_TURN;
        a.turns += 1;
        if a.turns == 1 {
            self.draw_style();
        }
        // (with an ally still in, the team's foe for this turn: team.rs)
        let e = self.seat();
        let team_foe = if self.has_ally(e) {
            self.team_foe_of(e)
        } else {
            None
        };
        self.ai_mut().team_foe = team_foe;
        // (in a free-for-all, its own foe for this turn: ffa.rs)
        let ffa_foe = self.ffa_foe_of(e);
        self.ai_mut().ffa_foe = ffa_foe;
        self.update_knowledge();
        // (a timing chosen from what it scouted, `Wits::switch`: wits.rs)
        self.tend_switch();
        let (e, t) = (self.seat(), self.time);
        let my_b: Vec<Id> = self
            .bldgs
            .iter()
            .filter(|b| b.team == e)
            .map(|b| b.id)
            .collect();
        let my_u: Vec<Id> = self
            .units
            .iter()
            .filter(|u| u.team == e)
            .map(|u| u.id)
            .collect();
        let core = my_b
            .iter()
            .copied()
            .find(|&id| {
                let b = self.bldg(id).unwrap();
                b.kind.def().hq && b.done
            })
            .or_else(|| {
                my_b.iter()
                    .copied()
                    .find(|&id| self.bldg(id).unwrap().kind.def().hq)
            });
        let harv: Vec<Id> = my_u
            .iter()
            .copied()
            .filter(|&id| self.unit(id).unwrap().kind.def().worker)
            .collect();
        let army: Vec<Id> = my_u
            .iter()
            .copied()
            .filter(|&id| !self.unit(id).unwrap().kind.def().worker)
            .collect();
        let (cx, cy) = match core {
            Some(c) => {
                let c = self.bldg(c).unwrap();
                (
                    c.tx as f64 + c.w as f64 / 2.0,
                    c.ty as f64 + c.h as f64 / 2.0,
                )
            }
            None => (
                self.map.bases[self.seat() as usize].0 as f64 + 2.0,
                self.map.bases[self.seat() as usize].1 as f64 + 2.0,
            ),
        };
        let building: Vec<BldgKind> = my_b
            .iter()
            .map(|&id| self.bldg(id).unwrap().clone())
            .filter(|b| !b.done)
            .map(|b| b.kind)
            .collect();
        if self.ai().rally.is_none() {
            let pb = self.map.bases[self.foe() as usize];
            let ang = jsmath::atan2(pb.1 as f64 - cy, pb.0 as f64 - cx);
            let rally = Pt {
                x: (cx + jsmath::cos(ang) * 9.0) * TILE,
                y: (cy + jsmath::sin(ang) * 9.0) * TILE,
            };
            self.ai_mut().rally = Some(rally);
        }
        let rally = self.ai().rally.unwrap();

        let mut b = Brain {
            e,
            t,
            my_b,
            harv,
            army,
            cx,
            cy,
            rally,
            building,
            ..Brain::default()
        };
        if core.is_some() {
            self.repair_at_rally(&b);
        }
        self.ai_workers(&mut b);
        self.ai_harvesters(&mut b);
        self.ai_far_mining(&mut b);
        self.ai_build(&mut b);
        self.ai_expand(&mut b);
        self.ai_watch(&mut b);
        self.ai_research(&mut b);
        self.ai_produce(&mut b);
        self.ai_army(&mut b);
        self.recalc_supply(e);
    }

    /// How many of our buildings of kind `k` (only finished ones if `done`).
    pub(crate) fn ai_count(&self, my_b: &[Id], done: bool, k: BldgKind) -> usize {
        my_b.iter()
            .filter(|&&id| {
                self.bldg(id)
                    .is_some_and(|b| b.kind == k && (b.done || !done))
            })
            .count()
    }
}

/// What the AI has and knows this tick, handed from phase to phase.
#[derive(Clone, Default)]
pub(crate) struct Brain {
    e: u8,
    t: f64,
    my_b: Vec<Id>,
    harv: Vec<Id>,
    army: Vec<Id>,
    cx: f64,
    cy: f64,
    rally: Pt,
    building: Vec<BldgKind>,
    /// Its finished Markets.
    payers: usize,
    cores: Vec<Id>,
    want: Option<BldgKind>,
    expand: bool,
    /// The fields by its main are running dry: the expansion is due now, and saving for it does not give up.
    dry: bool,
    intruder: Option<Id>,
    /// Armed enemies at our buildings, counted only with more than one enemy still in (0 otherwise).
    raid: usize,
    /// In a free-for-all, the worth of those armed enemies (ffa.rs, `attackers_at`; 0 otherwise).
    raid_worth: f64,
    enemy_air: usize,
    /// Its answer to enemy flyers so far (`AiScript::answer_weight`: Archers, Ballistas worth two).
    anti_air: usize,
    /// An attack on an ally's base it sees, with an ally still in (team.rs, `ally_call`), and whether an armed enemy
    /// is at its own buildings (its own base first: team.rs, `tend_help`).
    call: Option<team::Call>,
    threatened: bool,
    saving: bool,
    /// The gold its units hold back for a natural due by its crew alone (`Spend::natural_hold`; 0: none).
    natural_hold: i32,
}

#[cfg(test)]
mod tests {
    use super::{AI_TURN, turn_offset};
    use crate::data::*;
    use crate::map::{MapKind, MapSize};
    use crate::world::World;

    #[test]
    fn up_to_sixteen_brains_each_think_on_a_tick_of_their_own() {
        for m in 1..=AI_TURN {
            let ticks: Vec<u32> = (0..m).map(|k| turn_offset(k, m)).collect();
            assert_eq!(ticks[0], 0, "the first as a lone AI");
            assert!(
                ticks.windows(2).all(|w| w[0] < w[1]) && ticks[m as usize - 1] < AI_TURN,
                "{m} brains: {ticks:?}"
            );
        }
    }

    #[test]
    fn the_ai_plays_against_the_nearest_enemy_still_in() {
        let mut w = World::new(31, 1);
        w.ai_turn = ENEMY;
        assert_eq!(w.foe(), PLAYER, "two seats: the other one");
        // A third seat starts right by seat 0: seat 1 picks the nearer of its two enemies.
        let (bx, by) = w.map.bases[0];
        let near = w.map.bases[1];
        let third = (near.0 + (bx - near.0) / 3, near.1 + (by - near.1) / 3);
        w.map.bases.push(third);
        w.factions.push(&HUMANS);
        w.teams.push(2);
        w.out.push(false);
        assert_eq!(w.foe(), 2, "the nearest enemy base");
        w.out[2] = true;
        assert_eq!(w.foe(), PLAYER, "one still in before one that is out");
        w.out[2] = false;
        w.teams = vec![0, 1, 1];
        assert_eq!(w.foe(), PLAYER, "never an ally");
        w.ai_turn = 2;
        assert_eq!(w.foe(), PLAYER);
        // Equally near: its partner (seats 0 and 1, 2 and 3, ...), else the next seat after its own.
        w.teams = vec![0, 1, 2];
        w.map.bases = vec![(20, 20), (30, 20), (10, 20)];
        w.ai_turn = 0;
        assert_eq!(w.foe(), 1, "a tie goes to the partner");
        w.map.bases[2] = (25, 30);
        w.ai_turn = 2;
        assert_eq!(w.foe(), 0, "no partner: the next seat round");
        // Four seats round a 96x96 map, each with two neighbors as near: partners pick each other; with a partner
        // out, the neighbor on the other side, not the seat across the map.
        let mut w = World::with_size(
            31,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS; 4],
        );
        let foes = |w: &mut World| -> Vec<u8> {
            (0..w.seats() as u8)
                .map(|s| {
                    w.ai_turn = s;
                    w.foe()
                })
                .collect()
        };
        assert_eq!(foes(&mut w), [1, 0, 3, 2]);
        w.out[1] = true;
        assert_eq!(foes(&mut w)[0], 3);
        // Three seats on the four starts: seat 1 between the other two, its partner first.
        let mut w = World::with_size(
            31,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS; 3],
        );
        assert_eq!(foes(&mut w), [1, 0, 1]);
    }
}
