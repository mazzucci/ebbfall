//! What the AI knows: it plays under fog, remembers what it saw, scouts and sweeps the map.

use super::*;

/// How long (s) the AI remembers the most enemy infantry or heavies it saw at once.
const COMPOSITION_MEMORY: f64 = 90.0;
/// The same for the enemy's siege (`Ai::siege_seen`), longer: it stays behind its defense, seen when a wave gets there.
const SIEGE_MEMORY: f64 = 300.0;
/// Its scout's rounds (`Diff::rescout`): the likely expansions it looks at in turn (the free mines nearest the foe's
/// start), and the longest a trip to one lasts (s) before it gives up on it.
const RESCOUT_SITES: usize = 3;
const RESCOUT_TRIP: f64 = 60.0;
/// A trip is over once its scout is this near (px) the mine it went to look at.
const RESCOUT_THERE: f64 = 3.0 * TILE;
/// The sweep (`World::sweep_point`) moves on once a unit of its is this near (px) its current stop, or after this long (s)
/// of trying to get there (a stop it cannot reach).
const SWEEP_THERE: f64 = 3.0 * TILE;
const SWEEP_GIVE_UP: f64 = 240.0;

impl World {
    /// Whether the AI can see a point right now (it plays with fog of war like the player).
    pub(crate) fn ai_sees(&self, x: f64, y: f64) -> bool {
        let (tx, ty) = self.map.tile_of(x, y);
        self.vis[self.seat() as usize][self.map.idx(tx, ty)] != 0
    }

    /// Whether the AI's seat, or an ally, has ever seen a point.
    pub(crate) fn ai_explored(&self, x: f64, y: f64) -> bool {
        let (tx, ty) = self.map.tile_of(x, y);
        self.explored[self.seat() as usize][self.map.idx(tx, ty)] != 0
    }

    /// Whether this AI sees enemy unit `u` (in sight).
    pub(crate) fn ai_sees_unit(&self, u: &crate::world::Unit) -> bool {
        !u.inside() && self.ai_sees(u.x, u.y)
    }

