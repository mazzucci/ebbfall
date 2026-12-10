//! The scripted opponent's tuning per difficulty: a level is how well it plays, not what it is given. Easy, Medium and
//! Hard play by the player's rules (Hard's 18% went on Dec 9, phase 4: crews at the knee and taking control instead);
//! Brutal, off the menus, gathers 30% more (`Diff::income`, exactly that much more of every load and every paying
//! building's rate, `World::bonus_load`).

/// A time for a step it never takes.
pub const NEVER: f64 = f64::MAX;

/// AI tuning per difficulty. `first`/`gap`: seconds before the first wave and between waves. `extra_rax`: main
/// factories it may add beyond its schedule (`rax`, one more after 5 and 9 minutes) to spend gold piling up.
/// `research_from`/`expand_at`/`air_at`/`heavy_at`: seconds before it researches, takes a second base, raises an air
/// factory, raises its vehicle bay (NEVER: it does not). `raids`: flyers hunt the player's workers. `prong`: a big wave sends a third at an
/// expansion. `answers`: it adapts its mix to what it has seen. `abilities`: its units use theirs.
/// `supply_ahead`: free supply below which it builds more; `supply_at_once`: how many supply buildings at a time.
/// The AI reads a seat's through `World::tuning`: its level's, or a plan the balance lab set for that seat.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Diff {
    /// Radius in tiles around the home rally where idle workers service parked machines.
    pub repair_rally: f64,
    pub income: f64,
    pub wave: usize,
    pub wave_grow: usize,
    pub harv: usize,
    pub rax: usize,
    pub extra_rax: usize,
    pub first: f64,
    pub gap: f64,
    pub research_from: f64,
    pub expand_at: f64,
    pub air_at: f64,
    pub heavy_at: f64,
    pub raids: bool,
    pub prong: bool,
    pub answers: bool,
    pub abilities: bool,
    pub supply_ahead: i32,
    pub supply_at_once: usize,
    /// The most a wave's required size grows to (it grows by `wave_grow` after each launch): a winning AI goes out
    /// to finish instead of waiting at home for ever bigger waves.
    pub wave_max: usize,
    /// Its `extra_rax` wait for its second base: a slow economy spends its bank on the expansion first.
    pub extras_after_expanding: bool,
    /// It takes its natural as soon as the fields by its main run low, before `expand_at` (Easy keeps to its
    /// schedule: the gentle level may starve on a barren map).
    pub expands_when_dry: bool,
    /// While its crew is short of its target, it holds a worker's price back from its buildings, so building never
    /// leaves its Castle idle for want of gold (Brutal's build order spent every coin, and its Kingdom AI, whose
    /// builders leave the line, fell behind the Expedition's in the opening).
    pub workers_first: bool,
    /// Seconds before it raises more than one Market (one a Castle): its main's goes up once it has seven workers, the
    /// expansion's not before this.
    pub markets_from: f64,
    /// A wave ready by count and time also waits until its value is this many times the foe's army it last saw (PRD:
    /// the AI breaks a defense; 0: no such wait, today's rules). The margin fades to 1 over `margin_fade` seconds of
    /// waiting (NEVER: it does not fade). A sighting older than `sighting_age` is stale: it first sends a unit to
    /// look (waiting up to `look_for` seconds for it), then counts the foe as the last sighting plus what its own army
    /// has grown since. With full supply, or `all_in_after` seconds since its last wave, it goes with everything.
    pub wave_margin: f64,
    pub margin_fade: f64,
    pub sighting_age: f64,
    pub look_for: f64,
    pub all_in_after: f64,
    /// Its first wave never goes blind (an opening's; Dec 3, the Expedition's first eight minutes): with no sighting of
    /// the foe's army at all it first sends a unit to look, as for a stale one, and the look runs its course (for up to
    /// `look_for` seconds, while its looker lives: the first of the foe's army it meets is rarely all of it); then it
    /// goes by what it saw (nothing seen: by `foe_share` alone). False: a wave with no sighting goes at once. (Medium's
    /// motor pool sent its first wave at 5:30 never having seen the foe, its all-in clock run out since the game's
    /// start, worth 630 against the Kingdom's 675, and lost it; it won 1 game in 22 against the Kingdom, the lab, 12
    /// seeds.)
    pub look_first: bool,
    /// A floor under the foe's army it expects (an opening's first wave): its wave waits until it is worth this share of
    /// what it holds itself, its bank, units and buildings by price (`World::own_holdings`), besides its margin over
    /// what it saw: a foe on an economy like its own has put about that much into its army, whatever part of it a look
    /// saw (the Kingdom's army is a third of what it holds from 4:00 to 8:00 at Medium; 0: none).
    pub foe_share: f64,
    /// Its air factory waits for its mixed-in unit's price once a raider of its stands (an opening's: the motor pool's
    /// Buggies), not a cheaper raider in its place whenever the bank falls short (the cheaper price came first every time,
    /// and Medium's motor pool trained Drones only until 8:00). False: a raider while it cannot pay for the mixed-in
    /// unit.
    pub mix_waits: bool,
    /// A stalled game (the PM, Nov 13: games that grind): from this game time, a seat whose side has razed no enemy
    /// building for `stall_window` seconds masses its next wave for up to `STALL_HOLD` seconds (to the cap, or until it
    /// crushes the foe's army), never while the foe is at its buildings, then goes all in and fights to its last unit:
    /// one decisive push instead of even waves traded for ever against Cannons and towers (NEVER: never; Easy).
    pub stall_from: f64,
    /// A stalled game's push takes everything (Hard and up; the PM, Nov 15: Hard against Medium must end): its home
    /// reserve goes too, and once its hold is up it goes with what it has, half its wave's count at least (the
    /// Expedition's raiders, expansion guards and reserve kept its push short of its count for good).
    pub push_all: bool,
    /// Its army before its buildings (Hard and up; the PM, Nov 15): with less army than the foe's it last saw, its build
    /// order wants nothing but supply until it has caught up.
    pub army_first: bool,
    /// How long (s) without its side razing an enemy building makes a stalled game: 5 minutes on Medium, 3
    /// on Hard and up (the PM, Nov 15).
    pub stall_window: f64,
    /// A wave first gathers this many tiles short of its goal (0: it goes straight in) and goes in together once most
    /// of it is there, or after `stage_wait` seconds.
    pub stage: f64,
    pub stage_wait: f64,
    /// Out-expanding a passive foe: with its natural taken and no enemy at its buildings for `passive_expand`
    /// seconds (NEVER: never), it takes another base, at most `max_bases` in all.
    pub passive_expand: f64,
    pub max_bases: usize,
    /// A home reserve: this share of its army's worth (its cheapest fighters) never goes out with a wave; it stays
    /// at the rally and defends (0: none). At full supply the reserve goes all in too. Like `retreat_below`, only
    /// against a passive foe (none of its armed units at our buildings for `passive_expand` seconds).
    pub reserve: f64,
    /// Retreat on contact: a wave whose worth is under this many times what it sees of the enemy's armed units and
    /// working towers near it pulls back to its rally, where its reserve and towers meet the chasers (0: never).
    pub retreat_below: f64,
    /// Clumsy waves (Easy; Stelian, Nov 13: "first attack only with 3-4 units"): `wave_only` sends just its wave's size
    /// (`wave`, growing by `wave_grow`), the rest staying home; `retreat_any` pulls a wave back when outmatched
    /// (`retreat_below`) whatever the foe has done (no level since Nov 14); and a wave pulls back once fewer than
    /// `give_up` tenths of it are left (4 on every level but Easy's 0: Easy does not retreat, Stelian, Nov 14).
    pub wave_only: bool,
    pub retreat_any: bool,
    pub give_up: usize,
    /// Until when (s) a clumsy wave that gave up or fell does not grow the next: past it (Easy: 12:00), once a wave of its
    /// has reached the foe (`Ai::reached`: a newcomer's first hit stays three or four units), each wave is one more than
    /// the last, still clumsy and quick to give up (Stelian, Nov 13: slowly from three or four, never its whole army), so
    /// its games end (with its waves at three or four for good, Easy against Easy, and
    /// Easy against the Expedition on 96x96, ran past 30 minutes with both armies idle at home).
    pub clumsy_until: f64,
    /// Finishing late (Easy; its style draws it between 20:00 and 23:00, `style`): from this game time, once a wave of
    /// its has reached the foe (`Ai::reached`: a newcomer's first hit stays three or four units), its army cap
    /// (`army_max`) no longer holds, its clumsy waves (`wave_only`) take its whole army, and its idle fighters at home join
    /// a wave out, three or more at a time (`World::reinforce_finishing`). Two capped Easy armies of ten
    /// traded waves of four against a home army and a tower for ever, their banks past 3,000, and nearly every Easy
    /// against Easy game ran to the 30-minute cap (NEVER: never; every level but Easy, which has no such cap).
    pub finish_from: f64,
    /// The most fighters it holds, home and out (armed units, workers left out; queued ones counted), by units: 0 for no
    /// cap. Easy's 14 (the PM, Nov 13), its style's draw since Nov 14, 8 to 14 a game (`style`; Stelian: "an easy player
    /// might only make a handful of units"): its army stops growing there and its gold banks; ending an Easy game is
    /// the player's job.
    pub army_max: usize,
    /// The most advanced units it trains from the start (`UnitKind::ai_tier`): 0 its line units and the scout (Easy),
    /// 1 its raiders, the Cannon, the Ballista and the Drone too (Medium and Hard), 2 everything (the sim's level 3).
    pub mix_tier: u8,
    /// The game times (s) from which its tier rises by one each, above `mix_tier` (NEVER: it does not; Stelian, Nov 13:
    /// a slow tech climb, "our whole story about the Expedition is to get to the machines"): Easy to the mid tier only,
    /// its raiders, siege and Drones at a time its style draws between 10:00 and 13:00 (`style`); Medium its top tier
    /// from 8:00, Hard too (6:00 until Nov 18). The sim's level 3: none.
    pub tier_at: [f64; 2],
    /// The most top-tier units (`UnitKind::ai_tier` 2) it holds, queued ones counted: 0 for no cap. Easy's Boom draws
    /// one or two, from 15:00 (Stelian, Nov 14: a few at most, late, as part of the draw).
    pub top_max: usize,
    /// Its leaning unit (`style`): one of its race's mix entries (`AiScript::mix`) it fields more of, its ratio to the
    /// line at two thirds (one per four line units becomes one per three). None: none.
    pub focus: Option<super::UnitKind>,
    /// Seconds added to the time it takes its natural (`World::expand_time`; its style's: Boom's sooner, Pressure's
    /// later).
    pub expand_shift: f64,
    /// Its natural before its buildings (Boom's, `style`): while the natural is due, a building but supply waits until
    /// the bank pays for both (its buildings otherwise spent every coin first each turn, and the natural came when the
    /// build order ran dry, whatever its time).
    pub natural_first: bool,
    /// Entries of a race's mix (`AiScript::mix`: kind, one per that many line units, from that many seconds) this level
    /// plays differently, matched by kind (Brutal: the Kingdom's Cannons sooner and more of them). A kind its race
    /// trains that its mix lacks is added after it (an opening's: the Guard behind a line of Archers); a kind of the
    /// other race leaves that race's mix as it is (`World::ai_mix`).
    pub mix_over: &'static [(super::UnitKind, usize, f64)],
    /// The most grid its line takes on a grid side (the Expedition's mercenaries, only part of its army), below the AI's
    /// share `line_grid` (0: that share), on 64x64 (as many more on a bigger map as that share has). Easy keeps the 15
    /// hired places it had, 15 grid (18 and 21 on the bigger maps; 30 before the grid was halved): at the economy's
    /// second round's 25 its all-Sellsword line beat the Easy Kingdom's Guards and Archers in nearly every game, where the lower cap sent its
    /// money to its machines and Portal instead.
    pub line_max: i32,
    /// When it raises its tech building (`AiScript::tech`: the Blacksmith, the Lab), its barracks standing: 2:30 on
    /// every level (the balance lab's plans move it).
    pub tech_at: f64,
    /// The times (s) from which it wants each of its towers (`AiScript::tower`), one more at each, sites counted: 2:30
    /// and 8:00 on every level (a bank it cannot spend must not go into towers).
    pub towers: &'static [f64],
    /// The most towers of a kind it raises at this level, below `towers` (matched by kind: a race whose tower is not
    /// named builds all of them). Easy and Medium's Expedition, one Sentry mast: two held its base against waves long
    /// past the 10-15 minutes Medium is for, its gold better spent on its army.
    pub tower_max: &'static [(super::BldgKind, usize)],
    /// When a people takes its natural at this level, by its headquarters' kind, in place of `expand_at` (none: every
    /// people at `expand_at`): on maps up to 96 tiles wide, and on bigger ones. Medium's and Hard's Kingdom later (Nov
    /// 13): its tech, its towers and an early Castle at once left its army thin, and Medium's Kingdom won a third of its
    /// games against the Expedition on 96, a fifth on 128 (the lab, 30 seeds: at 8:00 on both it won 54% on 96 and 29%
    /// on 128, at 10:00 85% and 57%). Medium's at 8:15 and 11:00 since Nov 17 (the mines spaced out), Hard's at 7:00
    /// and 10:00 (8:00 on 96 until Nov 19), and Hard's Expedition at 7:00 on both (Nov 18).
    pub expand_at_of: &'static [(super::BldgKind, f64, f64)],
    /// Its side's tech time (`AiScript::tech_from`: its techs, its second tech building) at
    /// the latest this: NEVER on every level (the side's own; the balance lab's tech-first plan brings it forward).
    pub tech_from: f64,
    /// Its side's tech time no sooner than this (s): 0 on every level but Easy, whose Uplink and Portal
    /// and techs come late, with its tier (`tier_at`).
    pub tech_not_before: f64,
    /// The least count (units, the side's `wave_scale` applying) of a wave after its first (0: none; a plan's
    /// `later_min`, claude/PLAN_VOCAB.md): its later waves gather instead of trickling out, and neither its crushing
    /// shortcut nor a stalled game's push sends fewer, unless it is at its cap.
    pub later_min: usize,
    /// Its air factory before its tech building (`AiScript::air`, the Expedition's Factory, before its Lab): from the
    /// sooner of `tech_at` and its air time (`air_at`, less its script's `air_lead`) its air factory is the build
    /// order's tech step, not waiting for its tech building, which waits for it to be placed: a machine stands by when
    /// its Uplink does (false: its tech building first, its air factory once that stands).
    pub air_first: bool,
    /// Its scout's rounds of the foe's likely expansions (`World::tend_rescout`, Hard and up's Kingdom): every this many
    /// seconds its scout unit (the Balloon) looks at the next of the free mines nearest the foe's start (NEVER: it
    /// looks once, at the foe's start, and no more).
    pub rescout: f64,
    /// Fighters it sends at once at a newly seen enemy expansion (`World::tend_hunt`): this many foot units from its
    /// army at home, its wave out left to its clock (0: none; the wave's second prong alone, `prong`).
    pub hunt: usize,
    /// Reinforcing a winning wave (`World::reinforce_winning`): while its wave out stands at an enemy building it sees
    /// and nothing threatens its own, its idle fighters at home join it, `reinforce_group` or more at a time, every
    /// `reinforce_every` seconds at most (NEVER: never; Easy's finishing has its own, `finish_from`).
    pub reinforce_every: f64,
    pub reinforce_group: usize,
    /// A people's own opening at this level, by its headquarters' kind, over the level's (`PeopleTune`: its workers,
    /// its first wave's time and size, its tech building's time; none: every people the level's). Applied before its
    /// style (`Diff::for_people`, `World::draw_style`).
    pub people: &'static [PeopleTune],
    /// Its hands (`super::Profile`, data/profile.rs): orders a minute and a second, reaction delay, attention and slips,
    /// the bot league host's numbers for the level. Every order the AI gives is charged against it (ai/hands.rs).
    pub profile: super::Profile,
    /// It builds at home (Easy, readable for a newcomer): every building within its headquarters' room
    /// (`World::find_spot`), never out past it where a crowded main sent one (`find_far_spot`), maybe on the foe's way.
    pub home_only: bool,
    /// One group (Easy): its wave out goes at one target together, the enemy fighters it sees by the group or else the
    /// known enemy building nearest the group, never split between several (`World::ai_steer_wave`).
    pub one_group: bool,
    /// Its first wave leaves by this time (s) at the latest, with what it has (half its count at least) whatever its
    /// strength check: the end of its opening's window (NEVER: none).
    pub first_by: f64,
    /// Its first wave waits for one of these in its army (its opening's push: siege, machines) until `first_by`.
    pub first_needs: Option<super::UnitKind>,
    /// Its main factory's line unit, the one it trains by default and counts its mix against (None: its people's
    /// `AiScript::basic`). The people's own line unit is then one more mix entry (`mix_over`).
    pub line: Option<super::UnitKind>,
    /// It covers its mine before it goes again (Medium): a wave that regroups (it gave up, or pulled back outmatched)
    /// gathers by its main's mine with the army at home, and the next leaves once most of it stands there
    /// (`World::covering`).
    pub cover_mine: bool,
    /// A stalled milestone (Easy and Medium): with its worker scout gone and nothing of its foe's known, another worker
    /// goes to look this many seconds after the last left (NEVER: it scouts once). Its waves otherwise searched the map
    /// round the foe's start, a minute a spot, and never found the base its scout had died on the way to.
    pub scout_again: f64,
    /// Its second tech building (`AiScript::tech2`, the Portal) right after its first in its build order, before its
    /// vehicle bay, towers, air factory and turbines, and once it stands idle, until its first wave, its other buildings
    /// but supply wait for the price of its next elite as its factories do (`World::gate_hold`): an opening built on its
    /// gate.
    pub gate_first: bool,
    /// The recall (Hard's Sellswords): a wave out that sees at least this many enemy fighters near it (within
    /// `CONTACT_NEAR` of one of its units), more of them than it has left, comes home to its rally (0: never), and its
    /// next wave waits for `recall_wave` units (before its people's `wave_scale`) with one of `recall_needs` among them,
    /// for its `all_in_after` since the recall at most.
    pub recall_at: usize,
    pub recall_wave: usize,
    pub recall_needs: Option<super::UnitKind>,
    /// Its Uplink only once its gate (`AiScript::tech2`, the Portal) trains its first elite, not at once when its Lab
    /// stands (`World::uplink_due`): an opening built on its gate spends on the gate and its elite first, which defend at
    /// home meanwhile (the Uplink's 275 before the Portal left Hard's Portal with seven Sellswords when the Kingdom came).
    pub relay_after_gate: bool,
    /// Its buildings clear of its own crowds (Hard): a spot with `CROWD` or more of its own ground units on it or its
    /// walkway ring is passed over (`World::find_spot_within`): a turbine placed under nine queueing Bots jammed them.
    pub clear_crowds: bool,
    /// Its towers by the clock (`towers`) before its tech building, its gate and its vehicle bay in its build order, not
    /// after them (an opening built on its watch, Hard's Castle watch: with two Barracks spending every coin, its tech
    /// building waited on a bank of 300 and its first Watchtower came at 7:00, not 2:00).
    pub towers_first: bool,
    /// Its air factories (`AiScript::air`, the Expedition's Factory, the Kingdom's Stables): this many, one at a time (1
    /// on every level; the Expedition's Buggy timing, three).
    pub air_factories: usize,
    /// Its air factories train only this unit when set (the Buggy timing's Buggies: no Drone among them).
    pub air_only: Option<super::UnitKind>,
    /// Its play beside allies (ai/team.rs), in games where it has an ally still in: helping an ally under attack, the
    /// team's shared foe, its rendezvous and joining an ally's attack.
    pub team: TeamPlay,
    /// Its play in a free-for-all (ai/ffa.rs: more than two seats, none allied with another): whose army a wave must beat,
    /// when a raid calls its wave home, its foe, and the endgame.
    pub ffa: FfaPlay,
    /// The share of its tech building's price (`AiScript::tech`: the Blacksmith, the Lab) its factories hold back while
    /// its build order wants it (`tech_hold`): a half on every level, so its line keeps training while it saves (UPDATE
    /// 7). An answer it is alarmed into (`Answer::tech_hold`) holds more for the buildings that answer needs. (A later
    /// ramp of this share over the opening, `tech_ramp`, takes this field over.)
    pub tech_hold: f64,
    /// Its tech building's hold ramped up (Dec 8, how it spends early: the Hard Kingdom's Blacksmith, half its price
    /// held, waited minutes behind its full Barracks): from `tech_hold` once its build order wants it and its first wave
    /// has gone, to all of its price over this many seconds (0: no ramp, every level; an alarm's share,
    /// `Answer::tech_hold`, stays a floor over it). The lab, 12 seeds, the Kingdom's wins against the Expedition on 96
    /// and 128: at 60 s from the build order's want, 13-30% at Medium and Hard where main won 48-61%; from its first
    /// wave, 30-50%, its Blacksmith's 300 out of its second wave; at 180 s, no better. A plan may set it.
    pub tech_ramp: f64,
    /// What it answers once it has seen enough of it (`Answer`, `World::alarmed`): none on Easy and Medium; Hard's
    /// and Brutal's by people (`PeopleTune::reacts`).
    pub reacts: &'static [Answer],
    /// Its judgment of what it sees (Hard and up; Hard reacts, step 3, Dec 8: `Wits`): its targets, when a wave goes
    /// and turns back, its home army while it expands, and a timing chosen from what it scouted.
    pub wits: Wits,
    /// How it spends early (Dec 8: `Spend`): another producer whenever its own of a kind are kept busy (Hard and Brutal),
    /// its natural at its home field's saturation (the Expedition's, Medium and Hard), and, on a plan, its surplus workers
    /// on a near field meanwhile.
    pub spend: Spend,
}

