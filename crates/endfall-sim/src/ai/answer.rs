//! Answers to what the AI has seen (`data::Answer`, Hard and up; Hard reacts, Dec 6): the most of each class of enemy
//! units it saw at once lately (`Ai::seen`), whether that alarms it, and what an alarm asks of its build order, mix and
//! research. Its levels without answers (`Diff::reacts` empty: Easy, Medium) never read or fill any of it.

use super::*;

/// How far (tiles) from a headquarters' middle its towers count as that base's (`Answer::towers`).
const BASE_TOWERS_WITHIN: f64 = 10.0;

impl World {
    /// Whether enemy unit `u` is of an answer's class (`Threat`).
    fn of_threat(u: &crate::world::Unit, of: Threat) -> bool {
        let d = u.kind.def();
        if d.worker || !d.armed() {
            return false;
        }
        match of {
            Threat::Air => d.air,
            Threat::Siege => !d.air && d.weapon.is_some_and(|w| w.min_range > 0.0),
            Threat::Kinds(ks) => !d.air && ks.contains(&u.kind),
        }
    }

    /// Note the enemy units of each answer's class in sight now (`update_knowledge`): the most seen at once is kept for
    /// the answer's `memory`, then the current sighting replaces it (as `Ai::siege_seen`).
    pub(crate) fn note_answers(&mut self) {
        let answers = self.level().reacts;
        if answers.is_empty() {
            return;
        }
        let t = self.time;
        let now: Vec<Seen> = answers
            .iter()
            .map(|a| {
                let mut s = Seen {
                    when: t,
                    ..Seen::default()
                };
                for u in self.units.iter().filter(|u| {
                    self.hostile(u.team) && self.ai_sees_unit(u) && Self::of_threat(u, a.of)
                }) {
                    s.worth += u.kind.def().cost[0] as f64;
                    s.count += 1;
                }
                s
            })
            .collect();
        let ai = self.ai_mut();
        ai.seen.resize(answers.len(), Seen::default());
        for ((memo, n), a) in ai.seen.iter_mut().zip(now).zip(answers) {
            if n.worth >= memo.worth || t - memo.when > a.memory {
                *memo = n;
            }
        }
    }

    /// The answers the seat taking its turn is alarmed into now, with their sightings: enemy units of the class worth
    /// its `alarm` or more seen at once, within its `memory`.
    pub(crate) fn alarms(&self) -> Vec<(Answer, Seen)> {
        let (t, answers) = (self.time, self.level().reacts);
        if answers.is_empty() {
            return Vec::new();
        }
        answers
            .iter()
            .zip(&self.ai().seen)
            .filter(|(a, s)| a.alarm > 0.0 && s.worth >= a.alarm && t - s.when <= a.memory)
            .map(|(a, s)| (*a, *s))
            .collect()
    }

    /// Whether it is alarmed into an answer of class `of`, and how many of them it remembers.
    pub(crate) fn alarmed(&self, of: Threat) -> Option<Seen> {
        self.alarms()
            .into_iter()
            .find(|(a, _)| a.of == of)
            .map(|(_, s)| s)
    }

    /// Seat `e`'s units of kind `k`, queued ones counted.
    pub(crate) fn own_with_queued(&self, e: u8, k: UnitKind) -> usize {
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
    }

    /// Whether every answer it is alarmed into is met (its research waits until then, `ai_research`): against air, its
    /// anti-air answer at two a flyer (`anti_air`, `enemy_air`); otherwise its answer's unit at its `floor`.
    pub(crate) fn answered(&self, e: u8, enemy_air: usize, anti_air: usize) -> bool {
        self.alarms().iter().all(|(a, _)| match a.of {
            Threat::Air => anti_air >= enemy_air * 2,
            _ => a
                .unit
                .is_none_or(|k| self.own_with_queued(e, k) >= a.floor.max(1)),
        })
    }

    /// The least of `k` its alarms ask for (`Answer::floor`, for the answer's unit), 0 for none.
    pub(crate) fn answer_floor(&self, k: UnitKind) -> usize {
        self.alarms()
            .iter()
            .filter(|(a, _)| a.unit == Some(k))
            .map(|(a, _)| a.floor)
            .max()
            .unwrap_or(0)
    }

