//! Hard's judgment of what it has seen (`data::Wits`; Hard reacts, step 3, Dec 8): the soft target among the enemy
//! headquarters it knows, a wave that turns back before a fight it has seen it would lose, a foe's wave coming its way,
//! its home army while it expands, and a timing chosen from what it scouted. A level whose `Wits` are off (Easy,
//! Medium) never reads any of it.

use super::army::army_worth;
use super::*;

/// How far (tiles) from an enemy's start one of its headquarters is an expansion (`World::foe_expanded`).
const EXPANDED_FROM: f64 = 8.0;

impl World {
    /// The judgment the seat taking its turn plays by: its tuning's (`Diff::wits`), none while it has an ally still in
    /// (`World::has_ally`: team play has its own help, rendezvous and arrival rules, ai/team.rs; with these over them the
    /// Kingdom's share of Hard's team games went from 77% to 83%, Dec 8).
    pub(crate) fn wits(&self) -> Wits {
        if self.has_ally(self.seat()) {
            WITS_OFF
        } else {
            self.level().wits
        }
    }

    /// Whether the seat taking its turn knows of a headquarters of its foe's away from the foe's start (an expansion).
    pub(crate) fn foe_expanded(&self) -> bool {
        let foe = self.foe();
        let (fx, fy) = self.foe_base();
        self.ai().known.iter().any(|k| {
            k.3 && k.4 == foe
                && self.bldg(k.0).is_some()
                && jsmath::hypot(k.1 / TILE - fx, k.2 / TILE - fy) > EXPANDED_FROM
        })
    }

    /// The soft target (`Wits::soft_within`): of the foe's headquarters it knows, those with no working tower it knows
    /// of within that many tiles, the nearest its rally point; None when there is none (or the rule is off).
    pub(crate) fn soft_target(&self) -> Option<(f64, f64)> {
        let within = self.wits().soft_within * TILE;
        if within <= 0.0 {
            return None;
        }
        let foe = self.foe();
        let known = &self.ai().known;
        let towers: Vec<(f64, f64)> = known
            .iter()
            .filter(|k| {
                self.bldg(k.0)
                    .is_some_and(|b| b.done && b.kind.def().weapon.is_some())
            })
            .map(|k| (k.1, k.2))
            .collect();
        let rally = self.ai().rally?;
        known
            .iter()
            .filter(|k| k.3 && k.4 == foe && self.bldg(k.0).is_some())
            .filter(|k| towers.iter().all(|&(x, y)| dist(x, y, k.1, k.2) > within))
            .min_by(|p, q| {
                dist(p.1, p.2, rally.x, rally.y)
                    .total_cmp(&dist(q.1, q.2, rally.x, rally.y))
                    .then(p.0.cmp(&q.0))
            })
            .map(|k| (k.1, k.2))
    }