/// How a level spends early ("how the computer spends early", Dec 8; ai/spend.rs; 0 or empty: off, Easy's and Brutal's).
/// Measured on main before it: Medium's and Hard's 3 to 6 producers stood idle 45-88% of the time after 6:00 on one
/// saturated home mine (about 450 gold a minute), Hard's natural came at about 10:30 (its median) with 12 to 14 workers,
/// and the Hard Kingdom's Blacksmith waited minutes behind its full Barracks. Crews are in the levels' units
/// (`World::crew_of`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spend {
    /// Its natural is due once it has this crew (its home field saturated: 11 Villagers or 9 Bots at 10), whatever the
    /// clock (`World::expand_time`); 0: by the clock alone. With `natural_after_first`, not before its first wave has
    /// left (an opening's own later natural, its first wave's army, holds until then).
    pub natural_crew: usize,
    pub natural_after_first: bool,
    /// Its natural by its crew before its first wave only in a game where it has no ally still in, once its first wave
    /// has gone with one (`natural_after_first` there; Hard's, Dec 9, phase 4: in team games of one people against the
    /// other, the Expedition with its naturals before its first waves won 85% of them where the Kingdom had won 76%, and
    /// with its clock's naturals 12%).
    pub natural_solo: bool,
    /// While its natural is due by its crew alone, its units hold back this share of the headquarters' price, and it
    /// does not save up for it (its army keeps training; 0: it saves up, its units waiting, as for its clock's natural).
    pub natural_hold: f64,
    /// The workers it adds for each base past its first, up to the crew's bases (`EXP_CREW`, 3, at 0); while its natural
    /// is due or going up, its crew is already that of one more base (the field it will work).
    pub base_crew: usize,
    /// Long-distance mining: until its natural stands, its workers past `natural_crew` work the nearest free field on its
    /// side within this many path tiles of its main, through ordinary gather orders (0: none). Armed enemies it sees
    /// within `far_raid` tiles of that field bring them home, and none goes again for `far_rest` seconds.
    pub far_tiles: i32,
    pub far_raid: f64,
    pub far_rest: f64,
    /// Producers when busy: once its finished producers of a kind have been busy `busy_share` of the time or more over
    /// the last `busy_window` seconds (`World::busy_share`, a running mean) with `busy_bank` gold or more in hand,
    /// another of that kind, up to `busy_most` of it (its main factories: its schedule and `Diff::extra_rax`), and no
    /// schedule's clock (`World::rax_schedule`: one more after 5 and 9 minutes). 0: the clock and `World::extra_rax` as
    /// before.
    pub busy_share: f64,
    pub busy_window: f64,
    pub busy_bank: i32,
    pub busy_most: &'static [(super::BldgKind, usize)],
    /// Crews at the knee (phase 4, Dec 9; 0: the levels' crews, `harv` and `base_crew`): this many of its own workers
    /// for each mine its headquarters work (a mine within `FIELD` tiles of one, a site going up counted once its crew is
    /// ahead), up to `crew_mines` mines; its workers spread so each such mine has its crew, the surplus of one moved to
    /// another short of it. The plateau, measured on the menu maps at their headquarters-to-mine distances: a mine pays
    /// 448 gold a minute at most (eight Villagers or six Bots inside), 11 Villagers bring 441-444 and 9 Bots 446, and a
    /// worker past that adds 0-2 a minute.
    pub mine_crew: usize,
    pub crew_mines: usize,
    /// Another base at saturation (0: none but its natural, `passive_expand` and every base dry): with two bases or more,
    /// every mine it works at its crew (`mine_crew`), its first wave gone, nothing of the enemy's armed at its buildings
    /// for this many seconds and its last base placed `PASSIVE_BASE_GAP` ago, it takes one more, up to `max_bases`.
    pub base_at_knee: f64,
    /// No base at saturation (`base_at_knee`) before this game time (s): its army's openings first.
    pub base_after: f64,
    /// Where it takes a base (the AI's own rule, never a player duty's; 0: the nearest free mine, as before): by the gold
    /// one headquarters can reach, every free mine within `site_reach` tiles of the spot worth `site_mine` tiles of walk
    /// from its main (two such mines, one base mining both, count double), less `site_foe` tiles for each tile the spot
    /// lies nearer the foe's known bases than half the way between the two starts, and `site_open` tiles at a spot
    /// open on every side (its share of open ground on a ring `SITE_RING` tiles round it: the ways in).
    pub site_mine: f64,
    pub site_reach: f64,
    pub site_foe: f64,
    pub site_open: f64,
    /// Towers by each base past its main (the Hard Kingdom pass, Dec 10; 0: none but its clock's): this many of its
    /// tower within `crews::FIELD` tiles of each headquarters of its away from its start, from the moment one goes up, so
    /// an early natural is held (its home floor, `Wits::home_floor`, meanwhile).
    pub base_towers: usize,
}

