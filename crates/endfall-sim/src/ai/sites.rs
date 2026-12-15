//! Where the AI takes a base (phase 4, Dec 9; `Spend::site_mine`, Hard; the AI's own rule: a player's duty keeps the
//! nearest mine it has seen, `World::expansion_for`): by the gold one headquarters can reach (two free mines within a
//! short walk of one spot count double: one base mining both, a spot Stelian took against Hard), weighed against the
//! walk from its main, the foe's known bases and how open the spot lies.

use super::*;

/// The radius (tiles) of the ring round a spot whose open ground counts its ways in (`Spend::site_open`).
const SITE_RING: f64 = 10.0;
/// Points on that ring.
const RING_POINTS: usize = 32;
/// Mines whose own rings it tries (the nearest its main first), and the gold a mine counts up to (a centre field's 6,000
/// is worth a full one; a nearly dry one less).
const SITE_MINES: usize = 8;
const FULL_MINE: f64 = 6000.0;

impl World {
    /// The best spot for seat `seat`'s next headquarters (`Spend::site_mine` and the rest, `sp`: its tuning's, or Hard's for
    /// the commander's header), among the placeable ones (`fits`) round each of the free `mines` (their middles in tiles,
    /// nearest its main first, and their gold) and round the middle of each two of them within reach of one spot. Its
    /// main's middle is `main` (tiles). Ties: the lower spot, then the leftmost.
    pub(crate) fn best_site_by(
        &self,
        sp: Spend,
        seat: u8,
        main: (f64, f64),
        mines: &[(f64, f64, i32)],
        fits: &dyn Fn(i32, i32) -> bool,
    ) -> Option<(i32, i32)> {
        let mines: Vec<(f64, f64, i32)> = mines.iter().copied().take(SITE_MINES).collect();
        let mut centres: Vec<(f64, f64, std::ops::Range<i32>)> =
            mines.iter().map(|&(x, y, _)| (x, y, 5..10)).collect();
        for (i, a) in mines.iter().enumerate() {
            for b in &mines[i + 1..] {
                if jsmath::hypot(a.0 - b.0, a.1 - b.1) <= 2.0 * sp.site_reach {
                    centres.push(((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0, 0..5));
                }
            }
        }
        let foes = self.site_foes(seat);
        let half = foes
            .iter()
            .map(|&(x, y)| jsmath::hypot(x - main.0, y - main.1))
            .fold(f64::INFINITY, f64::min)
            / 2.0;
        let mut best: Option<(f64, i32, i32)> = None;
        for (mx, my, rings) in centres {
            for r in rings {
                let n = if r == 0 { 1 } else { 16 };
                for k in 0..n {
                    let a = k as f64 / 16.0 * PI * 2.0;
                    let tx = jsmath::round(mx + jsmath::cos(a) * r as f64 - 2.0) as i32;
                    let ty = jsmath::round(my + jsmath::sin(a) * r as f64 - 2.0) as i32;
                    if best.is_some_and(|b| (b.1, b.2) == (tx, ty)) || !fits(tx, ty) {
                        continue;
                    }
                    let (sx, sy) = (tx as f64 + 2.0, ty as f64 + 2.0);
                    let gold: f64 = mines
                        .iter()
                        .filter(|m| jsmath::hypot(m.0 - sx, m.1 - sy) <= sp.site_reach)
                        .map(|m| (m.2 as f64 / FULL_MINE).min(1.0))
                        .sum();
                    let walk = jsmath::hypot(sx - main.0, sy - main.1);
                    let foe = foes
                        .iter()
                        .map(|&(x, y)| jsmath::hypot(x - sx, y - sy))
                        .fold(f64::INFINITY, f64::min);
                    let score = sp.site_mine * gold
                        - walk
                        - sp.site_foe * (half - foe).max(0.0)
                        - sp.site_open * self.site_openness(seat, sx, sy);
                    let better = best
                        .is_none_or(|(s, bx, by)| score > s || (score == s && (ty, tx) < (by, bx)));
                    if better {
                        best = Some((score, tx, ty));
                    }
                }
            }
        }
        best.map(|b| (b.1, b.2))
    }

    /// The foe's bases as seat `seat` knows them (tiles): every enemy's start, and each enemy headquarters it has seen.
    fn site_foes(&self, seat: u8) -> Vec<(f64, f64)> {
        let mut v: Vec<(f64, f64)> = (0..self.seats())
            .filter(|&s| s < self.map.bases.len() && self.enemies(seat, s as u8))
            .map(|s| {
                let (x, y) = self.map.bases[s];
                (x as f64 + 2.0, y as f64 + 2.0)
            })
            .collect();
        if let Some(a) = self.ai.get(seat as usize).and_then(|a| a.as_ref()) {
            v.extend(
                a.known
                    .iter()
                    .filter(|k| k.3)
                    .map(|k| (k.1 / TILE, k.2 / TILE)),
            );
        }
        v
    }

    /// The share of ground a worker of seat `seat` can stand on along a ring `SITE_RING` tiles round (x, y) (tiles): 1 in
    /// the open, less with rock or water behind the spot (fewer ways in).
    fn site_openness(&self, seat: u8, x: f64, y: f64) -> f64 {
        let foot = self.foot(self.factions[seat as usize].worker);
        let open = (0..RING_POINTS)
            .filter(|&k| {
                let a = k as f64 / RING_POINTS as f64 * PI * 2.0;
                let tx = jsmath::to_i32(jsmath::round(x + jsmath::cos(a) * SITE_RING));
                let ty = jsmath::to_i32(jsmath::round(y + jsmath::sin(a) * SITE_RING));
                self.map.in_map(tx, ty) && self.map.passable(foot, tx, ty)
            })
            .count();
        open as f64 / RING_POINTS as f64
    }
}

#[cfg(test)]
mod tests {
    use crate::data::*;
    use crate::map::{MapKind, MapSize};
    use crate::world::World;

