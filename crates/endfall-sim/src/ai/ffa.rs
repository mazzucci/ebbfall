//! Finishing a free-for-all (the PM's plan, Dec 3: free-for-alls of eight ran to the 45-minute cap in 9 of 24 games, the
//! last two seats trading waves across the map): only in a game of more than two seats where no seat has an ally
//! (`World::free_for_all`), so a duel and every team game play exactly as before. A wave must beat its foe's army, not
//! the biggest army of anyone's it saw (army.rs, `ai_watch`); a raid calls its wave home only when it outweighs the army
//! at home and the wave is not winning (`recall_wave`); its foe is the nearest enemy or the last to come at its buildings
//! (`ffa_foe_of`); and from `FfaPlay::end_from`, with few seats left, the endgame: the weakest enemy it knows of, waves
//! massed to its cap (or for `FfaPlay::end_mass`) and sent as pushes with steady reinforcements, and a sweep of every
//! enemy start still in. It reads only what it sees: the
//! starts, its fog, the buildings it remembers. Numbers: `Diff::ffa` (`FfaPlay`).

use super::army::{REACHED, army_worth};
use super::*;

impl Ai {
    /// Mix its free-for-all memory into the state hash: nothing outside a free-for-all (a duel and a team game hash as
    /// before).
    pub(crate) fn hash_ffa(&self, mix: &mut dyn FnMut(i32)) {
        if let Some((s, at)) = self.hit_by {
            mix(s as i32 + 1);
            mix(jsmath::to_i32(at * 30.0));
        }
        if !self.sightings.is_empty() {
            mix(self.sightings.len() as i32);
            for &(worth, at) in &self.sightings {
                mix(jsmath::to_i32(worth));
                mix(jsmath::to_i32(at * 30.0));
            }
        }
    }
}

impl World {
    /// Whether the game is a free-for-all: more than two seats, and no seat allied with another (fixed for the game). The
    /// only games the free-for-all rules play in: a duel, and every team game even once a seat's allies are out, play as
    /// before.
    pub fn free_for_all(&self) -> bool {
        let n = self.seats() as u8;
        n > 2 && (0..n).all(|a| (0..n).all(|b| a == b || !self.allies(a, b)))
    }

    /// Whether seat `me` plays a free-for-all's endgame (`FfaPlay::end_from`, `end_seats`): from that time, with that many
    /// seats or fewer still in.
    pub fn ffa_endgame(&self, me: u8) -> bool {
        let f = self.tuning(me).ffa;
        self.free_for_all()
            && self.time >= f.end_from
            && self.out.iter().filter(|&&o| !o).count() <= f.end_seats
    }

    /// Seat `me`'s foe in a free-for-all (None in any other game): in its endgame the weakest enemy it knows of
    /// (`weakest_known`); else the enemy whose fighters last came at its buildings (`Ai::hit_by`), within
    /// `FfaPlay::avenge_for`, if that one's start lies no more than `avenge_reach` times as far from its own as the
    /// nearest enemy's still in; else that nearest one (`nearest_foe`).
    pub fn ffa_foe_of(&self, me: u8) -> Option<u8> {
        if !self.free_for_all() {
            return None;
        }
        let near = self.nearest_foe(me);
        let brain = self.ai.get(me as usize).and_then(Option::as_ref);
        if self.ffa_endgame(me)
            && let Some(s) = brain.and_then(|a| self.weakest_known(me, a))
        {
            return Some(s);
        }
        let f = self.tuning(me).ffa;
        let d2 = |s: u8| {
            let (ax, ay) = self.map.bases[me as usize];
            let (bx, by) = self.map.bases[s as usize];
            (((ax - bx) as i64).pow(2) + ((ay - by) as i64).pow(2)) as f64
        };
        if let Some((s, at)) = brain.and_then(|a| a.hit_by)
            && s != near
            && !self.out[s as usize]
            && self.time - at <= f.avenge_for
            && d2(s) <= f.avenge_reach * f.avenge_reach * d2(near)
        {
            return Some(s);
        }
        Some(near)
    }

