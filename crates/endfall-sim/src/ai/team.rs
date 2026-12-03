//! Play beside allies (the PM, Dec 3: in team games allies never helped, and their waves came alone): only in a game
//! where the seat has an ally still in (`World::has_ally`), so a duel plays exactly as before. It answers an attack on an
//! ally's base it sees (`ally_call`, `tend_help`), plays against the team's shared foe (`team_foe_of`: the same seat for
//! every ally, from the starts alone, unless an ally is already pressing an enemy it sees, `pressed_foe`), gathers at
//! the team's rendezvous (`rendezvous`) and joins an ally's attack (`joins_ally`). It reads only what any player on its
//! team sees: the starts, the shared fog, its allies' units. Never another seat's brain, nor whether a seat is an AI: a
//! person's attack draws it as an AI ally's does. Numbers: `Diff::team` (`TeamPlay`).

use super::army::{REACHED, army_worth};
use super::*;
use crate::world::Task;

/// An ally's fighters this near (px) a point count as there: at the attack it helps against, at the rendezvous.
const NEAR: f64 = 12.0 * TILE;
/// An ally's fighters this far (px) from every building of their own seat are out (on their way somewhere).
const OUT: f64 = 20.0 * TILE;
/// An ally is on its way out with at least this many fighters out.
const OUT_COUNT: usize = 3;
/// Idle helpers farther than this (px) from the attack walk on to it.
const HELP_THERE: f64 = 4.0 * TILE;
/// While it helps, more of its fighters at home join its helpers at most this often (s), while the attack still
/// outweighs them.
const HELP_AGAIN: f64 = 10.0;

/// An attack on an ally's base that the seat sees: the ally, where (the attacker nearest its buildings) and the attackers'
/// worth.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Call {
    pub ally: u8,
    pub x: f64,
    pub y: f64,
    pub worth: f64,
}

/// Its helpers out at an ally's base: the ally, the units, where they go, since when, and since when the ally's base
/// has been clear (None: still under attack). Hashed (`World::state_hash`).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Help {
    pub ally: u8,
    pub units: Vec<Id>,
    pub x: f64,
    pub y: f64,
    pub since: f64,
    pub clear_since: Option<f64>,
    /// When it last sent fighters to it.
    pub sent_at: f64,
}

impl Help {
    /// Mix it into the state hash.
    pub(crate) fn hash(&self, mix: &mut dyn FnMut(i32)) {
        mix(self.ally as i32 + 1);
        mix(self.units.len() as i32);
        for &u in &self.units {
            mix(u as i32);
        }
        mix(jsmath::to_i32(self.x));
        mix(jsmath::to_i32(self.y));
        mix(jsmath::to_i32(self.since * 30.0));
        mix(self.clear_since.map_or(-1, |c| jsmath::to_i32(c * 30.0)));
        mix(jsmath::to_i32(self.sent_at * 30.0));
    }
}

impl World {
    /// Whether seat `me` has an ally still in (another seat on its team that is not out): the only games the team rules
    /// play in.
    pub fn has_ally(&self, me: u8) -> bool {
        (0..self.seats() as u8).any(|s| s != me && self.allies(me, s) && !self.out[s as usize])
    }

    /// The lowest seat of `me`'s team: where its seat order starts for the team's ties (the same for every ally).
    fn team_lead(&self, me: u8) -> u8 {
        (0..self.seats() as u8)
            .find(|&s| self.allies(me, s))
            .unwrap_or(me)
    }

    /// Seat `s` in the order of `me`'s team (counted from its lowest seat round the seats).
    fn team_rank(&self, me: u8, s: u8) -> usize {
        let n = self.seats();
        (s as usize + n - self.team_lead(me) as usize) % n
    }

    /// The team's foe for seat `me` (`foe_of` with an ally still in): the enemy still in that an ally's fighters press at
    /// one of its buildings `me` sees (`pressed_foe`), else the one whose start lies nearest the team's living seats' (the
    /// least sum of squared start-to-start distances), ties by seat in the team's order. Every ally finds the same one:
    /// the starts are public, and the fog is shared. None with no enemy still in.
    pub(crate) fn team_foe_of(&self, me: u8) -> Option<u8> {
        self.pressed_foe(me).or_else(|| self.start_foe(me))
    }