    /// Seat 1's Hard AI on a 96x96 duel; its main's middle (tiles).
    fn hard() -> (World, (f64, f64)) {
        let w = World::with_size(
            5,
            2,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS, &HUMANS],
        );
        let (x, y) = w.map.bases[ENEMY as usize];
        (w, (x as f64 + 2.0, y as f64 + 2.0))
    }

    #[test]
    fn one_base_mining_two_mines_beats_a_lone_mine_a_little_nearer() {
        // A lone mine 16 tiles out, and two 14 tiles apart about 25 out: one headquarters between the two mines both,
        // and that spot wins (`Spend::site_mine`) where the nearest free mine won before.
        let (w, (mx, my)) = hard();
        let toward = |d: f64, side: f64| {
            let (cx, cy) = (48.0 - mx, 48.0 - my);
            let l = (cx * cx + cy * cy).sqrt();
            let (ux, uy) = (cx / l, cy / l);
            (mx + ux * d - uy * side, my + uy * d + ux * side)
        };
        let lone = toward(16.0, 0.0);
        let (a, b) = (toward(25.0, -7.0), toward(25.0, 7.0));
        let mines = [
            (lone.0, lone.1, 10000),
            (a.0, a.1, 10000),
            (b.0, b.1, 10000),
        ];
        let fits = |tx: i32, ty: i32| {
            let (x, y) = (tx as f64 + 2.0, ty as f64 + 2.0);
            mines.iter().all(|m| (m.0 - x).hypot(m.1 - y) >= 4.0)
        };
        let (tx, ty) = w
            .best_site_by(w.tuning(ENEMY).spend, ENEMY, (mx, my), &mines, &fits)
            .unwrap();
        let (sx, sy) = (tx as f64 + 2.0, ty as f64 + 2.0);
        let near = |m: (f64, f64)| (m.0 - sx).hypot(m.1 - sy);
        let reach = w.tuning(ENEMY).spend.site_reach;
        assert!(
            near(a) <= reach && near(b) <= reach,
            "both mines in reach of ({sx}, {sy})"
        );
        // (with only the lone mine and one other far off, the lone one)
        let mines = [(lone.0, lone.1, 10000), (a.0, a.1, 10000)];
        let (tx, ty) = w
            .best_site_by(w.tuning(ENEMY).spend, ENEMY, (mx, my), &mines, &fits)
            .unwrap();
        let (sx, sy) = (tx as f64 + 2.0, ty as f64 + 2.0);
        assert!(
            (lone.0 - sx).hypot(lone.1 - sy) <= reach,
            "the nearer lone mine"
        );
    }

    #[test]
    fn a_spot_on_the_foe_s_side_loses_to_a_safer_one() {
        // Two lone mines as far from its main, one on the way to the foe past half the way, one off to its side.
        let (w, (mx, my)) = hard();
        let (fx, fy) = {
            let (x, y) = w.map.bases[PLAYER as usize];
            (x as f64 + 2.0, y as f64 + 2.0)
        };
        let l = (fx - mx).hypot(fy - my);
        let (ux, uy) = ((fx - mx) / l, (fy - my) / l);
        let d = l * 0.6;
        let risky = (mx + ux * d, my + uy * d);
        let safe = (mx - uy * d, my + ux * d);
        let mines = [(risky.0, risky.1, 10000), (safe.0, safe.1, 10000)];
        let fits = |tx: i32, ty: i32| {
            let (x, y) = (tx as f64 + 2.0, ty as f64 + 2.0);
            w.map.in_map(tx, ty) && mines.iter().all(|m| (m.0 - x).hypot(m.1 - y) >= 4.0)
        };
        let (tx, ty) = w
            .best_site_by(w.tuning(ENEMY).spend, ENEMY, (mx, my), &mines, &fits)
            .unwrap();
        let (sx, sy) = (tx as f64 + 2.0, ty as f64 + 2.0);
        assert!(
            (safe.0 - sx).hypot(safe.1 - sy) < (risky.0 - sx).hypot(risky.1 - sy),
            "the spot off the foe's way: ({sx}, {sy})"
        );
    }
}