    /// The weakest enemy still in that seat `me` (brain `a`) knows a building of: the fewest buildings known, then the
    /// smallest army it last saw of it (`Ai::sightings`), then the nearest start, then the lower seat. None when it knows
    /// no building of any (its sweep looks for them).
    fn weakest_known(&self, me: u8, a: &Ai) -> Option<u8> {
        let (mx, my) = self.map.bases[me as usize];
        (0..self.seats() as u8)
            .filter(|&s| self.enemies(me, s) && !self.out[s as usize])
            .map(|s| (s, a.known.iter().filter(|k| k.4 == s).count()))
            .filter(|&(_, n)| n > 0)
            .min_by(|&(p, np), &(q, nq)| {
                let seen = |s: u8| a.sightings.get(s as usize).map_or(0.0, |v| v.0);
                let d2 = |s: u8| {
                    let (x, y) = self.map.bases[s as usize];
                    ((x - mx) as i64).pow(2) + ((y - my) as i64).pow(2)
                };
                np.cmp(&nq)
                    .then(seen(p).total_cmp(&seen(q)))
                    .then(d2(p).cmp(&d2(q)))
                    .then(p.cmp(&q))
            })
            .map(|(s, _)| s)
    }

    /// The worth of the armed enemies (`threat`) the seat taking its turn sees at its buildings `my_b` (within
    /// `ai_watch`'s reach), by seat.
    pub(super) fn attackers_at(&self, my_b: &[Id]) -> Vec<f64> {
        let homes: Vec<(f64, f64, f64)> = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .map(|b| (b.x, b.y, 420.0 + b.r))
            .collect();
        let mut worth = vec![0.0; self.seats()];
        for u in &self.units {
            if self.hostile(u.team)
                && u.kind.def().threat()
                && self.ai_sees_unit(u)
                && homes.iter().any(|&(x, y, r)| dist(u.x, u.y, x, y) < r)
            {
                worth[u.team as usize] += army_worth(u.kind);
            }
        }
        worth
    }

    /// In a free-for-all, what the seat taking its turn remembers at game time `t`: who came at its buildings (`at`, by
    /// seat, from `attackers_at`: the most worth, `FfaPlay::avenge_min` at least, ties to the lower seat), and each
    /// enemy's army as it last saw it (armed units, workers left out; a smaller sighting replaces a bigger one only once
    /// that is older than `Diff::sighting_age`).
    pub(super) fn note_ffa(&mut self, at: &[f64], t: f64) {
        let d = self.level();
        let n = self.seats();
        let mut seen = vec![0.0; n];
        for u in &self.units {
            if self.hostile(u.team)
                && !u.kind.def().worker
                && u.kind.def().armed()
                && self.ai_sees_unit(u)
            {
                seen[u.team as usize] += army_worth(u.kind);
            }
        }
        let came = (0..n)
            .filter(|&s| at[s] >= d.ffa.avenge_min)
            .max_by(|&p, &q| at[p].total_cmp(&at[q]).then(q.cmp(&p)));
        let ai = self.ai_mut();
        if let Some(s) = came {
            ai.hit_by = Some((s as u8, t));
        }
        ai.sightings.resize(n, (0.0, 0.0));
        for (memo, &w) in ai.sightings.iter_mut().zip(&seen) {
            if w > 0.0 && (w >= memo.0 || t - memo.1 > d.sighting_age) {
                *memo = (w, t);
            }
        }
    }

    /// Whether a wave out (`alive`) is winning at a building: one of its units within `REACHED` of an enemy building it
    /// sees, and not outmatched there (`outmatched`).
    pub(super) fn wave_winning(&self, alive: &[Id]) -> bool {
        let at_building = alive.iter().any(|&a| {
            let u = self.u(a);
            self.bldgs.iter().any(|b| {
                self.hostile(b.team)
                    && self.ai_sees(b.x, b.y)
                    && dist(u.x, u.y, b.x, b.y) < REACHED + b.r
            })
        });
        at_building && !self.outmatched(alive)
    }

