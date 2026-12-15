//! Candidate sites for the commander's header: where the AI's own placement would put a building for this seat (ai/build.rs
//! `spot_for` round its main, rings out from it; a headquarters by the site scorer, ai/sites.rs, with Hard's numbers,
//! among the mines this seat has explored and the bases it has seen), several apart from each other. Read-only: no
//! randomness drawn, nothing changed. A suggestion for the model, not an AI decision.

use super::*;

/// The level whose site scorer weighs the header's headquarters candidates.
const HARD: usize = 2;

impl World {
    /// The best legal spot (top-left tile) for seat `seat`'s headquarters `kind` by mine `mine`: the site scorer's (Hard's
    /// numbers, a full mine assumed: its gold is not read through the fog), on explored ground only. Err "needs scouting"
    /// while ground round the mine is unexplored and no spot fits, else "no spot by the mine".
    pub(super) fn site_by_mine(
        &self,
        seat: u8,
        kind: BldgKind,
        mine: Id,
    ) -> Result<(i32, i32), Why> {
        let n = self.map.node(mine).ok_or(Why::NoSite)?;
        let f = self.factions[seat as usize];
        let (mx, my) = (n.x / TILE, n.y / TILE);
        let main = self
            .main_base(seat)
            .map_or((mx, my), |(x, y)| (x / TILE, y / TILE));
        let d = kind.def();
        let fits = |tx: i32, ty: i32| {
            self.can_place(kind, tx, ty, seat)
                && self.walkway_for(seat, tx, ty, d.w, d.h)
                && self.map.nodes.iter().all(|o| {
                    jsmath::hypot(
                        o.x / TILE - (tx as f64 + d.w as f64 / 2.0),
                        o.y / TILE - (ty as f64 + d.h as f64 / 2.0),
                    ) >= 3.5 + (o.s - 1) as f64 / 2.0
                })
        };
        let sp = DIFF[HARD].for_people(f.hq).spend;
        if let Some(spot) = self.best_site_by(sp, seat, main, &[(mx, my, 6000)], &fits) {
            return Ok(spot);
        }
        let (cx, cy) = (n.tx + n.s / 2, n.ty + n.s / 2);
        let open = (cy - 12..=cy + 12).all(|y| {
            (cx - 12..=cx + 12).all(|x| {
                !self.map.in_map(x, y) || self.explored[seat as usize][self.map.idx(x, y)] != 0
            })
        });
        Err(if open {
            Why::NoSite
        } else {
            Why::NeedsScouting
        })
    }

    /// Up to `n` spots (top-left tiles) for seat `seat`'s next `kind`, best first: none without a finished
    /// headquarters, or for a kind it cannot raise now (its requirement, its limits).
    /// `gold`: each mine's gold as the seat last saw it (the header's memory: nothing read through the fog). `avoid`:
    /// footprints (tx, ty, w, h) already spoken for (other kinds' candidates, builds planned in the queue): no spot
    /// within a tile of one.
    pub fn plan_sites(
        &self,
        seat: u8,
        kind: BldgKind,
        n: usize,
        gold: &dyn Fn(&crate::map::Node) -> i32,
        avoid: &[(i32, i32, i32, i32)],
    ) -> Vec<(i32, i32)> {
        let f = self.factions[seat as usize];
        if !f.builds(kind)
            || !self.has_req(seat, kind)
            || !self.hq_room(seat, kind)
            || !self.single_room(seat, kind)
        {
            return Vec::new();
        }
        let main = self.map.bases.get(seat as usize).copied();
        let Some(hq) = self
            .bldgs
            .iter()
            .filter(|b| b.team == seat && b.done && b.kind.def().hq)
            .min_by_key(|b| (Some((b.tx, b.ty)) != main, b.id))
        else {
            return Vec::new();
        };
        let centre = (hq.x / TILE, hq.y / TILE);
        let d = kind.def();
        let gap = if d.hq { 12 } else { d.w.max(d.h) + 2 };
        let mut out: Vec<(i32, i32)> = Vec::new();
        while out.len() < n {
            let apart = |tx: i32, ty: i32| {
                out.iter()
                    .all(|&(x, y)| (tx - x).abs().max((ty - y).abs()) > gap)
                    && avoid.iter().all(|&(ax, ay, aw, ah)| {
                        tx + d.w < ax || ax + aw < tx || ty + d.h < ay || ay + ah < ty
                    })
            };
            let spot = if d.hq {
                let sp = DIFF[HARD].for_people(f.hq).spend;
                self.expansion_scored(seat, centre.0, centre.1, &apart, Some(sp), gold)
            } else {
                self.spot_for(seat, kind, centre, 3.5..26.0, 0.0, &|_, x, y| apart(x, y))
            };
            match spot {
                Some(p) => out.push(p),
                None => break,
            }
        }
        out
    }
}
