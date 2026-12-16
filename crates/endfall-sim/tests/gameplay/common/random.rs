//! Random orders through the same Game API the browser uses (stale and nonsense ids included).

use super::*;

/// A random building key of either race, or one that is not a kind (random orders try them all).
fn any_bldg_key(r: &mut Mulberry32) -> &'static str {
    let i = r.below(BLDG_KINDS.len() as u32 + 1) as usize;
    BLDG_KINDS.get(i).map_or("nonsense", |k| k.def().key)
}

/// A random unit key of either race, or one that is not a kind.
fn any_unit_key(r: &mut Mulberry32) -> &'static str {
    let i = r.below(UNIT_KINDS.len() as u32 + 1) as usize;
    UNIT_KINDS.get(i).map_or("nonsense", |k| k.def().key)
}

/// A number at the edges of what an order may carry: huge, tiny, negative, the i32 limits.
fn extreme(r: &mut Mulberry32) -> f64 {
    const EDGES: [f64; 14] = [
        1e308,
        -1e308,
        f64::MAX,
        -f64::MAX,
        i32::MAX as f64,
        i32::MIN as f64,
        u32::MAX as f64,
        f64::MIN_POSITIVE,
        5e-324,
        -0.0,
        -1.0,
        -1e-9,
        1e15,
        -1e15,
    ];
    EDGES[r.below(EDGES.len() as u32) as usize]
}

/// One random order through the same Game API the browser uses, with ids that may be stale or garbage.
pub fn random_order(g: &mut Game, r: &mut Mulberry32) {
    random_order_with(g, r, true);
}

/// A random order; `cheats` also allows granting resources (not a player order: it is never logged).
pub fn random_order_with(g: &mut Game, r: &mut Mulberry32, cheats: bool) {
    let w = g.world();
    let mut ids: Vec<u32> = w
        .units
        .iter()
        .map(|u| u.id)
        .chain(w.bldgs.iter().map(|b| b.id))
        .chain(w.map.nodes.iter().map(|n| n.id))
        .collect();
    ids.extend([0, 1, 99_999, w.units.last().map_or(5, |u| u.id + 1)]);
    let pick = |r: &mut Mulberry32| ids[r.below(ids.len() as u32) as usize];
    let (x, y) = (r.below(2200) as f64 - 60.0, r.below(2200) as f64 - 60.0);
    // (now and then a point no click makes: from the network anything finite may come)
    let (x, y) = if r.below(8) == 0 {
        (extreme(r), extreme(r))
    } else {
        (x, y)
    };
    let (a, b) = (pick(r), pick(r));
    match r.below(20) {
        0 => g.move_to(a, x, y),
        1 => g.attack_move(a, x, y),
        2 => g.attack_ent(a, b),
        3 => g.stop_unit(a),
        4 => g.hold_unit(a),
        5 => g.start_gather(a, b),
        6 => g.start_build(a, b),
        7 => {
            let _ = g.place_building(
                r.below(3) as u8,
                any_bldg_key(r),
                (x / 32.0) as i32,
                (y / 32.0) as i32,
                a,
            );
        }
        8 => {
            let _ = g.queue_unit(a, any_unit_key(r));
        }
        9 => g.cancel_queue(a, r.below(7)),
        10 => g.set_rally(a, x, y, if r.below(2) == 0 { b } else { 0 }),
        11 => g.formation(&[a, b, pick(r)], x, y),
        12 if cheats => g.set_resources(PLAYER, r.below(3000) as i32, r.below(1000) as i32),
        13 => g.cancel_construction(a),
        14 => {
            let i = r.below(UPGRADES.len() as u32 + 1) as usize;
            let _ = g.research(a, UPGRADES.get(i).map_or("nonsense", |u| u.def().key));
        }
        15 => g.cancel_research(a),
        16 => g.repair(a, b),
        17 => {
            let i = r.below(ABILITIES.len() as u32 + 1) as usize;
            let _ = g.cast(
                &[a, b, pick(r)],
                ABILITIES.get(i).map_or("nonsense", |k| k.def().key),
            );
        }
        18 => g.attack_move_group(&[a, b, pick(r)], x, y),
        19 => g.set_retreat(r.below(2) == 0),
        _ => {}
    }
}