/// Easy (and Medium's Kingdom): none of it.
pub const SPEND_OFF: Spend = Spend {
    natural_crew: 0,
    natural_after_first: false,
    natural_solo: false,
    natural_hold: 0.0,
    base_crew: 0,
    far_tiles: 0,
    far_raid: 0.0,
    far_rest: 0.0,
    busy_share: 0.0,
    busy_window: 0.0,
    busy_bank: 0,
    busy_most: &[],
    mine_crew: 0,
    crew_mines: 0,
    base_at_knee: 0.0,
    base_after: 0.0,
    site_mine: 0.0,
    site_reach: 0.0,
    site_foe: 0.0,
    site_open: 0.0,
    base_towers: 0,
};
/// Hard: a producer more of a kind kept busy, up to three Factories and a second Portal (Stelian doubles his main army's
/// producer: three Factories, two Stables and two Workshops; Hard's Portal built four Recruiting posts but one Portal and
/// one Factory all game); its natural at saturation once its first wave has gone (its Kingdom's by its clock,
/// `SPEND_KINGDOM_HARD`). No long-distance mining (`far_tiles` 0; its raid numbers for a plan that turns it on): the lab,
/// 12 seeds, Kingdom against Expedition, the Kingdom's wins on 96 and 128 at Medium and Hard: main 50, 61, 48, 61%;
/// with it, for both peoples, 21-26% (the Expedition's Bots carry 9 to a Villager's 7 on the long road, and Hard's
/// Expedition raiders took the Kingdom's far miners by the dozen, 24 workers lost a game to 11); with it for the Kingdom
/// alone, 23-33%.
const SPEND_HARD: Spend = Spend {
    natural_crew: 10,
    natural_after_first: false,
    natural_solo: true,
    natural_hold: 0.5,
    base_crew: 6,
    far_tiles: 0,
    far_raid: 10.0,
    far_rest: 60.0,
    busy_share: 0.7,
    busy_window: 60.0,
    busy_bank: 400,
    busy_most: &[
        (super::BldgKind::Kiln, 3),
        (super::BldgKind::Airfield, 2),
        (super::BldgKind::Factory, 2),
        (super::BldgKind::Eclipse, 2),
    ],
    mine_crew: 9,
    crew_mines: 3,
    base_at_knee: 120.0,
    base_after: 660.0,
    site_mine: 12.0,
    site_reach: 9.0,
    site_foe: 2.0,
    site_open: 6.0,
    base_towers: 0,
};
/// Medium: its Expedition's natural at saturation, before its first wave too, and nothing else (its producers by its
/// schedule's clock, as before, its Portal one; its Kingdom all as before, `SPEND_OFF`). With the busy rule too, the
/// 30-seed confirm had Medium's Kingdom at 66% and 63% against its Expedition on 96 and 128 (main 59% and 53%), its
/// Expedition's motor pool and Portal at 35% and 36% (43% and 46%): the PM, Dec 9, kept the busy rule to Hard and up.
/// (Once its first wave had gone, as Hard's, until Dec 9, the medium pass: its Portal's first wave left at 10:00, and its
/// natural stood at 11:00 with ten Bots working; with its natural before its first wave and the Castle watch's two
/// Barracks, the motor pool and the Portal won 50% and 62% of their games against Medium's Kingdom, and 17% and 22% against
/// Hard, from 43%, 46%, 7% and 4%, the lab, 12 seeds.)
const SPEND_MEDIUM: Spend = Spend {
    natural_after_first: false,
    natural_solo: false,
    busy_share: 0.0,
    busy_window: 0.0,
    busy_bank: 0,
    busy_most: &[],
    mine_crew: 0,
    crew_mines: 0,
    base_at_knee: 0.0,
    base_after: 0.0,
    site_mine: 0.0,
    site_reach: 0.0,
    site_foe: 0.0,
    site_open: 0.0,
    base_towers: 0,
    ..SPEND_HARD
};
/// Hard's Kingdom: only its producers kept busy. Its natural by its clock as before: at saturation (once its first wave
/// had gone) it took its Castle as the Expedition's first big wave came, and it won 30-55% where it had won 48-61% (with
/// the busy rule its Barracks alone: 50-62%; the lab, 12 seeds).
const SPEND_KINGDOM_HARD: Spend = Spend {
    natural_crew: 0,
    base_crew: 0,
    mine_crew: 11,
    ..SPEND_HARD
};
/// Brutal, both peoples: its producers kept busy, at Hard's caps (the PM, Dec 9), nothing else (its crews its level's).
const SPEND_BRUTAL: Spend = Spend {
    natural_crew: 0,
    natural_after_first: true,
    mine_crew: 0,
    crew_mines: 0,
    base_at_knee: 0.0,
    base_after: 0.0,
    site_mine: 0.0,
    site_reach: 0.0,
    site_foe: 0.0,
    site_open: 0.0,
    base_towers: 0,
    ..SPEND_KINGDOM_HARD
};