    /// Remember enemy buildings when they come into view, forget them when their spot is seen empty, and note
    /// enemy flyers.
    pub(crate) fn update_knowledge(&mut self) {
        let t = self.time;
        let seen: Vec<(Id, f64, f64, bool, u8)> = self
            .bldgs
            .iter()
            .filter(|b| {
                self.hostile(b.team)
                    && (0..b.h).any(|y| {
                        (0..b.w).any(|x| {
                            self.vis[self.seat() as usize][self.map.idx(b.tx + x, b.ty + y)] != 0
                        })
                    })
            })
            .map(|b| (b.id, b.x, b.y, b.kind.def().hq, b.team))
            .collect();
        let air_seen = self.units.iter().any(|u| {
            self.hostile(u.team) && u.kind.def().air && u.kind.def().armed() && self.ai_sees_unit(u)
        }); // (a scout is no air threat)
        let gone: Vec<Id> = self
            .ai()
            .known
            .iter()
            .filter(|k| self.bldg(k.0).is_none() && self.ai_sees(k.1, k.2))
            .map(|k| k.0)
            .collect();
        // What the enemy fields, as far as it is seen: walking infantry and heavy walkers.
        let (mut inf, mut heavy, mut siege) = (0, 0, 0);
        for u in self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && self.ai_sees_unit(u))
        {
            let d = u.kind.def();
            if d.air || d.worker || !d.armed() {
                continue;
            }
            if d.bio {
                inf += 1;
            }
            if d.armor >= 2.0 {
                heavy += 1;
            }
            if d.weapon.is_some_and(|w| w.min_range > 0.0) {
                siege += 1;
            }
        }
        let ai = self.ai_mut();
        for (memo, n, age) in [
            (&mut ai.infantry_seen, inf, COMPOSITION_MEMORY),
            (&mut ai.heavy_seen, heavy, COMPOSITION_MEMORY),
            (&mut ai.siege_seen, siege, SIEGE_MEMORY),
        ] {
            if n >= memo.0 || t - memo.1 > age {
                *memo = (n, t);
            }
        }
        for s in seen {
            if !ai.known.iter().any(|k| k.0 == s.0) {
                ai.known.push(s);
            }
        }
        ai.known.retain(|k| !gone.contains(&k.0));
        if air_seen {
            ai.seen_air_until = t + 90.0;
        }
        // (what its answers count, on a level with answers: `Diff::reacts`, answer.rs)
        self.note_answers();
        // Nothing known: once a unit of its has reached the current sweep point (`SWEEP_THERE`; and still nothing turned
        // up), or after `SWEEP_GIVE_UP` of trying to get there, move on. (Until Dec 2: once the point was in view, or after a
        // minute, so a wave on its way was sent on before it got there, and an idle foe's last workers by a far edge,
        // within sight of a stop but never of the units walking to it, lived past the cap.)
        if self.ai().known.is_empty() {
            let (x, y) = self.sweep_point();
            let seat = self.seat();
            let there = self
                .units
                .iter()
                .any(|u| u.team == seat && dist(u.x, u.y, x, y) < SWEEP_THERE);
            let ai = self.ai();
            if there || t - ai.sweep_since > SWEEP_GIVE_UP {
                let ai = self.ai_mut();
                ai.sweep += 1;
                ai.sweep_since = t;
            }
        } else {
            self.ai_mut().sweep_since = t;
        }
    }

    /// The sweep: the player's start, then every shard field and a coarse grid of open ground, by distance from
    /// the start, round and round. In a free-for-all's endgame every other enemy start still in comes right after the
    /// foe's (ffa.rs, `endgame_starts`).
    pub(crate) fn sweep_point(&self) -> (f64, f64) {
        let start = (self.foe_base().0 * TILE, self.foe_base().1 * TILE);
        let mut pts: Vec<(f64, f64)> = self.map.nodes.iter().map(|n| (n.x, n.y)).collect();
        // A grid from 5 tiles in to 5 tiles from the far edge, a stop about every 10 tiles (6x6 on a 64x64 map):
        // every tile lies within sight of a stop.
        let grid = |n: i32| {
            let k = (6 * n / 64).max(2);
            (0..k).map(move |i| 5 + i * (n - 11) / (k - 1))
        };
        for gy in grid(self.map.h) {
            for gx in grid(self.map.w) {
                let open = (-2..=2).flat_map(|dy| (-2..=2).map(move |dx| (gx + dx, gy + dy)));
                if let Some((tx, ty)) = open
                    .filter(|&(x, y)| self.map.passable(self.worker_foot(), x, y))
                    .min_by_key(|&(x, y)| (x - gx).abs() + (y - gy).abs())
                {
                    pts.push(((tx as f64 + 0.5) * TILE, (ty as f64 + 0.5) * TILE));
                }
            }
        }
        let key = |p: &(f64, f64)| dist(p.0, p.1, start.0, start.1);
        pts.sort_by(|a, b| {
            key(a)
                .partial_cmp(&key(b))
                .unwrap()
                .then(a.0.partial_cmp(&b.0).unwrap())
                .then(a.1.partial_cmp(&b.1).unwrap())
        });
        // One stop per area: a field's crystals (or a grid point beside them) are a single place to look.
        let mut stops: Vec<(f64, f64)> = self.endgame_starts();
        for p in pts {
            if stops.iter().all(|q| dist(p.0, p.1, q.0, q.1) > 7.0 * TILE) {
                stops.push(p);
            }
        }
        let pts = stops;
        let k = self.ai().sweep % (pts.len() + 1);
        if k == 0 { start } else { pts[k - 1] }
    }

    /// Early on, send one harvester to look at the player's start; bring it back to mining afterwards.
    pub(crate) fn tend_scout(&mut self, harv: &[Id]) {
        let t = self.time;
        let ai = self.ai();
        // (a stalled milestone, `Diff::scout_again`: its scout gone and nothing of its foe's known, another worker goes)
        let foe = self.foe();
        let again = self.level().scout_again;
        let lost = ai.scouted
            && ai.scout.is_none_or(|s| self.unit(s).is_none())
            && t - ai.scout_at >= again
            && !ai.known.iter().any(|k| k.4 == foe);
        if (!ai.scouted && t >= 70.0) || lost {
            let pick = harv.iter().copied().find(|&h| {
                let u = self.unit(h).unwrap();
                u.carry == 0 && !matches!(self.ai_task(h), Task::Build { .. } | Task::Repair { .. })
            });
            if let Some(h) = pick {
                let (x, y) = (self.foe_base().0 * TILE, self.foe_base().1 * TILE);
                if self.ai_move(Why::Scout, h, x, y) {
                    let ai = self.ai_mut();
                    ai.scout = Some(h);
                    ai.scouted = true;
                    ai.scout_at = t;
                }
            }
            return;
        }
        let Some(s) = ai.scout else { return };
        let Some(u) = self.unit(s) else {
            self.ai_mut().scout = None;
            return;
        };
        // Done once it is idle, has seen the foe's headquarters (another enemy's, which an ally may show it, is not
        // what it went for), or is already mining again (sent back to work by the worker phase): it is then an
        // ordinary worker again (free to build).
        let task = self.ai_task(s);
        let gathering = matches!(task, Task::Gather { .. });
        let foe = self.foe();
        let done =
            gathering || task == Task::Idle || self.ai().known.iter().any(|k| k.3 && k.4 == foe);
        if done {
            if !gathering {
                let (x, y) = self.home_of(u.x, u.y);
                if let Some(n) = self.nearest_node(x, y, 1200.0) {
                    self.ai_gather(Why::Economy, s, n);
                }
            }
            self.ai_mut().scout = None;
        }
    }

    /// Its scout's rounds of the foe's likely expansions (`Diff::rescout`; the AI rework, Hard's Kingdom): every that many
    /// seconds its scout unit (`AiScript::scout`, the Balloon), when it has one not out looking at the foe's army
    /// (`Diff::look_for`), flies to the next of the likely expansions (`rescout_sites`), in turn; the trip ends once it
    /// stands over the mine (`RESCOUT_THERE`; what it saw there is known as any building it sees: `update_knowledge`)
    /// or after `RESCOUT_TRIP` seconds, and it flies back to its rally (`rally`). A spot it sees an expansion at drops out of its rounds
    /// (`rescout_sites`): its waves and its hunt (`tend_hunt`) know of it.
    pub(crate) fn tend_rescout(&mut self, rally: Pt) {
        let d = self.level();
        let seat = self.seat();
        if d.rescout >= NEVER {
            return;
        }
        let t = self.time;
        if let Some((id, x, y, since)) = self.ai().rescouting {
            let alive = self.unit(id).is_some();
            let looking = self.ai().looking.is_some_and(|l| l.0 == id);
            // (over the mine itself: its sight then takes in every site round it, 6 to 12 tiles out)
            let there = self.unit(id).is_some_and(|u| {
                dist(u.x, u.y, x, y) < RESCOUT_THERE || self.ai_task(u.id) == Task::Idle
            });
            // (a worker on foot stops short where its path ran out: on it goes, within its trip, `Wits::worker_scout`)
            let short = self.unit(id).is_some_and(|u| {
                u.kind.def().worker
                    && self.ai_task(u.id) == Task::Idle
                    && dist(u.x, u.y, x, y) >= RESCOUT_THERE
            });
            if alive && !looking && short && t - since <= RESCOUT_TRIP {
                self.ai_move(Why::Scout, id, x, y);
                return;
            }
            if alive && !looking && !there && t - since <= RESCOUT_TRIP {
                return;
            }
            self.ai_mut().rescouting = None;
            if alive && !looking {
                self.ai_move(Why::Scout, id, rally.x, rally.y);
            }
        }
        if t - self.ai().rescout_at < d.rescout {
            return;
        }
        let looking = self.ai().looking.map(|l| l.0);
        // (its scout unit, the Balloon; with none standing, a worker on a level that sends one, `Wits::worker_scout`, no
        // more often than that: Hard's Kingdom has no Balloon before its Stables and its Expedition none at all, and
        // neither saw a greedy natural, Dec 8)
        let unit = self.factions[seat as usize].ai.scout.filter(|&k| {
            self.units
                .iter()
                .any(|u| u.team == seat && u.kind == k && Some(u.id) != looking)
        });
        let no_scout = self.factions[seat as usize].ai.scout.is_none();
        let raider = self.factions[seat as usize].ai.raider;
        let due =
            self.wits().worker_scout > 0.0 && t - self.ai().rescout_at >= self.wits().worker_scout;
        // (a people with no scout unit, while it may switch on what it sees, `Wits::switch`: its raider looks, the
        // Expedition's Drone, fast and costing it no gold; never a worker before its first wave, whose absence cost its
        // tight openings their push, Dec 8)
        // (one not out in a wave nor raiding)
        let ai = self.ai();
        let out: Vec<Id> = ai
            .attackers
            .clone()
            .filter(|_| ai.attacking)
            .unwrap_or_default()
            .into_iter()
            .chain(ai.raiders.iter().copied())
            .collect();
        let spare = |u: &crate::world::Unit| u.kind != raider || !out.contains(&u.id);
        let flyer = no_scout
            && self.may_switch()
            && raider.def().air
            && self
                .units
                .iter()
                .any(|u| u.team == seat && u.kind == raider && Some(u.id) != looking && spare(u));
        let kind = match unit {
            Some(k) => k,
            // (at its rounds' own pace, `Diff::rescout`: a flight costs it nothing)
            None if flyer => raider,
            // (a worker: before its first wave only for an opening that may switch, the Kingdom's (a worker away cost a
            // tight opening its push's unit); after it, only for a people with no scout unit at all, the Expedition: the
            // Kingdom's Balloon comes with its Stables)
            None if due
                && ((self.ai().last_wave >= 0.0 && no_scout)
                    || (!no_scout && self.may_switch())) =>
            {
                self.factions[seat as usize].worker
            }
            None => return,
        };
        // (a worker that carries nothing and builds nothing)
        let free = |w: &World, u: &crate::world::Unit| {
            !u.kind.def().worker
                || (u.carry == 0
                    && !matches!(w.ai_task(u.id), Task::Build { .. } | Task::Repair { .. }))
        };
        let Some(scout) = self
            .units
            .iter()
            .find(|u| {
                u.team == seat
                    && u.kind == kind
                    && Some(u.id) != looking
                    && free(self, u)
                    && spare(u)
            })
            .map(|u| u.id)
        else {
            return;
        };
        let sites = self.rescout_sites();
        if sites.is_empty() {
            return;
        }
        // (a worker goes to the likeliest, the foe's natural, every time: it sees less than a Balloon, walks slower, and is
        // missed at its mine; to the expansion's own spot by that mine, where a headquarters would stand)
        let rounds = Some(kind) != self.factions[seat as usize].ai.scout;
        let (x, y) = if kind.def().worker {
            sites[0]
        } else {
            sites[self.ai().rescout_n % sites.len()]
        };
        let (x, y) = if rounds {
            self.map
                .expansions
                .iter()
                .map(|&(ex, ey)| ((ex + 2.0) * TILE, (ey + 2.0) * TILE))
                .filter(|&(ex, ey)| dist(ex, ey, x, y) < 12.0 * TILE)
                .min_by(|p, q| dist(p.0, p.1, x, y).total_cmp(&dist(q.0, q.1, x, y)))
                .unwrap_or((x, y))
        } else {
            (x, y)
        };
        if !self.ai_move(Why::Scout, scout, x, y) {
            return;
        }
        let ai = self.ai_mut();
        ai.rescouting = Some((scout, x, y, t));
        ai.rescout_at = t;
        ai.rescout_n += 1;
    }

    /// The likely expansions of the foe (`tend_rescout`): the mines with gold left (over 300) that are not its main's
    /// (more than 12 tiles from its start) nor by our own start (more than 22 tiles from it, the AI's own rule for an
    /// expansion), with no headquarters it knows of within 12 tiles (an enemy one it knows of is its waves' and its
    /// hunt's) and none of its own; one spot per area (7 tiles), the `RESCOUT_SITES` nearest the foe's start.
    pub(crate) fn rescout_sites(&self) -> Vec<(f64, f64)> {
        let seat = self.seat();
        let foe = (self.foe_base().0 * TILE, self.foe_base().1 * TILE);
        let (mx, my) = self.map.bases[seat as usize];
        let mine = ((mx as f64 + 2.0) * TILE, (my as f64 + 2.0) * TILE);
        let hqs: Vec<(f64, f64)> = self
            .ai()
            .known
            .iter()
            .filter(|k| k.3)
            .map(|k| (k.1, k.2))
            .chain(
                self.bldgs
                    .iter()
                    .filter(|b| b.team == seat && b.kind.def().hq)
                    .map(|b| (b.x, b.y)),
            )
            .collect();
        let mut pts: Vec<(f64, f64)> = self
            .map
            .nodes
            .iter()
            .filter(|n| n.amount > 300)
            .map(|n| (n.x, n.y))
            .filter(|&(x, y)| {
                dist(x, y, foe.0, foe.1) > 12.0 * TILE
                    && dist(x, y, mine.0, mine.1) > 22.0 * TILE
                    && hqs.iter().all(|h| dist(x, y, h.0, h.1) > 12.0 * TILE)
            })
            .collect();
        let key = |p: &(f64, f64)| dist(p.0, p.1, foe.0, foe.1);
        pts.sort_by(|a, b| {
            key(a)
                .total_cmp(&key(b))
                .then(a.0.total_cmp(&b.0))
                .then(a.1.total_cmp(&b.1))
        });
        let mut stops: Vec<(f64, f64)> = Vec::new();
        for p in pts {
            if stops.len() < RESCOUT_SITES
                && stops.iter().all(|q| dist(p.0, p.1, q.0, q.1) > 7.0 * TILE)
            {
                stops.push(p);
            }
        }
        stops
    }
}
