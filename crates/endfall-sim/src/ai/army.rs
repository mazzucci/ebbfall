//! The AI's army: watching for intruders, repairs, defense, raids and waves (research is in research.rs, production
//! in produce.rs).

use super::*;
use crate::data::radio;

/// A known enemy base this far (px) from a wave's goal draws a second prong; GUARDS units stay at its own
/// expansion.
pub(super) const SECOND_PRONG_GAP: f64 = 15.0 * TILE;
const GUARDS: usize = 3;
/// A wave short of its count goes anyway with this many times the worth of the enemy army it expects (`crushing`).
const CRUSH: f64 = 3.0;
/// A wave sizes up what it meets within this many px of its units (`Diff::retreat_below`).
pub(super) const CONTACT_NEAR: f64 = 8.0 * TILE;
/// For this long (s) after its wave ends, the foe's units at its buildings are chasers, not the foe coming
/// (`passive_foe`).
const CHASE_S: f64 = 90.0;

/// The longest the guided first game holds the opponent's waves back (s).
pub const HOLD_WAVES_MAX: f64 = 360.0;
/// The guided first game's first wave goes once released, and not before this (s): Easy's own first wave went at 4:00
/// before it moved to 7:45 (a newcomer not hit before about 8:00); the guide holds the wave itself, until its army is
/// ready, and a wave it waits minutes for after that would leave the newcomer standing.
pub const GUIDED_FIRST: f64 = 240.0;
/// The most fighters (counted with those queued) the opponent of the guided first game has while its waves are held:
/// half the guide's army of six line units and two anti-air, and its first wave's size on Easy (`Diff::wave`).
pub const GUIDED_ARMY: usize = 4;
/// The most it has once they are released, for the rest of the game: fewer than its first wave, so it sends no other
/// (Easy's next wave is six) and the guide's last step, an attack with ten, wins (with six it rarely did).
pub const GUIDED_ARMY_AFTER: usize = 3;
/// A wave out this long (s) whose every unit has been quiet (neither firing nor hit) as long is over, wherever it stands
/// (a wave of two left standing short of the foe's base for eight minutes kept a winning army of 6,000 at home).
const WAVE_QUIET: f64 = 90.0;
/// A stalled game (`Diff::stall_from`): `Diff::stall_window` s without its side razing an enemy building, after which
/// its next wave waits up to `STALL_HOLD` s to fill its army to the cap, then goes all in and fights to its last unit.
pub(crate) const STALL_HOLD: f64 = 180.0;
/// Its wave's melee units and its dive unit go for an enemy siege gun it sees within this many px (`dive_at_siege`).
const DIVE_REACH: f64 = 14.0 * TILE;
/// A wave has reached the foe once one of its units comes this near (px) a building of the foe it knows (`Ai::reached`).
pub(super) const REACHED: f64 = 8.0 * TILE;
/// A gathering wave goes in once this share of its main body stands within `STAGE_NEAR` px of its staging point.
const STAGE_SHARE: f64 = 0.75;
const STAGE_NEAR: f64 = 4.0 * TILE;
/// Supply short of the cap that counts as at the cap: a seat 1 or 2 short trains little more than one more unit.
pub(crate) const CAP_SLACK: i32 = 2;
/// Finishing (`Diff::finish_from`): this many idle fighters at home join a wave out together (`reinforce_finishing`).
const REINFORCE: usize = 3;
/// Covering its mine after a regroup (`Diff::cover_mine`): its army counts as there within this many px of the point,
/// and goes again after this many seconds at most.
const COVER_NEAR: f64 = 6.0 * TILE;
const COVER_WAIT: f64 = 45.0;

/// A unit's worth in an army: its cost in gold.
pub(super) fn army_worth(k: UnitKind) -> f64 {
    k.def().cost[0] as f64
}

impl World {
    /// The guided first game: its hold on the opponent's waves, set by `guided_hold` (the client's `holdWaves`): no
    /// wave while on (until `HOLD_WAVES_MAX` s at most), and meanwhile the opponent's army stops growing at
    /// `GUIDED_ARMY`; released, the first wave goes (from `GUIDED_FIRST`, whatever its level's first wave), and its
    /// army grows to `GUIDED_ARMY_AFTER` at most for the rest of
    /// the game (`guided_army_full`). It raises no towers by the clock either (`ai_build`): a Watchtower under repair
    /// stopped every attack a newcomer's army could make. Its workers and other buildings are as on its level.
    pub fn guided_hold(&mut self, on: bool) {
        self.hold_waves = on;
        self.guided |= on;
    }

    /// Whether the waves are held at game time `t` (s).
    pub(crate) fn waves_held(&self, t: f64) -> bool {
        self.hold_waves && t < HOLD_WAVES_MAX
    }

    /// Whether seat `e`, an AI of the guided first game, trains no more fighters for now: `GUIDED_ARMY` fighters
    /// (armed, not workers; queued ones counted) already its while its waves are held, `GUIDED_ARMY_AFTER` after.
    pub(crate) fn guided_army_full(&self, e: u8, t: f64) -> bool {
        if !self.guided {
            return false;
        }
        let cap = if self.waves_held(t) {
            GUIDED_ARMY
        } else {
            GUIDED_ARMY_AFTER
        };
        self.fighters_of(e) >= cap
    }

    /// Whether seat `e` holds its level's most fighters (`Diff::army_max`, Easy's 14): it trains no more. From its
    /// `Diff::finish_from` (Easy: 20:00 to 23:00, once a wave of its has reached the foe) the cap no longer holds.
    pub(crate) fn army_full(&self, e: u8) -> bool {
        let d = self.tuning(e);
        d.army_max > 0 && !self.finishing(e) && self.fighters_of(e) >= d.army_max
    }

    /// Whether seat `e` is finishing (`Diff::finish_from`): past that time, and once a wave of its has reached the foe
    /// (`Ai::reached`: a newcomer's first hit stays a clumsy wave's three or four units however late it comes), its army
    /// cap no longer holds and its clumsy waves take its whole army.
    pub(crate) fn finishing(&self, e: u8) -> bool {
        self.time >= self.tuning(e).finish_from
            && self
                .ai
                .get(e as usize)
                .and_then(Option::as_ref)
                .is_some_and(|a| a.reached)
    }

    /// Seat `e`'s fighters (armed, not workers), queued ones counted.
    pub(crate) fn fighters_of(&self, e: u8) -> usize {
        let fighter = |k: UnitKind| !k.def().worker && k.def().armed();
        self.units
            .iter()
            .filter(|u| u.team == e && fighter(u.kind))
            .count()
            + self
                .bldgs
                .iter()
                .filter(|b| b.team == e)
                .flat_map(|b| b.queued_kinds())
                .filter(|&&k| fighter(k))
                .count()
            + self.ai_queuing(e, &fighter)
    }

    /// Where a wave goes: the enemy headquarters it knows of, else a production building, else any building it
    /// knows (a lone forward Depot or Spire no longer draws the whole wave away), else the sweep. The foe's first
    /// (the nearest enemy still in: a wave does not cross the map past it), then any enemy's, once the foe's start
    /// has been looked at (explored, by this seat or an ally: it sees what they see, so it may know a farther enemy's
    /// base before its foe's); until then, the foe's start.
    pub(crate) fn attack_target(&self) -> (f64, f64) {
        // (a soft target first on a level that judges what it sees, `Wits::soft_within`: the foe's headquarters with no
        // tower it knows of by it, a greedy natural before the main's towers; wits.rs)
        if let Some(p) = self.soft_target() {
            return p;
        }
        let ai = self.ai();
        let production = |id: Id| {
            self.bldg(id)
                .is_some_and(|b| !b.kind.def().trains.is_empty())
        };
        let foe = self.foe();
        let pick = |only_foe: bool| {
            let of = |k: &&(Id, f64, f64, bool, u8)| !only_foe || k.4 == foe;
            let known = || ai.known.iter().filter(of);
            known()
                .find(|k| k.3)
                .or_else(|| known().find(|k| production(k.0)))
                .or_else(|| known().next())
        };
        if let Some(k) = pick(true) {
            return (k.1, k.2);
        }
        if let Some(k) = pick(false) {
            let (fx, fy) = (self.foe_base().0 * TILE, self.foe_base().1 * TILE);
            return if self.ai_explored(fx, fy) {
                (k.1, k.2)
            } else {
                (fx, fy)
            };
        }
        self.sweep_point()
    }

    /// Raiders (two or more of the race's raider kind: Riders, Buggies) raid the player's harvesters, and with none in
    /// sight an enemy Market it knows of out in the open (away from every enemy headquarters); badly hurt ones go home.
    pub(crate) fn tend_raiders(&mut self, candidates: &[Id], rally: Pt) {
        let mut raiders: Vec<Id> = self
            .ai()
            .raiders
            .iter()
            .copied()
            .filter(|&r| self.unit(r).is_some())
            .collect();
        let healthy = |w: &World, id: Id| w.unit(id).is_some_and(|u| u.hp >= u.maxhp * 0.4);
        if raiders.is_empty() {
            let fit: Vec<Id> = candidates
                .iter()
                .copied()
                .filter(|&id| healthy(self, id))
                .collect();
            if fit.len() >= 2 {
                raiders = fit.into_iter().take(4).collect();
            }
        }
        let (tx, ty) = self.attack_target();
        let mut keep = Vec::new();
        for r in raiders {
            let u = self.unit(r).unwrap();
            if !healthy(self, r) {
                // Home to defend, once: it leaves the raid and joins the army (no one heals machines).
                self.ai_move(Why::Army, r, rally.x, rally.y);
                continue;
            }
            keep.push(r);
            let (ux, uy, idle) = (u.x, u.y, self.ai_task(r) == Task::Idle);
            let hunting = matches!(self.ai_task(r), Task::Attack { target, .. }
                if self.unit(target).is_some_and(|t| t.kind.def().worker));
            if hunting {
                continue;
            }
            let razing = matches!(self.ai_task(r), Task::Attack { target, .. }
                if self.bldg(target).is_some_and(|b| b.kind.def().pays > 0.0));
            let prey = self
                .units
                .iter()
                .filter(|o| self.hostile(o.team) && o.kind.def().worker && self.ai_sees_unit(o))
                .min_by(|a, b| dist(a.x, a.y, ux, uy).total_cmp(&dist(b.x, b.y, ux, uy)))
                .map(|o| o.id);
            // Harvesters come first: a raider drops whatever it auto-targeted on the way once it sees one.
            match prey.or_else(|| self.remote_extractor(r, ux, uy)) {
                Some(p) if !(razing && self.bldg(p).is_some()) => {
                    self.ai_attack(Why::Fight, r, p);
                }
                Some(_) => {}
                None if idle => {
                    self.ai_amove(Why::Army, r, tx, ty);
                }
                None => {}
            }
        }
        self.ai_mut().raiders = keep;
    }

    /// The enemy Market nearest (ux, uy) that this seat has seen and that raider `r` can hit, standing out in the open:
    /// more than 12 tiles from every enemy headquarters (a raid, not an attack on a base; Markets go up in bases, so
    /// rarely).
    fn remote_extractor(&self, r: Id, ux: f64, uy: f64) -> Option<Id> {
        let cores: Vec<(f64, f64)> = self
            .bldgs
            .iter()
            .filter(|b| self.hostile(b.team) && b.kind.def().hq)
            .map(|b| (b.x, b.y))
            .collect();
        self.ai()
            .known
            .iter()
            .filter_map(|k| self.bldg(k.0))
            .filter(|b| {
                b.kind.def().pays > 0.0
                    && self.hostile(b.team)
                    && self.can_hit(r, b.id)
                    && !self.spared(self.ai_turn, b) // (the guided game's: never a target)
            })
            .filter(|b| {
                cores
                    .iter()
                    .all(|&(x, y)| dist(b.x, b.y, x, y) > 12.0 * TILE)
            })
            .min_by(|a, b| {
                dist(a.x, a.y, ux, uy)
                    .total_cmp(&dist(b.x, b.y, ux, uy))
                    .then(a.id.cmp(&b.id))
            })
            .map(|b| b.id)
    }

    /// Attack a target if this unit's weapon can hit it, otherwise attack-move to where it is (`ai_order`).
    pub(crate) fn ai_engage(&mut self, why: Why, a: Id, target: Id) {
        if self.can_hit(a, target) {
            self.ai_attack(why, a, target);
        } else if let Some((x, y)) = self.geo(target).map(|g| g.center()) {
            self.ai_amove(why, a, x, y);
        }
    }