    /// In its endgame, the starts its sweep looks at after its foe's (`sweep_point`): every other enemy's still in (its
    /// headquarters' center), the nearest the foe's first, ties to the lower seat. Empty outside its endgame.
    pub(super) fn endgame_starts(&self) -> Vec<(f64, f64)> {
        let me = self.seat();
        if !self.ffa_endgame(me) {
            return Vec::new();
        }
        let foe = self.foe();
        let center = |s: u8| {
            let (x, y) = self.map.bases[s as usize];
            ((x as f64 + 2.0) * TILE, (y as f64 + 2.0) * TILE)
        };
        let (fx, fy) = center(foe);
        let mut seats: Vec<u8> = (0..self.seats() as u8)
            .filter(|&s| s != foe && self.enemies(me, s) && !self.out[s as usize])
            .collect();
        seats.sort_by(|&p, &q| {
            let (px, py) = center(p);
            let (qx, qy) = center(q);
            dist(px, py, fx, fy)
                .total_cmp(&dist(qx, qy, fx, fy))
                .then(p.cmp(&q))
        });
        seats.into_iter().map(center).collect()
    }
}

impl World {
    /// Seat `seat`'s AI's free-for-all memory: the seat that last came at its buildings and when (tests and tools).
    #[doc(hidden)]
    pub fn ai_hit_by(&self, seat: u8) -> Option<(u8, f64)> {
        self.ai.get(seat as usize)?.as_ref()?.hit_by
    }

    /// Send seat `seat`'s AI's units `ids` out as its wave now, as its own wave would go (tests: a scene with a wave out).
    /// False, and nothing changes, for a seat without an AI or an id that is not a unit of its.
    #[doc(hidden)]
    pub fn ai_send_wave(&mut self, seat: u8, ids: &[Id]) -> bool {
        let t = self.time;
        if ids.is_empty()
            || !ids
                .iter()
                .all(|&id| self.unit(id).is_some_and(|u| u.team == seat))
        {
            return false;
        }
        let Some(a) = self.ai.get_mut(seat as usize).and_then(Option::as_mut) else {
            return false;
        };
        a.attacking = true;
        a.attackers = Some(ids.to_vec());
        a.wave_size = ids.len();
        a.last_wave = t;
        true
    }

    /// Seat `seat`'s AI's expected enemy army (`army_seen`: worth, when; tests and tools).
    #[doc(hidden)]
    pub fn ai_army_seen(&self, seat: u8) -> Option<(f64, f64)> {
        let a = self.ai.get(seat as usize)?.as_ref()?;
        Some((a.army_seen.0, a.army_seen.1))
    }
}

#[cfg(test)]
mod tests {
    use crate::ai::Brain;
    use crate::data::*;
    use crate::map::{Id, MapKind, MapSize};
    use crate::path::Pt;
    use crate::world::World;

