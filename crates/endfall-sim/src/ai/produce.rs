//! The AI's production: the right unit from each factory, what it holds back for its next building and a capital
//! unit, rally points.

use super::*;

/// Game times (s) after which the AI wants its first and second capital unit.
const CAPITAL_AT: [f64; 2] = [450.0, 660.0];
/// Enemy siege units seen at once from which a level that adapts answers them (`World::siege_answered`).
pub(crate) const SIEGE_SEEN: usize = 2;
/// The escorts an opening built on its gate hires before it saves for its Portal (`World::escorts_due`).
const GATE_ESCORTS: usize = 5;

impl World {
    pub(crate) fn unit_and_queue_count(&self, e: u8, k: UnitKind) -> usize {
        self.units
            .iter()
            .filter(|u| u.team == e && u.kind == k)
            .count()
            + self
                .bldgs
                .iter()
                .filter(|b| b.team == e)
                .flat_map(|b| b.queued_kinds())
                .filter(|&&q| q == k)
                .count()
    }

    /// Production: the right unit from each building, rally points, nothing while saving.
    pub(crate) fn ai_produce(&mut self, brain: &mut Brain) {
        let Brain {
            e,
            t,
            my_b,
            enemy_air,
            rally,
            saving,
            want,
            ..
        } = brain.clone();
        // Production. The main factory answers enemy flyers (as far as the AI knows) with its anti-air (Archers,
        // Sellswords); the Kingdom's Workshop, once the Forge stands, answers them with Ballistas (then the Barracks
        // bring only half the answer in Archers); each factory mixes in what the side's mix calls for (`AiScript::mix`).
        let mine =
            |w: &World, k: UnitKind| w.unit_and_queue_count(e, k) + w.ai_queuing(e, &|q| q == k);
        // A capital unit due: the other factories keep its price back too, or the army spends every coin and the
        // giant never comes. What is held back (for it, and for the building the build order wants next) only
        // counts against a unit for the resources that unit spends.
        let capital_due = self.capital_due(e, &my_b, t);
        // (its tech building, a 300-gold bet since the arc: half its price held, so its line keeps training while it
        // saves for it; UPDATE 7)
        let tech = self.factions[e as usize].ai.tech;
        let held = {
            let r = want.map_or([0, 0], |w| {
                let c = w.def().cost;
                // (its tech building: half its price held; the Portal of an opening built on its gate, `Diff::gate_first`:
                // nothing held until its escorts are hired, `escorts_due`, then all of it)
                if self.level().gate_first && Some(w) == self.factions[e as usize].ai.tech2 {
                    if self.escorts_due(e) { [0, 0] } else { c }
                } else if w == tech {
                    let line = self.unit_cost(e, self.ai_line(e));
                    // (its level's share, `Diff::tech_hold`, ramped up since it came due, `Diff::tech_ramp`; more for a
                    // building an alarm wants, `Answer::tech_hold`)
                    let base = self.tech_share(e);
                    let share = self
                        .answer_building(e, &my_b)
                        .filter(|&(b, _)| b == w)
                        .map_or(base, |(_, h)| h.max(base));
                    tech_hold(
                        c,
                        line,
                        self.factions[e as usize].ai.tech_before_line,
                        share,
                    )
                } else {
                    c
                }
            });
            let k = capital_due.map_or([0, 0], |k| self.unit_cost(e, k));
            // (and a share of its natural's price, due by its crew: `Spend::natural_hold`, spend.rs)
            [r[0] + k[0] + brain.natural_hold, r[1] + k[1]]
        };
        let need = |c: [i32; 2]| [0, 1].map(|i| c[i] + if c[i] > 0 { held[i] } else { 0 });
        // The gate's elite (the arc: the Expedition's Portal, its Android or Rover): while its Portal stands idle with an
        // Uplink open, the other factories hold an elite's price back, or the posts spend every coin first each turn and
        // the Portal never trains (`gate_hold`).
        // (none held for its Portal's elite while it is behind on army on a level that covers its mine, Medium: its
        // fighters first, `behind_on_army`)
        let gate = if self.level().cover_mine && self.behind_on_army(e, t) {
            0
        } else {
            self.gate_hold(e, &my_b)
        };
        let gate_hold = gate + self.siege_hold(e, &my_b, t) + self.dive_hold(e, &my_b, t);
        // (its Uplink's price is held as the build order's `want`, `held` above: its next building whenever it is due)
        // Its elite due (the Expedition's Portal and its Android): the other factories keep its places free, or the
        // cheaper machines fill the grid every round and the Portal is never raised or never trains.
        let reserve = self.elite_reserve(e, &my_b, t);
        let tech2 = self.factions[e as usize].ai.tech2;
        // Its scout (`AiScript::scout`, the Balloon): one, from the factory that trains it, nothing held back from it.
        let mut wanted_scout = self.factions[e as usize]
            .ai
            .scout
            .filter(|&k| self.level_allows(k) && mine(self, k) == 0);
        // Enemy flyers: two answers per flyer seen, counted with those queued (`AiScript::answer_weight`). The heavier
        // answer once a finished building of ours with room in its queue can train it (its requirement standing); then
        // the cheap one only to half the answer (a vehicle bay full of tanks leaves it all to the cheap one).
        let script = &self.factions[e as usize].ai;
        let heavy_aa = script.heavy_anti_air.filter(|&k| {
            k.def()
                .req
                .is_none_or(|r| self.ai_count(&my_b, true, r) >= 1)
                && my_b
                    .iter()
                    .filter_map(|&id| self.bldg(id))
                    .any(|b| b.done && b.queue.len() < 2 && b.kind.def().trains.contains(&k))
        });
        let answers = |w: &World| {
            let s = &w.factions[e as usize].ai;
            mine(w, s.anti_air)
                + s.heavy_anti_air
                    .map_or(0, |k| s.answer_weight(k) * mine(w, k))
                + s.also_anti_air.iter().map(|&k| mine(w, k)).sum::<usize>()
        };
        let cheap_cap = if heavy_aa.is_some() {
            enemy_air
        } else {
            enemy_air * 2
        };
        // Supply tight: the specialists' factories (the second tech building, the Expedition's Portal and its elite,
        // first; then the air factory and the vehicle bay) take the free places before the barracks, else several
        // barracks (or the air factory's cheaper machines) fill them every round and a specialist that is due never
        // fits. With room to spare, every factory in building order as ever.
        let order: Vec<Id> = {
            // (the places the specialists take: population, or the Expedition's grid)
            let room = self.room(e);
            let s = &self.factions[e as usize].ai;
            let rank = |id: &Id| match self.bldg(*id) {
                Some(b) if s.tech2 == Some(b.kind) => 0,
                Some(b) if b.kind == s.air || s.heavy == Some(b.kind) => 1,
                _ => 2,
            };
            let mut order = my_b.clone();
            if room < self.places(e, SUPPLY_TIGHT) {
                order.sort_by_key(rank); // (stable: building order within each rank)
            }
            order
        };
        // (a plan's dare: with its line unit dared away, the mix counts its barracks' substitute as its line, and a raider
        // dared away counts as its raiders all out)
        // (its line unit: its tuning's, `Diff::line`, else its people's)
        let (line, raiders_out) = {
            let s = &self.factions[e as usize].ai;
            let basic = self.ai_line(e);
            let line = if self.ai_banned(e, basic) {
                self.ai_substitute(s.rax).unwrap_or(basic)
            } else {
                basic
            };
            (line, self.ai_banned(e, s.raider))
        };
        let ai_mix = self.ai_mix(e);
        let air_only = self.level().air_only;
        let line_cap = self.answer_line_cap();
        let gate_first = self.level().gate_first;
        let mix_waits = self.level().mix_waits;
        // (the heavy a recalled wave returns with, `recall_due`: at its own price)
        let recall = self.recall_due(e);
        // (the lab's note of what each factory did this turn, `SpendNote`: read by no rule)
        let mut note = self.ai().notes.spend;
        note.unit_hold = held[0];
        note.gate_hold = gate_hold;
        note.saving = saving;
        for &bid in &order {
            let Some(b) = self.bldg(bid) else { continue };
            if !b.done || b.kind.def().hq || b.kind.def().trains.is_empty() {
                continue;
            }
            note.factories += 1;
            let s = &self.factions[e as usize].ai;
            let scout = wanted_scout.filter(|k| {
                b.kind.def().trains.contains(k)
                    && k.def()
                        .req
                        .is_none_or(|r| self.ai_count(&my_b, true, r) >= 1)
            });
            let at_gate = Some(b.kind) == self.factions[e as usize].ai.tech2;
            // (the vehicle bay's siege, the Kingdom's top tier, holds nothing back for a building either: its Cannons
            // came at 14 minutes, the bay waiting on every Cottage and tower; the arc)
            let siege_bay = s.heavy == Some(b.kind)
                || (self.siege_answered()
                    && s.dive.is_some_and(|k| b.kind.def().trains.contains(&k)));
            let energy = self.effect_level(e, Effect::EnergyCost);
            let need = |k: UnitKind| {
                let cost = World::cost_at(k, energy);
                // (an opening built on its gate, `Diff::gate_first`: its buildings wait for the gate, not it for them)
                if Some(k) == scout || siege_bay || (at_gate && gate_first) || Some(k) == recall {
                    cost
                } else if at_gate {
                    need(cost)
                } else {
                    let c = need(cost);
                    [c[0] + gate_hold, c[1]]
                }
            };
            // The main factory answers enemy flyers, then each factory mixes in the specialists it trains by ratio
            // (each once its requirement stands: a Knight per four Guards once the Forge stands; the Expedition's
            // Factory a Rover per four Sellswords, between its Buggies).
            // (a vehicle bay, or a factory that is neither the main nor the air factory, the Expedition's Portal: only
            // its anti-air and what the mix calls for)
            let heavy = s.heavy == Some(b.kind) || (b.kind != s.rax && b.kind != s.air);
            // (only what its level trains: a mix above it leaves the factory to its other units)
            // (of the specialists this factory trains, the one furthest behind its ratio: the first by the mix's order
            // on a tie, so a factory training two (the Expedition's Rover and Drone) alternates rather than starving
            // the second)
            let mixed = ai_mix
                .iter()
                .copied()
                .filter(|&(k, per, from)| {
                    if !self.level_allows(k) {
                        return false;
                    }
                    let per = self.answer_ratio(k, per);
                    b.kind.def().trains.contains(&k)
                        && t >= from
                        && k.def()
                            .req
                            .is_none_or(|r| self.ai_count(&my_b, true, r) >= 1)
                        // (the gate's elites, at the Portal, whatever its line, and the vehicle bay's siege one ahead of
                        // its ratio: each people's top tier; the arc. Since Nov 13 the siege keeps near its ratio: whatever
                        // the line, Kingdoms of sixteen Cannons and four Guards broke their waves on every defense for an
                        // hour; and the Ballistas keep to theirs: they came whatever the line too, and doubled the answer
                        // to three Drones)
                        && (at_gate
                            || (s.heavy == Some(b.kind)
                                && k.def().weapon.is_some_and(|w| w.siege)
                                && mine(self, k) * per <= mine(self, line))
                            || (mine(self, k) + 1) * per <= mine(self, line)
                            // (an alarm's least of its answer's unit, `Answer::floor`: whatever the line)
                            || mine(self, k) < self.answer_floor(k))
                })
                .min_by_key(|&(k, per, _)| (mine(self, k) + 1) * self.answer_ratio(k, per));
            // The air factory's capital unit (a late giant): one after CAPITAL_AT[0] s, a second after [1]; it saves
            // up for it rather than spending the money on raiders.
            let capital = b.kind.def().trains.iter().copied().find(|&k| {
                k.def().capital
                    && self.level_allows(k)
                    && k.def()
                        .req
                        .is_none_or(|r| self.ai_count(&my_b, true, r) >= 1)
            });
            let allowance = CAPITAL_AT.iter().filter(|&&at| t > at).count();
            if b.kind == s.air
                && scout.is_none()
                && let Some(c) = capital
                && mine(self, c) < allowance
            {
                let (idle, rallied) = (self.ai_queue_len(bid) == 0, b.rally.is_some());
                if !rallied {
                    self.ai_order(Why::Produce, Order::Rally(bid, rally.x, rally.y));
                }
                if idle && !saving && self.ai_afford(e, self.unit_cost(e, c)) {
                    self.ai_order(Why::Produce, Order::Queue(bid, c));
                    note.queued += 1;
                } else if !idle {
                    note.busy += 1;
                } else {
                    note.held += 1;
                }
                continue;
            }
            let short_of_aa = enemy_air > 0 && answers(self) < enemy_air * 2;
            // (an air factory that trains one unit only, `Diff::air_only`: the Buggy timing's Buggies, once it may)
            let only = air_only.filter(|&k| {
                b.kind == s.air
                    && b.kind.def().trains.contains(&k)
                    && k.def()
                        .req
                        .is_none_or(|r| self.ai_count(&my_b, true, r) >= 1)
            });
            if b.kind == s.air && air_only.is_some() && only.is_none() && scout.is_none() {
                note.nothing += 1;
                continue;
            }
            let u = if let Some(k) = scout {
                k
            } else if let Some(k) = only {
                k
            } else if (b.kind == s.rax || heavy)
                && b.kind.def().trains.contains(&s.anti_air)
                && short_of_aa
                && mine(self, s.anti_air) < cheap_cap
            {
                // (from the factory that trains it: the Kingdom's Barracks, the Expedition's Portal)
                s.anti_air
            } else if let Some(k) =
                heavy_aa.filter(|k| short_of_aa && b.kind.def().trains.contains(k))
            {
                k
            } else if let Some((k, _, _)) = mixed
                && (b.kind == s.rax
                    || heavy
                    // (its answer to the enemy's siege: waited for, the others holding its price back, `dive_hold`)
                    || (Some(k) == s.dive && self.siege_answered())
                    // (the air factory takes turns: a mixed-in unit (a Knight, a Rover), then a raider, until its
                    // raiders are all out: neither starves the other)
                    // (and while it can't afford the mixed-in unit, a raider instead of nothing: the barracks spend
                    // as the money comes in, so waiting for a Knight's price would leave the air factory idle)
                    || (b.kind == s.air
                        && (mine(self, k) <= mine(self, s.raider)
                            || raiders_out
                            || mine(self, s.raider) >= 6)
                        && (raiders_out
                            || mine(self, s.raider) >= 6
                            || self.ai_afford(e, need(k))
                            // (an opening that waits for it once a raider stands, `Diff::mix_waits`)
                            || (mix_waits && mine(self, s.raider) >= 1))))
            {
                k
            } else if (b.kind == s.air && (raiders_out || mine(self, s.raider) >= 6)) || heavy {
                note.nothing += 1;
                continue; // (the vehicle bay trains only its anti-air and what the mix calls for)
            } else if self.ai_banned(e, b.kind.def().trains[0]) {
                // (a plan's dare: its first unit dared away, the next it may train, or nothing)
                match self.ai_substitute(b.kind) {
                    Some(k) => k,
                    None => {
                        note.nothing += 1;
                        continue;
                    }
                }
            } else if b.kind == s.rax && b.kind.def().trains.contains(&line) {
                line // (its line unit, `Diff::line`: the Archers of an Archer line)
            } else {
                b.kind.def().trains[0]
            };
            // (a unit above its level's mix: its line unit instead, or nothing from a vehicle bay or an air factory)
            let u = if self.level_allows(u) {
                u
            } else if heavy || b.kind == s.air {
                note.nothing += 1;
                continue;
            } else if self.ai_banned(e, b.kind.def().trains[0]) {
                match self.ai_substitute(b.kind) {
                    Some(k) => k,
                    None => {
                        note.nothing += 1;
                        continue;
                    }
                }
            } else {
                b.kind.def().trains[0]
            };
            // (its line at its level's most on a grid side, `line_max`: nothing more of it)
            if self.factions[e as usize].grid
                && s.rax.def().trains.contains(&u)
                && self.line_used(e) + self.takes(e, u) > self.line_max(e)
            {
                note.no_room += 1;
                continue;
            }
            // (its line at an alarm's most share of its army, `Answer::line_cap`: its answer's units take the rest)
            if u == line && b.kind == s.rax && line_cap < 1.0 && {
                let army = self
                    .units
                    .iter()
                    .filter(|x| x.team == e && !x.kind.def().worker && x.kind.def().armed())
                    .count();
                mine(self, line) as f64 >= line_cap * army.max(1) as f64
            } {
                note.nothing += 1;
                continue;
            }
            let (qlen, bkind) = (self.ai_queue_len(bid), b.kind);
            if b.rally.is_none() {
                self.ai_order(Why::Produce, Order::Rally(bid, rally.x, rally.y));
            }
            // Units wait while the money is spoken for by the building the build order wants next (supply, a
            // factory, the tech, the air factory): otherwise the army spends every shard as it comes in.
            // (the guided first game: its army no bigger than `GUIDED_ARMY`, then `GUIDED_ARMY_AFTER`)
            // (and nothing past its level's most fighters, `Diff::army_max`: its gold banks; a worker or its scout still)
            let full = self.army_full(e) && !u.def().worker && u.def().armed();
            // (its hands' queue, `Profile::queue`: Easy one at a time through its opening, to 12:00 (`Diff::clumsy_until`);
            // never in the guided first game, tuned with two)
            let depth = if self.guided || t >= self.level().clumsy_until {
                2
            } else {
                self.level().profile.queue
            };
            if qlen >= depth {
                note.busy += 1;
            } else if saving {
                note.held += 1;
            } else if self.guided_army_full(e, t) || full {
                note.nothing += 1;
            }
            if qlen < depth && !saving && !self.guided_army_full(e, t) && !full {
                // (and the giant's supply: it needs several free places at once; the build order wants supply
                // earlier meanwhile, see `ai_build`)
                let [used, cap] = self.sup(e);
                let takes = self.takes(e, u);
                // (the Expedition's mercenaries too: they took hired places of their own until Nov 14, and their share
                // of the grid has its own cap, `line_max`; held back for the elite, its line starved)
                let line = self.factions[e as usize].grid && s.rax.def().trains.contains(&u);
                let elite_room = tech2 == Some(bkind) || line || cap - used >= takes + reserve;
                let room = Some(u) == scout
                    || (capital_due.is_none_or(|k| cap - used >= takes + self.takes(e, k))
                        && elite_room);
                if !room {
                    note.no_room += 1;
                } else if !self.ai_afford(e, need(u)) {
                    if self.ai_afford(e, World::cost_at(u, energy)) {
                        note.held += 1;
                    } else {
                        note.poor += 1;
                    }
                } else {
                    note.queued += 1;
                }
                if room
                    && self.ai_afford(e, need(u))
                    && self.ai_order(Why::Produce, Order::Queue(bid, u))
                    && Some(u) == scout
                {
                    wanted_scout = None; // (one: not one from every factory that trains it this turn)
                }
            }
        }
        self.ai_mut().notes.spend = note;
    }