    /// The team's foe by the starts alone (`team_foe_of`).
    pub fn start_foe(&self, me: u8) -> Option<u8> {
        let n = self.seats() as u8;
        let mates: Vec<u8> = (0..n)
            .filter(|&a| self.allies(me, a) && !self.out[a as usize])
            .collect();
        let d2 = |a: u8, b: u8| {
            let (ax, ay) = self.map.bases[a as usize];
            let (bx, by) = self.map.bases[b as usize];
            ((ax - bx) as i64).pow(2) + ((ay - by) as i64).pow(2)
        };
        (0..n)
            .filter(|&s| self.enemies(me, s) && !self.out[s as usize])
            .min_by_key(|&s| {
                let sum: i64 = mates.iter().map(|&a| d2(a, s)).sum();
                (sum, self.team_rank(me, s))
            })
    }

    /// The enemy still in whose buildings `me`'s allies press (their fighters, not `me`'s, worth `TeamPlay::press_min`
    /// or more within `REACHED` of buildings of its that `me` sees now), the most worth first, ties by seat in the team's
    /// order. A person's fighters count as an AI's do: what is seen, never what is meant.
    pub fn pressed_foe(&self, me: u8) -> Option<u8> {
        let press = self.tuning(me).team.press_min;
        let n = self.seats();
        let vis = self.vis.get(me as usize)?;
        let seen = |x: f64, y: f64| {
            let (tx, ty) = self.map.tile_of(x, y);
            vis.get(self.map.idx(tx, ty)).is_some_and(|&v| v != 0)
        };
        let targets: Vec<(f64, f64, f64, u8)> = self
            .bldgs
            .iter()
            .filter(|b| self.enemies(me, b.team) && !self.out[b.team as usize] && seen(b.x, b.y))
            .map(|b| (b.x, b.y, b.r, b.team))
            .collect();
        if targets.is_empty() {
            return None;
        }
        let mut worth = vec![0.0; n];
        for u in &self.units {
            if u.team == me
                || !self.allies(me, u.team)
                || self.out[u.team as usize]
                || u.inside()
                || !u.kind.def().threat()
            {
                continue;
            }
            if let Some(t) = targets
                .iter()
                .find(|t| dist(u.x, u.y, t.0, t.1) < REACHED + t.2)
            {
                worth[t.3 as usize] += army_worth(u.kind);
            }
        }
        (0..n as u8)
            .filter(|&s| worth[s as usize] > 0.0 && worth[s as usize] >= press)
            .max_by(|&a, &b| {
                worth[a as usize]
                    .total_cmp(&worth[b as usize])
                    .then(self.team_rank(me, b).cmp(&self.team_rank(me, a)))
            })
    }

    /// The attack on an ally's base the seat taking its turn answers, if any: for each ally still in (seat order), the
    /// armed enemies it sees within its buildings' reach (`ai_watch`'s), by worth; the ally under the most, ties to the
    /// lower seat. Where: the attacker nearest one of the ally's buildings (ties to the lower id).
    pub(crate) fn ally_call(&self) -> Option<Call> {
        let me = self.seat();
        let mut best: Option<Call> = None;
        for a in 0..self.seats() as u8 {
            if a == me || !self.allies(me, a) || self.out[a as usize] {
                continue;
            }
            let theirs: Vec<(f64, f64, f64)> = self
                .bldgs
                .iter()
                .filter(|b| b.team == a)
                .map(|b| (b.x, b.y, 420.0 + b.r))
                .collect();
            let mut worth = 0.0;
            let mut at: Option<(f64, f64, f64)> = None;
            for u in &self.units {
                if !self.hostile(u.team) || !u.kind.def().threat() || !self.ai_sees_unit(u) {
                    continue;
                }
                let near = theirs
                    .iter()
                    .map(|&(x, y, r)| dist(u.x, u.y, x, y) - r)
                    .fold(f64::INFINITY, f64::min);
                if near < 0.0 {
                    worth += army_worth(u.kind);
                    if at.is_none_or(|p| near < p.2) {
                        at = Some((u.x, u.y, near));
                    }
                }
            }
            if let Some((x, y, _)) = at
                && best.is_none_or(|b| worth > b.worth)
            {
                best = Some(Call {
                    ally: a,
                    x,
                    y,
                    worth,
                });
            }
        }
        best
    }

