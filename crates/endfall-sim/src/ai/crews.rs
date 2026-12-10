//! Crews at the knee (phase 4, Dec 9; `Spend::mine_crew`, Hard): a mine pays at most 448 gold a minute (a full mine
//! inside, its loads by its workers' mining time), reached with 11 Villagers or 9 Bots at the menu maps' headquarters
//! distances; a worker past that adds next to nothing. So the AI trains its crew per mine its headquarters work, not a
//! level's head count, and spreads its workers so each mine has its crew. A level without it (Easy, Medium, Brutal)
//! never reads any of it.

use super::*;

/// How near (tiles) a headquarters' middle a mine counts as that base's (as `World::bases_dry` and spend.rs count it).
pub(super) const FIELD: f64 = 12.0;
/// The most workers moved from one mine to another in a turn (each an order charged to its hands).
const MOVES: usize = 2;

impl World {
    /// The mines seat `e`'s headquarters work, in map order: gold left, within `FIELD` tiles of a finished one of its own
    /// (with `sites`, of one going up too), each counted once.
    pub(crate) fn worked_mines(&self, e: u8, sites: bool) -> Vec<Id> {
        let hqs: Vec<(f64, f64)> = self
            .bldgs
            .iter()
            .filter(|b| b.team == e && b.kind.def().hq && (b.done || sites))
            .map(|b| (b.x, b.y))
            .collect();
        self.map
            .nodes
            .iter()
            .filter(|n| {
                n.amount > 0
                    && hqs
                        .iter()
                        .any(|&(x, y)| dist(n.x, n.y, x, y) < FIELD * TILE)
            })
            .map(|n| n.id)
            .collect()
    }

    /// Seat `e`'s crew at the knee (`Spend::mine_crew` a mine its headquarters work, up to `Spend::crew_mines` mines; with
    /// `ahead`, the mines by a headquarters of its going up too, and the near field its surplus mines meanwhile,
    /// `Spend::far_tiles`). One mine's crew while none is worked (every one dry: its workers go farther).
    pub(crate) fn knee_crew(&self, e: u8, ahead: bool) -> usize {
        let sp = self.tuning(e).spend;
        let far = self
            .ai
            .get(e as usize)
            .and_then(|a| a.as_ref())
            .and_then(|a| a.far)
            .filter(|_| ahead);
        let mut mines = self.worked_mines(e, ahead);
        if let Some(n) = far
            && !mines.contains(&n)
        {
            mines.push(n);
        }
        sp.mine_crew * mines.len().clamp(1, sp.crew_mines.max(1))
    }

    /// How many workers headquarters `c`'s own mines (within `FIELD` tiles of it) are short of their crews
    /// (`Spend::mine_crew` each).
    pub(crate) fn base_shortfall(&self, c: Id, harv: &[Id]) -> usize {
        let crew = self.tuning(self.seat()).spend.mine_crew;
        let Some(b) = self.bldg(c) else { return 0 };
        let (x, y) = (b.x, b.y);
        self.map
            .nodes
            .iter()
            .filter(|n| n.amount > 0 && dist(n.x, n.y, x, y) < FIELD * TILE)
            .map(|n| {
                let on = harv
                    .iter()
                    .filter(|&&h| self.mine_of(h) == Some(n.id))
                    .count();
                crew.saturating_sub(on)
            })
            .sum()
    }

    /// Where seat `e` wants a tower by one of its bases past its main (`Spend::base_towers`): the middle (tiles) of the first
    /// headquarters of its, standing or going up, more than 8 tiles from its start with fewer of its towers within `FIELD`
    /// tiles; None: none due (or its level's most towers, `Diff::tower_max`, standing).
    pub(crate) fn base_tower_spot(&self, e: u8, my_b: &[Id]) -> Option<(f64, f64)> {
        let want = self.tuning(e).spend.base_towers;
        if want == 0 {
            return None;
        }
        let tower = self.factions[e as usize].ai.tower;
        let cap = self
            .tuning(e)
            .tower_max
            .iter()
            .find(|m| m.0 == tower)
            .map_or(usize::MAX, |m| m.1);
        if self.ai_count(my_b, false, tower) >= cap {
            return None;
        }
        let (sx, sy) = self.map.bases[e as usize];
        let (sx, sy) = ((sx as f64 + 2.0) * TILE, (sy as f64 + 2.0) * TILE);
        let towers: Vec<(f64, f64)> = my_b
            .iter()
            .filter_map(|&id| self.bldg(id))
            .filter(|b| b.kind == tower)
            .map(|b| (b.x, b.y))
            .collect();
        my_b.iter()
            .filter_map(|&id| self.bldg(id))
            .filter(|b| b.kind.def().hq && dist(b.x, b.y, sx, sy) > 8.0 * TILE)
            .find(|b| {
                towers
                    .iter()
                    .filter(|&&(x, y)| dist(x, y, b.x, b.y) < FIELD * TILE)
                    .count()
                    < want
            })
            .map(|b| {
                (
                    b.tx as f64 + b.w as f64 / 2.0,
                    b.ty as f64 + b.h as f64 / 2.0,
                )
            })
    }

    /// The mine worker `h` works (gathering it, or fled from a raid there), if any.
    fn mine_of(&self, h: Id) -> Option<Id> {
        match self.unit(h).map(|_| self.ai_task(h)) {
            Some(
                Task::Gather { node, .. }
                | Task::Flee {
                    node: Some(node), ..
                },
            ) => Some(node),
            _ => None,
        }
    }

    /// Seat taking its turn, crews at the knee: its workers spread over the mines its finished headquarters work, each to
    /// its crew. Up to `MOVES` a turn: one with nothing in hand on its way or waiting, from a mine past its crew (or one no
    /// headquarters of its works), to the mine shortest of its crew, the nearest it on a tie.
    pub(crate) fn ai_balance_crews(&mut self, harv: &[Id]) {
        let e = self.seat();
        let crew = self.tuning(e).spend.mine_crew;
        let mines = self.worked_mines(e, false);
        if crew == 0 || mines.len() < 2 {
            return;
        }
        for _ in 0..MOVES {
            let count =
                |w: &World, n: Id| harv.iter().filter(|&&h| w.mine_of(h) == Some(n)).count();
            let short = mines
                .iter()
                .map(|&n| (count(self, n), n))
                .filter(|&(c, _)| c < crew)
                .min();
            let Some((_, to)) = short else { return };
            let (tx, ty) = self.map.node(to).map(|n| (n.x, n.y)).unwrap();
            let surplus = |w: &World, n: Id| !mines.contains(&n) || count(w, n) > crew;
            let mover = harv
                .iter()
                .copied()
                .filter(|&h| {
                    self.unit(h).is_some_and(|u| u.carry == 0)
                        && matches!(
                            self.ai_task(h),
                            Task::Gather {
                                phase: Phase::Go | Phase::Wait,
                                ..
                            }
                        )
                        && self.mine_of(h).is_some_and(|n| n != to && surplus(self, n))
                })
                .min_by(|&p, &q| {
                    let (a, b) = (self.u(p), self.u(q));
                    dist(a.x, a.y, tx, ty)
                        .total_cmp(&dist(b.x, b.y, tx, ty))
                        .then(p.cmp(&q))
                });
            let Some(h) = mover else { return };
            if !self.ai_gather(Why::Economy, h, to) {
                return;
            }
        }
    }
}