    /// The gold `e`'s other factories hold back for its vehicle bay's siege (`AiScript::heavy`: the Kingdom's Workshop and
    /// its Cannons, its top tier; the arc): while the bay stands idle and a siege unit of its mix is due (its time come,
    /// its requirement standing, on a level that fields it), that unit's price; else 0. (Its Barracks spent every coin
    /// first each turn, and its Cannons came at 14 minutes.)
    pub(crate) fn siege_hold(&self, e: u8, my_b: &[Id], t: f64) -> i32 {
        let s = &self.factions[e as usize].ai;
        let Some(heavy) = s.heavy else { return 0 };
        let idle = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .any(|b| b.kind == heavy && b.done && b.queue.is_empty());
        if !idle {
            return 0;
        }
        self.ai_mix(e)
            .into_iter()
            .filter(|&(k, _, from)| {
                heavy.def().trains.contains(&k)
                    && t >= from
                    && self.level_allows(k)
                    && k.def().req.is_none_or(|r| self.has_bldg(e, r))
                    && k.def().weapon.is_some_and(|w| w.siege)
            })
            .map(|(k, _, _)| k.def().cost[0])
            .min()
            .unwrap_or(0)
    }

    /// Whether the seat taking its turn answers the enemy's siege now: on a level that adapts (`Diff::answers`), with
    /// `SIEGE_SEEN` or more of it seen at once lately.
    pub(crate) fn siege_answered(&self) -> bool {
        self.level().answers && self.ai().siege_seen.0 >= SIEGE_SEEN
    }