    /// Whether a wave out turns back before contact (`Wits::turn_back`): no enemy fighter it sees within
    /// `turn_contact` of one of its units, and the enemy fighters and working towers it sees within `turn_reach` of its
    /// middle worth more than `turn_back` times its own armed units.
    pub(crate) fn turns_back(&self, alive: &[Id]) -> bool {
        let w = self.wits();
        if w.turn_back <= 0.0 || alive.is_empty() {
            return false;
        }
        let at: Vec<(f64, f64)> = alive.iter().map(|&a| (self.u(a).x, self.u(a).y)).collect();
        let n = at.len() as f64;
        let (mx, my) = at.iter().fold((0.0, 0.0), |(x, y), p| (x + p.0, y + p.1));
        let (mx, my) = (mx / n, my / n);
        let fighters: Vec<&crate::world::Unit> = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().worker && u.kind.def().armed())
            .filter(|u| self.ai_sees_unit(u))
            .collect();
        let near = w.turn_contact * TILE;
        let contact = fighters
            .iter()
            .any(|u| at.iter().any(|&(x, y)| dist(x, y, u.x, u.y) < near));
        if contact {
            return false;
        }
        let reach = w.turn_reach * TILE;
        let theirs: f64 = fighters
            .iter()
            .filter(|u| dist(u.x, u.y, mx, my) < reach)
            .map(|u| army_worth(u.kind))
            .sum::<f64>()
            + self
                .bldgs
                .iter()
                .filter(|b| {
                    self.hostile(b.team)
                        && b.done
                        && b.kind.def().weapon.is_some()
                        && self.ai_sees(b.x, b.y)
                        && dist(b.x, b.y, mx, my) < reach
                })
                .map(|b| b.kind.def().cost[0] as f64)
                .sum::<f64>();
        let mine: f64 = alive
            .iter()
            .filter(|&&a| self.u(a).kind.def().armed())
            .map(|&a| army_worth(self.u(a).kind))
            .sum();
        theirs > w.turn_back * mine
    }

    /// Whether a foe's wave comes its way (`Wits::hold_coming`): the enemy fighters it sees nearer its own start than
    /// their own seat's are worth that many times `mine` or more.
    pub(crate) fn foe_coming(&self, mine: f64) -> bool {
        let hold = self.wits().hold_coming;
        if hold <= 0.0 {
            return false;
        }
        let seat = self.seat() as usize;
        let start = |s: usize| {
            let (x, y) = self.map.bases[s];
            ((x as f64 + 2.0) * TILE, (y as f64 + 2.0) * TILE)
        };
        let home = start(seat);
        let coming: f64 = self
            .units
            .iter()
            .filter(|u| self.hostile(u.team) && !u.kind.def().worker && u.kind.def().armed())
            .filter(|u| self.ai_sees_unit(u))
            .filter(|u| {
                let theirs = start(u.team as usize);
                dist(u.x, u.y, home.0, home.1) < dist(u.x, u.y, theirs.0, theirs.1)
            })
            .map(|u| army_worth(u.kind))
            .sum();
        coming > 0.0 && coming >= hold * mine
    }

    /// Whether seat `e` keeps a home army as it expands (`Wits::home_floor`): a headquarters of its going up.
    pub(crate) fn expanding(&self, e: u8) -> bool {
        self.wits().home_floor > 0.0
            && self
                .bldgs
                .iter()
                .any(|b| b.team == e && !b.done && b.kind.def().hq)
    }

    /// A timing chosen from what it scouted (`Wits::switch`): an opening of its `from`, before its first wave and by its
    /// time, that knows of the foe's expansion while the most of the foe's army it saw is worth its `army` or less, plays
    /// its `to` from now (in that opening's style, with its style's draws). Once: the new opening is not a `from`.
    pub(crate) fn tend_switch(&mut self) {
        let hq = self.factions[self.seat() as usize].hq;
        let level = self.diff_of(self.seat());
        for sw in self.wits().switch {
            let ai = self.ai();
            let now = ai.opening.map(|i| OPENINGS[i].name);
            if !now.is_some_and(|n| sw.from.contains(&n))
                || (ai.last_wave >= 0.0 && !sw.after_first)
                || self.time > sw.by
                || ai.army_seen.0 > sw.army
                || self
                    .ai_plans
                    .get(self.seat() as usize)
                    .copied()
                    .flatten()
                    .is_some()
                // (nor a seat that plays a plan code that sets anything: the plan is its game; an empty one plays as Hard)
                || self.planned()
                || !self.foe_expanded()
            {
                continue;
            }
            // (its people's, never drawn or drawn at its level: Medium and Hard each have a motor pool)
            let Some(to) = OPENINGS.iter().find(|o| {
                o.name == sw.to && o.hq == hq && (o.levels.is_empty() || o.levels.contains(&level))
            }) else {
                continue;
            };
            let r = self.ai().draws;
            self.settle_opening(Some(to), to.style, r);
            return;
        }
    }

    /// Whether the seat taking its turn plays an opening it may switch from on what it sees (`Wits::switch`), before its
    /// time to.
    pub(crate) fn may_switch(&self) -> bool {
        !self.planned()
            && self.wits().switch.iter().any(|sw| {
                self.time <= sw.by
                    && self
                        .ai()
                        .opening
                        .is_some_and(|i| sw.from.contains(&OPENINGS[i].name))
            })
    }

    /// Whether the seat taking its turn plays a plan code that sets anything (`World::plan_of`; an empty plan plays as
    /// Hard).
    fn planned(&self) -> bool {
        self.plan_of(self.seat())
            .is_some_and(|p| *p != crate::data::Plan::default())
    }
}