/// Duty fuzzing owns its RNG and game so the long-running legacy seeds keep their command streams.
pub fn random_duty(g: &mut Game, r: &mut Mulberry32) {
    let w = g.world();
    match r.below(5) {
        0 => {
            let _ = g.set_duty(
                "economy",
                1.,
                &[
                    r.below(90) as f64,
                    r.below(20) as f64,
                    r.below(2200) as f64,
                    r.below(2) as f64,
                ],
                -1.,
            );
        }
        1 => {
            let f = w.factions[PLAYER as usize];
            let k = if r.below(3) == 0 {
                999.
            } else {
                f.ai.rax.index() as f64
            };
            let _ = g.set_duty(
                "production",
                1.,
                &[
                    1.,
                    k,
                    r.below(11) as f64,
                    1.,
                    f.ai.basic.index() as f64,
                    r.below(14) as f64,
                ],
                -1.,
            );
        }
        2 => {
            let _ = g.pause_duty("economy", r.below(2) == 0);
        }
        3 => {
            let _ = g.clear_duty("production");
        }
        4 => {
            let _ = g.clear_duty("economy");
        }
        _ => {}
    }
}

/// A random plan code (claude/PLAN_VOCAB.md): random fields with values in and out of range, unit words of either
/// people, intents in a delta, and now and then garbage the sim must refuse.
pub fn random_plan_code(r: &mut Mulberry32, delta: bool) -> String {
    if r.below(8) == 0 {
        return [
            "",
            "1.",
            "2.w14",
            "1.w14.w14",
            "1.zz9",
            "1.f6",
            "1.pfoo",
            "1.<x>",
        ][r.below(8) as usize]
            .into();
    }
    let time = |r: &mut Mulberry32| {
        if r.below(6) == 0 {
            "no".to_string()
        } else {
            format!("{}m{:02}", r.below(25), r.below(60))
        }
    };
    let units = [
        "guard",
        "archer",
        "cannon",
        "ballista",
        "balloon",
        "rider",
        "knight",
        "sellsword",
        "buggy",
        "drone",
        "android",
        "rover",
        "bruiser",
        "medic",
    ];
    let mut code = String::from("1");
    for _ in 0..r.below(7) {
        let f = match r.below(14) {
            0 => format!("w{}", r.below(30)),
            1 => format!("f{}", time(r).replace("no", "4m")),
            2 => format!("s{}", r.below(25)),
            3 => format!("e{}", time(r)),
            4 => format!("b{}", r.below(6)),
            5 => format!("t{}", time(r)),
            6 => format!("k{}", time(r)),
            7 => format!("o{}", time(r).replace("no", "3m")),
            8 => format!("r{}", r.below(2)),
            9 => format!("p{}", units[r.below(units.len() as u32) as usize]),
            10 => format!("n{}", units[r.below(units.len() as u32) as usize]),
            11 => format!("m{}", r.below(50)),
            12 => format!("g{}m{:02}", r.below(6), r.below(60)),
            _ if delta => format!(
                "x{}",
                ["attack", "hold", "pull", "mass"][r.below(4) as usize]
            ),
            _ => "w12".into(),
        };
        code.push('.');
        code.push_str(&f);
    }
    code
}