    /// The gold `e`'s other factories hold back for its answer to siege (`AiScript::dive`: the Knight, the Drone; Stelian,
    /// Nov 13: the answer to entrenched siege is the other side's tech, never more basics), as `siege_hold`: while it
    /// answers the enemy's siege (`siege_answered`) and a finished factory that trains it stands idle, its price; else 0.
    pub(crate) fn dive_hold(&self, e: u8, my_b: &[Id], t: f64) -> i32 {
        let s = &self.factions[e as usize].ai;
        let Some(k) = s
            .dive
            .filter(|&k| self.siege_answered() && self.level_allows(k))
        else {
            return 0;
        };
        let due = self
            .ai_mix(e)
            .into_iter()
            .any(|(m, _, from)| m == k && t >= from);
        let idle = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .any(|b| b.idle_producer() && b.kind.def().trains.contains(&k));
        if due && idle && k.def().req.is_none_or(|r| self.has_bldg(e, r)) {
            k.def().cost[0]
        } else {
            0
        }
    }

    /// Whether seat `e`, an opening built on its gate (`Diff::gate_first`), still hires the escorts its Portal is raised
    /// behind (`GATE_ESCORTS` of its line): until then nothing is held back for the Portal (Dec 2: a Portal of three
    /// Sellswords fell to every push at 6:00; with nothing ever held, its Portal never came).
    pub(crate) fn escorts_due(&self, e: u8) -> bool {
        let line = self.ai_line(e);
        self.tuning(e).gate_first
            && self
                .units
                .iter()
                .filter(|u| u.team == e && u.kind == line)
                .count()
                < GATE_ESCORTS
    }

