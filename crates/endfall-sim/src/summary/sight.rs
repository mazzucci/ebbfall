//! What a seat remembers for the commander's header (read-only, outside the hash): each mine's gold as it last saw it,
//! and the enemy buildings it has seen, as last seen, until it sees their spot empty. Nothing read through the fog.

use crate::data::BldgKind;
use crate::map::{Id, Node};
use crate::world::World;

/// An enemy building as last seen.
#[derive(Clone, Debug)]
pub(super) struct Seen {
    pub id: Id,
    pub kind: BldgKind,
    pub seat: u8,
    pub tx: i32,
    pub ty: i32,
    pub done: bool,
    pub tick: u32,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Memory {
    /// (mine id, gold), by id; a mine not seen since the stream began: not here.
    mines: Vec<(Id, i32)>,
    /// By id.
    pub bldgs: Vec<Seen>,
}

/// Whether a tile of the box (tx, ty, w, h) is in seat `me`'s sight.
pub(super) fn in_sight(w: &World, me: u8, tx: i32, ty: i32, bw: i32, bh: i32) -> bool {
    let vis = &w.vis[me as usize];
    (0..bh).any(|y| {
        (0..bw).any(|x| w.map.in_map(tx + x, ty + y) && vis[w.map.idx(tx + x, ty + y)] != 0)
    })
}

impl Memory {
    /// Take in what seat `me` sees now.
    pub fn look(&mut self, w: &World, me: u8) {
        for n in &w.map.nodes {
            if in_sight(w, me, n.tx, n.ty, n.s, n.s) {
                match self.mines.binary_search_by_key(&n.id, |m| m.0) {
                    Ok(i) => self.mines[i].1 = n.amount,
                    Err(i) => self.mines.insert(i, (n.id, n.amount)),
                }
            }
        }
        for b in w
            .bldgs
            .iter()
            .filter(|b| w.enemies(me, b.team) && w.sees_bldg(me, b))
        {
            let seen = Seen {
                id: b.id,
                kind: b.kind,
                seat: b.team,
                tx: b.tx,
                ty: b.ty,
                done: b.done,
                tick: w.tick,
            };
            match self.bldgs.binary_search_by_key(&b.id, |s| s.id) {
                Ok(i) => self.bldgs[i] = seen,
                Err(i) => self.bldgs.insert(i, seen),
            }
        }
        // (a building it remembers whose spot it sees empty is gone)
        self.bldgs.retain(|s| {
            let d = s.kind.def();
            w.bldg(s.id).is_some() || !in_sight(w, me, s.tx, s.ty, d.w, d.h)
        });
    }

    /// Mine `n`'s gold as last seen (None: not seen since the stream began).
    pub fn gold(&self, n: &Node) -> Option<i32> {
        self.mines
            .binary_search_by_key(&n.id, |m| m.0)
            .ok()
            .map(|i| self.mines[i].1)
    }
}
