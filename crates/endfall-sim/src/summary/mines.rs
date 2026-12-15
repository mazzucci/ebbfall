//! The mines' fixed roles and distances for the commander's header (public map knowledge: the starts and the mines'
//! places, as the bot adapter's static map gives them): each start's main is its nearest mine and its natural the second
//! nearest, by a worker's walk (straight-line for a mine it cannot walk to), ties to the lower id; and every mine's walk
//! from the seat's own start, over the terrain alone (rock, deep water for a walker, mines' tiles; never buildings, which
//! the seat may not have seen). Worked out once, on the map as the stream first sees it. Read-only, outside the hash.

use crate::data::Move;
use crate::map::{Foot, Ground, Id};
use crate::world::World;

/// A mine's role ("your main", "your natural", "their main", "their natural", "seat 2's main"...) and its walk (tiles)
/// from the seat's start, by mine id order.
#[derive(Clone, Debug, Default)]
pub(super) struct MineTable {
    pub rows: Vec<(Id, Option<String>, i32)>,
}

/// Whether a worker of `foot` could stand on (x, y) by the terrain alone: on the map, not rock nor a mine's tile, and a
/// walker not in deep water. Buildings are left out: the walks must not tell of buildings the seat never saw.
fn terrain(w: &World, foot: Foot, x: i32, y: i32) -> bool {
    if !w.map.in_map(x, y) {
        return false;
    }
    let i = w.map.idx(x, y);
    match foot.class {
        Move::Fly => true,
        Move::Amph => w.map.rock[i] == 0 && w.map.occ[i] >= 0,
        Move::Walk => {
            w.map.rock[i] == 0
                && w.map.occ[i] >= 0
                && w.map.ground(x, y, foot.water) != Ground::Deep
        }
    }
}

/// Walking distances (tiles, 8-way) over the terrain from (sx, sy) (the nearest standable tile within 6); -1 unreached.
fn walk(w: &World, foot: Foot, (sx, sy): (i32, i32)) -> Vec<i32> {
    let mut d = vec![-1; (w.map.w * w.map.h) as usize];
    let start = (0..=6).find_map(|r: i32| {
        (sy - r..=sy + r)
            .flat_map(|y| (sx - r..=sx + r).map(move |x| (x, y)))
            .find(|&(x, y)| terrain(w, foot, x, y))
    });
    let Some(start) = start else {
        return d;
    };
    let mut todo = std::collections::VecDeque::from([start]);
    d[w.map.idx(start.0, start.1)] = 0;
    while let Some((x, y)) = todo.pop_front() {
        let here = d[w.map.idx(x, y)];
        for (dx, dy) in [
            (1, 0),
            (-1, 0),
            (0, 1),
            (0, -1),
            (1, 1),
            (1, -1),
            (-1, 1),
            (-1, -1),
        ] {
            let (nx, ny) = (x + dx, y + dy);
            if terrain(w, foot, nx, ny) && d[w.map.idx(nx, ny)] < 0 {
                d[w.map.idx(nx, ny)] = here + 1;
                todo.push_back((nx, ny));
            }
        }
    }
    d
}

impl MineTable {
    pub fn new(w: &World, me: u8) -> MineTable {
        let foot = w.foot(w.factions[me as usize].worker);
        let enemies: Vec<usize> = (0..w.seats()).filter(|&e| w.enemies(me, e as u8)).collect();
        // each seat's start's walk to each mine: the nearest side tile reached, else straight-line
        let starts: Vec<(i32, i32)> = w
            .map
            .bases
            .iter()
            .take(w.seats())
            .enumerate()
            .map(|(s, &(tx, ty))| {
                let d = w.factions[s].hq.def();
                (tx + d.w / 2, ty + d.h / 2)
            })
            .collect();
        let dist: Vec<Vec<i32>> = starts
            .iter()
            .map(|&s| {
                let d = walk(w, foot, s);
                w.map
                    .nodes
                    .iter()
                    .map(|n| {
                        let ring = (n.ty - 1..=n.ty + n.s)
                            .flat_map(|y| (n.tx - 1..=n.tx + n.s).map(move |x| (x, y)));
                        ring.filter(|&(x, y)| w.map.in_map(x, y))
                            .map(|(x, y)| d[w.map.idx(x, y)])
                            .filter(|&v| v >= 0)
                            .min()
                            .unwrap_or_else(|| {
                                let (cx, cy) = (
                                    n.tx as f64 + n.s as f64 / 2.0,
                                    n.ty as f64 + n.s as f64 / 2.0,
                                );
                                crate::jsmath::to_i32(crate::jsmath::hypot(
                                    cx - s.0 as f64,
                                    cy - s.1 as f64,
                                ))
                            })
                    })
                    .collect()
            })
            .collect();
        let mut roles: Vec<Option<String>> = vec![None; w.map.nodes.len()];
        for (s, d) in dist.iter().enumerate() {
            let owner = if s == me as usize {
                "your".to_string()
            } else if enemies == [s] {
                "their".to_string()
            } else if w.allies(me, s as u8) {
                format!("ally seat {s}'s")
            } else {
                format!("seat {s}'s")
            };
            let mut order: Vec<usize> = (0..w.map.nodes.len()).collect();
            order.sort_by_key(|&i| (d[i], w.map.nodes[i].id));
            for (rank, role) in order.iter().take(2).zip(["main", "natural"]) {
                roles[*rank].get_or_insert(format!("{owner} {role}"));
            }
        }
        let mine = &dist[me as usize];
        MineTable {
            rows: w
                .map
                .nodes
                .iter()
                .enumerate()
                .map(|(i, n)| (n.id, roles[i].clone(), mine[i]))
                .collect(),
        }
    }

    /// Mine `id`'s role and walk from the seat's start.
    pub fn of(&self, id: Id) -> Option<(&Option<String>, i32)> {
        self.rows.iter().find(|r| r.0 == id).map(|r| (&r.1, r.2))
    }
}