    /// The heavy seat `e`'s wave returning from a recall waits for (`Diff::recall_needs`), while it waits for it (for its
    /// `all_in_after` since the recall), none of it stands or is queued, its level fields it and its requirement stands:
    /// its buildings but supply hold its price back, and its factory trains it at its own price (a recalled company
    /// spent its income on its Uplink, a Factory and turbines, and returned without its Bruiser).
    pub(crate) fn recall_due(&self, e: u8) -> Option<UnitKind> {
        let d = self.tuning(e);
        let at = self.ai.get(e as usize)?.as_ref()?.recalled?;
        let k = d.recall_needs?;
        let have = self.units.iter().any(|u| u.team == e && u.kind == k)
            || self
                .bldgs
                .iter()
                .any(|b| b.team == e && b.queued_kinds().any(|q| *q == k))
            || self.ai_queuing(e, &|q| q == k) > 0;
        (self.time - at < d.all_in_after
            && !have
            && self.level_allows(k)
            && k.def().req.is_none_or(|r| self.has_bldg(e, r)))
        .then_some(k)
    }

    /// The gold `e`'s other factories hold back for its gate's elite (`gate_hold` in `ai_produce`): the price of the unit
    /// its finished Portal (`AiScript::tech2`) trains next by the mix (the one furthest behind its ratio, as the Portal
    /// picks it; the cheapest it trains with none due), while that Portal is idle, on a level that fields it; else 0. (The cheapest alone left the Android, dearer than the Rover since
    /// Nov 13, never paid for.)
    pub(crate) fn gate_hold(&self, e: u8, my_b: &[Id]) -> i32 {
        let s = &self.factions[e as usize].ai;
        let Some(k2) = s.tech2 else {
            return 0;
        };
        let Some(gate) = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .find(|b| b.kind == k2 && b.done && b.queue.is_empty())
        else {
            return 0;
        };
        let trains = gate.kind.def().trains;
        let count = |k: UnitKind| {
            self.units
                .iter()
                .filter(|u| u.team == e && u.kind == k)
                .count()
        };
        let next = self
            .ai_mix(e)
            .into_iter()
            .filter(|&(k, _, from)| {
                trains.contains(&k) && self.level_allows(k) && self.time >= from
            })
            .min_by_key(|&(k, per, _)| (count(k) + 1) * per)
            .map(|(k, _, _)| k.def().cost[0]);
        next.or_else(|| {
            trains
                .iter()
                .filter(|&&u| self.level_allows(u))
                .map(|u| u.def().cost[0])
                .min()
        })
        .unwrap_or(0)
    }