/// Hard's judgment of what it has seen (ai/wits.rs; Hard reacts, step 3, Dec 8; 0 or None: off, Easy's and Medium's).
/// Worth is gold by price (`army_worth`), distances in tiles.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Wits {
    /// A soft target: an enemy headquarters with no working tower it knows of within this many tiles. Its waves go for
    /// the soft one nearest its rally first, before a towered one (a greedy natural rather than the main's masts).
    pub soft_within: f64,
    /// Before contact (no enemy fighter it sees within `turn_contact` of one of its units), a wave out turns back home
    /// when the enemy fighters and working towers it sees within `turn_reach` of the wave's middle are worth more than
    /// `turn_back` times the wave; home, it joins the next (it does not feed a fight it has seen it would lose).
    pub turn_back: f64,
    pub turn_reach: f64,
    pub turn_contact: f64,
    /// Past its all-in time (`Diff::all_in_after`) a wave still waits while the foe's army it saw lately (within
    /// `sighting_age`) is worth more than `gate_seen` times its own, unless it is at its cap.
    pub gate_seen: f64,
    /// While a headquarters of its goes up, this share of its army's worth stays home (its reserve, whoever the foe).
    pub home_floor: f64,
    /// A wave waits while the enemy fighters it sees on its own side of the map (nearer its start than the foe's) are
    /// worth this many times it or more: it meets the foe's wave at home rather than pass it on the way.
    pub hold_coming: f64,
    /// A timing chosen from what it scouted (`Switch`).
    pub switch: &'static [Switch],
    /// With no scout unit of its standing (the Balloon; the Expedition has none), its rounds of the foe's likely
    /// expansions (`Diff::rescout`) go with a worker, no more often than every this many seconds (0: none).
    pub worker_scout: f64,
    /// Taking control (phase 4, Dec 9; ai/control.rs; 0: off). A losing wave's merge: a wave that pulled back (gave up,
    /// outmatched, turned back) is not fed back out piecemeal: its next leaves once `regroup_share` of its army stands
    /// within `regroup_near` tiles of its rally, or after `regroup_wait` seconds.
    pub regroup_share: f64,
    pub regroup_near: f64,
    pub regroup_wait: f64,
    /// Hitting while the foe recovers: once an attack on its buildings worth `recover_min` or more has broken (none of it
    /// left there), for `recover_for` seconds its next wave goes with half its count or more, whatever its gap, once
    /// worth `recover_margin` times the foe's army it expects.
    pub recover_min: f64,
    pub recover_for: f64,
    pub recover_margin: f64,
    /// Pressure from a small group (Stelian, Dec 9: harass, retreat to save them, go again, while home prepares the next
    /// wave): up to `harass` of its quick units (`harass_speed` px/s or faster, the Expedition's machines once its signal
    /// reaches everywhere; a quarter of its fighters at most) go at a foe's headquarters going up (from the first), else
    /// the workers by an untowered base or an exposed producer while its own base goes up or its next wave gathers (after
    /// its first wave); a unit below `harass_hurt` of its health goes home, the squad leaves once the defenders near it are
    /// worth `harass_flee` times it (or a tower reaches it), rests `harass_rest` seconds and comes back from the other side,
    /// `harass_side` tiles off the straight way; a unit joins with `harass_ready` of its health or more.
    pub harass: usize,
    pub harass_speed: f64,
    pub harass_hurt: f64,
    pub harass_ready: f64,
    pub harass_flee: f64,
    pub harass_rest: f64,
    pub harass_side: f64,
    /// An opening's raid before its first wave (Hard reacts, the Kingdom timings, Dec 10; NEVER: none): from this time its
    /// harass squad, `raid_size` of its fighters (any that hit the ground, not only its quick ones, past the quarter of its
    /// fighters a squad takes after its first wave), goes at the workers by the foe's untowered base it knows of, else at
    /// the foe's likely natural (`World::rescout_sites`): the greedy natural of a foe whose army comes late.
    pub raid_from: f64,
    pub raid_size: usize,
    /// Small micro: its siege guns are not moved while set up with an enemy in reach (`siege_hold`) and advance at most
    /// `siege_step` tiles an order (0: straight on; the lab, stelian-v1, 40 games: stepping cost the Kingdom's Cannon
    /// openings 9 games, 63% to 40%, its guns packing and setting up again at every step); up to `kite` of its ranged
    /// units a turn step back `kite_step` tiles from an enemy melee fighter within `kite_near` tiles while reloading.
    pub siege_hold: bool,
    pub siege_step: f64,
    /// Its expansion's guards (three of its army) and its home reserve never take its opening's push unit
    /// (`Diff::first_needs`) before its first wave: with its natural before its push, the motor pool's Buggies, its
    /// cheapest fighters, stood in its reserve while its base went up, and its wave left without them.
    pub guard_spares_push: bool,
    /// A wave short of its count goes early as crushing what the foe has (`CRUSH` times the army it expects) only if
    /// it also crushes this share of what it holds itself (`World::own_holdings`): the most of the foe's army a look
    /// happens to see is rarely all of it, and Hard's Four sellswords sent four Sellswords at a time into Medium's whole
    /// army so (0: what it saw alone).
    pub crush_floor: f64,
    pub kite: usize,
    pub kite_near: f64,
    pub kite_step: f64,
}

