//! The enemy buildings a commander seat knows of: those it sees now, and those it saw, until it sees their spot empty
//! (a raze goes at these). Plan state: hashed while on, taken in on every runner turn, whoever drives.

use super::*;

impl World {
    /// Whether a tile of the box (tx, ty, w, h) is in seat `seat`'s sight.
    pub(super) fn box_in_sight(&self, seat: u8, tx: i32, ty: i32, w: i32, h: i32) -> bool {
        let vis = &self.vis[seat as usize];
        (0..h).any(|y| {
            (0..w)
                .any(|x| self.map.in_map(tx + x, ty + y) && vis[self.map.idx(tx + x, ty + y)] != 0)
        })
    }

    /// The enemy buildings seat `seat` sees now join what it knows; one whose spot it sees empty leaves.
    pub(super) fn note_known(&self, seat: u8, c: &mut Commander) {
        for b in self
            .bldgs
            .iter()
            .filter(|b| self.enemies(seat, b.team) && self.sees_bldg(seat, b))
        {
            let k = Known {
                id: b.id,
                kind: b.kind,
                team: b.team,
                tx: b.tx,
                ty: b.ty,
            };
            match c.known.binary_search_by_key(&b.id, |k| k.id) {
                Ok(i) => c.known[i] = k,
                Err(i) => c.known.insert(i, k),
            }
        }
        c.known.retain(|k| {
            let d = k.kind.def();
            self.bldg(k.id).is_some() || !self.box_in_sight(seat, k.tx, k.ty, d.w, d.h)
        });
    }
}