    /// The grid `e` keeps free for its elite (`AiScript::tech2`, the Expedition's Portal, and the mixed-in unit it
    /// trains, the Android), so its other factories' machines leave room for them: before the Portal is placed, while
    /// it is wanted (`tech2_wanted`), one Android's; once it stands or goes up, one Android's
    /// while the mix's ratio to the line calls for another. 0 for a side without one.
    pub(crate) fn elite_reserve(&self, e: u8, my_b: &[Id], t: f64) -> i32 {
        let s = &self.factions[e as usize].ai;
        let Some(k2) = s.tech2 else { return 0 };
        let Some((k, per, _)) = self
            .ai_mix(e)
            .into_iter()
            .find(|&(k, _, _)| k2.def().trains.contains(&k) && self.level_allows(k))
        else {
            return 0;
        };
        let mine = |k: UnitKind| {
            self.units
                .iter()
                .filter(|u| u.team == e && u.kind == k)
                .count()
                + self
                    .bldgs
                    .iter()
                    .filter(|b| b.team == e)
                    .flat_map(|b| b.queued_kinds())
                    .filter(|&&q| q == k)
                    .count()
                + self.ai_queuing(e, &|q| q == k)
        };
        if self.ai_count(my_b, false, k2) == 0 {
            if self.tech2_wanted(e, my_b, t, k2) {
                self.takes(e, k)
            } else {
                0
            }
        } else if (mine(k) + 1) * per
            <= mine(if self.ai_banned(e, self.ai_line(e)) {
                self.ai_substitute(s.rax).unwrap_or(self.ai_line(e))
            } else {
                self.ai_line(e)
            })
        {
            self.takes(e, k)
        } else {
            0
        }
    }