/// One random commander plan edit through `Game::plan_edit` (wire numbers, world/commander/codec.rs), the driver's
/// included: mostly well formed,
/// with ids that may be the seat's, another seat's, a mine, stale or garbage, kinds of either people and points on and
/// off the map; now and then numbers that do not decode at all. The sim must refuse what it should and never break.
pub fn random_plan(g: &mut Game, r: &mut Mulberry32) {
    let w = g.world();
    let mut ids: Vec<f64> = w
        .units
        .iter()
        .map(|u| u.id as f64)
        .chain(w.bldgs.iter().map(|b| b.id as f64))
        .chain(w.map.nodes.iter().map(|n| n.id as f64))
        .collect();
    ids.extend([
        0.,
        1.,
        99_999.,
        w.units.last().map_or(5., |u| u.id as f64 + 1.),
    ]);
    let (ww, wh) = (w.map.ww(), w.map.wh());
    let pick = |r: &mut Mulberry32| ids[r.below(ids.len() as u32) as usize];
    let point = |r: &mut Mulberry32| {
        if r.below(10) == 0 {
            [extreme(r), extreme(r)]
        } else {
            [
                r.below(ww as u32 + 200) as f64 - 100.,
                r.below(wh as u32 + 200) as f64 - 100.,
            ]
        }
    };
    if r.below(12) == 0 {
        let n = 1 + r.below(10);
        let junk: Vec<f64> = (0..n).map(|_| r.below(40) as f64 - 5.).collect();
        let _ = g.plan_edit(&junk);
        return;
    }
    let group = |r: &mut Mulberry32, out: &mut Vec<f64>| {
        if r.below(2) == 0 {
            let n = r.below(5);
            out.extend([0., n as f64]);
            for _ in 0..n {
                out.push(pick(r));
            }
        } else {
            let n = r.below(3);
            out.extend([1., n as f64]);
            for _ in 0..n {
                out.push(r.below(UNIT_KINDS.len() as u32) as f64);
            }
            out.extend(point(r));
            out.extend([r.below(40) as f64, r.below(8) as f64]);
        }
    };
    let item = |r: &mut Mulberry32, out: &mut Vec<f64>| {
        out.push(1. + r.below(12) as f64);
        if r.below(5) == 0 {
            out.push(6.); // (in the background)
        }
        match r.below(6) {
            0 => out.push(0.),
            1 => out.extend([1., r.below(400) as f64]),
            2 => out.extend([
                2.,
                r.below(UNIT_KINDS.len() as u32) as f64,
                1. + r.below(5) as f64,
            ]),
            3 => out.extend([3., r.below(BLDG_KINDS.len() as u32) as f64]),
            4 => out.extend([4., 1. + r.below(12) as f64]),
            _ => out.extend([5., r.below(30 * 120) as f64]),
        }
        match r.below(16) {
            13 => {
                out.push(13.);
                out.extend(point(r));
                out.extend([r.below(20) as f64, r.below(8) as f64]);
            }
            14 => {
                out.push(14.);
                if r.below(2) == 0 {
                    out.push(0.);
                } else {
                    out.push(1.);
                    group(r, out);
                }
                if r.below(2) == 0 {
                    out.push(0.);
                } else {
                    out.extend([1., 2.]);
                    out.extend(point(r));
                    out.extend(point(r));
                }
            }
            15 => {
                out.push(15.);
                if r.below(2) == 0 {
                    out.push(0.);
                } else {
                    out.push(1.);
                    group(r, out);
                }
                out.push(r.below(6) as f64);
                out.push(1.);
                out.extend(point(r));
                out.extend([r.below(2) as f64, r.below(300) as f64, r.below(2) as f64]);
            }
            9 => out.extend([9., r.below(BLDG_KINDS.len() as u32) as f64, pick(r), 0.]),
            10 => {
                // (16: with a share, some out of range)
                let shared = r.below(2) == 0;
                out.push(if shared { 16. } else { 10. });
                match r.below(3) {
                    0 => out.push(0.),
                    1 => out.extend([1., r.below(BLDG_KINDS.len() as u32) as f64]),
                    _ => out.extend([2., 2., pick(r), pick(r)]),
                }
                let n = r.below(3);
                out.push(n as f64);
                for _ in 0..n {
                    out.extend([r.below(UNIT_KINDS.len() as u32) as f64, r.below(4) as f64]);
                }
                out.extend([r.below(2) as f64, r.below(60) as f64]);
                if r.below(2) == 0 {
                    out.push(0.);
                } else {
                    out.push(1.);
                    out.extend(point(r));
                }
                if shared {
                    out.push(r.below(120) as f64);
                }
            }
            11 => {
                out.push(11.);
                if r.below(2) == 0 {
                    out.push(0.);
                } else {
                    out.push(1.);
                    group(r, out);
                }
                out.push(r.below(6) as f64);
                if r.below(2) == 0 {
                    out.extend([0., pick(r)]);
                } else {
                    out.push(1.);
                    out.extend(point(r));
                }
                out.push(r.below(2) as f64);
            }
            12 => {
                // (18: with a minimum, some out of range)
                let least = r.below(2) == 0;
                out.push(if least { 18. } else { 12. });
                if r.below(2) == 0 {
                    out.push(0.);
                } else {
                    out.push(1.);
                    group(r, out);
                }
                out.extend(point(r));
                out.push(r.below(20) as f64);
                if least {
                    out.push(r.below(60) as f64);
                }
            }
            0 => {
                let p = point(r);
                out.extend([0., r.below(BLDG_KINDS.len() as u32) as f64]);
                out.extend([(p[0] / 32.).floor(), (p[1] / 32.).floor()]);
                out.push(if r.below(2) == 0 { 0. } else { pick(r) });
            }
            1 => out.extend([
                1.,
                r.below(UNIT_KINDS.len() as u32) as f64,
                r.below(8) as f64,
                if r.below(2) == 0 { 0. } else { pick(r) },
            ]),
            2 => out.extend([2., r.below(UPGRADES.len() as u32) as f64]),
            3 => {
                out.push(3.);
                group(r, out);
                out.extend(point(r));
            }
            4 => {
                // (17: with a leash, some out of range)
                let leash = r.below(2) == 0;
                out.push(if leash { 17. } else { 4. });
                group(r, out);
                if r.below(2) == 0 {
                    out.extend([0., pick(r)]);
                } else {
                    out.push(1.);
                    out.extend(point(r));
                }
                if leash {
                    out.push(r.below(200) as f64);
                }
            }
            5 => {
                out.push(5.);
                group(r, out);
                out.push(pick(r));
            }
            6 => {
                out.push(6.);
                group(r, out);
                out.extend(point(r));
                out.push(r.below(20) as f64);
            }
            7 => {
                out.push(7.);
                out.extend(point(r));
                out.push(r.below(20) as f64);
            }
            _ => out.extend([
                8.,
                r.below(UNIT_KINDS.len() as u32 + 1) as f64,
                r.below(120) as f64,
                r.below(20) as f64,
            ]),
        }
    };
    let mut e = Vec::new();
    match r.below(16) {
        0 => e.push(0.),
        1 if r.below(4) == 0 => e.push(1.),
        2..=7 => {
            e.extend([2., r.below(6) as f64]);
            item(r, &mut e);
        }
        8 => {
            e.extend([3., 1. + r.below(12) as f64]);
            item(r, &mut e);
        }
        9 => e.extend([4., 1. + r.below(12) as f64]),
        10 => e.extend([5., 1. + r.below(12) as f64, r.below(6) as f64]),
        11 if r.below(3) == 0 => e.push(6.),
        12 => e.push(7.),
        13 => e.push(8.),
        // (the driver: handed back often, so the runner plays between the random orders that take control; now and
        // then the reserved op 9 or a bad value)
        14 | 15 => match r.below(6) {
            0 => e.extend([10., 0.]),
            1 => e.extend([9., 1., pick(r)]),
            2 => e.extend([10., 2.]),
            _ => e.extend([10., 1.]),
        },
        _ => e.push(0.),
    }
    let _ = g.plan_edit(&e);
}