    /// The worth of the fighters of `me`'s allies (not `me`'s own) within `NEAR` of (x, y).
    fn allied_worth_near(&self, me: u8, x: f64, y: f64) -> f64 {
        self.units
            .iter()
            .filter(|u| u.team != me && self.allies(me, u.team) && !self.out[u.team as usize])
            .filter(|u| u.kind.def().threat() && !u.inside() && dist(u.x, u.y, x, y) < NEAR)
            .map(|u| army_worth(u.kind))
            .sum()
    }

    /// Helping an ally (`TeamPlay`): its helpers out stay on it until the ally's base has been clear for `help_clear`,
    /// `help_for` has passed, they are gone or its own base is attacked (`home_threat`), then walk home (while the attack
    /// still outweighs them, more from home join them every `HELP_AGAIN` at most); with none out
    /// and its own base quiet, an attack on an ally (`call`) worth `help_min` or more, within `help_reach` of its rally,
    /// draws its idle fighters at home (its reserve kept home), the nearest first, until they and the ally's fighters
    /// there are worth `help_ratio` times the attackers, from at most `help_share` of its army at home by worth (all of
    /// it against an attack worth more than that whole army: the team's fight, and it is next): one
    /// attack-move, a click; or its wave out, not yet at its goal (`goal`) and nearer the attack, when the attack is worth
    /// `divert_share` of it. Returns the army without its helpers (out of its waves while they help).
    pub(super) fn tend_help(
        &mut self,
        army: Vec<Id>,
        call: Option<Call>,
        home_threat: bool,
        rally: Pt,
        t: f64,
    ) -> Vec<Id> {
        let tm = self.level().team;
        if let Some(h) = self.ai().helping.clone() {
            let units: Vec<Id> = h
                .units
                .iter()
                .copied()
                .filter(|a| army.contains(a))
                .collect();
            let same = call.filter(|c| c.ally == h.ally);
            let clear_since = if same.is_some() {
                None
            } else {
                h.clear_since.or(Some(t))
            };
            let done = units.is_empty()
                || home_threat
                || self.out[h.ally as usize]
                || clear_since.is_some_and(|c| t - c >= tm.help_clear)
                || t - h.since >= tm.help_for;
            if done {
                if !units.is_empty() {
                    let home = units.iter().map(|&a| (a, rally.x, rally.y)).collect();
                    self.ai_order(Why::Fight, Order::Move(home));
                }
                self.ai_mut().helping = None;
                return army;
            }
            let (x, y) = same.map_or((h.x, h.y), |c| (c.x, c.y));
            // (the attack still outweighs its helpers and the ally's own there: more from home, now and then)
            let mut units = units;
            let mut sent_at = h.sent_at;
            if let Some(c) = same
                && t - h.sent_at >= HELP_AGAIN
            {
                let coming: f64 = units.iter().map(|&a| army_worth(self.u(a).kind)).sum();
                let need = tm.help_ratio * c.worth
                    - self.allied_worth_near(self.seat(), c.x, c.y)
                    - coming;
                if need > 0.0 {
                    let rest: Vec<Id> = army
                        .iter()
                        .copied()
                        .filter(|a| !units.contains(a))
                        .collect();
                    let more = self.send_helpers(&rest, c, need);
                    if !more.is_empty() {
                        sent_at = t;
                        units.extend(more);
                    }
                }
            }
            let idle: Vec<(Id, f64, f64)> = units
                .iter()
                .copied()
                .filter(|&a| {
                    let u = self.u(a);
                    self.ai_task(a) == Task::Idle && dist(u.x, u.y, x, y) > HELP_THERE
                })
                .map(|a| (a, x, y))
                .collect();
            if !idle.is_empty() {
                self.ai_order(Why::Fight, Order::AttackMove(idle, false));
            }
            self.ai_mut().helping = Some(Help {
                units: units.clone(),
                x,
                y,
                clear_since,
                sent_at,
                ..h
            });
            return army.into_iter().filter(|a| !units.contains(a)).collect();
        }
        let Some(c) = call else {
            return army;
        };
        if home_threat
            || c.worth < tm.help_min
            || dist(rally.x, rally.y, c.x, c.y) > tm.help_reach * TILE
        {
            return army;
        }
        let me = self.seat();
        let need = tm.help_ratio * c.worth - self.allied_worth_near(me, c.x, c.y);
        if need <= 0.0 {
            return army; // (its ally holds: enough of the team stands there already)
        }
        if let Some(sent) = self.divert_wave(&army, c, t) {
            self.start_help(c, sent.clone(), t);
            return army.into_iter().filter(|a| !sent.contains(a)).collect();
        }
        let sent = self.send_helpers(&army, c, need);
        if sent.is_empty() {
            return army;
        }
        self.start_help(c, sent.clone(), t);
        army.into_iter().filter(|a| !sent.contains(a)).collect()
    }