    /// Intruders near our buildings, repairs once the fight is over, and what the AI knows of enemy flyers.
    pub(crate) fn ai_watch(&mut self, brain: &mut Brain) {
        let Brain {
            e, t, harv, my_b, ..
        } = brain.clone();
        // An enemy near our buildings (answered by the army below; also stops saving for research).
        let mut intruder = None;
        // The enemy army it sees now (armed units, workers left out), by value: the most lately seen is what its next
        // wave must beat (a sighting smaller than the last one recent enough does not lower it). In a free-for-all, its
        // foe's only (ffa.rs): a third army passing by is not what its wave meets at the foe's.
        let ffa = self.free_for_all();
        let foe = self.foe();
        let counts = |team: u8| !ffa || team == foe;
        let sighted: Vec<Id> = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().worker && u.kind.def().armed())
            .filter(|u| counts(u.team) && self.ai_sees_unit(u))
            .map(|u| u.id)
            .collect();
        let worth = |w: &World, ids: &[Id]| -> f64 {
            ids.iter()
                .filter_map(|&id| w.unit(id))
                .map(|u| army_worth(u.kind))
                .sum()
        };
        let seen = worth(self, &sighted);
        // (what it saw, less what of it has fallen since: a wave it wiped out no longer counts; in a free-for-all, less
        // what of it is no longer its foe's)
        let kept: Vec<Id> = self
            .ai()
            .army_seen_ids
            .iter()
            .copied()
            .filter(|&id| !ffa || self.unit(id).is_some_and(|u| counts(u.team)))
            .collect();
        let left = worth(self, &kept);
        let mine = self.own_army_worth(e);
        let age = self.level().sighting_age;
        let ai = self.ai_mut();
        ai.army_seen.0 = ai.army_seen.0.min(left);
        if seen > 0.0 && (seen >= ai.army_seen.0 || t - ai.army_seen.1 > age) {
            ai.army_seen = (seen, t, mine);
            ai.army_seen_ids = sighted;
        }
        'scan: for u in &self.units {
            if !self.hostile(u.team) || !self.ai_sees_unit(u) {
                continue;
            }
            for &bid in &my_b {
                let b = self.bldg(bid).unwrap();
                if dist(u.x, u.y, b.x, b.y) < 420.0 + b.r {
                    intruder = Some(u.id);
                    break 'scan;
                }
            }
        }
        // (an armed enemy at its buildings: the foe is not passive; `Diff::passive_expand`. Any of them, not only the
        // intruder answered above: a worker or a spotter nearer in id order must not hide an attack.)
        let threat = self.units.iter().any(|u| {
            self.hostile(u.team)
                && u.kind.def().threat()
                && self.ai_sees_unit(u)
                && my_b
                    .iter()
                    .filter_map(|&id| self.bldg(id))
                    .any(|b| dist(u.x, u.y, b.x, b.y) < 420.0 + b.r)
        });
        if threat {
            let ai = self.ai_mut();
            ai.attacked_at = t;
            // (the foe's units come after its wave that just ended: a chase, not the foe coming; `passive_foe`)
            if ai.attacking || t - ai.last_wave > CHASE_S {
                ai.came_at = t;
            }
        }
        // With more than one enemy still in, how many armed enemies are at our buildings (another may come while our
        // wave is out at the foe's; a duel's waves meet on the way).
        let n = self.seats() as u8;
        let raid = if (0..n)
            .filter(|&s| self.hostile(s) && !self.out[s as usize])
            .count()
            > 1
        {
            self.units
                .iter()
                .filter(|u| self.hostile(u.team) && u.kind.def().threat() && self.ai_sees_unit(u))
                .filter(|u| {
                    my_b.iter()
                        .filter_map(|&id| self.bldg(id))
                        .any(|b| dist(u.x, u.y, b.x, b.y) < 420.0 + b.r)
                })
                .count()
        } else {
            0
        };
        // (in a free-for-all: the raiders' worth, who came at its buildings and each enemy's army it saw; ffa.rs)
        let raid_worth = if ffa {
            let at = self.attackers_at(&my_b);
            self.note_ffa(&at, t);
            at.iter().sum()
        } else {
            0.0
        };
        // Repairs once the fighting at home is over: one harvester on the worst-hit building at a time.
        if intruder.is_none()
            && self.factions[e as usize].repairs
            && !self
                .units
                .iter()
                .any(|u| u.team == e && matches!(self.ai_task(u.id), Task::Repair { .. }))
        {
            let worst = my_b
                .iter()
                .filter_map(|&id| self.bldg(id))
                .filter(|b| b.done && b.hp < b.maxhp * 0.7)
                // with a little money in hand for it (else harvester after harvester walks over and gives up)
                .filter(|b| {
                    let c = b.kind.def().cost;
                    self.ai_afford(e, [c[0].min(10), c[1].min(10)])
                })
                .min_by(|p, q| {
                    (p.hp / p.maxhp)
                        .total_cmp(&(q.hp / q.maxhp))
                        .then(p.id.cmp(&q.id))
                })
                .map(|b| (b.id, b.x, b.y));
            if let Some((bid, bx, by)) = worst
                && let Some(h) = self.free_builder(&harv, bx, by)
            {
                self.ai_order(Why::Build, Order::Repair(h, bid));
            }
        }
        let seen_air = self
            .units
            .iter()
            .filter(|u| {
                self.hostile(u.team)
                    && u.kind.def().air
                    && u.kind.def().armed()
                    && self.ai_sees_unit(u)
            })
            .count();
        let enemy_air = if t < self.ai().seen_air_until {
            seen_air.max(2)
        } else {
            seen_air
        };
        // (alarmed by air, `Answer`: the most flyers it saw at once lately, not only those in sight: out of sight two
        // Drones were all a dozen Archers had to answer, and a mass of them came back to no answer)
        let enemy_air = enemy_air.max(self.alarmed(Threat::Air).map_or(0, |s| s.count));
        // Its answer to them so far, in `anti_air` units (a Ballista is worth two Archers).
        let script = &self.factions[e as usize].ai;
        let anti_air = self
            .units
            .iter()
            .filter(|u| u.team == e)
            .map(|u| script.answer_weight(u.kind))
            .sum();
        brain.intruder = intruder;
        brain.raid = raid;
        brain.raid_worth = raid_worth;
        // (an attack on an ally's base, with an ally still in: team.rs)
        brain.threatened = threat;
        brain.call = if self.has_ally(e) {
            self.ally_call()
        } else {
            None
        };
        brain.enemy_air = enemy_air;
        brain.anti_air = anti_air;
    }

    /// The army: jump intruders, Raider raids, waves to where the player is believed to be, retreat, regroup.
    pub(crate) fn ai_army(&mut self, brain: &mut Brain) {
        let Brain {
            t,
            army,
            rally,
            intruder,
            raid,
            raid_worth,
            ..
        } = brain.clone();
        // Its machines at home until its Uplink stands (`held_machines`): they defend inside its area and stay out of
        // its waves; the rest of the army as ever.
        let held = self.held_machines(&army, rally);
        // (an attack on its buildings broken: its next wave may hit while the foe recovers, `Wits::recover_for`; control.rs)
        self.tend_recovery(&brain.my_b, t);
        if let Some(intr) = intruder {
            self.ai_defend(&army, &held, intr, rally);
        }
        self.leash_home_army(&army, &held, &brain.my_b, rally);
        self.recall_wave(&army, (raid, raid_worth), intruder, t);
        self.pull_back(&army, rally, t);
        // Raids on the enemy's workers (raiders stay out of the waves).
        let raider = self.factions[self.seat() as usize].ai.raider;
        let candidates: Vec<Id> = army
            .iter()
            .copied()
            // (no machine raids, as since the arc)
            .filter(|&a| {
                self.unit(a)
                    .is_some_and(|u| u.kind == raider && !radio::needs_range(u.kind))
            })
            .collect();
        // (an opening's window holds its raiders too: none out before its first wave's time, `Diff::first_by`)
        let d = self.level();
        if d.raids && (d.first_by == NEVER || t >= d.first || t >= self.wits().raid_from) {
            // (harassment with a purpose on a level that takes control, `Wits::harass`, its machines too once its signal
            // reaches everywhere; control.rs)
            let squad: Vec<Id> = army
                .iter()
                .copied()
                .filter(|&a| self.unit(a).is_some_and(|u| self.harasser(u.kind, true)))
                .collect();
            if !self.tend_harass(&squad, rally, t) {
                self.tend_raiders(&candidates, rally);
            }
        }
        let raiders = self.ai().raiders.clone();
        let army: Vec<Id> = army
            .into_iter()
            // (and its harassers home hurt, until mended: control.rs)
            .filter(|a| !raiders.contains(a) && !held.contains(a) && !self.mending(*a))
            .collect();
        self.tend_held_machines(&held, rally);
        // Its scout (the Balloon) stays out of them too: it looks at the foe before a wave (`strong_enough`), and on its
        // rounds at the foe's likely expansions (`tend_rescout`).
        let army = self.tend_scout_unit(army, rally);
        self.tend_rescout(rally);
        // Its hunters at an enemy expansion stay out of them (`tend_hunt`), picked before its guards and its reserve.
        let army = self.tend_hunt(army, rally, t, intruder.is_some());
        // Guards at its own expansion stay out of the waves too (picked from what is left: not the raiders).
        let army = self.tend_guards(army);
        // Its helpers at an ally's base stay out of them too (team.rs; only with an ally still in).
        let army = if self.has_ally(self.seat()) || self.ai().helping.is_some() {
            self.tend_help(army, brain.call, brain.threatened, rally, t)
        } else {
            army
        };
        let stalled = self.stalled(t);
        self.ai_mut().stall = stalled;
        // The home reserve stays out of them as well (but in a stalled game's push that takes everything,
        // `Diff::push_all`).
        let army = self.tend_reserve(army, rally, t);
        // Waves go where the AI believes the enemy is (it scouts and remembers; it does not see through fog).
        let goal = self.attack_target();
        // (its machines' signal: one Uplink at home, the build order's first building once its Lab stands, `uplink_due`;
        // since Nov 27 it gives the signal across the whole map, and the forward Uplinks its waves raised are gone)
        // (a stalled game's push does not leave while the foe is at its buildings: its army meets that at home, its
        // towers and siege beside it, and goes after)
        if !(stalled && intruder.is_some()) {
            // (none with nothing left to send while its machines are held: an empty wave would only reset its gap)
            if !(army.is_empty() && !held.is_empty()) {
                self.ai_launch_wave(&army, t, goal);
            }
        }
        if intruder.is_none() {
            self.reinforce_finishing(&army, goal);
            self.reinforce_winning(&army, t, goal);
        }
        if self.level().answers {
            self.escort_scout(goal);
        }
        let ai = self.ai();
        if let Some(attackers) = ai.attackers.clone().filter(|_| ai.attacking) {
            self.ai_steer_wave(&army, &attackers, t, rally, goal);
        } else {
            // At home: stragglers back to the rally point (by its mine while it covers it, `Diff::cover_mine`).
            let rally = self
                .cover_point()
                .filter(|_| self.ai().cover.is_some())
                .unwrap_or(rally);
            for &a in &army {
                let u = self.unit(a).unwrap();
                if self.ai_task(a) == Task::Idle && dist(u.x, u.y, rally.x, rally.y) > 160.0 {
                    let ox = (self.rnd() - 0.5) * 120.0;
                    let oy = (self.rnd() - 0.5) * 120.0;
                    self.ai_move(Why::Army, a, rally.x + ox, rally.y + oy);
                }
            }
        }
    }

    /// The answer to siege on contact (a level that adapts, `Diff::answers`): its wave's melee units and its dive unit
    /// (`AiScript::dive`: the Knight, the Drone) go for the nearest enemy siege gun it sees within `DIVE_REACH` (inside
    /// its blind ring the gun cannot answer them; the AI's waves otherwise fought what shot at them, and the Cannons
    /// that shelled them from past their sight killed most of them: Easy's two Cannons held Medium off for 30 minutes).
    fn dive_at_siege(&mut self, alive: &[Id]) {
        let dive = self.factions[self.seat() as usize].ai.dive;
        let guns: Vec<(Id, f64, f64)> = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && u.kind.siege() && self.ai_sees_unit(u))
            .map(|u| (u.id, u.x, u.y))
            .collect();
        if guns.is_empty() {
            return;
        }
        for &a in alive {
            let u = self.u(a);
            let melee = u.kind.def().weapon.is_some_and(|w| w.melee) && !u.kind.def().worker;
            if Some(u.kind) != dive && !melee {
                continue;
            }
            if let Task::Attack { target, .. } = self.ai_task(a)
                && self.unit(target).is_some_and(|t| t.kind.siege())
            {
                continue;
            }
            let (ux, uy) = (u.x, u.y);
            let best = guns
                .iter()
                .filter(|g| dist(ux, uy, g.1, g.2) < DIVE_REACH)
                .min_by(|p, q| {
                    dist(ux, uy, p.1, p.2)
                        .total_cmp(&dist(ux, uy, q.1, q.2))
                        .then(p.0.cmp(&q.0))
                });
            if let Some(&(g, _, _)) = best {
                self.ai_attack(Why::Fight, a, g);
            }
        }
    }

    /// Its scout (`AiScript::scout`, the Balloon) flies over its wave out, above the unit nearest the goal (a level that
    /// adapts): its sight (12 tiles) shows the wave the siege guns that shell it from past their own (a Cannon's 11).
    fn escort_scout(&mut self, (gx, gy): (f64, f64)) {
        let Some(kind) = self.factions[self.seat() as usize].ai.scout else {
            return;
        };
        let ai = self.ai();
        // (nor while it is out on its rounds of the foe's expansions, `tend_rescout`)
        if !ai.attacking
            || ai.rescouting.is_some()
            || ai
                .looking
                .is_some_and(|l| self.unit(l.0).is_some_and(|u| u.kind == kind))
        {
            return;
        }
        let Some(attackers) = ai.attackers.clone() else {
            return;
        };
        let lead = attackers
            .iter()
            .filter_map(|&a| self.unit(a))
            .min_by(|p, q| {
                dist(p.x, p.y, gx, gy)
                    .total_cmp(&dist(q.x, q.y, gx, gy))
                    .then(p.id.cmp(&q.id))
            })
            .map(|u| (u.x, u.y));
        let seat = self.seat();
        let scout = self
            .units
            .iter()
            .find(|u| u.team == seat && u.kind == kind)
            .map(|u| u.id);
        if let (Some((lx, ly)), Some(sc)) = (lead, scout) {
            let u = self.u(sc);
            if dist(u.x, u.y, lx, ly) > 64.0 {
                self.ai_move(Why::Scout, sc, lx, ly);
            }
        }
    }

    /// Whether the game has stalled for the seat taking its turn (`Diff::stall_from`): past that time, with no enemy
    /// building razed by its side for `Diff::stall_window` seconds, and some of the foe's army it last saw (`Ai::army_seen`)
    /// still standing. Keeps the count of what it razed up to date.
    pub(crate) fn stalled(&mut self, t: f64) -> bool {
        let seat = self.seat();
        let razed = self.stats[seat as usize].razed;
        if razed > self.ai().razed.0 {
            self.ai_mut().razed = (razed, t);
        }
        // (and only against a foe that stands with an army: against one it has crushed, or an idle one, it hunts what is
        // left without waiting)
        let foe_army = self.ai().army_seen.0;
        t >= self.level().stall_from && t > self.stall_began() && foe_army > 0.0
    }

    /// When the current stall began for the seat taking its turn: `Diff::stall_window` after its side last razed a building,
    /// and no sooner than `Diff::stall_from`.
    fn stall_began(&self) -> f64 {
        (self.ai().razed.1 + self.level().stall_window).max(self.level().stall_from)
    }

    /// The side's scout units (`AiScript::scout`: the Balloon) are kept out of the army: one out looking stays on its
    /// errand (`strong_enough`), the others come back to the rally when idle away from it. Returns the rest.
    fn tend_scout_unit(&mut self, army: Vec<Id>, rally: Pt) -> Vec<Id> {
        let Some(kind) = self.factions[self.seat() as usize].ai.scout else {
            return army;
        };
        let looking = self.ai().looking.map(|(id, _)| id);
        let (scouts, rest): (Vec<Id>, Vec<Id>) =
            army.into_iter().partition(|&a| self.u(a).kind == kind);
        for s in scouts {
            let u = self.u(s);
            if Some(s) != looking
                && self.ai_task(s) == Task::Idle
                && dist(u.x, u.y, rally.x, rally.y) > 160.0
            {
                self.ai_move(Why::Scout, s, rally.x, rally.y);
            }
        }
        rest
    }

    /// The seat taking its turn's machines (`data::radio::needs_range`) held at home (Stelian, Nov 27): while no
    /// Uplink of its side stands (`World::signal_everywhere`), for a people with one (`AiScript::relay`), its machines in
    /// `army` that are not out with a wave stay inside its Data centers' areas, where they have the signal: they
    /// defend there and rally there, and no wave takes them; its other units (its hired people) go out as ever. Once
    /// an Uplink stands they go with the waves. Machines already out when its Uplink falls stay with their wave until
    /// it ends (they fight as hard slowed, and a walk home at half speed with the foe behind them loses them), then
    /// come home with it and are held. The AI's choice alone: a player's machines go where they are sent.
    /// None is held while its rally point (`rally`) lies outside its area (its main's Data center fallen, or every
    /// one): they would refuse every intruder there and be walked back for every fight.
    fn held_machines(&self, army: &[Id], rally: Pt) -> Vec<Id> {
        let seat = self.seat();
        if self.factions[seat as usize].ai.relay.is_none()
            || self.signal_everywhere(seat)
            || !self.in_area(seat, rally.x, rally.y)
        {
            return Vec::new();
        }
        let ai = self.ai();
        let out = ai
            .attackers
            .as_deref()
            .filter(|_| ai.attacking)
            .unwrap_or(&[]);
        army.iter()
            .copied()
            .filter(|a| !out.contains(a))
            .filter(|&a| self.unit(a).is_some_and(|u| radio::needs_range(u.kind)))
            .collect()
    }

    /// Whether a held machine (`held_machines`) may go for an enemy at (x, y): within its weapon's reach of its side's
    /// area, so it fights from inside it.
    fn within_home_reach(&self, a: Id, x: f64, y: f64) -> bool {
        let reach = self.u(a).kind.def().weapon.map_or(0.0, |w| w.range);
        self.in_area_by(self.seat(), x, y, reach)
    }

    /// The held machines (`held_machines`), idle away from the rally point (inside its area): back to it.
    fn tend_held_machines(&mut self, held: &[Id], rally: Pt) {
        for &a in held {
            let u = self.u(a);
            if self.ai_task(a) == Task::Idle && dist(u.x, u.y, rally.x, rally.y) > 160.0 {
                let ox = (self.rnd() - 0.5) * 120.0;
                let oy = (self.rnd() - 0.5) * 120.0;
                self.ai_move(Why::Army, a, rally.x + ox, rally.y + oy);
            }
        }
    }

    /// Defense: anything near our buildings gets jumped by the army at home (idle, walking, or attack-moving near
    /// the rally point). Units that cannot hit it (a flyer, say) are not dragged around, nor its held machines
    /// (`held`, `held_machines`) after one beyond their reach of its area.
    fn ai_defend(&mut self, army: &[Id], held: &[Id], intr: Id, rally: Pt) {
        let at = self.unit(intr).map(|u| (u.x, u.y));
        // (its hunters stay on their hunt, `tend_hunt`)
        let hunters = self.ai().hunters.clone();
        for &a in army.iter().filter(|a| !hunters.contains(a)) {
            let u = self.unit(a).unwrap();
            let go = match self.ai_task(a) {
                Task::Idle | Task::Move { .. } => true,
                Task::AMove { .. } => dist(u.x, u.y, rally.x, rally.y) < 300.0,
                _ => false,
            };
            let inside =
                !held.contains(&a) || at.is_some_and(|(x, y)| self.within_home_reach(a, x, y));
            if go && inside && self.can_hit(a, intr) {
                self.ai_attack(Why::Fight, a, intr);
            }
        }
    }

    /// The home army's chases on a leash: a unit at home (not out with the wave, nor raiding) after an enemy unit more
    /// than `CHASE_LEASH` tiles past where it counts as at our buildings (`ai_watch`'s reach) gives up and walks back to
    /// the rally. (Found on main: a player's worker that came near and ran home was chased across the map, and the
    /// chasers, idle at its base, took on its headquarters minutes before the first wave.) A held machine (`held`,
    /// `held_machines`) gives up once its target is beyond its reach of its side's area.
    fn leash_home_army(&mut self, army: &[Id], held: &[Id], my_b: &[Id], rally: Pt) {
        let ai = self.ai();
        let out: Vec<Id> = ai
            .attackers
            .iter()
            .flatten()
            .chain(ai.raiders.iter())
            .chain(ai.hunters.iter())
            .chain(ai.helping.iter().flat_map(|h| h.units.iter()))
            .copied()
            .collect();
        for &a in army {
            if out.contains(&a) {
                continue;
            }
            let Task::Attack { target, .. } = self.ai_task(a) else {
                continue;
            };
            let Some(t) = self.unit(target) else {
                continue;
            };
            let (tx, ty) = (t.x, t.y);
            let home = if held.contains(&a) {
                self.within_home_reach(a, tx, ty)
            } else {
                my_b.iter()
                    .filter_map(|&b| self.bldg(b))
                    .any(|b| dist(tx, ty, b.x, b.y) < 420.0 + b.r + CHASE_LEASH * TILE)
            };
            if !home {
                let ox = (self.rnd() - 0.5) * 120.0;
                let oy = (self.rnd() - 0.5) * 120.0;
                self.ai_move(Why::Fight, a, rally.x + ox, rally.y + oy);
            }
        }
    }

    /// Home, wave: with `raid` armed enemies at our buildings (any enemy's: a third player's, or the foe's own wave
    /// that passed ours on the way), three or more and more than the army at home, the wave out comes back to fight
    /// them (as when most of it fell, the next one waits its gap). In a free-for-all (ffa.rs) only when they are worth
    /// (`raid_worth`) `FfaPlay::recall_ratio` times its army at home, and its wave is not winning at a building
    /// (`wave_winning`): three raiders from anyone called home a wave that was taking a base.
    fn recall_wave(
        &mut self,
        army: &[Id],
        (raid, raid_worth): (usize, f64),
        intruder: Option<Id>,
        t: f64,
    ) {
        let ai = self.ai();
        if raid < 3 || !ai.attacking {
            return;
        }
        let Some(attackers) = ai.attackers.clone() else {
            return;
        };
        let home = army.iter().filter(|a| !attackers.contains(a)).count();
        let Some((x, y)) = intruder.and_then(|i| self.unit(i)).map(|u| (u.x, u.y)) else {
            return;
        };
        if raid < 3 {
            return;
        }
        if self.free_for_all() {
            let (wave, home): (Vec<Id>, Vec<Id>) =
                army.iter().copied().partition(|a| attackers.contains(a));
            let home_worth: f64 = home
                .iter()
                .filter(|&&a| self.u(a).kind.def().armed())
                .map(|&a| army_worth(self.u(a).kind))
                .sum();
            if raid_worth < self.level().ffa.recall_ratio * home_worth || self.wave_winning(&wave) {
                return;
            }
        } else if raid <= home {
            return;
        }
        for &a in army.iter().filter(|a| attackers.contains(a)) {
            self.ai_amove(Why::Fight, a, x, y);
        }
        let ai = self.ai_mut();
        ai.attacking = false;
        ai.attackers = None;
        ai.last_wave = t;
        ai.notes.ended = Some(crate::world::WaveEnd::CalledHome);
    }

    /// A plan's intent to pull back (`Ai::pull`): the wave out comes home to its rally.
    fn pull_back(&mut self, army: &[Id], rally: Pt, t: f64) {
        if !std::mem::take(&mut self.ai_mut().pull) || !self.ai().attacking {
            return;
        }
        let attackers = self.ai().attackers.clone().unwrap_or_default();
        for &a in army.iter().filter(|a| attackers.contains(a)) {
            let ox = (self.rnd() - 0.5) * 120.0;
            let oy = (self.rnd() - 0.5) * 120.0;
            self.ai_move(Why::Fight, a, rally.x + ox, rally.y + oy);
        }
        let ai = self.ai_mut();
        ai.attacking = false;
        ai.attackers = None;
        ai.staging = None;
        ai.last_wave = t;
        ai.notes.ended = Some(crate::world::WaveEnd::PulledBack);
    }

    /// Send the whole army out once it is big enough (fewer, stronger units for a race with a smaller wave scale)
    /// and the difficulty's first-wave time and gap have passed.
    fn ai_launch_wave(&mut self, army: &[Id], t: f64, (gx, gy): (f64, f64)) {
        use crate::world::{Slip, WaveWhy};
        // (a stalled game: it masses for up to `STALL_HOLD` s, to the cap, then goes all in; a free-for-all's endgame
        // masses its own way, below)
        let endgame = self.ffa_endgame(self.seat());
        let massing = self.ai().stall && t - self.stall_began() < STALL_HOLD && !endgame;
        let d = self.level();
        // (a foe's wave coming its way, `Wits::hold_coming`: it meets it at home rather than pass it on the way; wits.rs)
        let worth: f64 = army
            .iter()
            .filter(|&&a| self.u(a).kind.def().armed())
            .map(|&a| army_worth(self.u(a).kind))
            .sum();
        let coming = !self.ai().attacking && !endgame && self.foe_coming(worth);
        let ai = self.ai();
        let scale = self.factions[self.seat() as usize].ai.wave_scale;
        // (a plan's later waves gather, `Diff::later_min`: after its first, a wave's count is that at least, and neither
        // the crushing shortcut nor a stalled game's push goes with fewer, unless it is at its cap)
        let later = ai.last_wave >= 0.0;
        let floor = if later { d.later_min } else { 0 };
        let need = self.wave_need(ai.wave.max(floor));
        let floor = (floor as f64 * scale).ceil() as usize;
        let held = self.waves_held(t) || t < ai.hold_until; // (the guided first game: until the player is ready; a plan's hold)
        let held = held || (coming && !self.at_cap(self.seat()) && !ai.stall);
        // (a plan's intent: its next wave goes now, with what it has)
        let ordered = ai.force && !ai.attacking && !army.is_empty();
        // (at the cap a wave is as big as it gets: it goes whatever its count, at its places' cap or at its level's most
        // fighters, `army_full`: an Easy army of eight, three of them guards, waited for ever for a wave of six; and so
        // does a wave that crushes what the foe has shown of its army, `crushing`)
        // (and the guided first game's opponent at its most fighters, `guided_army_full`: its four, short of the Easy
        // Kingdom's first wave of five since Nov 27)
        let full = self.at_cap(self.seat())
            || self.army_full(self.seat())
            || self.guided_army_full(self.seat(), t);
        let crushes = army.len() >= floor && self.crushing(army, need, t);
        let short = army.len() < need && !full && !crushes;
        // (a push that takes everything, `Diff::push_all`: once its hold is up it goes with what it has, half its count
        // at least; the Expedition's Hard sat thirteen minutes on a short wave, its raiders, guards and reserve kept out)
        let pushes = d.push_all
            && self.ai().stall
            && !massing
            && army.len() * 2 >= need
            && army.len() >= floor;
        let short = (short && !pushes)
            || (massing && !self.at_cap(self.seat()) && !self.crushing(army, need, t));
        // (a free-for-all's endgame at any level: it masses until its cap, or for `FfaPlay::end_mass` since its last wave
        // left once it has its count, then goes with everything, whatever its strength: waves of its count traded evenly
        // with the foe's for the last fifteen minutes, a massed army wins the fight on the way and takes the base; ffa.rs)
        let short = if endgame {
            !full && (t - ai.last_wave < d.ffa.end_mass || army.len() < need.max(floor).max(1))
        } else {
            short
        };
        // (the guided first game: its first wave when the guide releases it, `GUIDED_FIRST`)
        let first = if self.guided {
            d.first.min(GUIDED_FIRST)
        } else {
            d.first
        };
        let gap = t - ai.last_wave <= d.gap;
        // (its opening's window, `Diff::first_by`, `first_needs`: its first wave waits for its push's unit until the
        // window's end, and leaves by then with what it has, half its count at least, whatever its strength check)
        let first_out = ai.last_wave < 0.0;
        let due_by = first_out && t >= d.first_by && !army.is_empty() && army.len() * 2 >= need;
        let lacks = first_out
            && t < d.first_by
            && d.first_needs
                .is_some_and(|k| !army.iter().any(|&a| self.u(a).kind == k));
        // (a wave returning from a recall, `Diff::recall_needs`: it waits for its heavy, for its `all_in_after` at most)
        let lacks = lacks
            || ai.recalled.is_some_and(|at| t - at < d.all_in_after)
                && d.recall_needs
                    .is_some_and(|k| !army.iter().any(|&a| self.u(a).kind == k));
        let short = (short || lacks) && !due_by;
        // (covering its mine after a regroup, `Diff::cover_mine`: the next wave leaves once most of the army stands by it)
        let covering = !first_out && !self.covered(army, t);
        // (a wave that pulled back merges into the next: it leaves once the army has gathered at its rally,
        // `Wits::regroup_wait`; control.rs)
        let rally = self.ai().rally.unwrap_or(Pt { x: gx, y: gy });
        let regrouping = !first_out && self.regrouping(army, t, rally);
        // (hitting while the foe recovers from an attack it broke, `Wits::recover_for`: half its count or more, whatever
        // its gap, once worth what the foe has left by its margin; control.rs)
        let counter = !first_out
            && !regrouping
            && !self.ai().attacking
            && !army.is_empty()
            && army.len() * 2 >= need
            && army.len() >= floor
            && self.recovering(t)
            && self.foe_floored(t).is_some_and(|x| {
                let mine: f64 = army
                    .iter()
                    .filter(|&&a| self.u(a).kind.def().armed())
                    .map(|&a| army_worth(self.u(a).kind))
                    .sum();
                mine >= self.wits().recover_margin * x
            });
        let short = (short || covering || regrouping) && !counter;
        let gap = gap && !counter;
        // (with an ally still in: half its count or more goes now to join an ally's attack, whatever its gap and strength,
        // never before its first wave's time; team.rs)
        let team = self.has_ally(self.seat());
        let joins = team
            && !ordered
            && !held
            && !ai.attacking
            && t > first
            && !army.is_empty()
            && army.len() * 2 >= need
            && army.len() >= floor
            && self.joins_ally();
        let (short, gap) = if joins { (false, false) } else { (short, gap) };
        if !ordered && (held || ai.attacking || short || gap || t <= first) {
            let (attacking, under) = (ai.attacking, t - ai.attacked_at < 5.0);
            if !attacking && short {
                self.ai_mut().ready_since = None;
            }
            // (the summary's note: what holds its next wave, once it is due)
            let why = if held {
                Slip::Held
            } else if under {
                Slip::UnderAttack
            } else if short {
                Slip::WaveSize
            } else {
                Slip::Gap
            };
            let why = (!attacking && t > first).then_some(why);
            self.ai_mut().notes.wave = why;
            return;
        }
        // (a free-for-all's endgame sends everything, whatever its strength check: ffa.rs)
        if !ordered && !due_by && !joins && !endgame && !counter && !self.strong_enough(army, t) {
            let looking = self.ai().looking.is_some();
            self.ai_mut().notes.wave = Some(if looking {
                Slip::Looking
            } else {
                Slip::Strength
            });
            return;
        }
        let why = if ordered {
            WaveWhy::Ordered
        } else if joins && (army.len() < need || gap) {
            WaveWhy::Joined
        } else if pushes && army.len() < need {
            WaveWhy::StallPush
        } else if army.len() >= need {
            WaveWhy::Count
        } else if counter {
            WaveWhy::Crushing
        } else if full {
            WaveWhy::AtCap
        } else {
            WaveWhy::Crushing
        };
        {
            let ai = self.ai_mut();
            ai.force = false;
            ai.notes.wave = None;
            ai.notes.left = Some((why, army.len(), need));
            ai.notes.ended = None;
        }
        // (a clumsy level sends only its wave's size, its oldest units; the rest stay home; finishing, everything goes)
        let army = if d.wave_only && !self.finishing(self.seat()) {
            &army[..need.min(army.len())]
        } else {
            army
        };
        // (with an ally still in, at the team's rendezvous: the same spot for every ally; team.rs)
        let stage = if d.stage <= 0.0 {
            None
        } else if team {
            self.rendezvous(d.stage)
        } else {
            self.stage_point((gx, gy), d.stage)
        };
        // (a plan's fields over its level's play after the opening too, as over the opening: Dec 2, a plan's later waves
        // were dropped with the opening after its first wave)
        let planned_after = self
            .ai()
            .after
            .map(|a| (a, self.plan_of(self.seat()).map(|p| p.apply(a))));
        let ai = self.ai_mut();
        ai.ready_since = None;
        ai.cover = None;
        ai.recalled = None;
        ai.regroup = None;
        ai.staging = stage.map(|(x, y)| (x, y, t));
        ai.last_wave = t;
        ai.wave = (ai.wave + d.wave_grow).min(d.wave_max);
        // (an opening that lasts until its first wave: its level's own play from now, `Opening::until_first`, its next
        // wave its level's second, not its opening's push grown: Dec 2, a Vanguard of ten waited for sixteen for minutes)
        if let Some((after, planned)) = planned_after {
            ai.after = None;
            ai.wave = (after.wave + after.wave_grow).min(after.wave_max);
            // (a plan's deltas from now on go over its level's play, `World::plan_delta`)
            if planned.is_some() {
                ai.styled = Some(after);
            }
            ai.tuned = Some(planned.unwrap_or(after));
        }
        ai.attacking = true;
        ai.wave_size = army.len();
        ai.push = ai.stall || endgame;
        // A second prong: with a big enough wave and another base of the foe known well away from the goal (an
        // expansion), its fastest third goes there while the rest hits the goal.
        let foe = self.foe();
        let second = self
            .ai()
            .known
            .iter()
            .filter(|k| {
                d.prong
                    && k.3
                    && k.4 == foe
                    && self.bldg(k.0).is_some()
                    && dist(k.1, k.2, gx, gy) > SECOND_PRONG_GAP
            })
            .map(|k| (k.1, k.2))
            .next();
        let mut order: Vec<Id> = army.to_vec();
        order.sort_by(|&p, &q| {
            let (sp, sq) = (self.u(p).kind.def().speed, self.u(q).kind.def().speed);
            sq.total_cmp(&sp).then(p.cmp(&q))
        });
        let split = if second.is_some() && army.len() >= 6 {
            army.len() / 3
        } else {
            0
        };
        for (i, &a) in order.iter().enumerate() {
            // (the second prong goes straight at the expansion; the main body gathers first, when it does)
            let (tx, ty) = if i < split {
                second.unwrap()
            } else {
                stage.unwrap_or((gx, gy))
            };
            let ox = (self.rnd() - 0.5) * 80.0;
            let oy = (self.rnd() - 0.5) * 80.0;
            // (its siege guns step and hold under fire on a level that takes control, `Wits::siege_step`; control.rs)
            if self.siege_holds(a) {
                continue;
            }
            let (tx, ty) = self.siege_way(a, tx + ox, ty + oy);
            self.ai_amove(Why::Army, a, tx, ty);
        }
        self.ai_pace(&order[..split]);
        self.ai_pace(&order[split..]);
        let ai = self.ai_mut();
        ai.attackers = Some(army.to_vec());
        ai.prong = order[..split].to_vec();
    }

    /// A wave's machines (`data::radio::needs_range`) among `group` (units just sent off together) march at the pace of
    /// its slowest walker that is not one, its hired people's, until a fight lifts it (`World::live_speed`): with the
    /// signal a Drone or a Buggy outran the wave by far and met the foe alone. Nothing for a group with no such walker.
    /// (The Drone flies straight while walkers path round, `World::set_pace`'s reason to pace each layer apart: held to
    /// their pace it arrives first, by the length of the detour only.)
    pub(super) fn pace_machines(&mut self, group: &[Id]) {
        let slowest = group
            .iter()
            .filter(|&&a| {
                self.unit(a)
                    .is_some_and(|u| !radio::needs_range(u.kind) && !u.kind.def().air)
            })
            .map(|&a| self.base_speed(a))
            .fold(f64::INFINITY, f64::min);
        if !slowest.is_finite() {
            return;
        }
        for &a in group {
            if self.unit(a).is_some_and(|u| radio::needs_range(u.kind)) {
                let u = self.um(a);
                u.pace = Some(u.pace.map_or(slowest, |p| p.min(slowest)));
            }
        }
    }

    /// Finishing (`Diff::finish_from`), with a wave out and no foe at its buildings: its idle fighters at home, once
    /// `REINFORCE` or more, join the wave (a winning Easy army of 2,000 waited at home for a wave of one to end, its foe
    /// with no army left, until the cap).
    fn reinforce_finishing(&mut self, army: &[Id], (gx, gy): (f64, f64)) {
        let ai = self.ai();
        if !ai.attacking || !self.finishing(self.seat()) {
            return;
        }
        let Some(mut attackers) = ai.attackers.clone() else {
            return;
        };
        let home: Vec<Id> = army
            .iter()
            .copied()
            .filter(|a| !attackers.contains(a) && self.ai_task(*a) == Task::Idle)
            .collect();
        if home.len() < REINFORCE {
            return;
        }
        for &a in &home {
            let ox = (self.rnd() - 0.5) * 80.0;
            let oy = (self.rnd() - 0.5) * 80.0;
            self.ai_amove(Why::Army, a, gx + ox, gy + oy);
        }
        attackers.extend(&home);
        let ai = self.ai_mut();
        ai.wave_size += home.len();
        ai.attackers = Some(attackers);
    }

    /// A clumsy level's wave that gave up or fell (`Diff::wave_only`) does not grow the next until 12:00 and a wave of its
    /// has reached the foe (`Diff::clumsy_until`): its first hit stays its first wave's size (three or four units) however
    /// often it turns back; after that its waves grow by one each, still clumsy.
    fn no_growth_after_giving_up(&mut self) {
        let d = self.level();
        // (until 12:00 and a wave has reached the foe: then each grows by one whatever, `Diff::clumsy_until`)
        if d.wave_only && (self.time < d.clumsy_until || !self.ai().reached) {
            let ai = self.ai_mut();
            ai.wave = ai.wave.saturating_sub(d.wave_grow).max(d.wave);
        }
    }

    /// The fighters a wave of `wave` units (its count before its people's `AiScript::wave_scale`) takes: scaled, and on
    /// a clumsy level (`Diff::wave_only`) its first wave's scaled count and a fighter more for each unit it has grown
    /// since, so each of its waves is one fighter more (the Expedition's grew by its scale's 0.6 of one).
    pub(crate) fn wave_need(&self, wave: usize) -> usize {
        let d = self.level();
        let scale = self.factions[self.seat() as usize].ai.wave_scale;
        let scaled = |n: usize| (n as f64 * scale).ceil() as usize;
        if d.wave_only {
            scaled(d.wave) + wave.saturating_sub(d.wave)
        } else {
            scaled(wave)
        }
    }

    /// Where the seat taking its turn covers its mine (`Diff::cover_mine`): three tiles from the mine nearest its start,
    /// toward its rally point. None without a mine left by its start.
    fn cover_point(&self) -> Option<Pt> {
        let seat = self.seat() as usize;
        let (bx, by) = self.map.bases[seat];
        let (hx, hy) = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
        let mine = self
            .map
            .nodes
            .iter()
            .filter(|n| n.amount > 0 && dist(n.x, n.y, hx, hy) < 12.0 * TILE)
            .min_by(|a, b| {
                dist(a.x, a.y, hx, hy)
                    .total_cmp(&dist(b.x, b.y, hx, hy))
                    .then(a.id.cmp(&b.id))
            })?;
        let r = self.ai().rally.unwrap_or(Pt { x: hx, y: hy });
        let d = dist(mine.x, mine.y, r.x, r.y).max(1.0);
        let k = (3.0 * TILE).min(d) / d;
        Some(Pt {
            x: mine.x + (r.x - mine.x) * k,
            y: mine.y + (r.y - mine.y) * k,
        })
    }

    /// A wave regroups (`Diff::cover_mine`): from `t` its army gathers by its mine (`cover_point`), where it is returned.
    /// None on a level that does not cover its mine.
    fn start_cover(&mut self, t: f64) -> Option<Pt> {
        if !self.level().cover_mine {
            return None;
        }
        let p = self.cover_point()?;
        self.ai_mut().cover = Some(t);
        Some(p)
    }

    /// Whether the seat taking its turn has covered its mine (`Diff::cover_mine`) and may go again: not covering, three
    /// quarters of `army` within `COVER_NEAR` of the cover point, or `COVER_WAIT` seconds since its regroup.
    fn covered(&self, army: &[Id], t: f64) -> bool {
        let Some(since) = self.ai().cover else {
            return true;
        };
        let Some(p) = self.cover_point() else {
            return true;
        };
        let near = army
            .iter()
            .filter(|&&a| dist(self.u(a).x, self.u(a).y, p.x, p.y) < COVER_NEAR)
            .count();
        t - since >= COVER_WAIT || near as f64 >= army.len() as f64 * STAGE_SHARE
    }

    /// The worth of seat `e`'s army (armed units, workers left out).
    pub(crate) fn own_army_worth(&self, e: u8) -> f64 {
        self.units
            .iter()
            .filter(|u| u.team == e && !u.kind.def().worker && u.kind.def().armed())
            .map(|u| army_worth(u.kind))
            .sum()
    }

    /// What seat `e` holds by price: its bank, its units (workers too) and its buildings but its headquarters (its
    /// first was given), as a guess at what an even foe has to spend (`Diff::foe_share`).
    pub(crate) fn own_holdings(&self, e: u8) -> f64 {
        let units: i32 = self
            .units
            .iter()
            .filter(|u| u.team == e)
            .map(|u| u.kind.def().cost[0])
            .sum();
        let bldgs: i32 = self
            .bldgs
            .iter()
            .filter(|b| b.team == e && !b.kind.def().hq)
            .map(|b| b.kind.def().cost[0])
            .sum();
        (self.res[e as usize][0] + units + bldgs) as f64
    }

    /// Whether `army` (short of the wave's count `need`) crushes the enemy army it expects: at least half the count,
    /// a sighting at all, and `CRUSH` times its worth, a stale one counted as in `strong_enough` (Medium sat on
    /// fourteen fighters for six minutes, its reserve and expansion guards keeping the wave short of thirteen, while
    /// its foe had one Sellsword).
    fn crushing(&self, army: &[Id], need: usize, t: f64) -> bool {
        if army.len() * 2 < need {
            return false;
        }
        let Some(expected) = self.foe_floored(t) else {
            return false;
        };
        let mine: f64 = army
            .iter()
            .filter_map(|&a| self.unit(a))
            .filter(|u| u.kind.def().armed())
            .map(|u| army_worth(u.kind))
            .sum();
        mine >= CRUSH * expected
    }

    /// The enemy army it expects (`foe_expected`), and at least a share of what it holds itself on a level that takes
    /// control (`Wits::crush_floor`): what a wave short of its count must crush, or beat while the foe recovers.
    pub(super) fn foe_floored(&self, t: f64) -> Option<f64> {
        let expected = self.foe_expected(t)?;
        let floor = self.wits().crush_floor;
        Some(if floor > 0.0 {
            expected.max(floor * self.own_holdings(self.seat()))
        } else {
            expected
        })
    }

    /// The enemy army it expects (None: never seen): its last sighting, a stale one (older than `sighting_age`) plus
    /// what its own army has grown since.
    fn foe_expected(&self, t: f64) -> Option<f64> {
        let (seen, when, mine_then) = self.ai().army_seen;
        if when <= 0.0 {
            return None;
        }
        Some(if t - when <= self.level().sighting_age {
            seen
        } else {
            seen + (self.own_army_worth(self.seat()) - mine_then).max(0.0)
        })
    }

    /// Whether, late in the game (from its stalled game's `Diff::stall_from`), its whole army crushes the enemy army it
    /// expects (`CRUSH` times its worth, a sighting at all): a beaten foe, against which it keeps no home reserve
    /// (`tend_reserve`).
    fn foe_beaten(&self, t: f64) -> bool {
        t >= self.level().stall_from
            && self
                .foe_expected(t)
                .is_some_and(|e| self.own_army_worth(self.seat()) >= CRUSH * e.max(1.0))
    }

    /// By strength (`Diff::wave_margin`; PRD: the AI breaks a defense): a wave ready by count and time waits until
    /// its armed units' worth beats the enemy army it expects by the margin (fading to even over `margin_fade`
    /// seconds of waiting, if it fades). It expects the army it last saw; a sighting older than `sighting_age` is
    /// stale: it first sends its cheapest armed unit to look (waiting up to `look_for` seconds), then expects the last
    /// sighting plus what its own army has grown since (a foe that keeps building is not frozen at its last sighting).
    /// Never seen at all: it goes (today's rules). With full supply, or `all_in_after` seconds since its last wave,
    /// it goes with everything it has.
    fn strong_enough(&mut self, army: &[Id], t: f64) -> bool {
        use crate::world::{LaunchCheck, LaunchWhy};
        let d = self.level();
        let mine: f64 = army
            .iter()
            .filter_map(|&a| self.unit(a))
            .filter(|u| u.kind.def().armed())
            .map(|u| army_worth(u.kind))
            .sum();
        let go = |w: &mut World, why, expected| {
            w.ai_mut().check = Some(LaunchCheck {
                why,
                mine,
                expected,
            });
            true
        };
        if d.wave_margin <= 0.0 {
            return go(self, LaunchWhy::NoMargin, 0.0);
        }
        let since = *self.ai_mut().ready_since.get_or_insert(t);
        let seat = self.seat();
        // (past its all-in time it still waits for a foe's army it saw lately that is worth more than its wave by
        // `Wits::gate_seen`, unless at its cap: it does not walk into a bigger army it has seen; wits.rs)
        let (seen_worth, seen_at, _) = self.ai().army_seen;
        // (never a stalled game's push: that one goes, `Diff::stall_from`)
        let gated = self.wits().gate_seen > 0.0
            && !self.ai().stall
            && seen_worth > self.wits().gate_seen * mine
            && t - seen_at <= d.sighting_age;
        if self.at_cap(seat) || (t - self.ai().last_wave > d.all_in_after && !gated) {
            let expected = self.ai().army_seen.0;
            return go(self, LaunchWhy::AllIn, expected);
        }
        let (seen, when, mine_then) = self.ai().army_seen;
        // (an opening's first wave never goes blind, `Diff::look_first`: with no sighting it looks first, as for a stale
        // one, and goes once its look has shown nothing)
        let blind = d.look_first && self.ai().last_wave < 0.0;
        if seen <= 0.0 && !blind {
            return go(self, LaunchWhy::NeverSeen, 0.0);
        }
        let fresh = seen > 0.0 && t - when <= d.sighting_age;
        // (and its look runs its course: the first of the foe's army its looker meets is rarely all of it)
        let still_looking = blind
            && self
                .ai()
                .looking
                .is_some_and(|(id, at)| t - at < d.look_for && self.unit(id).is_some());
        if fresh && still_looking {
            return false;
        } else if fresh {
            self.ai_mut().looking = None;
        } else if d.look_for > 0.0 {
            // Look first: one unit to the foe's base, unless one is out looking already.
            match self.ai().looking {
                Some((id, at)) if t - at < d.look_for && self.unit(id).is_some() => return false,
                Some((_, at)) if t - at < d.look_for => {}
                Some(_) => {} // (it looked long enough: go by the estimate)
                None => {
                    // (its scout if it has one, the Balloon, else its cheapest armed walker)
                    let seat = self.seat();
                    let scout = self.factions[seat as usize].ai.scout.and_then(|k| {
                        self.units
                            .iter()
                            .find(|u| u.team == seat && u.kind == k)
                            .map(|u| u.id)
                    });
                    let cheapest = army
                        .iter()
                        .copied()
                        .filter(|&a| self.u(a).kind.def().armed() && !self.u(a).kind.def().air)
                        .min_by(|&p, &q| {
                            army_worth(self.u(p).kind)
                                .total_cmp(&army_worth(self.u(q).kind))
                                .then(p.cmp(&q))
                        });
                    if let Some(a) = scout.or(cheapest) {
                        let (gx, gy) = self.attack_target();
                        if self.ai_move(Why::Scout, a, gx, gy) {
                            self.ai_mut().looking = Some((a, t));
                        }
                        return false;
                    }
                }
            }
        }
        // (an opening's floor under what it expects, `Diff::foe_share`: a share of what it holds itself)
        let floor = d.foe_share * self.own_holdings(seat);
        if seen <= 0.0 && floor <= 0.0 {
            return go(self, LaunchWhy::NeverSeen, 0.0); // (it looked and saw no army)
        }
        let expected = if seen <= 0.0 {
            0.0
        } else if fresh {
            seen
        } else {
            seen + (self.own_army_worth(seat) - mine_then).max(0.0)
        };
        let fade = ((t - since) / d.margin_fade).clamp(0.0, 1.0);
        let margin = d.wave_margin + (1.0 - d.wave_margin) * fade;
        let why = if fresh {
            LaunchWhy::Fresh
        } else {
            LaunchWhy::Stale
        };
        // (its margin over what it saw, and at least the floor: as much as an even foe has put into its army)
        mine >= (margin * expected).max(floor) && go(self, why, expected.max(floor))
    }

    /// The home reserve (`Diff::reserve`): fighters at home worth that share of its whole army (those already in it
    /// first, then the cheapest; walking fighters that hit the ground, none out with a wave), back at the rally when
    /// idle away from it. None at full supply (then everything goes), and none but against a passive foe
    /// (`passive_foe`). Returns the rest of the army.
    fn tend_reserve(&mut self, army: Vec<Id>, rally: Pt, t: f64) -> Vec<Id> {
        let seat = self.seat();
        let share = self.level().reserve;
        // (nor in a free-for-all's endgame, which sends everything: ffa.rs)
        let pushing = self.ai().stall && self.level().push_all || self.ffa_endgame(seat);
        // (and none against a beaten foe: a foe with no army to come at it is passive too, and a quarter of a winning
        // army kept home against it let the foe's rebuilt Castles stand past the 30-minute cap)
        // (and while a headquarters of its goes up, whoever the foe, `Wits::home_floor`: its new base is never left
        // bare; wits.rs)
        let expanding = self.expanding(seat);
        let share = if expanding {
            share.max(self.wits().home_floor)
        } else {
            share
        };
        if share <= 0.0
            || self.at_cap(self.seat())
            || !(self.passive_foe(t) || expanding)
            || pushing
            || self.foe_beaten(t)
        {
            self.ai_mut().reserve.clear();
            return army;
        }
        let target = share * self.own_army_worth(seat);
        let out = self.ai().attackers.clone().unwrap_or_default();
        // (its push's unit spared before its first wave on a level that takes control, `Wits::guard_spares_push`)
        let push = self
            .level()
            .first_needs
            .filter(|_| self.wits().guard_spares_push && self.ai().last_wave < 0.0);
        let fits = |w: &World, a: Id| {
            let d = w.u(a).kind.def();
            !out.contains(&a)
                && d.armed()
                && Self::hits_of(w.u(a).kind).0
                && !d.air
                && !d.capital
                && Some(w.u(a).kind) != push
        };
        let kept: Vec<Id> = self
            .ai()
            .reserve
            .iter()
            .copied()
            .filter(|a| army.contains(a) && fits(self, *a))
            .collect();
        let mut free: Vec<Id> = army
            .iter()
            .copied()
            .filter(|a| !kept.contains(a) && fits(self, *a))
            .collect();
        free.sort_by(|&p, &q| {
            army_worth(self.u(p).kind)
                .total_cmp(&army_worth(self.u(q).kind))
                .then(p.cmp(&q))
        });
        let mut reserve = vec![];
        let mut held = 0.0;
        for a in kept.into_iter().chain(free) {
            if held >= target {
                break;
            }
            held += army_worth(self.u(a).kind);
            reserve.push(a);
        }
        // (never the reserve alone keeping a wave short of its count: two passive Kingdoms each kept a quarter home,
        // each wave stayed short, and neither came for six minutes, each the other's passive foe)
        let need = self.wave_need(self.ai().wave);
        if !self.ai().attacking && army.len() >= need && army.len() - reserve.len() < need {
            reserve.clear();
        }
        for &a in &reserve {
            let u = self.u(a);
            if self.ai_task(a) == Task::Idle && dist(u.x, u.y, rally.x, rally.y) > 160.0 {
                let ox = (self.rnd() - 0.5) * 120.0;
                let oy = (self.rnd() - 0.5) * 120.0;
                self.ai_move(Why::Army, a, rally.x + ox, rally.y + oy);
            }
        }
        self.ai_mut().reserve = reserve.clone();
        army.into_iter().filter(|a| !reserve.contains(a)).collect()
    }

    /// Whether `seat`'s army stands at its maximum (`sup_max`: the Kingdom's population, the Expedition's grid), within
    /// `CAP_SLACK`. A wave then goes with everything, the reserve too.
    pub(crate) fn at_cap(&self, seat: u8) -> bool {
        self.sup(seat)[0] + self.places(seat, CAP_SLACK) >= self.sup_max(seat)
    }

    /// A passive foe (`Diff::passive_expand`): none of its armed units at our buildings for that long, those that
    /// came within `CHASE_S` of our last wave's end left out (chasers of our wave home, not the foe coming). The
    /// siege rules, the home reserve and the pull-back on contact, are for such a foe only (one that sits behind its
    /// defense); against a foe that comes at it, its waves go as before.
    fn passive_foe(&self, t: f64) -> bool {
        t - self.ai().came_at > self.level().passive_expand
    }

    /// Whether a wave out is outmatched (`Diff::retreat_below`): its armed units' worth under that many times the
    /// worth of the enemy's armed units (workers left out) and working armed buildings it sees within `CONTACT_NEAR`
    /// of one of them.
    pub(super) fn outmatched(&self, alive: &[Id]) -> bool {
        let below = self.level().retreat_below;
        if below <= 0.0 {
            return false;
        }
        let ours: Vec<(f64, f64)> = alive.iter().map(|&a| (self.u(a).x, self.u(a).y)).collect();
        let near = |x: f64, y: f64| {
            ours.iter()
                .any(|&(ux, uy)| dist(ux, uy, x, y) < CONTACT_NEAR)
        };
        let theirs: f64 = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().worker && u.kind.def().armed())
            .filter(|u| self.ai_sees_unit(u) && near(u.x, u.y))
            .map(|u| army_worth(u.kind))
            .sum::<f64>()
            + self
                .bldgs
                .iter()
                .filter(|b| {
                    let d = b.kind.def();
                    self.hostile(b.team)
                        && b.done
                        && d.weapon.is_some()
                        && self.ai_sees(b.x, b.y)
                        && near(b.x, b.y)
                })
                .map(|b| b.kind.def().cost[0] as f64)
                .sum::<f64>();
        if theirs <= 0.0 {
            return false;
        }
        let mine: f64 = alive
            .iter()
            .filter(|&&a| self.u(a).kind.def().armed())
            .map(|&a| army_worth(self.u(a).kind))
            .sum();
        mine < below * theirs
    }

    /// Whether a wave out is recalled (`Diff::recall_at`): at least that many enemy fighters (armed units, workers left
    /// out) in its sight within `CONTACT_NEAR` of one of its units, and more of them than it has left.
    fn recalls(&self, alive: &[Id]) -> bool {
        let at = self.level().recall_at;
        if at == 0 {
            return false;
        }
        let ours: Vec<(f64, f64)> = alive.iter().map(|&a| (self.u(a).x, self.u(a).y)).collect();
        let seen = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().worker && u.kind.def().armed())
            .filter(|u| self.ai_sees_unit(u))
            .filter(|u| {
                ours.iter()
                    .any(|&(x, y)| dist(x, y, u.x, u.y) < CONTACT_NEAR)
            })
            .count();
        seen >= at && seen > alive.len()
    }

    /// Where a wave gathers before it goes in (`Diff::stage`): `tiles` short of its goal on the way from its rally
    /// point, on ground a walker may stand on; None when its rally point is that close to the goal already.
    fn stage_point(&self, (gx, gy): (f64, f64), tiles: f64) -> Option<(f64, f64)> {
        let seat = self.seat() as usize;
        let home = self.map.bases[seat];
        let (rx, ry) = self.ai().rally.map_or(
            ((home.0 as f64 + 2.0) * TILE, (home.1 as f64 + 2.0) * TILE),
            |p| (p.x, p.y),
        );
        let d = dist(gx, gy, rx, ry);
        let back = tiles * TILE;
        if d <= back + 4.0 * TILE {
            return None;
        }
        let (sx, sy) = (gx + (rx - gx) / d * back, gy + (ry - gy) / d * back);
        let foot = crate::map::Foot {
            class: Move::Walk,
            water: self.water,
        };
        let (tx, ty) = self.map.tile_of(sx, sy);
        let (px, py) = self.map.nearest_passable_to(foot, tx, ty, 6, (rx, ry))?;
        Some((px as f64 * TILE + 16.0, py as f64 * TILE + 16.0))
    }

    /// Up to GUARDS units kept at its own expansion (out of the waves): the nearest ones not out attacking, back
    /// beside it when idle. Returns the rest of the army.
    fn tend_guards(&mut self, army: Vec<Id>) -> Vec<Id> {
        let seat = self.seat();
        let home = self.map.bases[seat as usize];
        let (hx, hy) = ((home.0 as f64 + 2.0) * TILE, (home.1 as f64 + 2.0) * TILE);
        let expansion = self
            .bldgs
            .iter()
            .filter(|b| {
                b.team == seat && b.done && b.kind.def().hq && dist(b.x, b.y, hx, hy) > 8.0 * TILE
            })
            .map(|b| (b.x, b.y))
            .next();
        let Some((ex, ey)) = expansion else {
            self.ai_mut().guards.clear();
            return army;
        };
        let out = self.ai().attackers.clone().unwrap_or_default();
        let raider = self.factions[seat as usize].ai.raider;
        // (its push's unit spared before its first wave on a level that takes control, `Wits::guard_spares_push`)
        let push = self
            .level()
            .first_needs
            .filter(|_| self.wits().guard_spares_push && self.ai().last_wave < 0.0);
        let mut guards: Vec<Id> = self
            .ai()
            .guards
            .iter()
            .copied()
            .filter(|g| army.contains(g))
            .collect();
        let mut free: Vec<Id> = army
            .iter()
            .copied()
            .filter(|a| {
                let d = self.u(*a).kind.def();
                // (walking fighters that can hit the ground: not a raider's kind, a flyer, a capital giant or one
                // armed against flyers only)
                !guards.contains(a)
                    && !out.contains(a)
                    && d.armed()
                    && Self::hits_of(self.u(*a).kind).0
                    && !d.air
                    && !d.capital
                    && self.u(*a).kind != raider
                    && Some(self.u(*a).kind) != push
            })
            .collect();
        free.sort_by(|&p, &q| {
            let (up, uq) = (self.u(p), self.u(q));
            dist(up.x, up.y, ex, ey)
                .total_cmp(&dist(uq.x, uq.y, ex, ey))
                .then(p.cmp(&q))
        });
        guards.extend(free.into_iter().take(GUARDS.saturating_sub(guards.len())));
        for &g in &guards {
            let u = self.u(g);
            if self.ai_task(g) == Task::Idle && dist(u.x, u.y, ex, ey) > 5.0 * TILE {
                self.ai_amove(Why::Army, g, ex, ey);
            }
        }
        self.ai_mut().guards = guards.clone();
        army.into_iter().filter(|a| !guards.contains(a)).collect()
    }

    /// The enemy unit the seat taking its turn sees nearest (x, y) that is no fighter (a worker, a scout: its fighters
    /// its waves meet on their attack-moves), ties to the lower id.
    fn nearest_seen_enemy(&self, x: f64, y: f64) -> Option<Id> {
        self.units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().threat() && self.ai_sees_unit(u))
            .min_by(|p, q| {
                dist(p.x, p.y, x, y)
                    .total_cmp(&dist(q.x, q.y, x, y))
                    .then(p.id.cmp(&q.id))
            })
            .map(|u| u.id)
    }

    /// One group (`Diff::one_group`, Easy): the wave's idle units go at one target together, never split: an enemy
    /// fighter it sees within `CONTACT_NEAR` of one of them (the defenders it meets, the nearest to the group's middle),
    /// else the known enemy building nearest that middle, else the enemy's workers it sees, else its goal (the sweep).
    fn steer_one_group(&mut self, alive: &[Id], (gx, gy): (f64, f64)) {
        let idle: Vec<Id> = alive
            .iter()
            .copied()
            .filter(|&a| self.ai_task(a) == Task::Idle)
            .collect();
        if idle.is_empty() {
            return;
        }
        let at: Vec<(f64, f64)> = alive.iter().map(|&a| (self.u(a).x, self.u(a).y)).collect();
        let n = at.len() as f64;
        let (mx, my) = at.iter().fold((0.0, 0.0), |(x, y), p| (x + p.0, y + p.1));
        let (mx, my) = (mx / n, my / n);
        let near = |x: f64, y: f64| at.iter().any(|p| dist(p.0, p.1, x, y) < CONTACT_NEAR);
        let nearest = |p: (f64, f64, Id), q: (f64, f64, Id)| {
            dist(p.0, p.1, mx, my)
                .total_cmp(&dist(q.0, q.1, mx, my))
                .then(p.2.cmp(&q.2))
        };
        let defender = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && u.kind.def().threat() && self.ai_sees_unit(u))
            .filter(|u| near(u.x, u.y))
            .map(|u| (u.x, u.y, u.id))
            .min_by(|p, q| nearest(*p, *q));
        let building = self
            .ai()
            .known
            .iter()
            .filter(|k| self.bldg(k.0).is_some())
            .map(|k| (k.1, k.2, k.0))
            .min_by(|p, q| nearest(*p, *q));
        // (no building of the foe's known: the enemy's workers it sees too, so it finishes)
        let defender = defender.or_else(|| {
            building
                .is_none()
                .then(|| self.nearest_seen_enemy(mx, my))
                .flatten()
                .map(|id| (0.0, 0.0, id))
        });
        match (defender, building) {
            (Some((_, _, d)), _) => {
                for a in idle {
                    self.ai_engage(Why::Fight, a, d);
                }
            }
            (None, Some((bx, by, b))) if dist(mx, my, bx, by) < 700.0 => {
                for a in idle {
                    self.ai_engage(Why::Fight, a, b);
                }
            }
            (None, Some((bx, by, _))) => {
                for a in idle {
                    self.ai_amove(Why::Fight, a, bx, by);
                }
            }
            (None, None) => {
                for a in idle {
                    self.ai_amove(Why::Fight, a, gx, gy);
                }
            }
        }
    }

    /// A wave out: over when it is gone; home when most of it fell or it searched four minutes and found
    /// nothing; else its idle units go for the nearest enemy building it knows of (or sweep where it believes the
    /// enemy is).
    fn ai_steer_wave(
        &mut self,
        army: &[Id],
        attackers: &[Id],
        t: f64,
        rally: Pt,
        (gx, gy): (f64, f64),
    ) {
        let ai = self.ai();
        let wave_size = ai.wave_size;
        // (a stalled game's push fights to its last unit: a wave that walked home at 40% met a defense as full as
        // ever next time)
        let push = ai.push;
        // (in a free-for-all's endgame a wave that has found nothing keeps sweeping: ffa.rs)
        let sweeping = ai.known.is_empty() && self.ffa_endgame(self.seat());
        let lost = ai.known.is_empty() && t - ai.last_wave > 240.0 && !sweeping;
        let alive: Vec<Id> = army
            .iter()
            .copied()
            .filter(|a| attackers.contains(a))
            .collect();
        // (a unit armed only against flyers could not take a base: it neither keeps a wave out nor counts as what is
        // left of it; no kind is, since the re-theme)
        let air_only = |w: &World, a: Id| {
            let k = w.u(a).kind;
            k.def().armed() && !Self::hits_of(k).0
        };
        let left = alive.iter().filter(|&&a| !air_only(self, a)).count();
        let quiet = |w: &World, a: Id| {
            let u = w.u(a);
            u.cd < -WAVE_QUIET && t - u.struck > WAVE_QUIET
        };
        let stalled =
            !sweeping && t - ai.last_wave > WAVE_QUIET && alive.iter().all(|&a| quiet(self, a));
        if !ai.reached {
            let reached = alive.iter().any(|&a| {
                let u = self.u(a);
                self.ai()
                    .known
                    .iter()
                    .any(|k| dist(u.x, u.y, k.1, k.2) < REACHED)
            });
            self.ai_mut().reached = reached;
        }
        if self.level().answers {
            self.dive_at_siege(&alive);
        }
        // (its ranged units step back from melee while reloading, `Wits::kite`; control.rs)
        self.tend_kiting(&alive);
        if alive.is_empty() {
            self.no_growth_after_giving_up(); // (all of it fell: it met more than it could take)
            self.ai_mut().attacking = false;
            self.ai_mut().notes.ended = Some(crate::world::WaveEnd::AllFell);
        } else if lost
            || left == 0
            || stalled
            || (!push && wave_size >= 4 && left * 10 < wave_size * self.level().give_up)
        {
            // Pull the survivors back instead of feeding them in one by one.
            let why = if lost || left == 0 || stalled {
                crate::world::WaveEnd::Quiet
            } else {
                crate::world::WaveEnd::GaveUp
            };
            self.ai_mut().notes.ended = Some(why);
            // (a regroup on a level that covers its mine: there, not its rally, `Diff::cover_mine`)
            let home = if why == crate::world::WaveEnd::GaveUp {
                self.start_cover(t).unwrap_or(rally)
            } else {
                rally
            };
            for a in alive {
                let ox = (self.rnd() - 0.5) * 120.0;
                let oy = (self.rnd() - 0.5) * 120.0;
                self.ai_move(Why::Fight, a, home.x + ox, home.y + oy);
            }
            self.no_growth_after_giving_up();
            // (it gave up: its survivors merge into the next wave, `Wits::regroup_wait`; control.rs)
            if why == crate::world::WaveEnd::GaveUp {
                self.start_regroup(t);
            }
            let ai = self.ai_mut();
            ai.attacking = false;
            ai.attackers = None;
            ai.last_wave = t;
        } else if !push && self.recalls(&alive) {
            // Recalled (`Diff::recall_at`): more enemy fighters in sight than it has left, home to its rally, and its next
            // wave returns bigger, with its heavy (`recall_wave`, `recall_needs`).
            self.ai_mut().notes.ended = Some(crate::world::WaveEnd::Outmatched);
            for a in alive {
                let ox = (self.rnd() - 0.5) * 120.0;
                let oy = (self.rnd() - 0.5) * 120.0;
                self.ai_move(Why::Fight, a, rally.x + ox, rally.y + oy);
            }
            let d = self.level();
            let ai = self.ai_mut();
            ai.attacking = false;
            ai.attackers = None;
            ai.staging = None;
            ai.last_wave = t;
            ai.recalled = Some(t);
            ai.wave = ai.wave.max(d.recall_wave);
            self.start_regroup(t);
        } else if !push
            && (self.level().retreat_any || self.passive_foe(t))
            && self.outmatched(&alive)
        {
            // Outmatched on contact with a passive foe: back to its rally, where its reserve and towers meet whoever chases it.
            self.ai_mut().notes.ended = Some(crate::world::WaveEnd::Outmatched);
            let home = self.start_cover(t).unwrap_or(rally);
            for a in alive {
                let ox = (self.rnd() - 0.5) * 120.0;
                let oy = (self.rnd() - 0.5) * 120.0;
                self.ai_move(Why::Fight, a, home.x + ox, home.y + oy);
            }
            self.no_growth_after_giving_up();
            self.start_regroup(t);
            let ai = self.ai_mut();
            ai.attacking = false;
            ai.attackers = None;
            ai.staging = None;
            ai.last_wave = t;
        } else if !push && !self.ai().stall && !self.at_cap(self.seat()) && self.turns_back(&alive)
        {
            // Before contact, it has seen more than it can take near its wave (`Wits::turn_back`): home to its rally,
            // where the wave joins the next instead of feeding a lost fight (wits.rs).
            self.ai_mut().notes.ended = Some(crate::world::WaveEnd::Outmatched);
            for a in alive {
                let ox = (self.rnd() - 0.5) * 120.0;
                let oy = (self.rnd() - 0.5) * 120.0;
                self.ai_move(Why::Fight, a, rally.x + ox, rally.y + oy);
            }
            self.no_growth_after_giving_up();
            self.start_regroup(t);
            let ai = self.ai_mut();
            ai.attacking = false;
            ai.attackers = None;
            ai.staging = None;
            ai.last_wave = t;
        } else if let Some((sx, sy, since)) = self.ai().staging {
            // Gathering: in together once most of the main body is at the staging point (or it waited long enough);
            // until then its idle units walk there.
            let prong = self.ai().prong.clone();
            let main: Vec<Id> = alive
                .iter()
                .copied()
                .filter(|a| !prong.contains(a))
                .collect();
            let near = main
                .iter()
                .filter(|&&a| dist(self.u(a).x, self.u(a).y, sx, sy) < STAGE_NEAR)
                .count();
            let gathered = near as f64 >= main.len() as f64 * STAGE_SHARE;
            // (with an ally still in, it also waits for an ally on its way out, `TeamPlay::rv_wait` at most; team.rs)
            let go = if self.has_ally(self.seat()) {
                let mine: f64 = main.iter().map(|&a| army_worth(self.u(a).kind)).sum();
                (gathered && self.allies_ready(sx, sy, mine))
                    || t - since > self.level().team.rv_wait.max(self.level().stage_wait)
            } else {
                gathered || t - since > self.level().stage_wait
            };
            if go {
                self.ai_mut().staging = None;
                for &a in &main {
                    let ox = (self.rnd() - 0.5) * 80.0;
                    let oy = (self.rnd() - 0.5) * 80.0;
                    // (its siege guns step and hold under fire, `Wits::siege_step`; control.rs)
                    if self.siege_holds(a) {
                        continue;
                    }
                    let (x, y) = self.siege_way(a, gx + ox, gy + oy);
                    self.ai_amove(Why::Fight, a, x, y);
                }
                self.ai_pace(&main);
            } else {
                for a in main {
                    let u = self.u(a);
                    if self.ai_task(a) == Task::Idle && dist(u.x, u.y, sx, sy) >= STAGE_NEAR {
                        let (x, y) = self.siege_way(a, sx, sy);
                        self.ai_amove(Why::Fight, a, x, y);
                    }
                }
            }
        } else if self.level().one_group && !self.guided {
            self.steer_one_group(&alive, (gx, gy));
        } else {
            let known: Vec<(Id, f64, f64)> =
                self.ai().known.iter().map(|k| (k.0, k.1, k.2)).collect();
            for a in alive {
                let u = self.unit(a).unwrap();
                if self.ai_task(a) != Task::Idle {
                    continue;
                }
                let (ux, uy) = (u.x, u.y);
                let best = known
                    .iter()
                    .filter(|k| self.bldg(k.0).is_some())
                    .min_by(|p, q| dist(ux, uy, p.1, p.2).total_cmp(&dist(ux, uy, q.1, q.2)));
                match best {
                    Some(&(b, bx, by)) if dist(ux, uy, bx, by) < 700.0 => {
                        self.ai_engage(Why::Fight, a, b)
                    }
                    Some(&(_, bx, by)) => {
                        let (x, y) = self.siege_way(a, bx, by);
                        self.ai_amove(Why::Fight, a, x, y);
                    }
                    // Nothing known left: the workers of the enemy's it sees (Dec 1: a few hid by their mine past the
                    // cap), else sweep the enemy's start, then the shard fields around it.
                    None => match self.nearest_seen_enemy(ux, uy) {
                        Some(o) => self.ai_engage(Why::Fight, a, o),
                        None => {
                            self.ai_amove(Why::Fight, a, gx, gy);
                        }
                    },
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::ai::Brain;
    use crate::data::*;
    use crate::map::{Id, MapKind, MapSize};
    use crate::path::Pt;
    use crate::world::{Task, World};

    /// Seat 1's AI with its wave of six Troopers out by the map's center and two at home, as four Troopers of
    /// another seat stand at its Core: the army phases' turn. Whether the wave was called home.
    fn raided(seats: usize, raider: u8) -> bool {
        let mut w = World::with_size(
            17,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &vec![&HUMANS; seats],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = 1;
        let (bx, by) = w.map.bases[1];
        let (hx, hy) = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
        let trooper =
            |w: &mut World, team: u8, x: f64, y: f64| w.make_unit(UnitKind::Trooper, team, x, y);
        let wave: Vec<Id> = (0..6)
            .map(|i| trooper(&mut w, 1, 1500.0 + i as f64 * 30.0, 1500.0))
            .collect();
        let home: Vec<Id> = (0..2)
            .map(|i| trooper(&mut w, 1, hx + 200.0, hy + i as f64 * 30.0))
            .collect();
        for i in 0..4 {
            trooper(&mut w, raider, hx + 100.0, hy + i as f64 * 30.0);
        }
        w.update_fog();
        let ai = w.ai_mut();
        ai.attacking = true;
        ai.attackers = Some(wave.clone());
        ai.wave_size = 6;
        ai.last_wave = 0.0;
        let my_b = w
            .bldgs
            .iter()
            .filter(|b| b.team == 1)
            .map(|b| b.id)
            .collect();
        let mut b = Brain {
            e: 1,
            t: 100.0,
            my_b,
            army: wave.iter().chain(&home).copied().collect(),
            rally: Pt { x: hx, y: hy },
            ..Brain::default()
        };
        w.ai_watch(&mut b);
        w.ai_army(&mut b);
        !w.ai().attacking
            && wave.iter().all(|&a| matches!(w.u(a).task, Task::AMove { x, y, .. } if (x - hx).abs() + (y - hy).abs() < 400.0))
    }

    /// Seat 1's AI at `level` on a 96x96 duel, ten Troopers at home and its wave ready by count and time (t 400, its
    /// last wave at 300): the world, its army and its brain. Its tuning is its level's without a home reserve or a
    /// retreat on contact (the scenes of those set their own: `ready_with`).
    /// Level `level`'s tuning for these scenes: Medium's with a passive foe after its 3 minutes, as they were written
    /// (Medium waits 10 since Dec 2, `Diff::passive_expand`).
    fn scene(level: usize) -> Diff {
        let d = DIFF[level];
        if level == 1 {
            Diff {
                passive_expand: 180.0,
                ..d
            }
        } else {
            d
        }
    }

    fn ready(level: usize) -> (World, Vec<Id>, Brain) {
        // (a margin of at most 1.3, the levels' before Nov 13: the scenes are about the mechanism; Easy's none)
        let plan = Diff {
            reserve: 0.0,
            retreat_below: 0.0,
            wave_margin: DIFF[level].wave_margin.min(1.3),
            ..scene(level)
        };
        ready_with(level, plan)
    }
    fn ready_with(level: usize, plan: Diff) -> (World, Vec<Id>, Brain) {
        let mut w = World::with_size(
            5,
            level,
            MapKind::Standard,
            MapSize::DEFAULT,
            0,
            &[&HUMANS, &HUMANS],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        assert!(w.set_ai_plans(&[None, Some(plan)]));
        w.ai_turn = 1;
        let (bx, by) = w.map.bases[1];
        let (hx, hy) = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
        let army: Vec<Id> = (0..10)
            .map(|i| {
                w.make_unit(
                    UnitKind::Trooper,
                    1,
                    hx + 60.0 + (i % 5) as f64 * 24.0,
                    hy + 80.0 + (i / 5) as f64 * 24.0,
                )
            })
            .collect();
        w.update_fog();
        let ai = w.ai_mut();
        ai.last_wave = 300.0;
        ai.rally = Some(Pt { x: hx, y: hy });
        let my_b = w
            .bldgs
            .iter()
            .filter(|b| b.team == 1)
            .map(|b| b.id)
            .collect();
        let b = Brain {
            e: 1,
            t: 400.0,
            my_b,
            army: army.clone(),
            rally: Pt { x: hx, y: hy },
            ..Brain::default()
        };
        (w, army, b)
    }
    /// A Trooper's worth, the unit of the scenes below.
    fn trooper() -> f64 {
        super::army_worth(UnitKind::Trooper)
    }

    #[test]
    fn a_wave_waits_for_strength_against_the_army_it_saw_and_goes_once_ahead() {
        // Ten Troopers against twelve seen: it waits (a margin of 1.3); against seven seen (10 >= 9.1) it goes.
        let (mut w, _, mut b) = ready(1);
        w.ai_mut().army_seen = (12.0 * trooper(), 390.0, 0.0);
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "ten against twelve: it waits");
        assert_eq!(w.ai().ready_since, Some(400.0), "ready since now");
        w.ai_mut().army_seen = (7.0 * trooper(), 395.0, 0.0);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "ten against seven: it goes");
        assert_eq!(w.ai().ready_since, None);
        // never seen anything: today's rules, it goes
        let (mut w, _, mut b) = ready(1);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "nothing ever seen: it goes");
        // full supply: all in, whatever it saw
        let (mut w, army, mut b) = ready(1);
        w.ai_mut().army_seen = (30.0 * trooper(), 399.0, 0.0);
        w.supply[1][0] = w.sup_max(1);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "full supply: all in");
        assert_eq!(
            w.ai().attackers.as_ref().unwrap().len(),
            army.len(),
            "with everything"
        );
    }

    #[test]
    fn a_stale_sighting_sends_a_unit_to_look_then_counts_the_foes_growth() {
        // Seven seen three minutes ago (stale): it sends one Trooper to the foe's base and waits.
        let (mut w, army, mut b) = ready(1);
        let worth_now: f64 = 10.0 * trooper();
        w.ai_mut().army_seen = (7.0 * trooper(), 400.0 - 180.0, worth_now - 4.0 * trooper());
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "stale: it looks first");
        let (looker, _) = w.ai().looking.expect("one unit out to look");
        assert!(army.contains(&looker));
        let (gx, gy) = w.attack_target();
        assert!(
            matches!(w.u(looker).task, Task::Move { x, y } if x == gx && y == gy),
            "to the foe's base"
        );
        // while it looks, no wave
        b.t = 430.0;
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "still looking");
        // it looked a minute and saw nothing new: it expects seven plus its own army's growth since (four): eleven,
        // and ten is not 1.3 times that
        b.t = 461.0;
        w.ai_army(&mut b);
        assert!(
            !w.ai().attacking,
            "expects the foe grew as it did: it waits"
        );
        // a fresh sighting of six: it goes
        w.ai_mut().army_seen = (6.0 * trooper(), 461.0, worth_now);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "seen fresh, and ahead: it goes");
        assert!(w.ai().looking.is_none());
    }

    #[test]
    fn with_a_fading_margin_or_a_long_wait_it_goes_anyway() {
        // The mechanisms kept for a plan (the levels use neither): the margin fading over three minutes, and all in
        // after four minutes without a wave.
        let plan = |fade: f64, all_in: f64| Diff {
            margin_fade: fade,
            all_in_after: all_in,
            reserve: 0.0,
            retreat_below: 0.0,
            wave_margin: 1.3,
            ..scene(1)
        };
        let (mut w, _, mut b) = ready(1);
        assert!(w.set_ai_plans(&[None, Some(plan(180.0, NEVER))]));
        w.ai_turn = 1;
        w.ai_mut().last_wave = 330.0;
        w.ai_mut().rally = Some(b.rally);
        w.ai_mut().army_seen = (9.0 * trooper(), 399.0, 0.0);
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "ten against 1.3 times nine: it waits");
        b.t = 550.0;
        w.ai_mut().army_seen = (9.0 * trooper(), 549.0, 0.0);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "the margin faded to 1.05");
        let (mut w, _, mut b) = ready(1);
        assert!(w.set_ai_plans(&[None, Some(plan(NEVER, 240.0))]));
        w.ai_turn = 1;
        w.ai_mut().rally = Some(b.rally);
        w.ai_mut().last_wave = 400.0 - 241.0;
        w.ai_mut().army_seen = (30.0 * trooper(), 399.0, 0.0);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "over four minutes without a wave: all in");
    }

    #[test]
    fn easy_keeps_todays_waves() {
        let (mut w, _, mut b) = ready(0);
        w.ai_mut().wave = 4;
        b.t = 500.0; // (past Easy's first wave, 8:00)
        w.ai_mut().army_seen = (30.0 * trooper(), 499.0, 0.0);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "Easy does not wait for strength");
        assert!(w.ai().staging.is_none(), "nor gather");
    }

    #[test]
    fn against_a_passive_foe_a_home_reserve_of_its_cheapest_fighters_stays_at_the_rally() {
        // Medium's reserve, a quarter of its army's worth, against a foe that has not come at it: of ten Troopers
        // (and a Rider, pricier), three Troopers stay home as the wave goes; the Rider goes with the wave.
        let (mut w, army, mut b) = ready_with(1, scene(1));
        let (hx, hy) = (b.rally.x, b.rally.y);
        let tank = w.make_unit(UnitKind::Rider, 1, hx + 60.0, hy + 140.0);
        b.army.push(tank);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "the wave goes");
        let reserve = w.ai().reserve.clone();
        let total = 10.0 * trooper() + super::army_worth(UnitKind::Rider);
        let held: f64 = reserve
            .iter()
            .map(|&a| super::army_worth(w.u(a).kind))
            .sum();
        assert!(
            held >= 0.25 * total && held - trooper() < 0.25 * total,
            "a quarter of its worth, no more than one unit over: {held} of {total}"
        );
        assert!(
            reserve.iter().all(|a| army.contains(a)),
            "Troopers, the cheapest"
        );
        let wave = w.ai().attackers.clone().unwrap();
        assert!(wave.contains(&tank), "the Rider goes");
        assert!(
            reserve.iter().all(|a| !wave.contains(a)),
            "the reserve stays out of it"
        );
        assert!(
            reserve
                .iter()
                .all(|&a| !matches!(w.u(a).task, Task::AMove { .. }))
        );
        // a reserve unit that wandered off walks back to the rally
        let r = reserve[0];
        (w.um(r).x, w.um(r).y) = (hx + 400.0, hy);
        b.t = 410.0;
        w.ai_army(&mut b);
        assert_eq!(w.ai().reserve[0], r, "the same units stay in it");
        assert!(
            matches!(w.u(r).task, Task::Move { x, .. } if (x - hx).abs() < 100.0),
            "back to the rally"
        );
        // at full supply everything goes: the next wave takes the reserve too
        let (mut w, army, mut b) = ready_with(1, scene(1));
        w.supply[1][0] = w.sup_max(1);
        w.ai_army(&mut b);
        assert!(w.ai().reserve.is_empty());
        assert_eq!(
            w.ai().attackers.as_ref().unwrap().len(),
            army.len(),
            "all in"
        );
        // a foe that came at its buildings lately is not passive: no reserve, everything goes
        let (mut w, army, mut b) = ready_with(1, scene(1));
        w.ai_mut().came_at = b.t - 10.0;
        w.ai_army(&mut b);
        assert!(
            w.ai().reserve.is_empty(),
            "no reserve against a foe that comes"
        );
        assert_eq!(w.ai().attackers.as_ref().unwrap().len(), army.len());
        // Easy keeps none
        let (mut w, _, mut b) = ready_with(0, DIFF[0]);
        w.ai_mut().wave = 4;
        w.ai_army(&mut b);
        assert!(w.ai().reserve.is_empty(), "Easy keeps no reserve");
    }

    #[test]
    fn an_outmatched_wave_pulls_back_to_its_rally_on_contact_with_a_passive_foe() {
        // A wave of ten Troopers out, with no reserve (to count only the wave): it meets what it sees near it. `came`:
        // the foe's armed units were at its buildings just before.
        let scene_with = |enemies: usize, came: bool, cover_mine: bool| {
            let (mut w, army, mut b) = ready_with(
                1,
                Diff {
                    reserve: 0.0,
                    cover_mine,
                    ..scene(1)
                },
            );
            w.ai_army(&mut b);
            assert!(w.ai().attacking);
            w.ai_mut().staging = None;
            // the wave halfway across, the foe's Troopers in front of it
            let (gx, gy) = w.attack_target();
            let (mx, my) = ((b.rally.x + gx) / 2.0, (b.rally.y + gy) / 2.0);
            for (i, &a) in army.iter().enumerate() {
                let u = w.um(a);
                (u.x, u.y) = (mx + (i % 5) as f64 * 20.0, my + (i / 5) as f64 * 20.0);
                u.task = Task::Idle;
            }
            for i in 0..enemies {
                w.make_unit(
                    UnitKind::Trooper,
                    0,
                    mx + 120.0 + (i % 5) as f64 * 20.0,
                    my + (i / 5) as f64 * 20.0,
                );
            }
            w.update_fog();
            b.t = 420.0;
            if came {
                w.ai_mut().came_at = 410.0;
            }
            w.ai_army(&mut b);
            (w, army, b)
        };
        let scene = |enemies: usize, came: bool| scene_with(enemies, came, false);
        // ten against seven: it fights on
        let (w, _, _) = scene(7, false);
        assert!(w.ai().attacking, "ahead: it fights on");
        // ten against fourteen: back to its rally, the wave over (the next waits its gap)
        let (w, army, b) = scene(14, false);
        assert!(!w.ai().attacking, "outmatched: it pulls back");
        assert_eq!(w.ai().last_wave, 420.0);
        for &a in &army {
            assert!(
                matches!(w.u(a).task, Task::Move { x, y } if crate::jsmath::dist(x, y, b.rally.x, b.rally.y) < 100.0),
                "to its rally"
            );
        }
        // a level that covers its mine (Medium, `Diff::cover_mine`): by its mine instead, until its next wave
        let (w, army, _) = scene_with(14, false, true);
        let p = w.cover_point().expect("a mine by its start");
        assert_eq!(w.ai().cover, Some(420.0));
        for &a in &army {
            assert!(
                matches!(w.u(a).task, Task::Move { x, y } if crate::jsmath::dist(x, y, p.x, p.y) < 100.0),
                "by its mine"
            );
        }
        // the same against a foe that has just come at its buildings: it fights on, as today
        let (w, _, _) = scene(14, true);
        assert!(w.ai().attacking, "not a passive foe: it fights on");
        // Easy never retreats (Stelian, Nov 14: `easy_does_not_retreat_its_wave_fights_to_the_last_unit`)
        assert!(!DIFF[0].retreat_any && DIFF[0].retreat_below == 0.0);
    }

    #[test]
    fn chasers_of_its_wave_home_do_not_make_the_foe_active() {
        // Its wave ended at 400; at 450 a foe's Trooper is at its buildings: a chaser (attacked, but the foe still
        // passive). At 600 another comes: the foe came.
        let (mut w, _, mut b) = ready(1);
        w.ai_mut().last_wave = 400.0;
        w.ai_mut().attacking = false;
        let (hx, hy) = (b.rally.x, b.rally.y);
        // (a foe's worker there first, lower in id order: it does not hide the Troopers)
        w.make_unit(UnitKind::Harvester, 0, hx - 40.0, hy);
        let chaser = w.make_unit(UnitKind::Trooper, 0, hx + 40.0, hy);
        w.update_fog();
        b.t = 450.0;
        w.ai_watch(&mut b);
        assert_eq!(w.ai().attacked_at, 450.0);
        assert_eq!(w.ai().came_at, 0.0, "a chaser");
        assert!(w.passive_foe(450.0));
        b.t = 600.0;
        w.ai_watch(&mut b);
        assert_eq!(w.ai().came_at, 600.0, "long after its wave: the foe came");
        assert!(!w.passive_foe(610.0));
        // while its wave is out (just launched), the foe at its buildings came too
        (w.ai_mut().attacking, w.ai_mut().last_wave) = (true, 610.0);
        b.t = 620.0;
        w.ai_watch(&mut b);
        assert_eq!(w.ai().came_at, 620.0, "its wave out: the foe came");
        assert!(w.unit(chaser).is_some());
    }

    #[test]
    fn a_wave_gathers_short_of_its_goal_and_goes_in_together() {
        let (mut w, army, mut b) = ready(1);
        w.ai_army(&mut b);
        assert!(w.ai().attacking);
        let (sx, sy, _) = w.ai().staging.expect("it gathers first");
        let (gx, gy) = w.attack_target();
        let back = crate::jsmath::dist(sx, sy, gx, gy) / TILE;
        assert!(
            (9.0..15.0).contains(&back),
            "about twelve tiles short of its goal: {back:.1}"
        );
        for &a in &army {
            let Task::AMove { x, y, .. } = w.u(a).task else {
                panic!("attack-moving")
            };
            assert!(
                crate::jsmath::dist(x, y, sx, sy) < 64.0,
                "to the staging point, not the goal"
            );
        }
        // half of it there: it waits
        for &a in army.iter().take(5) {
            let u = w.um(a);
            (u.x, u.y) = (sx, sy);
        }
        b.t = 410.0;
        w.ai_army(&mut b);
        assert!(w.ai().staging.is_some(), "half there: it waits");
        // most of it there: in together, at the goal
        for &a in army.iter().take(8) {
            let u = w.um(a);
            (u.x, u.y) = (sx, sy);
        }
        b.t = 415.0;
        w.ai_army(&mut b);
        assert!(w.ai().staging.is_none(), "most there: it goes in");
        for &a in &army {
            let Task::AMove { x, y, .. } = w.u(a).task else {
                panic!("attack-moving")
            };
            assert!(crate::jsmath::dist(x, y, gx, gy) < 64.0, "to the goal");
        }
        // a wave that never gathers goes in after its wait
        let (mut w, _, mut b) = ready(1);
        w.ai_army(&mut b);
        let since = w.ai().staging.unwrap().2;
        b.t = since + w.tuning(1).stage_wait + 1.0;
        w.ai_army(&mut b);
        assert!(w.ai().staging.is_none(), "it waited long enough");
    }

    #[test]
    fn a_wave_comes_home_when_another_enemy_raids_its_base() {
        assert!(
            raided(4, 3),
            "four seats: a neighbor raids while the wave is out at the foe"
        );
        assert!(raided(4, 1 + 1), "any enemy");
        // Two seats: a duel's waves meet on the way, and the rules stay as they were.
        assert!(!raided(2, 0), "two seats: the wave stays out");
    }

    #[test]
    fn a_wave_goes_for_the_foe_before_another_enemy() {
        // Four seats round a 96x96 map: seat 1's foe is its partner, seat 0. It knows seat 3's headquarters (across
        // the map) first and a Garrison of seat 0's: the Garrison is the goal; with only seat 3's known, seat 0's
        // start until that has been looked at, then seat 3's headquarters.
        let mut w = World::with_size(
            17,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS; 4],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = 1;
        assert_eq!(w.foe(), 0);
        let hq = |w: &World, s: u8| {
            w.bldgs
                .iter()
                .find(|b| b.team == s && b.kind.def().hq)
                .unwrap()
                .clone()
        };
        let far = hq(&w, 3);
        let (bx, by) = w.map.bases[0];
        let rax = w.make_building(BldgKind::Barracks, 0, bx + 6, by + 6, true);
        let r = w.bldg(rax).unwrap().clone();
        w.ai_mut().known = vec![(far.id, far.x, far.y, true, 3)];
        let start = (w.foe_base().0 * TILE, w.foe_base().1 * TILE);
        assert_eq!(
            w.attack_target(),
            start,
            "only another enemy's known: the foe's start, not yet looked at, first"
        );
        let (tx, ty) = w.map.tile_of(start.0, start.1);
        let i = w.map.idx(tx, ty);
        w.explored[1][i] = 1;
        assert_eq!(
            w.attack_target(),
            (far.x, far.y),
            "the foe's start looked at, nothing of it known: the other enemy"
        );
        w.ai_mut().known.push((rax, r.x, r.y, false, 0));
        assert_eq!(w.attack_target(), (r.x, r.y), "the foe's first");
    }

    #[test]
    fn the_scout_is_done_once_it_knows_its_foes_headquarters_not_another_enemys() {
        // Seat 1's scout on its way; it knows seat 3's headquarters (an ally may show it that): it scouts on. Seat 0's
        // (its foe's) known: back to work.
        let mut w = World::with_size(
            17,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS; 4],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = 1;
        let hq = |w: &World, s: u8| {
            let b = w
                .bldgs
                .iter()
                .find(|b| b.team == s && b.kind.def().hq)
                .unwrap();
            (b.id, b.x, b.y, true, s)
        };
        let harv: Vec<Id> = w
            .units
            .iter()
            .filter(|u| u.team == 1 && u.kind.def().worker)
            .map(|u| u.id)
            .collect();
        let s = harv[0];
        let (fx, fy) = w.foe_base();
        w.move_to(s, fx * TILE, fy * TILE);
        w.ai_mut().scout = Some(s);
        w.ai_mut().scouted = true;
        w.ai_mut().known = vec![hq(&w, 3)];
        w.tend_scout(&harv);
        assert_eq!(
            w.ai().scout,
            Some(s),
            "another enemy's headquarters: still scouting"
        );
        let foe = hq(&w, 0);
        w.ai_mut().known.push(foe);
        w.tend_scout(&harv);
        assert_eq!(w.ai().scout, None, "the foe's: done");
    }

    #[test]
    fn at_its_most_fighters_a_wave_goes_whatever_its_count() {
        // Easy's army cap is drawn as low as 8 (`Diff::army_max`): an army at its cap is as big as it gets, so its wave
        // goes whatever its count (an army of eight, three of them guards, waited for ever for a wave of six). Ten
        // Troopers, a wave of twelve wanted: with a cap of 20 it waits; with a cap of 10 it goes, its twelve or what it has.
        let go = |most: usize| {
            let plan = Diff {
                army_max: most,
                ..DIFF[0]
            };
            let (mut w, _, mut b) = ready_with(0, plan);
            w.ai_mut().wave = 12;
            b.t = 490.0;
            w.ai_army(&mut b);
            w.ai().attacking
        };
        assert!(!go(20), "short of its count, room to grow: it waits");
        assert!(go(10), "at its most: it goes");
    }

    #[test]
    fn easy_does_not_retreat_its_wave_fights_to_the_last_unit() {
        // Easy is clumsy (Stelian, Nov 13): its wave is its four, the rest stay home. It does not retreat (Stelian, Nov
        // 14: retreat is a strong level's skill): meeting a defense twice its worth it fights on, and with three of its
        // four fallen the last one fights on too (`Diff::give_up` 0, no `retreat_below`).
        let scene = |enemies: usize| {
            let (mut w, army, mut b) = ready_with(0, DIFF[0]);
            b.t = 490.0; // (past its first wave's 8:00)
            w.ai_army(&mut b);
            assert!(w.ai().attacking, "its first wave goes");
            let wave = w.ai().attackers.clone().unwrap();
            assert_eq!(wave.len(), 4, "four go");
            assert!(
                army.iter().filter(|a| !wave.contains(a)).count() == 6,
                "six stay home"
            );
            let (gx, gy) = w.attack_target();
            let (mx, my) = ((b.rally.x + gx) / 2.0, (b.rally.y + gy) / 2.0);
            for (i, &a) in wave.iter().enumerate() {
                let u = w.um(a);
                (u.x, u.y) = (mx + i as f64 * 20.0, my);
                u.task = Task::Idle;
            }
            for i in 0..enemies {
                w.make_unit(
                    UnitKind::Trooper,
                    0,
                    mx + 120.0 + (i % 5) as f64 * 20.0,
                    my + (i / 5) as f64 * 20.0,
                );
            }
            w.update_fog();
            b.t = 490.0;
            w.ai_army(&mut b);
            (w, wave, b)
        };
        let (w, _, _) = scene(2);
        assert!(w.ai().attacking, "four against two: it fights on");
        let (mut w, wave, mut b) = scene(8);
        assert!(w.ai().attacking, "four against eight: it fights on");
        w.units.retain(|u| !wave[..3].contains(&u.id));
        b.army.retain(|a| !wave[..3].contains(a));
        b.t = 495.0;
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "one of four left: it fights on");
        assert!(
            !matches!(w.u(wave[3]).task, Task::Move { x, y } if crate::jsmath::dist(x, y, b.rally.x, b.rally.y) < 100.0),
            "not sent home"
        );
        // Medium does pull back from a passive foe that outmatches it (`retreat_below`), and below four tenths of a wave
        assert!(DIFF[1].retreat_below > 0.0 && DIFF[1].give_up == 4);
    }

    #[test]
    fn the_tier_rises_with_the_clock_on_easy_and_medium() {
        // A level's tier (`Diff::tier_at`): Easy its line units from the start, its raiders, siege and Drones from the
        // time its style draws (10:00 here, its level's own), never its top tier (the Knight, the Android, the Rover) but
        // in Boom (`top_max`, below); Medium and Hard their top tier from 8:00; the sim's level 3 everything.
        use UnitKind::*;
        let at = |level: usize, t: f64, k: UnitKind| {
            let (mut w, _, _) = ready_with(level, DIFF[level]);
            w.time = t;
            w.level_allows(k)
        };
        assert!(at(0, 0.0, Trooper) && at(0, 0.0, Prism) && !at(0, 0.0, Umbra));
        assert!(!at(0, 590.0, Scythe) && at(0, 600.0, Scythe) && at(0, 600.0, SiegeTank));
        assert!(!at(0, 1800.0, Knight) && !at(0, 1800.0, Monolith));
        assert!(
            at(1, 0.0, Scythe)
                && !at(1, 470.0, Umbra)
                && at(1, 480.0, Umbra)
                && at(1, 480.0, Knight)
        );
        // (Hard, the menus' since Nov 13: its top tier from 8:00 as Medium's since Nov 18, 6:00 before; the sim's level 3
        // from the start)
        assert!(at(2, 0.0, Scythe) && !at(2, 470.0, Umbra) && at(2, 480.0, Knight));
        assert!(at(3, 0.0, Knight));
        // Easy's Boom: its top tier from 15:00, two units of it at most, queued ones counted (`Diff::top_max`).
        let boom = Diff {
            tier_at: [600.0, 900.0],
            top_max: 2,
            ..DIFF[0]
        };
        let (mut w, _, _) = ready_with(0, boom);
        w.time = 890.0;
        assert!(!w.level_allows(Knight));
        w.time = 900.0;
        assert!(w.level_allows(Knight) && w.level_allows(Rider));
        w.make_unit(Knight, ENEMY, 800.0, 800.0);
        let hq = w.bldgs.iter().position(|b| b.team == ENEMY).unwrap();
        w.bldgs[hq].queue.push(crate::world::QueuedUnit {
            kind: Knight,
            paid: Knight.def().cost,
        }); // (queued: counted, whatever trains it)
        assert!(
            !w.level_allows(Knight) && !w.level_allows(Monolith),
            "two at most"
        );
        assert!(w.level_allows(Rider), "its mid tier still");
    }

    #[test]
    fn a_wave_prefers_production_to_a_lone_forward_depot() {
        // The AI knows a forward Depot first and a Garrison second, not the headquarters: the Garrison is the goal.
        let mut w = World::new(17, 1);
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        let depot = w.make_building(BldgKind::Depot, PLAYER, 40, 20, true);
        let rax = w.make_building(BldgKind::Barracks, PLAYER, 12, 40, true);
        w.ai_turn = ENEMY;
        let (d, r) = (w.bldg(depot).unwrap().clone(), w.bldg(rax).unwrap().clone());
        w.ai_mut().known = vec![(depot, d.x, d.y, false, 0), (rax, r.x, r.y, false, 0)];
        assert_eq!(w.attack_target(), (r.x, r.y));
        // With its headquarters known, that comes first.
        let core = w
            .bldgs
            .iter()
            .find(|b| b.team == PLAYER && b.kind == BldgKind::Core)
            .unwrap()
            .clone();
        w.ai_mut().known.push((core.id, core.x, core.y, true, 0));
        assert_eq!(w.attack_target(), (core.x, core.y));
    }

    #[test]
    fn raiders_with_no_worker_in_sight_go_for_a_known_market_out_in_the_open() {
        // The player's Market out past its base (Markets go up in bases, but one may stand anywhere), known to the
        // AI; its raiders see no worker: they attack the Market. A worker in sight comes first.
        let mut w = World::new(17, 1);
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        let (bx, by) = w.map.bases[PLAYER as usize];
        let core = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
        let far = (14..20)
            .flat_map(|r| (0..32).map(move |a| (r, a)))
            .map(|(r, a)| {
                let ang = a as f64 / 32.0 * std::f64::consts::TAU;
                (
                    (bx as f64 + 2.0 + ang.cos() * r as f64) as i32,
                    (by as f64 + 2.0 + ang.sin() * r as f64) as i32,
                )
            })
            .find(|&(tx, ty)| {
                w.can_place(BldgKind::Extractor, tx, ty, PLAYER) || {
                    let (x, y) = (tx, ty);
                    w.map.in_map(x + 1, y + 1)
                        && (0..2).all(|dy| (0..2).all(|dx| !w.map.blocked(x + dx, y + dy)))
                }
            })
            .expect("open ground out past the base");
        let market = w.make_building(BldgKind::Extractor, PLAYER, far.0, far.1, true);
        let p = w.bldg(market).unwrap().clone();
        assert!(
            (p.x - core.0).hypot(p.y - core.1) > 12.0 * TILE,
            "the Market stands out in the open"
        );
        w.ai_turn = ENEMY;
        let raiders: Vec<Id> = (0..2)
            .map(|i| w.make_unit(UnitKind::Rider, ENEMY, p.x + 200.0, p.y + 30.0 * i as f64))
            .collect();
        w.update_fog();
        w.ai_mut().known = vec![(market, p.x, p.y, false, PLAYER)];
        let rally = Pt { x: p.x, y: p.y };
        w.tend_raiders(&raiders, rally);
        for &r in &raiders {
            assert!(
                matches!(w.unit(r).unwrap().task, Task::Attack { target, .. } if target == market),
                "raider {r} goes for the Market: {:?}",
                w.unit(r).unwrap().task
            );
        }
        // A worker it sees comes first.
        let worker = w.make_unit(UnitKind::Harvester, PLAYER, p.x + 150.0, p.y);
        w.update_fog();
        w.tend_raiders(&raiders, rally);
        assert!(
            matches!(w.unit(raiders[0]).unwrap().task, Task::Attack { target, .. } if target == worker),
            "the worker first"
        );
    }

    #[test]
    fn a_big_wave_sends_a_third_at_a_known_expansion_from_hard_up() {
        for (diff, third) in [(0, 0), (1, 0), (2, 3), (3, 3)] {
            let mut w = World::new(17, diff);
            w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
            w.ai_turn = ENEMY;
            let core = w
                .bldgs
                .iter()
                .find(|b| b.team == PLAYER && b.kind.def().hq)
                .unwrap()
                .clone();
            let exp = w.make_building(BldgKind::Core, PLAYER, 30, 30, true);
            let e = w.bldg(exp).unwrap().clone();
            w.ai_mut().known = vec![(core.id, core.x, core.y, true, 0), (exp, e.x, e.y, true, 0)];
            w.ai_mut().wave = 3;
            let b = w.map.bases[ENEMY as usize];
            let army: Vec<Id> = (0..9)
                .map(|i| {
                    w.make_unit(
                        UnitKind::Trooper,
                        ENEMY,
                        (b.0 as f64 + 6.0) * 32.0 + i as f64 * 20.0,
                        (b.1 as f64 + 6.0) * 32.0,
                    )
                })
                .collect();
            w.ai_launch_wave(&army, 1000.0, (core.x, core.y));
            let to_exp = army
            .iter()
            .filter(|&&a| matches!(w.u(a).task, Task::AMove { x, y, .. } if ((x - e.x).powi(2) + (y - e.y).powi(2)).sqrt() < 100.0))
            .count();
            assert_eq!(
                to_exp, third,
                "a third to the expansion (none on Medium): diff {diff}"
            );
        }
    }

    #[test]
    fn three_units_stay_home_at_its_expansion() {
        let mut w = World::new(17, 1);
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = ENEMY;
        let b = w.map.bases[ENEMY as usize];
        let (ex, ey) = if b.0 > 30 {
            (b.0 - 18, b.1)
        } else {
            (b.0 + 18, b.1)
        };
        w.make_building(BldgKind::Core, ENEMY, ex, ey.clamp(4, 56), true);
        let mut army: Vec<Id> = (0..6)
            .map(|i| {
                w.make_unit(
                    UnitKind::Trooper,
                    ENEMY,
                    (b.0 as f64 + 4.0) * 32.0 + i as f64 * 20.0,
                    (b.1 as f64 + 4.0) * 32.0,
                )
            })
            .collect();
        // A Rider right by the expansion is still not a guard (it raids).
        let (exx, exy) = (
            (ex as f64 + 2.0) * 32.0,
            (ey.clamp(4, 56) as f64 + 2.0) * 32.0,
        );
        let raider = w.make_unit(UnitKind::Rider, ENEMY, exx + 40.0, exy);
        army.push(raider);
        let rest = w.tend_guards(army.clone());
        assert_eq!(rest.len(), 4);
        assert_eq!(w.ai().guards.len(), 3);
        assert!(
            !w.ai().guards.contains(&raider) && rest.contains(&raider),
            "not the Rider"
        );
        // Kept, not re-picked, on the next turn.
        let again = w.tend_guards(army.clone());
        assert_eq!(again, rest);
    }

    #[test]
    fn what_it_expects_of_the_foe_falls_with_the_units_it_saw() {
        // (found in the 2v2's 90-minute games: a defender that wiped a wave out at home still expected that wave, and
        // waited for a margin over it that it never reached) Six enemy Guards in sight at its base: it expects them; they
        // fall, and on its next look it expects nothing of them.
        let (mut w, _, mut b) = ready(1);
        let (hx, hy) = (b.rally.x, b.rally.y);
        let foes: Vec<Id> = (0..6)
            .map(|i| w.make_unit(UnitKind::Trooper, 0, hx + 120.0 + i as f64 * 20.0, hy))
            .collect();
        w.update_fog();
        w.ai_watch(&mut b);
        assert_eq!(w.ai().army_seen.0, 6.0 * trooper(), "it saw six Guards");
        for &f in &foes[..4] {
            w.units.retain(|u| u.id != f);
        }
        w.update_fog();
        w.ai_watch(&mut b);
        assert_eq!(w.ai().army_seen.0, 2.0 * trooper(), "two of them left");
    }

    #[test]
    fn a_wave_short_of_its_count_goes_when_it_crushes_what_the_foe_has() {
        // (found in the lab: Medium sat on fourteen fighters for six minutes, its reserve and guards keeping the wave
        // short of its count, while its foe had one Sellsword) Ten Troopers where the wave wants twenty: they wait
        // against a foe seen with five, and go against one seen with one (three times its worth and more).
        let plan = Diff {
            wave: 20,
            reserve: 0.0,
            retreat_below: 0.0,
            ..scene(1)
        };
        for (seen, goes) in [(5.0, false), (1.0, true)] {
            let (mut w, _, mut b) = ready_with(1, plan);
            w.ai_mut().wave = 20;
            w.ai_mut().army_seen = (seen * trooper(), 395.0, 10.0 * trooper());
            w.ai_army(&mut b);
            assert_eq!(w.ai().attacking, goes, "against {seen} seen");
        }
    }

    #[test]
    fn a_wave_quiet_for_a_minute_and_a_half_is_over() {
        // (found in the lab: a wave of two left standing short of the foe's base for eight minutes kept a winning army
        // at home) A wave out two minutes whose units have neither fired nor been hit for 90 s comes home.
        let (mut w, army, mut b) = ready(1);
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "the wave goes");
        w.time = 400.0 + 120.0;
        b.t = w.time;
        for &a in &army {
            let u = w.um(a);
            u.cd = -100.0;
            u.struck = -1000.0;
        }
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "over");
    }

    #[test]
    fn easy_finishes_only_late_and_once_a_wave_has_reached_the_foe() {
        // Finishing (`Diff::finish_from`) lifts Easy's army cap: not before its time, and not before a wave of its has
        // reached the foe (a newcomer first hit at 25:00 met three units on main, and thirteen once it finished).
        let plan = Diff {
            army_max: 2,
            finish_from: 1200.0,
            ..DIFF[0]
        };
        let (mut w, _, _) = ready_with(0, plan);
        for (t, reached, finishing) in [
            (1199.0, true, false),
            (1300.0, false, false),
            (1300.0, true, true),
        ] {
            w.time = t;
            w.ai_mut().reached = reached;
            assert_eq!(w.finishing(1), finishing, "at {t}, reached {reached}");
            assert_eq!(
                w.army_full(1),
                !finishing,
                "its cap, at {t}, reached {reached}"
            );
        }
        assert_eq!(DIFF[1].finish_from, NEVER, "Easy's alone");
    }

    #[test]
    fn easy_s_waves_grow_by_one_after_12_00_and_a_hit_still_clumsy() {
        // Stelian, Nov 13: after 12:00 Easy's waves grow slowly from three or four, still clumsy (just their size) and
        // quick to give up, never its whole army. A wave that gives up does not grow the next before 12:00, nor after it
        // until a wave has reached the foe; then it does, by one.
        let (mut w, _, _) = ready_with(0, DIFF[0]);
        for (t, reached, grows) in [
            (700.0, true, false),
            (800.0, false, false),
            (800.0, true, true),
        ] {
            w.time = t;
            w.ai_mut().reached = reached;
            w.ai_mut().wave = 5; // (its launch grew it from 4)
            w.no_growth_after_giving_up();
            assert_eq!(
                w.ai().wave,
                if grows { 5 } else { 4 },
                "at {t}, reached {reached}"
            );
        }
        let d = w.level();
        assert!(
            d.wave_only && !d.retreat_any && d.give_up == 0,
            "still clumsy past 12:00, and never retreating"
        );
    }

    /// Seat 1's AI at `level` on a 96x96 map with a wave out by the map's center: two Guards, a Knight and an Archer,
    /// its Balloon at home, and seat 0's Cannon six tiles past the wave, in sight. The army phases' turn at 20:00; the
    /// world, the wave (Guards, Knight, Archer), the Balloon and the Cannon.
    fn wave_near_a_cannon(level: usize) -> (World, Vec<Id>, Id, Id) {
        let mut w = World::with_size(
            9,
            level,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS, &HUMANS],
        );
        w.set_ai_instant(true); // (the scene is about what it decides: carried out at once)
        w.ai_turn = 1;
        let (bx, by) = w.map.bases[1];
        let (hx, hy) = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
        let (cx, cy) = (48.0 * TILE, 48.0 * TILE);
        let wave: Vec<Id> = [
            UnitKind::Trooper,
            UnitKind::Trooper,
            UnitKind::Knight,
            UnitKind::Lancer,
        ]
        .iter()
        .enumerate()
        .map(|(i, &k)| w.make_unit(k, 1, cx + i as f64 * 20.0, cy))
        .collect();
        let balloon = w.make_unit(UnitKind::Observer, 1, hx + 60.0, hy + 60.0);
        let cannon = w.make_unit(UnitKind::SiegeTank, 0, cx + 30.0, cy - 6.0 * TILE);
        w.update_fog();
        w.time = 1200.0;
        let ai = w.ai_mut();
        ai.attacking = true;
        ai.attackers = Some(wave.clone());
        ai.wave_size = wave.len();
        ai.last_wave = 1190.0;
        ai.razed = (0, 1190.0); // (not a stalled game: it razed a building just now)
        ai.rally = Some(Pt { x: hx, y: hy });
        (w, wave, balloon, cannon)
    }

    fn army_turn(w: &mut World, army: &[Id]) {
        let (bx, by) = w.map.bases[1];
        let (hx, hy) = ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE);
        let my_b = w
            .bldgs
            .iter()
            .filter(|b| b.team == 1)
            .map(|b| b.id)
            .collect();
        let mut b = Brain {
            e: 1,
            t: w.time,
            my_b,
            army: army.to_vec(),
            rally: Pt { x: hx, y: hy },
            ..Brain::default()
        };
        w.ai_army(&mut b);
    }

    #[test]
    fn a_wave_s_melee_and_its_knight_go_for_a_cannon_they_see_on_a_level_that_adapts() {
        // The PM, Nov 13 (games that grind): the Cannons that shelled its waves from past their sight killed most of
        // them, and nothing went for the guns. On a level that adapts, its melee units and its dive unit go for the
        // nearest siege gun it sees within 14 tiles (inside its blind ring it cannot answer them); its Archer does not.
        let (mut w, wave, balloon, cannon) = wave_near_a_cannon(1);
        let army: Vec<Id> = wave.iter().copied().chain([balloon]).collect();
        army_turn(&mut w, &army);
        let on_gun = |w: &World, a: Id| matches!(w.u(a).task, Task::Attack { target, .. } if target == cannon);
        for &a in &wave[..3] {
            assert!(on_gun(&w, a), "{:?} goes for the Cannon", w.u(a).kind);
        }
        assert!(!on_gun(&w, wave[3]), "its Archer keeps to the wave");
        // Easy does not adapt by kind: its wave is one group (`Diff::one_group`), all of it at the one defender it sees,
        // its Archer too, never melee off one way and the rest another.
        let (mut w, wave, balloon, cannon) = wave_near_a_cannon(0);
        let army: Vec<Id> = wave.iter().copied().chain([balloon]).collect();
        army_turn(&mut w, &army);
        assert!(
            wave.iter()
                .all(|&a| matches!(w.u(a).task, Task::Attack { target, .. } if target == cannon)),
            "Easy's wave goes at what it sees together"
        );
    }

    #[test]
    fn its_balloon_flies_over_its_wave_on_a_level_that_adapts() {
        // Its scout (the Balloon, 12 tiles of sight) flies over its wave out, to the unit nearest the goal: the wave sees
        // the guns that shell it from past their own sight (a Cannon's 11 tiles). Easy's stays home.
        let (mut w, wave, balloon, _) = wave_near_a_cannon(1);
        let army: Vec<Id> = wave.iter().copied().chain([balloon]).collect();
        army_turn(&mut w, &army);
        let near_wave = |w: &World| match w.u(balloon).task {
            Task::Move { x, y, .. } => wave
                .iter()
                .any(|&a| (w.u(a).x - x).abs() + (w.u(a).y - y).abs() < 2.0 * TILE),
            _ => false,
        };
        assert!(
            near_wave(&w),
            "the Balloon flies to its wave: {:?}",
            w.u(balloon).task
        );
        let (mut w, wave, balloon, _) = wave_near_a_cannon(0);
        let army: Vec<Id> = wave.iter().copied().chain([balloon]).collect();
        army_turn(&mut w, &army);
        assert!(!near_wave(&w), "Easy's Balloon stays home");
    }

    #[test]
    fn a_stalled_game_masses_for_three_minutes_then_pushes_and_fights_to_the_last_unit() {
        // The PM, Nov 13 (games that grind): past 15:00, with nothing razed by its side for five minutes, its next
        // wave waits up to three minutes to fill its army to the cap (it is far from it here), then goes all in and
        // does not give up at 40%.
        let (mut w, army, mut b) = ready(1);
        let ai = w.ai_mut();
        ai.last_wave = 800.0;
        ai.razed = (0, 600.0); // (its last building razed at 10:00: stalled since 15:00)
        ai.army_seen = (6.0 * trooper(), 990.0, 0.0); // (a foe that stands with an army)
        w.time = 1000.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(w.ai().stall, "stalled");
        assert!(!w.ai().attacking, "it masses first");
        w.time = 900.0 + super::STALL_HOLD + 10.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(w.ai().attacking && w.ai().push, "then it pushes");
        // Seven of its ten fall: a wave pulls back below 40%; the push fights on.
        for &a in &army[..7] {
            w.kill(a, Some(0));
        }
        b.army = army[7..].to_vec();
        w.time += 20.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "the push fights to its last unit");
        // Easy never stalls: its wave goes at once.
        let (mut w, _, mut b) = ready(0);
        w.ai_mut().last_wave = 800.0;
        w.ai_mut().army_seen = (6.0 * trooper(), 990.0, 0.0);
        w.time = 1000.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(!w.ai().stall && w.ai().attacking, "Easy goes as ever");
        // Nor against a foe with no army in sight (an idle one, one it crushed): it hunts what is left at once.
        let (mut w, _, mut b) = ready(1);
        let ai = w.ai_mut();
        ai.last_wave = 800.0;
        ai.razed = (0, 600.0);
        w.time = 1000.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(
            !w.ai().stall && w.ai().attacking,
            "no stall without a foe's army"
        );
    }

    #[test]
    fn hard_s_stalled_push_takes_everything_and_goes_short_of_its_count() {
        // The PM, Nov 15 (Hard against Medium must end): Hard's push goes once its hold is up with what it has, half its
        // count at least (the Expedition's Hard sat thirteen minutes on a wave short of its count), and a stall comes
        // after three minutes without razing, not five. Medium's waits for its count as ever.
        for level in [1, 2] {
            let (mut w, _, mut b) = ready(level);
            let ai = w.ai_mut();
            ai.last_wave = 800.0;
            ai.wave = 16; // (ten at home: short of its count, more than half of it)
            ai.razed = (0, 1000.0 - 200.0); // (its last building razed 3:20 ago)
            ai.army_seen = (6.0 * trooper(), 990.0, 0.0);
            w.time = 1000.0;
            b.t = w.time;
            w.ai_army(&mut b);
            assert_eq!(
                w.ai().stall,
                level == 2,
                "level {level}: stalled after three minutes on Hard"
            );
            w.time = 1000.0 + super::STALL_HOLD + 10.0;
            b.t = w.time;
            w.ai_army(&mut b);
            assert_eq!(
                w.ai().attacking,
                level == 2,
                "level {level}: Hard pushes short of its count, Medium waits"
            );
            if level == 2 {
                assert!(w.ai().push, "and fights to its last unit");
            }
        }
        // Its home reserve goes too: against a passive foe the reserve stays home, but not in Hard's push.
        let plan = |level: usize| Diff {
            reserve: 0.25,
            retreat_below: 0.0,
            ..DIFF[level]
        };
        let (mut w, _, mut b) = ready_with(2, plan(2));
        let ai = w.ai_mut();
        ai.last_wave = 800.0;
        ai.came_at = 0.0; // (a passive foe)
        ai.army_seen = (6.0 * trooper(), 990.0, 0.0);
        w.time = 1000.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(
            w.ai().stall && w.ai().reserve.is_empty(),
            "Hard's push keeps no reserve"
        );
        let (mut w, _, mut b) = ready_with(1, plan(1));
        let ai = w.ai_mut();
        ai.last_wave = 800.0;
        ai.came_at = 0.0;
        ai.army_seen = (6.0 * trooper(), 990.0, 0.0);
        w.time = 1000.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(
            w.ai().stall && !w.ai().reserve.is_empty(),
            "Medium's keeps its reserve"
        );
    }

    #[test]
    fn late_in_the_game_no_reserve_stays_home_against_a_beaten_foe() {
        // Nov 17 (Medium's games past the 30-minute cap): a foe with no army to come at it is passive, so a quarter of a
        // winning army stayed home while a few units hunted the foe's rebuilt Castles, and the game ran out the clock.
        // From its stalled game's `Diff::stall_from` on (15:00 here), with its whole army `CRUSH` times what it expects
        // of the foe's (none seen), the reserve goes too; before then it keeps its reserve as ever.
        let plan = Diff {
            reserve: 0.25,
            retreat_below: 0.0,
            ..scene(1)
        };
        assert_eq!(plan.stall_from, 900.0);
        for (t, kept) in [(800.0, true), (1000.0, false)] {
            let (mut w, _, mut b) = ready_with(1, plan);
            let ai = w.ai_mut();
            ai.came_at = 0.0; // (a passive foe)
            ai.wave = 7;
            ai.army_seen = (0.0, t - 10.0, 0.0); // (its army just seen: nothing)
            w.time = t;
            b.t = t;
            w.ai_army(&mut b);
            assert_eq!(
                !w.ai().reserve.is_empty(),
                kept,
                "at {t} s against a beaten foe: reserve kept {kept}"
            );
            assert!(w.ai().attacking, "at {t} s its wave goes for what is left");
        }
        // Late, against a foe that still has an army worth a third of its own or more, the reserve stays home.
        let (mut w, _, mut b) = ready_with(1, plan);
        let ai = w.ai_mut();
        ai.came_at = 0.0;
        ai.wave = 7;
        ai.army_seen = (4.0 * trooper(), 990.0, 0.0);
        w.time = 1000.0;
        b.t = w.time;
        w.ai_army(&mut b);
        assert!(!w.ai().reserve.is_empty(), "not a beaten foe: reserve kept");
    }

    #[test]
    fn the_reserve_alone_never_keeps_a_wave_short_of_its_count() {
        // Two passive Kingdoms each kept a quarter of their army home, so each wave stayed short of its count and
        // neither came for six minutes. With its army at its count but for the reserve, the reserve goes too.
        let plan = Diff {
            reserve: 0.25,
            retreat_below: 0.0,
            ..scene(1)
        };
        for (wave, kept) in [(7, true), (10, false), (11, true)] {
            let (mut w, _, mut b) = ready_with(1, plan);
            let ai = w.ai_mut();
            ai.last_wave = 300.0;
            ai.came_at = 0.0; // (a passive foe)
            ai.wave = wave;
            w.ai_army(&mut b);
            assert_eq!(
                !w.ai().reserve.is_empty(),
                kept,
                "ten at home and a wave of {wave}: reserve kept {kept}"
            );
        }
    }

    #[test]
    fn a_stalled_game_s_push_does_not_leave_while_the_foe_is_at_its_buildings() {
        // Its army meets an enemy at its buildings at home (its towers and siege beside it), and pushes after.
        let (mut w, _, mut b) = ready(1);
        let ai = w.ai_mut();
        ai.last_wave = 800.0;
        ai.razed = (0, 600.0);
        ai.army_seen = (6.0 * trooper(), 990.0, 0.0);
        w.time = 900.0 + super::STALL_HOLD + 10.0;
        b.t = w.time;
        let intruder = w.make_unit(UnitKind::Trooper, 0, b.rally.x + 40.0, b.rally.y + 40.0);
        b.intruder = Some(intruder);
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "it defends first");
        w.kill(intruder, Some(1));
        b.intruder = None;
        b.army.retain(|&a| w.unit(a).is_some());
        w.ai_army(&mut b);
        assert!(w.ai().attacking, "then it pushes");
    }
}