    /// Seat 1's AI at Medium in a free-for-all of four on 96x96 at 25:00 (seat 3 out when `endgame`, else every seat
    /// in), ten Troopers at home, its last wave at 23:20 and its next waiting for ten: the world, its army and its brain.
    fn late(endgame: bool) -> (World, Vec<Id>, Brain) {
        let mut w = World::with_size(
            5,
            1,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS; 4],
        );
        w.set_ai_seats([true; 4]);
        w.set_ai_instant(true);
        w.out[3] = endgame;
        w.time = 1500.0;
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
        ai.last_wave = 1400.0;
        ai.wave = 10;
        ai.rally = Some(Pt { x: hx, y: hy });
        let my_b = w
            .bldgs
            .iter()
            .filter(|b| b.team == 1)
            .map(|b| b.id)
            .collect();
        let b = Brain {
            e: 1,
            t: 1500.0,
            my_b,
            army: army.clone(),
            rally: Pt { x: hx, y: hy },
            ..Brain::default()
        };
        assert_eq!(w.ffa_endgame(1), endgame);
        (w, army, b)
    }

    #[test]
    fn the_endgame_masses_then_sends_everything_whatever_its_strength_check() {
        // Ten Troopers, its wave of ten due, thirty of the foe's seen just now. Before the endgame it waits for strength;
        // in it, it masses for five minutes after its last wave left, short of its cap (100 s: it waits), then goes with
        // all ten (no reserve), whatever its strength, as a push fought to the last unit (400 s).
        let trooper = super::army_worth(UnitKind::Trooper);
        let cases = [
            (false, 1300.0, false),
            (true, 1400.0, false),
            (true, 1100.0, true),
        ];
        for (endgame, last, goes) in cases {
            let (mut w, army, mut b) = late(endgame);
            w.ai_mut().army_seen = (30.0 * trooper, 1499.0, 0.0);
            w.ai_mut().last_wave = last;
            w.ai_army(&mut b);
            let ai = w.ai();
            assert_eq!(ai.attacking, goes, "endgame {endgame}, last wave at {last}");
            if goes {
                assert!(ai.push, "a push");
                assert_eq!(ai.attackers.as_ref().map(Vec::len), Some(army.len()));
                assert!(ai.reserve.is_empty());
            }
        }
        // Short of its count after five minutes, it masses on.
        let (mut w, _, mut b) = late(true);
        w.ai_mut().wave = 16;
        w.ai_mut().last_wave = 1100.0;
        w.ai_army(&mut b);
        assert!(!w.ai().attacking, "ten of sixteen: it masses on");
    }

    #[test]
    fn an_endgame_wave_that_finds_nothing_keeps_sweeping() {
        for endgame in [false, true] {
            let (mut w, army, mut b) = late(endgame);
            let ai = w.ai_mut();
            ai.attacking = true;
            ai.attackers = Some(army.clone());
            ai.wave_size = army.len();
            ai.last_wave = 1200.0;
            w.ai_army(&mut b);
            assert_eq!(w.ai().attacking, endgame, "endgame {endgame}");
        }
    }

    #[test]
    fn the_endgame_sweep_looks_at_every_enemy_start_still_in() {
        let (mut w, _, _) = late(true);
        let foe = w.foe();
        let rest: Vec<u8> = (0..3).filter(|&s| s != 1 && s != foe).collect();
        let bases = w.map.bases.clone();
        let at = |s: u8| {
            let (x, y) = bases[s as usize];
            ((x as f64 + 2.0) * TILE, (y as f64 + 2.0) * TILE)
        };
        w.ai_mut().sweep = 1;
        assert_eq!(
            w.sweep_point(),
            at(rest[0]),
            "after its foe's start, the other's"
        );
        let (mut w, _, _) = late(false);
        w.ai_mut().sweep = 1;
        assert_ne!(
            w.sweep_point(),
            at(rest[0]),
            "outside the endgame, the fields by its foe's"
        );
    }

    #[test]
    fn the_endgame_reinforces_its_wave_at_any_level() {
        // Its wave of four at the foe's headquarters with nothing to stop it, three idle at home: Medium sends five at
        // most once a minute; in the endgame the three go.
        for endgame in [false, true] {
            let (mut w, army, mut b) = late(endgame);
            let foe = w.foe();
            let (fx, fy) = {
                let c = w
                    .bldgs
                    .iter()
                    .find(|c| c.team == foe && c.kind.def().hq)
                    .unwrap();
                (c.x, c.y)
            };
            for (i, &a) in army[..4].iter().enumerate() {
                let u = w.um(a);
                u.x = fx + 90.0 + i as f64 * 20.0;
                u.y = fy + 90.0;
            }
            let gone: Vec<Id> = army[7..].to_vec();
            for &a in &gone {
                w.damage(a, 1e9, None);
            }
            w.update_fog();
            let wave = army[..4].to_vec();
            let ai = w.ai_mut();
            ai.attacking = true;
            ai.attackers = Some(wave.clone());
            ai.wave_size = 4;
            ai.last_wave = 1490.0;
            b.army = army[..7].to_vec();
            w.ai_army(&mut b);
            let out = w.ai().attackers.clone().unwrap_or_default().len();
            assert_eq!(out, if endgame { 7 } else { 4 }, "endgame {endgame}");
        }
    }
}