/// A switch of opening from what it scouted (`Wits::switch`): an opening of `from`, before its first wave and by `by`,
/// that knows of a foe's expansion while the most of the foe's army it has seen is worth `army` or less plays `to`
/// instead (`data::opening`): the foe is greedy, and a timing on its natural beats its tech.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Switch {
    pub from: &'static [&'static str],
    pub to: &'static str,
    pub by: f64,
    pub army: f64,
    /// It may switch after its first wave too (an opening whose first wave is a quick press, the Four sellswords: its
    /// follow-up becomes the timing).
    pub after_first: bool,
}

/// Easy and Medium: none of it (and every level's while it has an ally still in, `World::wits`).
pub const WITS_OFF: Wits = Wits {
    soft_within: 0.0,
    turn_back: 0.0,
    turn_reach: 0.0,
    turn_contact: 0.0,
    gate_seen: 0.0,
    home_floor: 0.0,
    hold_coming: 0.0,
    switch: &[],
    worker_scout: 0.0,
    regroup_share: 0.0,
    regroup_near: 0.0,
    regroup_wait: 0.0,
    recover_min: 0.0,
    recover_for: 0.0,
    recover_margin: 0.0,
    harass: 0,
    harass_speed: 0.0,
    harass_hurt: 0.0,
    harass_ready: 0.0,
    harass_flee: 0.0,
    harass_rest: 0.0,
    harass_side: 0.0,
    raid_from: NEVER,
    raid_size: 0,
    siege_hold: false,
    siege_step: 0.0,
    guard_spares_push: false,
    crush_floor: 0.0,
    kite: 0,
    kite_near: 0.0,
    kite_step: 0.0,
};
/// Hard and Brutal.
const WITS_HARD: Wits = Wits {
    soft_within: 9.0,
    turn_back: 1.1,
    turn_reach: 11.0,
    turn_contact: 6.0,
    gate_seen: 1.0,
    home_floor: 0.25,
    hold_coming: 0.5,
    switch: &[
        // (the Cavalry and siege's switch to its Natural timing, off since Dec 9, phase 4, until the Hard Kingdom pass: the
        // timing won 0 of 13 games against Hard's Expedition at the player's income; the row stays, `data::opening`)
        // (Dec 8: the Expedition's motor pool on a turtle's greedy natural, its Buggy timing; and the Four sellswords'
        // follow-up after its press; its Portal has no Drone to look with)
        Switch {
            from: &["Motor pool"],
            to: "Buggy timing",
            by: 390.0,
            army: 700.0,
            after_first: false,
        },
        Switch {
            from: &["Four sellswords"],
            to: "Buggy timing",
            by: 450.0,
            army: 700.0,
            after_first: true,
        },
    ],
    worker_scout: 120.0,
    regroup_share: 0.75,
    regroup_near: 8.0,
    regroup_wait: 40.0,
    recover_min: 300.0,
    recover_for: 45.0,
    recover_margin: 1.0,
    harass: 6,
    harass_speed: 110.0,
    harass_hurt: 0.35,
    harass_ready: 0.6,
    harass_flee: 0.8,
    harass_rest: 20.0,
    harass_side: 10.0,
    raid_from: NEVER,
    raid_size: 0,
    siege_hold: true,
    siege_step: 0.0,
    guard_spares_push: true,
    crush_floor: 0.3,
    kite: 3,
    kite_near: 1.5,
    kite_step: 2.0,
};

/// A class of enemy units an answer counts (`Answer::of`), as the AI sees them (`World::update_knowledge`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Threat {
    /// Armed flyers (the Expedition's Drones).
    Air,
    /// Siege: armed ground units with a least range (the Kingdom's Cannons, the Expedition's Rovers).
    Siege,
    /// Armed ground units of these kinds (a swarm: the Expedition's Buggies).
    Kinds(&'static [super::UnitKind]),
}

/// An answer to what it has seen (Hard and up; PRD: Hard reacts, Dec 6): once enemy units of its class (`of`) worth
/// `alarm` or more (by price) were seen at once, and for `memory` seconds after the most it saw, it is alarmed
/// (`World::alarmed`): it raises the buildings its answer's unit (`unit`) needs right after supply, holding `tech_hold`
/// of their price from its units (not starved behind its barracks); fields that unit and `mix_over` (one per that many
/// line units, at least `floor` of the unit); keeps its line to `line_cap` of its army; wants `towers` of its tower by
/// each of its headquarters, expansions too; and researches no level or tech until answered (`World::answered`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Answer {
    pub of: Threat,
    pub alarm: f64,
    pub memory: f64,
    pub unit: Option<super::UnitKind>,
    pub mix_over: &'static [(super::UnitKind, usize)],
    pub floor: usize,
    pub line_cap: f64,
    pub towers: usize,
    pub tech_hold: f64,
}

/// Hard's Kingdom against the air (Stelian's 76 Drones, Dec 5: five Ballistas, no Watchtower after 8:21, none at its
/// expansions, Weapons and Armor III bought meanwhile): ten Drones' worth seen (five called it on against the motor
/// pool's escort of Drones, and its Archer company and Vanguard put their openings' gold into a Blacksmith: 41% and 56%
/// of their games against Hard's Expedition, from 54% and 65%, the lab, 30 seeds); its Ballistas' Blacksmith and Workshop,
/// and two Watchtowers by every base. Its anti-air count (`enemy_air`) is then the flyers it remembers, not those in
/// sight only.
const AIR: Answer = Answer {
    of: Threat::Air,
    alarm: 650.0,
    memory: 300.0,
    unit: Some(super::UnitKind::Bastion),
    mix_over: &[],
    floor: 0,
    line_cap: 1.0,
    towers: 2,
    tech_hold: 1.0,
};
/// Hard's Kingdom against a Buggy mass (a bot's swarm beat Hard 11 games in 12; scene tests against 24 Buggies: five
/// Cannons alone win, three with twelve Guards lose, so do fourteen Ballistas or 26 Archers): ten Buggies' worth seen;
/// its Workshop, a Cannon per two of its line and four at least, two Watchtowers by every base.
const SWARM: Answer = Answer {
    of: Threat::Kinds(&[super::UnitKind::Scythe]),
    alarm: 800.0,
    memory: 300.0,
    unit: Some(super::UnitKind::SiegeTank),
    mix_over: &[(super::UnitKind::SiegeTank, 2)],
    floor: 4,
    line_cap: 1.0,
    towers: 2,
    tech_hold: 1.0,
};
/// Hard's Expedition against Cannons (Stelian, Dec 5: 71 Sellswords trained into them from 15:00, 70 lost): two
/// Cannons seen at once; its Portal, a Rover per two Sellswords and an Android per three, its Sellswords half its army
/// at most. (The Cannon only: counting every siege unit, its mirrors' Rovers alarmed both seats, and its mirrors'
/// time-outs rose from 7 to 16 of 60, the lab, 30 seeds.)
const SIEGE: Answer = Answer {
    of: Threat::Kinds(&[super::UnitKind::SiegeTank]),
    alarm: 550.0,
    memory: 300.0,
    unit: Some(super::UnitKind::Monolith),
    mix_over: &[(super::UnitKind::Monolith, 2), (super::UnitKind::Umbra, 3)],
    floor: 1,
    line_cap: 0.5,
    towers: 0,
    tech_hold: 1.0,
};
/// Every level's share of its tech building's price held (`Diff::tech_hold`).
const TECH_HOLD: f64 = 0.5;

/// The AI's play in a free-for-all (ai/ffa.rs), read only in a game of more than two seats where no seat has an ally
/// (`World::free_for_all`): a duel and a team game never read it. Worth is gold (`army_worth`), times in seconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FfaPlay {
    /// A raid at home calls its wave out back only when the raiders it sees are worth at least `recall_ratio` times its
    /// army at home (and the wave is not winning at a building).
    pub recall_ratio: f64,
    /// Its foe is the nearest enemy still in, or the one whose fighters, worth `avenge_min` or more, last came at its
    /// buildings, within `avenge_for`, if that one's start lies no more than `avenge_reach` times as far.
    pub avenge_min: f64,
    pub avenge_for: f64,
    pub avenge_reach: f64,
    /// The endgame: from `end_from`, with `end_seats` or fewer still in, it goes for the weakest enemy it knows of; its
    /// next wave masses until its cap, or for `end_mass` after its last wave left once it has its count, then sends
    /// everything (a push: no reserve, no strength check, to its last unit); while its wave is out and not outmatched it
    /// sends its idle fighters at home after it every `end_reinforce_every` once `end_reinforce_group` or more; and it
    /// sweeps every enemy start still in.
    pub end_from: f64,
    pub end_seats: usize,
    pub end_mass: f64,
    pub end_reinforce_every: f64,
    pub end_reinforce_group: usize,
}

/// Every level in a free-for-all (the PM's plan, Dec 3: free-for-alls ran to the 45-minute cap in 9 of 24 games).
const FFA: FfaPlay = FfaPlay {
    recall_ratio: 1.5,
    avenge_min: 125.0,
    avenge_for: 120.0,
    avenge_reach: 1.5,
    end_from: 1500.0,
    end_seats: 3,
    end_mass: 300.0,
    end_reinforce_every: 30.0,
    end_reinforce_group: 3,
};

