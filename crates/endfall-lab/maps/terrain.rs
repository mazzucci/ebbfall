// Included as map::lab only in a staged native simulator.
use super::{Map, Sym};
use std::sync::OnceLock;

#[derive(Debug, Default)]
pub struct Sheet {
    pub gold: Option<i32>,
    pub distance: Option<(f64, f64)>,
    pub pocket: bool,
    pub threshold: Option<f64>,
    pub chokes: usize,
    pub center: Option<bool>,
    pub adjacent: Option<bool>,
}
pub static SHEET: OnceLock<Sheet> = OnceLock::new();

// A staged duel can choose its second start on a four- or eight-start ring.
pub(super) fn duel_starts(k: usize, seats: usize, side: u32) -> Option<Vec<usize>> {
    if seats != 2 || !matches!(k, 4 | 8) {
        return None;
    }
    let adjacent = SHEET.get()?.adjacent?;
    let first = side as usize % k;
    let second = (first + if adjacent { 1 } else { k / 2 }) % k;
    Some(
        [first, second]
            .into_iter()
            .chain((0..k).filter(|&i| i != first && i != second))
            .collect(),
    )
}

// Local tile coordinates: forward points through the mouth, sideways along the wall.
#[derive(Clone, Copy, Debug)]
pub struct Gate {
    pub origin: (i32, i32),
    forward: (i32, i32),
}

impl Gate {
    fn toward(origin: (i32, i32), target: (f64, f64)) -> Self {
        let dx = target.0 - origin.0 as f64;
        let dy = target.1 - origin.1 as f64;
        let forward = if dx.abs() >= dy.abs() {
            (dx.signum() as i32, 0)
        } else {
            (0, dy.signum() as i32)
        };
        Self { origin, forward }
    }

    pub fn tile(self, f: i32, s: i32) -> (i32, i32) {
        let (x, y) = self.forward;
        (self.origin.0 + f * x - s * y, self.origin.1 + f * y + s * x)
    }

    fn images(self, sym: Sym) -> Vec<Self> {
        (0..sym.k)
            .map(|g| {
                let origin = sym.tile(g, self.origin);
                let p = sym.tile(g, self.tile(1, 0));
                Gate {
                    origin,
                    forward: (p.0 - origin.0, p.1 - origin.1),
                }
            })
            .collect()
    }
}

pub const POCKET: i32 = 8;
pub const BANK: i32 = 5;

#[derive(Default)]
pub struct Geometry {
    pub pockets: Vec<Gate>,
    pub passes: Vec<Gate>,
    pub center_mines: Vec<(f64, f64)>,
    pub threshold: f64,
}

pub(super) fn pockets(sym: Sym, site: (f64, f64), home: (f64, f64)) -> Vec<Gate> {
    Gate::toward((site.0.round() as i32, site.1.round() as i32), home).images(sym)
}

// Test the actual square footprints. A circular separation margin rejects sites that
// fit side by side in the narrow eighth of a 128 map allotted to one start.
pub(super) fn pocket_fits(sym: Sym, site: (f64, f64), cores: &[(f64, f64)]) -> bool {
    let origin = (site.0.round() as i32, site.1.round() as i32);
    let apart = (1..sym.k).all(|g| {
        let image = sym.tile(g, origin);
        (image.0 - origin.0).abs().max((image.1 - origin.1).abs()) > 2 * POCKET
    });
    apart
        && cores.iter().all(|&(x, y)| {
            let dx = ((x - origin.0 as f64).abs() - POCKET as f64).max(0.0);
            let dy = ((y - origin.1 as f64).abs() - POCKET as f64).max(0.0);
            dx.hypot(dy) > super::POCKET_R + 2.0
        })
}

pub(super) fn stamp_pockets(map: &Map, gates: &[Gate], fixed: &mut [bool], clear: &mut [bool]) {
    for gate in gates {
        for f in -POCKET..=POCKET + 2 {
            for s in -POCKET..=POCKET {
                let (x, y) = gate.tile(f, s);
                if !map.in_map(x, y) {
                    continue;
                }
                let i = map.idx(x, y);
                if f <= POCKET && f.abs().max(s.abs()) == POCKET && !(f == POCKET && s.abs() <= 1) {
                    fixed[i] = true;
                } else if f < POCKET || s.abs() <= 1 {
                    clear[i] = true;
                }
            }
        }
    }
}

// Lay a three-tile passage between two rock banks on unreserved ground.
// Rank candidates near the route from the main to midfield; place a whole orbit or none.
pub(super) fn passes(
    map: &Map,
    sym: Sym,
    home: (f64, f64),
    count: usize,
    fixed: &mut [bool],
    clear: &mut [bool],
) -> Vec<Gate> {
    if count == 0 {
        return vec![];
    }
    let center = super::centre_of(sym);
    let target = ((home.0 + center.0) / 2.0, (home.1 + center.1) / 2.0);
    let mut candidates = Vec::new();
    for y in BANK + 1..map.h - BANK - 1 {
        for x in BANK + 1..map.w - BANK - 1 {
            let cost = (x as f64 - target.0).powi(2) + (y as f64 - target.1).powi(2);
            candidates.push((cost, (x, y)));
        }
    }
    candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut placed = Vec::new();
    for (_, p) in candidates {
        let images = Gate::toward(p, center).images(sym);
        if images.iter().enumerate().any(|(i, g)| {
            images[..i].iter().any(|h| {
                (g.origin.0 - h.origin.0)
                    .abs()
                    .max((g.origin.1 - h.origin.1).abs())
                    <= 2 * BANK
            })
        }) {
            continue;
        }
        let free = images.iter().all(|g| {
            (-2..=2).all(|f| {
                (-BANK..=BANK).all(|s| {
                    let (x, y) = g.tile(f, s);
                    let i = map.idx(x, y);
                    !fixed[i] && !clear[i]
                })
            })
        });
        if !free {
            continue;
        }
        for g in &images {
            for f in -2i32..=2 {
                for s in -BANK..=BANK {
                    let (x, y) = g.tile(f, s);
                    let i = map.idx(x, y);
                    if f.abs() <= 1 && s.abs() > 1 {
                        fixed[i] = true;
                    } else {
                        clear[i] = true;
                    }
                }
            }
        }
        placed.extend(images);
        if placed.len() / sym.k == count {
            break;
        }
    }
    placed
}