    /// Seat `e`'s mix as tuning `d` plays it: its people's (`AiScript::mix`) with `d`'s entries over it
    /// (`Diff::mix_entry`, its leaning unit's too), its line unit (`Diff::line`) left out, then `d`'s entries of the
    /// kinds its people trains that its mix lacks (`Diff::mix_over`), in their order.
    pub(crate) fn mix_of(&self, e: u8, d: &Diff) -> Vec<(UnitKind, usize, f64)> {
        let f = self.factions[e as usize];
        let line = d.line;
        let mut out: Vec<(UnitKind, usize, f64)> =
            f.ai.mix
                .iter()
                .map(|&m| d.mix_entry(m))
                .filter(|m| Some(m.0) != line)
                .collect();
        for &o in d.mix_over {
            if !f.ai.mix.iter().any(|m| m.0 == o.0) && Some(o.0) != line && f.trains(o.0) {
                out.push(d.mix_entry(o));
            }
        }
        out
    }

    /// Seat `e`'s mix as it plays it now (`mix_of` its tuning).
    pub(crate) fn ai_mix(&self, e: u8) -> Vec<(UnitKind, usize, f64)> {
        // (with its alarms' entries over it, `Answer::mix_over`: none on a level without answers)
        self.answer_mix(e, self.mix_of(e, &self.tuning(e)))
    }

    /// Seat `e`'s line unit: its tuning's (`Diff::line`), else its people's (`AiScript::basic`).
    pub(crate) fn ai_line(&self, e: u8) -> UnitKind {
        self.tuning(e)
            .line
            .unwrap_or(self.factions[e as usize].ai.basic)
    }

    /// What a factory of the AI taking its turn trains in place of a unit its plan's dare bars: the first of
    /// its units, workers left out, that its level fields and the dare allows (None: none).
    pub(crate) fn ai_substitute(&self, factory: BldgKind) -> Option<UnitKind> {
        factory
            .def()
            .trains
            .iter()
            .copied()
            .find(|&k| !k.def().worker && self.level_allows(k))
    }

    /// Whether the seat taking its turn trains `k` at its level now (`Diff::mix_tier`, risen by `tier_at`), and for a
    /// top-tier unit, whether it holds fewer than its most (`Diff::top_max`, queued ones counted).
    pub(crate) fn level_allows(&self, k: UnitKind) -> bool {
        // (a plan's dare: its plan's dare, the kinds it never trains)
        if self.ai_banned(self.seat(), k) {
            return false;
        }
        let d = self.level();
        let risen = d.tier_at.iter().filter(|&&at| self.time >= at).count() as u8;
        if k.ai_tier() > d.mix_tier + risen {
            return false;
        }
        d.top_max == 0 || k.ai_tier() < 2 || self.top_tier_of(self.seat()) < d.top_max
    }

    /// Seat `e`'s top-tier units (`UnitKind::ai_tier` 2), queued ones counted.
    pub(crate) fn top_tier_of(&self, e: u8) -> usize {
        self.units
            .iter()
            .filter(|u| u.team == e && u.kind.ai_tier() == 2)
            .count()
            + self
                .bldgs
                .iter()
                .filter(|b| b.team == e)
                .flat_map(|b| b.queued_kinds())
                .filter(|k| k.ai_tier() == 2)
                .count()
            + self.ai_queuing(e, &|k| k.ai_tier() == 2)
    }

    /// Seat `e`'s side's tech time (its techs, its second tech building): its people's
    /// (`AiScript::tech_from`), its tuning's if sooner, and never before its tuning's `tech_not_before` (Easy: late).
    pub(crate) fn tech_time(&self, e: u8) -> f64 {
        let d = self.tuning(e);
        self.factions[e as usize]
            .ai
            .tech_from
            .min(d.tech_from)
            .max(d.tech_not_before)
    }

    /// The capital unit `e`'s finished air factory should raise now (one after CAPITAL_AT[0] s, a second after
    /// [1]), if any: counted with those queued.
    pub(crate) fn capital_due(&self, e: u8, my_b: &[Id], t: f64) -> Option<UnitKind> {
        let air = self.factions[e as usize].ai.air;
        let k = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .filter(|b| b.done && b.kind == air)
            .find_map(|b| {
                b.kind.def().trains.iter().copied().find(|&k| {
                    k.def().capital
                        && self.level_allows(k)
                        && k.def()
                            .req
                            .is_none_or(|r| self.ai_count(my_b, true, r) >= 1)
                })
            })?;
        let have = self
            .units
            .iter()
            .filter(|u| u.team == e && u.kind == k)
            .count()
            + self
                .bldgs
                .iter()
                .filter(|b| b.team == e)
                .flat_map(|b| b.queued_kinds())
                .filter(|&&q| q == k)
                .count()
            + self.ai_queuing(e, &|q| q == k);
        (have < CAPITAL_AT.iter().filter(|&&at| t > at).count()).then_some(k)
    }