    /// Its idle fighters at home among `army` (not out with its wave, nor its reserve) sent at attack `c`, the nearest
    /// first, until worth `need`, from at most `help_share` of its army at home by worth (all of it when `need` is more
    /// than that whole army): one attack-move, a click. Returns those sent.
    fn send_helpers(&mut self, army: &[Id], c: Call, need: f64) -> Vec<Id> {
        let tm = self.level().team;
        let ai = self.ai();
        let out = ai
            .attackers
            .clone()
            .filter(|_| ai.attacking)
            .unwrap_or_default();
        let reserve = ai.reserve.clone();
        let home: Vec<Id> = army.iter().copied().filter(|a| !out.contains(a)).collect();
        let home_worth: f64 = home
            .iter()
            .filter(|&&a| self.u(a).kind.def().armed())
            .map(|&a| army_worth(self.u(a).kind))
            .sum();
        let mut free: Vec<Id> = home
            .iter()
            .copied()
            .filter(|a| !reserve.contains(a))
            .filter(|&a| {
                matches!(
                    self.ai_task(a),
                    Task::Idle | Task::Move { .. } | Task::AMove { .. }
                ) && Self::hits_of(self.u(a).kind).0
            })
            .collect();
        free.sort_by(|&p, &q| {
            let (up, uq) = (self.u(p), self.u(q));
            dist(up.x, up.y, c.x, c.y)
                .total_cmp(&dist(uq.x, uq.y, c.x, c.y))
                .then(p.cmp(&q))
        });
        // (against an attack bigger than its whole army at home, everything: the team's fight, and it is next)
        let cap = if need >= home_worth {
            home_worth
        } else {
            tm.help_share * home_worth
        };
        let (mut sent, mut worth) = (Vec::new(), 0.0);
        for a in free {
            let w = army_worth(self.u(a).kind);
            if worth >= need || worth + w > cap {
                break;
            }
            worth += w;
            sent.push(a);
        }
        if !sent.is_empty() {
            let order = sent.iter().map(|&a| (a, c.x, c.y)).collect();
            self.ai_order(Why::Fight, Order::AttackMove(order, false));
            self.ai_pace(&sent);
        }
        sent
    }

    fn start_help(&mut self, c: Call, units: Vec<Id>, t: f64) {
        self.ai_mut().helping = Some(Help {
            ally: c.ally,
            units,
            x: c.x,
            y: c.y,
            since: t,
            clear_since: None,
            sent_at: t,
        });
    }

    /// Its wave out turned to help against `c` (`TeamPlay::divert_share`): while none of it has reached an enemy building
    /// it knows (`REACHED`) and its units stand nearer the attack than its goal, against an attack of that share of its
    /// worth or more. The wave is over (`WaveEnd::Helped`); its units, sent at the attack, are returned.
    fn divert_wave(&mut self, army: &[Id], c: Call, t: f64) -> Option<Vec<Id>> {
        let share = self.level().team.divert_share;
        let ai = self.ai();
        if share <= 0.0 || !ai.attacking {
            return None;
        }
        let wave: Vec<Id> = ai
            .attackers
            .iter()
            .flatten()
            .copied()
            .filter(|a| army.contains(a))
            .collect();
        if wave.is_empty() {
            return None;
        }
        let worth: f64 = wave.iter().map(|&a| army_worth(self.u(a).kind)).sum();
        let at_goal = wave.iter().any(|&a| {
            let u = self.u(a);
            ai.known.iter().any(|k| dist(u.x, u.y, k.1, k.2) < REACHED)
        });
        let (gx, gy) = self.attack_target();
        let k = wave.len() as f64;
        let cx = wave.iter().map(|&a| self.u(a).x).sum::<f64>() / k;
        let cy = wave.iter().map(|&a| self.u(a).y).sum::<f64>() / k;
        if at_goal || c.worth < share * worth || dist(cx, cy, c.x, c.y) >= dist(cx, cy, gx, gy) {
            return None;
        }
        let order = wave.iter().map(|&a| (a, c.x, c.y)).collect();
        self.ai_order(Why::Fight, Order::AttackMove(order, false));
        self.ai_pace(&wave);
        let ai = self.ai_mut();
        ai.attacking = false;
        ai.attackers = None;
        ai.staging = None;
        ai.last_wave = t;
        ai.notes.ended = Some(crate::world::WaveEnd::Helped);
        Some(wave)
    }