/// The AI's play beside allies (ai/team.rs), read only in games where its seat has an ally still in (`World::has_ally`):
/// a duel never reads it. Worth is gold (`army_worth`), distances in tiles, times in seconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TeamPlay {
    /// An attack on an ally's base that it answers: enemy fighters it sees at the ally's buildings worth `help_min` or
    /// more, within `help_reach` of its rally point.
    pub help_min: f64,
    pub help_reach: f64,
    /// How many it sends: its idle fighters at home, the nearest first, until they and the ally's own fighters there are
    /// worth `help_ratio` times the attackers, from at most `help_share` of its army at home by worth (all of it against an
    /// attack worth more than its whole army at home).
    pub help_ratio: f64,
    pub help_share: f64,
    /// Its helpers come home once the ally's base has been clear for `help_clear`, or after `help_for` at most.
    pub help_clear: f64,
    pub help_for: f64,
    /// Its wave out, not yet at its goal and nearer the ally than the goal, turns to help when the attack is worth at
    /// least `divert_share` of the wave (0: never).
    pub divert_share: f64,
    /// Allies' fighters worth `press_min` or more at a building of an enemy it sees: that enemy is the team's foe, and its
    /// wave, half its count or more, goes to join them.
    pub press_min: f64,
    /// At the team's rendezvous its wave waits for an ally's fighters on their way out for `rv_wait` at most.
    pub rv_wait: f64,
}

/// Easy beside allies: it helps with what it has at home, as much as the attackers, and joins as the others do (it does
/// not gather, `Diff::stage` 0).
const TEAM_EASY: TeamPlay = TeamPlay {
    help_min: 125.0,
    help_reach: 110.0,
    help_ratio: 1.0,
    help_share: 0.5,
    help_clear: 10.0,
    help_for: 90.0,
    divert_share: 0.0,
    press_min: 200.0,
    rv_wait: 30.0,
};
/// Medium and up: a third more than the attackers, two thirds of the army at home at most, and the wave out turns to
/// help against an attack of half its worth.
const TEAM: TeamPlay = TeamPlay {
    help_min: 125.0,
    help_reach: 110.0,
    help_ratio: 1.3,
    help_share: 0.67,
    help_clear: 10.0,
    help_for: 90.0,
    divert_share: 0.5,
    press_min: 200.0,
    rv_wait: 45.0,
};

/// A people's own opening at a level (`Diff::people`), matched by its headquarters' kind: each field set replaces the
/// level's.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PeopleTune {
    pub hq: super::BldgKind,
    /// Its workers (`Diff::harv`).
    pub harv: Option<usize>,
    /// Its first wave's time (s, `Diff::first`) and size (`Diff::wave`, before its people's `wave_scale`).
    pub first: Option<f64>,
    pub wave: Option<usize>,
    /// When it raises its tech building (s, `Diff::tech_at`).
    pub tech_at: Option<f64>,
    /// When it starts finishing (`Diff::finish_from`).
    pub finish_from: Option<f64>,
    /// Its air factory before its tech building (`Diff::air_first`).
    pub air_first: Option<bool>,
    /// Its scout's rounds (`Diff::rescout`), its hunt (`Diff::hunt`) and its reinforcing of a winning wave
    /// (`Diff::reinforce_every`, `reinforce_group`).
    pub rescout: Option<f64>,
    pub hunt: Option<usize>,
    pub reinforce: Option<(f64, usize)>,
    /// What it answers once seen (`Diff::reacts`).
    pub reacts: Option<&'static [Answer]>,
    /// How it spends early (`Diff::spend`).
    pub spend: Option<Spend>,
}

impl PeopleTune {
    /// None of the level's numbers replaced, for the people whose headquarters is `hq`.
    pub const fn of(hq: super::BldgKind) -> PeopleTune {
        PeopleTune {
            hq,
            harv: None,
            first: None,
            wave: None,
            tech_at: None,
            finish_from: None,
            air_first: None,
            rescout: None,
            hunt: None,
            reinforce: None,
            reacts: None,
            spend: None,
        }
    }
}

impl Diff {
    /// This level as the people whose headquarters is `hq` plays it (`people`): its own opening, if it has one.
    pub fn for_people(self, hq: super::BldgKind) -> Diff {
        match self.people.iter().find(|p| p.hq == hq) {
            Some(p) => Diff {
                harv: p.harv.unwrap_or(self.harv),
                first: p.first.unwrap_or(self.first),
                wave: p.wave.unwrap_or(self.wave),
                tech_at: p.tech_at.unwrap_or(self.tech_at),
                finish_from: p.finish_from.unwrap_or(self.finish_from),
                air_first: p.air_first.unwrap_or(self.air_first),
                rescout: p.rescout.unwrap_or(self.rescout),
                hunt: p.hunt.unwrap_or(self.hunt),
                reinforce_every: p.reinforce.map_or(self.reinforce_every, |r| r.0),
                reinforce_group: p.reinforce.map_or(self.reinforce_group, |r| r.1),
                reacts: p.reacts.unwrap_or(self.reacts),
                spend: p.spend.unwrap_or(self.spend),
                ..self
            },
            None => self,
        }
    }

    /// A race's mix entry as this level plays it (`mix_over`), its leaning unit (`focus`) at two thirds of its ratio.
    pub fn mix_entry(&self, entry: (super::UnitKind, usize, f64)) -> (super::UnitKind, usize, f64) {
        let (k, per, from) = self
            .mix_over
            .iter()
            .copied()
            .find(|o| o.0 == entry.0)
            .unwrap_or(entry);
        if self.focus == Some(k) {
            (k, (per * 2).div_ceil(3).max(1), from)
        } else {
            (k, per, from)
        }
    }
}

impl super::UnitKind {
    /// How advanced a unit is for the AI's per-level mix (`Diff::mix_tier`, `tier_at`): 0 the workers, line units,
    /// the Archer and the scout; 2 the top tier (the Knight, the Bruiser, and the Portal's Android and Rover, since Nov
    /// 13: elites and siege, dear and few); 1 the rest (raiders, the Cannon, the Ballista, the Drone).
    pub fn ai_tier(self) -> u8 {
        use super::UnitKind::*;
        match self {
            Harvester | Lumen | Trooper | Lancer | Prism | Observer => 0,
            Knight | Bruiser | Umbra | Monolith => 2,
            _ => 1,
        }
    }
}