    /// A mix ratio (one `k` per `per` line units) answered to what the enemy fields: a splashing specialist comes
    /// twice as often against massed infantry (8+ seen), half as often against heavies (4+) with little infantry.
    pub(crate) fn answer_ratio(&self, k: UnitKind, per: usize) -> usize {
        // (its answer to the enemy's siege: one per line unit while it sees that siege)
        if Some(k) == self.factions[self.seat() as usize].ai.dive && self.siege_answered() {
            return 1;
        }
        if !self.level().answers || !k.def().weapon.is_some_and(|w| w.splash > 0.0) {
            return per;
        }
        let (inf, heavy) = (self.ai().infantry_seen.0, self.ai().heavy_seen.0);
        if inf >= 8 {
            per.div_ceil(2)
        } else if heavy >= 4 {
            per * 2
        } else {
            per
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::data::*;
    use crate::world::World;

    #[test]
    fn the_mix_answers_what_the_enemy_fields() {
        let mut w = World::new(17, 1);
        w.ai_turn = ENEMY;
        assert_eq!(w.answer_ratio(UnitKind::SiegeTank, 2), 2);
        w.ai_mut().infantry_seen = (10, 0.0);
        assert_eq!(
            w.answer_ratio(UnitKind::SiegeTank, 2),
            1,
            "splash against massed infantry"
        );
        assert_eq!(
            w.answer_ratio(UnitKind::Knight, 6),
            6,
            "only the splashing specialists"
        );
        w.ai_mut().infantry_seen = (2, 0.0);
        w.ai_mut().heavy_seen = (5, 0.0);
        assert_eq!(
            w.answer_ratio(UnitKind::SiegeTank, 2),
            4,
            "fewer heavies against heavies"
        );
    }

    #[test]
    fn the_answer_to_siege_is_its_dive_unit_trained_and_saved_for() {
        // Two enemy siege guns seen at once: a level that adapts (Medium) trains its dive unit (the Kingdom's Knight) one
        // per Guard instead of one per four, and its other factories hold a Knight's price while its Stables stand idle;
        // Easy adapts nothing. (Found in the lab: Medium's Kingdom never trained a Knight against Rovers behind a mast,
        // its Barracks spending every coin first, and its waves broke on them for good.)
        for (level, answers) in [(1, true), (0, false)] {
            let mut w = World::new(17, level);
            w.ai_turn = ENEMY;
            w.time = 900.0;
            let (bx, by) = w.map.bases[ENEMY as usize];
            w.make_building(BldgKind::Forge, ENEMY, bx + 6, by - 1, true);
            let stables = w.make_building(BldgKind::Airfield, ENEMY, bx + 6, by + 6, true);
            let my_b: Vec<_> = w
                .bldgs
                .iter()
                .filter(|b| b.team == ENEMY)
                .map(|b| b.id)
                .collect();
            assert_eq!(
                w.dive_hold(ENEMY, &my_b, 900.0),
                0,
                "nothing seen: nothing held"
            );
            w.ai_mut().siege_seen = (2, 890.0);
            let ratio = w.answer_ratio(UnitKind::Knight, 4);
            let hold = w.dive_hold(ENEMY, &my_b, 900.0);
            if answers {
                assert_eq!((ratio, hold), (1, UnitKind::Knight.def().cost[0]), "Medium");
                w.res[ENEMY as usize][0] = 2000;
                w.queue_unit(stables, UnitKind::Knight).unwrap();
                assert_eq!(
                    w.dive_hold(ENEMY, &my_b, 900.0),
                    0,
                    "a Knight in training: none held"
                );
            } else {
                assert_eq!((ratio, hold), (4, 0), "Easy");
            }
        }
    }

    #[test]
    fn the_gate_holds_the_price_of_the_elite_it_trains_next() {
        // The Portal idle: its next unit by the mix is held, the Android first (one per three of the line), then the
        // Rover (one per four); the cheapest alone left the Android, dearer since Nov 13, never paid for.
        let mut w = World::with_setup(
            17,
            1,
            crate::map::MapKind::Standard,
            false,
            [&HUMANS, &VAEL],
        );
        w.ai_turn = ENEMY;
        w.time = 900.0;
        let (bx, by) = w.map.bases[ENEMY as usize];
        w.make_building(BldgKind::Uplink, ENEMY, bx + 6, by - 2, true);
        w.make_building(BldgKind::Eclipse, ENEMY, bx + 6, by + 5, true);
        let my_b: Vec<_> = w
            .bldgs
            .iter()
            .filter(|b| b.team == ENEMY)
            .map(|b| b.id)
            .collect();
        assert_eq!(
            w.gate_hold(ENEMY, &my_b),
            UnitKind::Umbra.def().cost[0],
            "the Android first"
        );
        let (x, y) = ((bx as f64 - 3.0) * 32.0, by as f64 * 32.0);
        w.make_unit(UnitKind::Umbra, ENEMY, x, y);
        assert_eq!(
            w.gate_hold(ENEMY, &my_b),
            UnitKind::Monolith.def().cost[0],
            "then a Rover"
        );
    }

    #[test]
    fn medium_s_and_hard_s_kingdom_take_their_natural_later_on_bigger_maps_hard_s_expedition_at_7_00()
     {
        // `Diff::expand_at_of` (Nov 13): on Medium and Hard the Kingdom takes its natural later than the Expedition, on
        // maps up to 96 wide and on bigger ones: Hard at 7:00 and 10:00 (8:00 on 96 until Nov 19), Medium at 8:15 and
        // 11:00 since Nov 17 (with the mines spaced out, Medium's Kingdom won half its games at 8:00 and 10:00); the
        // Expedition at Medium's `expand_at`, and on Hard at 7:00 on both sizes since Nov 18 (at Hard's 5:30 its army
        // stood still while its Data center went up, and the Kingdom won 89% of its games on 96); every people on Easy
        // at Easy's.
        for (size, level, kingdom, expedition) in [
            (96, 1, 495.0, DIFF[1].expand_at),
            (128, 1, 660.0, DIFF[1].expand_at),
            (96, 2, 420.0, 420.0),
            (128, 2, 600.0, 420.0),
        ] {
            let mut w = World::with_size(
                1,
                level,
                crate::map::MapKind::Standard,
                crate::map::MapSize::square(size),
                0,
                &[&HUMANS, &VAEL],
            );
            assert!(w.set_diffs(&[level as u8, level as u8]));
            w.ai_turn = PLAYER;
            assert_eq!(
                w.expand_time(PLAYER),
                kingdom,
                "{size}, level {level}: the Kingdom"
            );
            w.ai_turn = ENEMY;
            assert_eq!(
                w.expand_time(ENEMY),
                expedition,
                "{size}, level {level}: the Expedition"
            );
        }
        let w = World::with_setup(1, 0, crate::map::MapKind::Standard, false, [&HUMANS, &VAEL]);
        assert_eq!(w.expand_time(PLAYER), DIFF[0].expand_at, "Easy as ever");
    }

    #[test]
    fn a_plan_s_tech_from_brings_its_side_s_tech_time_forward() {
        // The balance lab's tech-first plan (`Diff::tech_from`): its seat's tech time is the plan's when sooner than its
        // people's own; the other seat keeps its level's.
        let mut w = World::with_setup(4, 1, crate::map::MapKind::Standard, false, [&VAEL, &VAEL]);
        let own = w.tech_time(1);
        let plan = Diff {
            tech_from: 120.0,
            ..DIFF[1]
        };
        assert!(w.set_ai_plans(&[Some(plan), None]));
        assert_eq!(w.tech_time(0), 120.0_f64.min(own));
        assert!(
            w.tech_time(0) < own,
            "sooner than its people's own ({own} s)"
        );
        assert_eq!(w.tech_time(1), own);
    }

    #[test]
    fn a_standing_lab_makes_the_uplink_due_with_no_machine_yet_and_easy_s_with_its_machines() {
        // The Uplink first (Stelian, Nov 27): due once its Lab stands, no machine needed (four, or its Portal placed,
        // before); never a second while one stands or goes up; Easy's only once its level fields machines (its mid
        // tier, drawn 10:00 to 13:00: none before then, so no Uplink for nothing).
        for level in [0, 1] {
            let mut w = World::with_setup(
                17,
                level,
                crate::map::MapKind::Standard,
                false,
                [&HUMANS, &VAEL],
            );
            w.ai_turn = ENEMY;
            let (bx, by) = w.map.bases[ENEMY as usize];
            assert!(!w.uplink_due(ENEMY), "no Lab");
            w.make_building(BldgKind::Loom, ENEMY, bx + 6, by - 2, true);
            w.time = 200.0;
            assert_eq!(w.uplink_due(ENEMY), level > 0, "a Lab, at 3:20");
            w.time = 800.0; // (past Easy's mid tier, whatever its draw)
            assert!(w.uplink_due(ENEMY), "a Lab, machines in its mix");
            w.make_building(BldgKind::Uplink, ENEMY, bx - 6, by + 4, false);
            assert!(!w.uplink_due(ENEMY), "one going up: no second");
        }
    }
}

/// What a seat's factories hold back while its build order wants its tech building of price `tech`: `share` of it
/// (`Diff::tech_hold`: half on every level, so its line keeps training while it saves, UPDATE 7; all of it for a building
/// an alarm wants, `Answer::tech_hold`); with `before_line` (`AiScript::tech_before_line`), never less than the
/// tech's price less its line unit's (`line`), so the line unit is never affordable strictly before the tech building
/// is. At a tie the build step, which runs first in a turn, takes the gold.
pub(crate) fn tech_hold(tech: [i32; 2], line: [i32; 2], before_line: bool, share: f64) -> [i32; 2] {
    [0, 1].map(|i| {
        let half = (tech[i] as f64 * share).floor() as i32;
        if before_line {
            half.max(tech[i] - line[i])
        } else {
            half
        }
    })
}

#[cfg(test)]
mod tech_hold_tests {
    use super::tech_hold;

    #[test]
    fn the_line_unit_is_never_affordable_before_the_tech_building_whatever_its_price() {
        // The Expedition's Lab at 200: a line unit needs its price plus what is held, never less than the Lab's 200.
        for line in [50, 80, 90, 91, 92, 95, 100, 120, 150, 250] {
            let h = tech_hold([200, 0], [line, 0], true, 0.5);
            assert!(
                line + h[0] >= 200,
                "a line unit at {line} needs {}",
                line + h[0]
            );
            assert!(h[0] >= 100, "never less than half held");
        }
        // At today's 100 the hold is unchanged: half.
        assert_eq!(tech_hold([200, 0], [100, 0], true, 0.5), [100, 0]);
        // Without it (the Kingdom), half as before, whatever its line unit costs.
        assert_eq!(tech_hold([300, 0], [100, 0], false, 0.5), [150, 0]);
        assert_eq!(tech_hold([300, 0], [60, 0], false, 0.5), [150, 0]);
        // All of it for a building an alarm wants (`Answer::tech_hold`): the Blacksmith no longer outbid by its Archers.
        assert_eq!(tech_hold([300, 0], [75, 0], false, 1.0), [300, 0]);
    }
}