    /// The team's rendezvous for the seat taking its turn: `tiles` short of its team's foe's start (`foe`) towards the
    /// middle of its team's living seats' starts, on ground a walker may stand on: the same spot for every ally (its foe
    /// is the team's). None when the team's middle lies that near the foe's start already.
    pub(super) fn rendezvous(&self, tiles: f64) -> Option<(f64, f64)> {
        let me = self.seat();
        let (fx, fy) = self.foe_base();
        let (fx, fy) = (fx * TILE, fy * TILE);
        let mates: Vec<u8> = (0..self.seats() as u8)
            .filter(|&a| self.allies(me, a) && !self.out[a as usize])
            .collect();
        let k = mates.len() as f64;
        let mx = mates
            .iter()
            .map(|&a| (self.map.bases[a as usize].0 as f64 + 2.0) * TILE)
            .sum::<f64>()
            / k;
        let my = mates
            .iter()
            .map(|&a| (self.map.bases[a as usize].1 as f64 + 2.0) * TILE)
            .sum::<f64>()
            / k;
        let d = dist(fx, fy, mx, my);
        let back = tiles * TILE;
        if d <= back + 4.0 * TILE {
            return None;
        }
        let (sx, sy) = (fx + (mx - fx) / d * back, fy + (my - fy) / d * back);
        let foot = crate::map::Foot {
            class: Move::Walk,
            water: self.water,
        };
        let (tx, ty) = self.map.tile_of(sx, sy);
        let (px, py) = self.map.nearest_passable_to(foot, tx, ty, 6, (mx, my))?;
        Some((px as f64 * TILE + 16.0, py as f64 * TILE + 16.0))
    }

    /// Whether an ally of the seat taking its turn is on its way out: `OUT_COUNT` or more of its fighters `OUT` from every
    /// building of its own.
    fn ally_out(&self) -> bool {
        let me = self.seat();
        (0..self.seats() as u8)
            .filter(|&a| a != me && self.allies(me, a) && !self.out[a as usize])
            .any(|a| {
                let homes: Vec<(f64, f64)> = self
                    .bldgs
                    .iter()
                    .filter(|b| b.team == a)
                    .map(|b| (b.x, b.y))
                    .collect();
                self.units
                    .iter()
                    .filter(|u| u.team == a && u.kind.def().threat() && !u.inside())
                    .filter(|u| homes.iter().all(|&(x, y)| dist(u.x, u.y, x, y) > OUT))
                    .count()
                    >= OUT_COUNT
            })
    }

    /// Whether its wave gathered at the rendezvous (rx, ry), worth `mine`, goes in now beside its allies: no ally is on
    /// its way out, an ally's fighters worth half its own stand at the rendezvous, or an ally presses its foe already
    /// (`pressed_foe`).
    pub(super) fn allies_ready(&self, rx: f64, ry: f64, mine: f64) -> bool {
        let me = self.seat();
        !self.ally_out()
            || self.allied_worth_near(me, rx, ry) * 2.0 >= mine
            || self.pressed_foe(me).is_some()
    }

    /// Whether its next wave goes now to join its allies (`TeamPlay::press_min`): an ally's fighters worth that much at
    /// the team's rendezvous or pressing an enemy it sees.
    pub(super) fn joins_ally(&self) -> bool {
        let me = self.seat();
        let d = self.level();
        self.pressed_foe(me).is_some()
            || (d.stage > 0.0
                && self
                    .rendezvous(d.stage)
                    .is_some_and(|(x, y)| self.allied_worth_near(me, x, y) >= d.team.press_min))
    }
}

impl World {
    /// Seat `seat`'s AI's helpers out at an ally's base, if it has some: the ally and the units (tests and tools).
    #[doc(hidden)]
    pub fn ai_helping(&self, seat: u8) -> Option<(u8, Vec<Id>)> {
        let h = self.ai.get(seat as usize)?.as_ref()?.helping.as_ref()?;
        Some((h.ally, h.units.clone()))
    }
}