    /// The most share of its army its line may be (`Answer::line_cap`), 1.0 when no alarm caps it.
    pub(crate) fn answer_line_cap(&self) -> f64 {
        self.alarms()
            .iter()
            .map(|(a, _)| a.line_cap)
            .fold(1.0, f64::min)
    }

    /// Seat `e`'s mix with its alarms' entries over it (`Answer::mix_over`: one per that many line units, from now, the
    /// more frequent where its mix has the kind), for kinds its people trains.
    pub(crate) fn answer_mix(
        &self,
        e: u8,
        mut mix: Vec<(UnitKind, usize, f64)>,
    ) -> Vec<(UnitKind, usize, f64)> {
        let f = self.factions[e as usize];
        for (a, _) in self.alarms() {
            for &(k, per) in a.mix_over {
                if !f.trains(k) {
                    continue;
                }
                match mix.iter_mut().find(|m| m.0 == k) {
                    Some(m) => *m = (k, m.1.min(per), 0.0),
                    None => mix.push((k, per, 0.0)),
                }
            }
        }
        mix
    }

    /// The building its alarms want next for their answer's unit (`Answer::unit`), if it cannot train it yet: the unit's
    /// own requirement, then a building that trains it (each of them after its own requirement), none already placed;
    /// with the share of its price its factories hold back for it (`Answer::tech_hold`).
    pub(crate) fn answer_building(&self, e: u8, my_b: &[Id]) -> Option<(BldgKind, f64)> {
        let f = self.factions[e as usize];
        let s = &f.ai;
        for (a, _) in self.alarms() {
            let Some(k) = a.unit.filter(|&k| f.trains(k)) else {
                continue;
            };
            // (what stands in the way, nearest first: a building it needs and has not placed)
            let mut need = k.def().req.filter(|&r| self.ai_count(my_b, false, r) == 0);
            if need.is_none() {
                let trains = [Some(s.rax), Some(s.air), s.heavy, s.tech2]
                    .into_iter()
                    .flatten()
                    .find(|b| b.def().trains.contains(&k));
                need = trains.filter(|&b| self.ai_count(my_b, false, b) == 0);
            }
            // (a building whose own requirement is missing: that first, if it may build it)
            let need = need.map(|b| match b.def().req {
                Some(r) if !self.has_req(e, b) && self.ai_count(my_b, false, r) == 0 => r,
                _ => b,
            });
            if let Some(b) = need.filter(|&b| f.builds(b)) {
                return Some((b, a.tech_hold));
            }
        }
        None
    }

    /// Where its alarms want another tower (`Answer::towers` by each headquarters, expansions too): the middle of its
    /// first headquarters with fewer than that many of its towers (placed) within `BASE_TOWERS_WITHIN` tiles.
    pub(crate) fn answer_tower_base(&self, e: u8, my_b: &[Id]) -> Option<(f64, f64)> {
        let want = self
            .alarms()
            .iter()
            .map(|(a, _)| a.towers)
            .max()
            .unwrap_or(0);
        if want == 0 {
            return None;
        }
        let tower = self.factions[e as usize].ai.tower;
        let cap = self
            .level()
            .tower_max
            .iter()
            .find(|m| m.0 == tower)
            .map_or(usize::MAX, |m| m.1);
        let hqs = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .filter(|b| b.kind.def().hq)
            .count();
        // (its level's most, `tower_max`; and no more than its bases ask for and its clock's, should a crowded base put
        // its towers farther out than it counts)
        let have = self.ai_count(my_b, false, tower);
        if have >= cap || have >= want * hqs + self.tower_times(e).len() {
            return None;
        }
        let at = |b: &crate::world::Bldg| {
            (
                b.tx as f64 + b.w as f64 / 2.0,
                b.ty as f64 + b.h as f64 / 2.0,
            )
        };
        let towers: Vec<(f64, f64)> = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .filter(|b| b.kind == tower)
            .map(at)
            .collect();
        my_b.iter()
            .filter_map(|&id| self.bldg(id))
            .filter(|b| b.done && b.kind.def().hq)
            .map(at)
            .find(|&(x, y)| {
                towers
                    .iter()
                    .filter(|&&(tx, ty)| jsmath::hypot(tx - x, ty - y) <= BASE_TOWERS_WITHIN)
                    .count()
                    < want
            })
    }
}