pub const DIFF: [Diff; 4] = [
    // Easy: a slow, plain script. Few workers, two factories to start; no research, raiders, abilities or adapting. It
    // fields its line units and their anti-air only. Its first wave goes at 8:00, so a newcomer is never hit before
    // 8:00 (at 4:00 it arrived by 4:30: the lab's newcomer, `turtle --weak --attacker-level Easy`). It takes its natural
    // after 9:00 (after Medium's) and only then adds a factory to spend on, so a player who holds its early waves still
    // meets a growing army later. One mine until then: a second's crew of workers would only pile up gold it has no
    // factory to spend on.
    Diff {
        repair_rally: 5.0,
        income: 1.0,
        wave: 4, // (its first wave: three of the Expedition's (its `wave_scale`), the rest at home; five of the Kingdom's, `people`)
        wave_grow: 1, // (its waves grow slowly: 4, 5, 6 ... to 12; the Expedition's at its 0.6)
        harv: 7,
        rax: 2, // (two Barracks from the start: with the higher caps' hired places, before the grid, its Easy line outgrew
        // one Barracks' before the 8:00 wave)
        extra_rax: 1,
        first: 480.0, // (7:45 before Nov 13: a wave that leaves at 8:00 cannot hit before it, on any map)
        gap: 80.0,
        research_from: NEVER,
        expand_at: 540.0,
        air_at: 540.0, // (its raiders' factory with its tier's first rise: the Expedition's Factory, the Kingdom's Stables)
        heavy_at: 600.0, // (its vehicle bay late too: the Kingdom's Workshop, its Cannons from about 10:00)
        raids: false,
        prong: false,
        answers: false,
        abilities: false,
        supply_ahead: 4,
        wave_max: 12,
        supply_at_once: 1,
        expands_when_dry: false,
        extras_after_expanding: true,
        workers_first: false,
        markets_from: 540.0,
        wave_margin: 0.0,
        margin_fade: NEVER,
        sighting_age: 120.0,
        look_for: 60.0,
        all_in_after: NEVER,
        look_first: false,
        foe_share: 0.0,
        mix_waits: false,
        stall_from: NEVER,
        push_all: false,
        army_first: false,
        stall_window: 300.0,
        stage: 0.0,
        stage_wait: 30.0,
        passive_expand: NEVER,
        max_bases: 2,
        reserve: 0.0,
        // (no retreat, Stelian, Nov 14: in every game studied retreat is a strong level's skill, and an Easy that saved
        // its army was the harder to beat; its waves fight on, clumsily, to the last unit. 1.2, `retreat_any` and 7
        // before)
        retreat_below: 0.0,
        wave_only: true,
        retreat_any: false,
        give_up: 0,
        finish_from: 1200.0, // (its style draws it, 20:00 to 23:00, `style`)
        clumsy_until: 720.0,
        army_max: 14, // (its style draws 8 to 14 a game, `style`)
        mix_tier: 0,
        tier_at: [600.0, NEVER], // (the mid tier only; its style draws the time, 10:00 to 13:00, `style`)
        top_max: 0,
        focus: None,
        expand_shift: 0.0,
        natural_first: false,
        // (an Archer per two Guards, not one: its line meets the Expedition's melee Sellswords alone until 9:00, where the
        // Archers fell first; Medium's Archers stay one a Guard, its answer to the Buggies and Drones that come sooner)
        mix_over: &[(super::UnitKind::Lancer, 2, 0.0)],
        line_max: 15,
        tech_at: 150.0,
        towers: &[150.0, 480.0],
        tower_max: &[(super::BldgKind::Ward, 1), (super::BldgKind::Turret, 1)],
        expand_at_of: &[],
        tech_from: NEVER,
        tech_not_before: 540.0,
        later_min: 0,
        air_first: false,
        rescout: NEVER,
        hunt: 0,
        reinforce_every: NEVER,
        reinforce_group: 0,
        // (its Kingdom a little stronger (Stelian, Nov 27: the Easy Expedition won 85% of its games against it on 96 and
        // 94% on 128; 77% and 86% with the Kingdom's cheaper Castle, quicker Villagers and quicker foot and horse): a
        // first wave of five, still at 8:00, so a newcomer is never hit before then (71% and 75%, the lab, 12 seeds; eight
        // workers as well went too far); the Expedition's Easy is the level's own)
        people: &[PeopleTune {
            wave: Some(5),
            ..PeopleTune::of(super::BldgKind::Core)
        }],
        profile: super::PROFILES[0],
        home_only: true,
        one_group: true,
        first_by: NEVER,
        first_needs: None,
        line: None,
        cover_mine: false,
        scout_again: 120.0,
        gate_first: false,
        recall_at: 0,
        recall_wave: 0,
        recall_needs: None,
        relay_after_gate: false,
        clear_crowds: false,
        towers_first: false,
        air_factories: 1,
        air_only: None,
        team: TEAM_EASY,
        ffa: FFA,
        tech_hold: TECH_HOLD,
        tech_ramp: 0.0,
        reacts: &[],
        wits: WITS_OFF,
        spend: SPEND_OFF,
    },
    // Medium: the whole script at an even pace, but one attack at a time, the first at 4:00 (the step after Easy's 8:00;
    // it went at 2:50, and Medium beat Easy in every game of the lab's ladder). Workers by level (7, 10, 11, 12, and 3 more
    // with a second base): under a cap of 40 (PRD: the conversion) a crew of 12 to 18 left too little room for an army;
    // the Markets make up the income (the lab after PR 1 tunes them). Since Dec 2 each Medium seat's opening moves its
    // first attack into a window between 5:30 and 10:00 (data/opening.rs) and plays these numbers after it.
    Diff {
        repair_rally: 5.0,
        income: 1.0,
        wave: 7,
        wave_grow: 2,
        harv: 10,
        rax: 2,
        extra_rax: 3,
        first: 240.0,
        gap: 60.0,
        research_from: 420.0,
        expand_at: 420.0, // (the Kingdom's later: `expand_at_of`)
        air_at: 330.0,
        heavy_at: 0.0,
        raids: true,
        prong: false,
        answers: true,
        abilities: true,
        supply_ahead: 4,
        wave_max: 24, // (14 before the arc: under caps of 100 and more, waves of fourteen trickled in and the games stalled)
        supply_at_once: 1,
        expands_when_dry: true,
        extras_after_expanding: false,
        workers_first: false,
        markets_from: 0.0,
        wave_margin: 1.3,
        margin_fade: NEVER,
        sighting_age: 120.0,
        look_for: 60.0,
        all_in_after: 300.0, // (since the arc: with caps of 100 and more the cap rarely sends it all in, and a margin-bound wave could wait for ever)
        look_first: false,
        foe_share: 0.0,
        mix_waits: false,
        stall_from: 900.0,
        push_all: false,
        army_first: true,
        stall_window: 300.0,
        stage: 12.0,
        stage_wait: 30.0,
        passive_expand: 600.0,
        max_bases: 4,
        reserve: 0.25,
        retreat_below: 1.0,
        wave_only: false,
        retreat_any: false,
        give_up: 4,
        finish_from: NEVER,
        clumsy_until: 0.0,
        army_max: 0,
        mix_tier: 1,
        tier_at: [480.0, NEVER],
        top_max: 0,
        focus: None,
        expand_shift: 0.0,
        natural_first: false,
        mix_over: &[],
        line_max: 0,
        tech_at: 150.0,
        towers: &[150.0, 480.0],
        tower_max: &[(super::BldgKind::Ward, 1)],
        // (8:00 and 10:00 before Nov 17: with the mines spaced out (headquarters four tiles off, Nov 15) the Kingdom
        // fell to half its games on both sizes; at 8:15 and 11:00 it wins 55% on 96 and 58% on 128, the lab, 60 seeds)
        expand_at_of: &[(super::BldgKind::Core, 495.0, 660.0)],
        tech_from: NEVER,
        tech_not_before: 0.0,
        later_min: 0,
        air_first: false,
        rescout: NEVER,
        hunt: 0,
        // (a wave out at the foe's buildings grows from home, five or more at a time every minute at most (Dec 1, its
        // openings): with its first waves later than 4:00, a stalled game's push of one survivor kept its whole army home
        // for minutes, and its mirrors ran to the cap)
        reinforce_every: 60.0,
        reinforce_group: 5,
        // (its Expedition's Lab at 3:30, not 2:30: since Nov 27 its Uplink follows its Lab at once, top priority, and the
        // two at once left its army thin when the Kingdom's first wave came; the lab, 12 seeds)
        people: &[
            PeopleTune {
                tech_at: Some(210.0),
                ..PeopleTune::of(super::BldgKind::Conflux)
            },
            // (its Kingdom spends as before, Dec 9: `SPEND_MEDIUM`)
            PeopleTune {
                spend: Some(SPEND_OFF),
                ..PeopleTune::of(super::BldgKind::Core)
            },
        ],
        profile: super::PROFILES[1],
        home_only: false,
        one_group: false,
        first_by: NEVER,
        first_needs: None,
        line: None,
        cover_mine: true,
        scout_again: NEVER,
        gate_first: false,
        recall_at: 0,
        recall_wave: 0,
        recall_needs: None,
        relay_after_gate: false,
        clear_crowds: false,
        towers_first: false,
        air_factories: 1,
        air_only: None,
        team: TEAM,
        ffa: FFA,
        tech_hold: TECH_HOLD,
        tech_ramp: 0.0,
        reacts: &[],
        wits: WITS_OFF,
        spend: SPEND_MEDIUM,
    },
    // Hard (the menus' Hard since Nov 13): a bigger first wave (8), more factories behind it, and it splits its waves.
    Diff {
        // (Roster v2 balance pass: the ladder, Hard over Medium; Brutal has 1.3. Kept on Dec 1, for both peoples: at 1.00
        // for the Kingdom alone (the AI rework's proposal) owner-v1 beat it in 62% of its defended games, 4% before, and
        // the Expedition's Hard won all of its games against it on 96, the lab, 30 seeds. Kept again in step 3b, the
        // Kingdom's openings in: Hard over Medium fell from 92% and 85% (96, 128) at 1.10 to 58% and 51% at 1.05 and 27%
        // and 30% at 1.00, the lab, 12 seeds. A worker's load is rounded (`World::gather_return`): at 1.05 a Villager's
        // 7 and a Bot's 9 stay 7 and 9, its trips 5% shorter only, where 1.10 brings 8 and 10 a trip. Dec 2, the honest
        // bonus (the PM): each load times the multiplier with the rounding's fraction carried per seat, trips as long as
        // anyone's, so x1.10 now gathers 10% more where it gathered some 20-25% more before. 1.18, the smallest that keeps
        // Hard over Medium in its band, by the lab: 12-seed screens of Hard over Medium on 96 and 128, 74% and 77% at
        // 1.10, 82% and 73% at 1.15, 86% and 71% at 1.16, 88% and 73% at 1.17, 91% and 74% at 1.18, 92% and 77% at 1.19,
        // 91% and 78% at 1.20; at 1.18 the 30-seed confirm, seeds 101 to 130, 89% and 79%. Dec 8, how it spends early
        // (its producers added when kept busy, its Expedition's natural at saturation): 94% and 91% at 1.18 on 12 seeds,
        // 87% and 82% at 1.15, 82% and 82% at 1.12; kept at 1.18: at 1.15 to 1.17 Hard's motor pool's first wave left
        // without its Buggy and its Portal's without its elite, `each_hard_expedition_opening_reaches_its_army...`).
        // Dec 9, phase 4, "Hard plays fair" (Stelian): 1.0, the player's rules; its crews at the knee
        // (`Spend::mine_crew`), its bases where one headquarters mines the most (`site_mine`) and taking control
        // (`Wits`: harassment, regrouping, hitting a recovering foe, a little micro) carry its step over Medium.
        repair_rally: 5.0,
        income: 1.0,
        wave: 8,
        wave_grow: 3,
        harv: 11,
        rax: 3,
        extra_rax: 4,
        first: 240.0, // (no sooner than Medium's: the PM, Nov 13; 2:30 before)
        gap: 50.0,
        research_from: 300.0,
        expand_at: 330.0, // (each people's later: `expand_at_of`)
        air_at: 300.0,
        heavy_at: 0.0,
        raids: true,
        prong: true,
        answers: true,
        abilities: true,
        supply_ahead: 6,
        wave_max: 26,
        supply_at_once: 1,
        expands_when_dry: true,
        extras_after_expanding: false,
        workers_first: false,
        markets_from: 0.0,
        wave_margin: 1.3,
        margin_fade: NEVER,
        sighting_age: 120.0,
        look_for: 60.0,
        all_in_after: 240.0, // (since the arc: with caps of 100 and more the cap rarely sends it all in, and a margin-bound wave could wait for ever)
        look_first: false,
        foe_share: 0.0,
        mix_waits: false,
        stall_from: 900.0,
        push_all: true,
        army_first: true,
        stall_window: 180.0,
        stage: 12.0,
        stage_wait: 30.0,
        passive_expand: 180.0,
        max_bases: 4,
        reserve: 0.25,
        retreat_below: 1.0,
        wave_only: false,
        retreat_any: false,
        give_up: 4,
        finish_from: NEVER,
        clumsy_until: 0.0,
        army_max: 0,
        mix_tier: 1,
        // (its top tier from 8:00, as Medium's: from 6:00 (the PM, Nov 13) its Expedition put its gold into its Uplink and
        // its Portal by 8:00 and 9:30, its army stood still from 5:00 and the Kingdom's second wave razed it; the Kingdom
        // won 89% on 96 and 67% on 128, the lab, 60 seeds; with its natural at 7:00 too, 61% and 53%, Nov 18)
        tier_at: [480.0, NEVER],
        top_max: 0,
        focus: None,
        expand_shift: 0.0,
        natural_first: false,
        mix_over: &[],
        line_max: 0,
        tech_at: 150.0,
        towers: &[150.0, 480.0],
        // (two Sentry masts at most, as ever: the Four sellswords' follow-up asks for a third at 8:00, `Opening::then`,
        // whose site its own queueing Bots jammed until its buildings kept clear of its crowds, `clear_crowds`)
        tower_max: &[(super::BldgKind::Ward, 2)],
        // (the Expedition's natural at 7:00 on both sizes, as Medium's (5:30 before Nov 18, 4:30 in Boom): with its
        // Data center at 5:00 its army stood still while the Kingdom's grew. The Kingdom's at 7:00 on 96 too since Nov
        // 19 (8:00 before): its line army beat Medium 94% of its games there, Hard's 92% step over Medium past the
        // 75-90% wanted; at 7:00, 86% and 89%, the Kingdom 55% against Hard's Expedition (61% before), the lab, 60
        // seeds. 10:00 on 128 stays: at 9:00 the Kingdom fell to 46% there)
        expand_at_of: &[
            (super::BldgKind::Core, 420.0, 600.0),
            (super::BldgKind::Conflux, 420.0, 420.0),
        ],
        tech_from: NEVER,
        tech_not_before: 0.0,
        later_min: 0,
        air_first: false,
        rescout: NEVER,
        hunt: 0,
        reinforce_every: NEVER,
        reinforce_group: 0,
        // (its Expedition's Lab at 4:15, not 2:30: its Uplink follows at once since Nov 27, as Medium's)
        people: &[
            PeopleTune {
                rescout: Some(60.0),
                hunt: Some(3),
                reinforce: Some((30.0, 4)),
                // (its answers to air and to a Buggy mass, Dec 6: Hard reacts)
                reacts: Some(&[AIR, SWARM]),
                // (only its producers kept busy, Dec 8: `SPEND_KINGDOM`)
                spend: Some(SPEND_KINGDOM_HARD),
                ..PeopleTune::of(super::BldgKind::Core)
            },
            // (its finishing from 15:00, 20:00 until Dec 4: its mirrors ran to the cap, a won game's last waves
            // trickling out; the forced-opening harness, 12 seeds, the motor pool's and the Portal's mirror games 44 of 192
            // time-outs at 20:00 and 32 at 15:00)
            PeopleTune {
                tech_at: Some(255.0),
                finish_from: Some(900.0),
                // (a worker to the foe's likely expansions every 90 s, Dec 8: it never saw a greedy natural)
                rescout: Some(90.0),
                // (its answer to Cannons, Dec 6: Hard reacts)
                reacts: Some(&[SIEGE]),
                ..PeopleTune::of(super::BldgKind::Conflux)
            },
        ],
        profile: super::PROFILES[2],
        home_only: false,
        one_group: false,
        first_by: NEVER,
        first_needs: None,
        line: None,
        cover_mine: false,
        scout_again: NEVER,
        gate_first: false,
        recall_at: 0,
        recall_wave: 0,
        recall_needs: None,
        relay_after_gate: false,
        clear_crowds: true,
        towers_first: false,
        air_factories: 1,
        air_only: None,
        team: TEAM,
        ffa: FFA,
        tech_hold: TECH_HOLD,
        tech_ramp: 0.0,
        reacts: &[],
        wits: WITS_HARD,
        spend: SPEND_HARD,
    },
    // Brutal: Hard, faster still, gathering 30% more than the player (Hard is given nothing since Dec 9; until Dec 2 the rounded loads and
    // shorter trips made its 1.3 some 55-75% more, and Hard's 1.1 some 20-25%), and
    // building supply far enough ahead (two at a time) that the extra income becomes army, not a bank. Three
    // factories to start, like Hard: with four, the Kingdom AI's builders spent so long off the line (a Kingdom builder
    // stays until its building stands) that it gathered far less than the Expedition AI. It trains its workers before
    // its buildings: its build order left its Castle idle for want of gold while its crew was still short.
    Diff {
        repair_rally: 5.0,
        income: 1.3,
        wave: 7,
        wave_grow: 4,
        harv: 12,
        rax: 3,
        extra_rax: 5,
        first: 120.0,
        gap: 45.0,
        research_from: 300.0,
        expand_at: 330.0,
        air_at: 300.0,
        heavy_at: 0.0,
        raids: true,
        prong: true,
        answers: true,
        abilities: true,
        supply_ahead: 10,
        wave_max: 14,
        supply_at_once: 2,
        expands_when_dry: true,
        extras_after_expanding: false,
        workers_first: true,
        markets_from: 0.0,
        wave_margin: 1.3,
        margin_fade: NEVER,
        sighting_age: 120.0,
        look_for: 60.0,
        all_in_after: 240.0, // (since the arc: with caps of 100 and more the cap rarely sends it all in, and a margin-bound wave could wait for ever)
        look_first: false,
        foe_share: 0.0,
        mix_waits: false,
        stall_from: 900.0,
        push_all: true,
        army_first: true,
        stall_window: 180.0,
        stage: 12.0,
        stage_wait: 30.0,
        passive_expand: 180.0,
        max_bases: 4,
        reserve: 0.25,
        retreat_below: 1.0,
        wave_only: false,
        retreat_any: false,
        give_up: 4,
        finish_from: NEVER,
        clumsy_until: 0.0,
        army_max: 0,
        mix_tier: 2,
        // (the balance follow-ups, in Roster v2's names: an Anchor Gun (the Cannon) per four Pickets (Guards) from
        // 4:00, not per six from 5:30; the Kingdom against the Expedition at 64x64 from 20% to 40%, seed for seed; at
        // other levels it cost the Kingdom's turtle row and the 96 mirror)
        tier_at: [NEVER, NEVER],
        top_max: 0,
        focus: None,
        expand_shift: 0.0,
        natural_first: false,
        mix_over: &[(super::UnitKind::SiegeTank, 4, 240.0)],
        line_max: 0,
        tech_at: 150.0,
        towers: &[150.0, 480.0],
        tower_max: &[],
        expand_at_of: &[],
        tech_from: NEVER,
        tech_not_before: 0.0,
        later_min: 0,
        air_first: false,
        rescout: NEVER,
        hunt: 0,
        reinforce_every: NEVER,
        reinforce_group: 0,
        // (Hard's answers too, Dec 6: Hard reacts)
        people: &[
            PeopleTune {
                rescout: Some(35.0),
                hunt: Some(4),
                reinforce: Some((20.0, 3)),
                reacts: Some(&[AIR, SWARM]),
                ..PeopleTune::of(super::BldgKind::Core)
            },
            PeopleTune {
                reacts: Some(&[SIEGE]),
                ..PeopleTune::of(super::BldgKind::Conflux)
            },
        ],
        profile: super::PROFILES[3],
        home_only: false,
        one_group: false,
        first_by: NEVER,
        first_needs: None,
        line: None,
        cover_mine: false,
        scout_again: NEVER,
        gate_first: false,
        recall_at: 0,
        recall_wave: 0,
        recall_needs: None,
        relay_after_gate: false,
        clear_crowds: false,
        towers_first: false,
        air_factories: 1,
        air_only: None,
        team: TEAM,
        ffa: FFA,
        tech_hold: TECH_HOLD,
        tech_ramp: 0.0,
        reacts: &[],
        wits: WITS_HARD,
        spend: SPEND_BRUTAL,
    },
];
