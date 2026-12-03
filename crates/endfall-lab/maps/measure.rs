// Staged lab only. Survey a fresh world before admitting its seed to the batch.
// The two peoples use the same HQ footprint, placement rule and walking class.
use crate::json::Json;
use endfall_sim::data::{HUMANS, VAEL};
use endfall_sim::map::{
    Foot, Map, MapKind, MapSize,
    lab::{self, BANK, POCKET, Sheet},
};
use endfall_sim::world::World;
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{LazyLock, Mutex, OnceLock},
};

type Tile = (i32, i32);
type Key = (i32, usize, u32, u32);
static RESULTS: LazyLock<Mutex<BTreeMap<Key, Result<Json, String>>>> =
    LazyLock::new(Default::default);
static MANIFEST: OnceLock<Json> = OnceLock::new();

pub fn install() {
    let json =
        Json::parse(&std::env::var("EBBFALL_MAP_SHEET").expect("validated map sheet")).unwrap();
    let num = |key| json.get(key).and_then(Json::num);
    let word = |key| json.get(key).and_then(Json::str);
    lab::SHEET
        .set(Sheet {
            gold: num("gold_per_mine").map(|n| n as i32),
            distance: json
                .get("natural_distance")
                .map(|v| (v.arr()[0].num().unwrap(), v.arr()[1].num().unwrap())),
            pocket: json.get("natural_pocket") == Some(&Json::Bool(true)),
            threshold: num("rock_threshold"),
            chokes: num("chokes").unwrap_or(0.0) as usize,
            center: word("center_field").map(|s| s == "on"),
            adjacent: word("duel_starts").map(|s| s == "adjacent"),
        })
        .unwrap();
    eprintln!("map sheet {}", json.write().trim());
    MANIFEST.set(json).unwrap();
}

// Orthogonally adjacent tiles of a square footprint, excluding its corners.
fn edges((x, y): Tile, size: i32) -> impl Iterator<Item = Tile> + Clone {
    (0..size).flat_map(move |i| {
        [
            (x + i, y - 1),
            (x + i, y + size),
            (x - 1, y + i),
            (x + size, y + i),
        ]
    })
}

// A multi-source BFS measures the shortest walk between the two HQ perimeters.
fn distances(map: &Map, foot: Foot, starts: impl Iterator<Item = Tile>) -> Vec<i32> {
    let mut steps = vec![-1; map.rock.len()];
    let mut queue = VecDeque::new();
    for (x, y) in starts {
        steps[map.idx(x, y)] = 0;
        queue.push_back((x, y));
    }
    while let Some((x, y)) = queue.pop_front() {
        let next = steps[map.idx(x, y)] + 1;
        for (nx, ny) in edges((x, y), 1) {
            if map.passable(foot, nx, ny) && steps[map.idx(nx, ny)] < 0 {
                steps[map.idx(nx, ny)] = next;
                queue.push_back((nx, ny));
            }
        }
    }
    steps
}

fn survey(w: &mut World) -> Result<Json, String> {
    let sheet = lab::SHEET.get().unwrap();
    for explored in &mut w.explored {
        explored.fill(1);
    }
    let map = &w.map;
    let k = map.bases.len();
    if sheet.adjacent.is_some() && (w.seats() != 2 || !matches!(k, 4 | 8)) {
        return Err("duel_starts requires two seats and four or eight starts".into());
    }
    let foot = w.foot(w.factions[0].worker);
    let perimeter = edges(map.bases[0], 4).filter(|&(x, y)| map.passable(foot, x, y));
    let first = perimeter.clone().next().ok_or("sealed starting HQ")?;
    let component = map.reach_from(first, foot);
    if !perimeter.clone().all(|(x, y)| component[map.idx(x, y)]) {
        return Err("disconnected starting HQ perimeter".into());
    }
    let paths = distances(map, foot, perimeter);
    let distance = |(x, y): Tile| {
        if map.in_map(x, y) {
            paths[map.idx(x, y)]
        } else {
            -1
        }
    };
    let reached = |p| distance(p) >= 0;
    let hq_path = edges(map.bases[1], 4)
        .map(distance)
        .filter(|&d| d >= 0)
        .min()
        .ok_or("no walkable HQ-to-HQ path")?;
    let center_fields = if map.lab.center_mines.is_empty() {
        0
    } else {
        k.min(4)
    };
    if map.expansions.is_empty() {
        return Err("no natural expansion site".into());
    }
    if map.nodes.len() != k + map.expansions.len() + center_fields {
        return Err(format!(
            "missing final mine ({} realized, {} planned)",
            map.nodes.len(),
            k + map.expansions.len() + center_fields
        ));
    }
    let mine_center = |n: &endfall_sim::map::Node| (n.tx as f64 + 0.5, n.ty as f64 + 0.5);
    let length = |(x, y): (f64, f64), (a, b): (f64, f64)| (x - a).hypot(y - b);
    for &p in &map.lab.center_mines {
        if !map.nodes.iter().any(|n| length(p, mine_center(n)) < 5.0) {
            return Err("missing center field mine".into());
        }
    }
    let mut natural = Vec::new();
    for (seat, &base) in map.bases.iter().enumerate() {
        if !edges(base, 4).any(reached) {
            return Err(format!("unreachable start {base:?}"));
        }
        let c = (base.0 as f64 + 1.5, base.1 as f64 + 1.5);
        let hq = w
            .bldgs
            .iter()
            .find(|b| b.team as usize == seat && b.kind.def().hq && (b.tx, b.ty) == base);
        for y in base.1..base.1 + 4 {
            for x in base.0..base.0 + 4 {
                let i = map.idx(x, y);
                if map.rock[i] != 0
                    || map.occ[i] != hq.map_or(0, |b| b.id as i32)
                    || (seat < w.seats() && hq.is_none())
                {
                    return Err(format!("invalid starting HQ footprint {base:?}"));
                }
            }
        }
        if !map.nodes.iter().any(|n| length(c, mine_center(n)) <= 11.0) {
            return Err(format!("no home mine at {base:?}"));
        }
        let mut sites = map.expansions.clone();
        sites.sort_by(|&a, &b| length(c, a).total_cmp(&length(c, b)));
        let p = sites[0];
        let d = length(c, p);
        natural.push(d);
        if let Some((lo, hi)) = sheet.distance
            && (!(lo..=hi).contains(&d) || sites[1..].iter().any(|&q| length(c, q) <= hi))
        {
            return Err(format!(
                "natural_distance at {base:?}: nearest {d}, required [{lo},{hi}] with other sites outside"
            ));
        }
        if seat < w.seats() {
            let team = seat as u8;
            let kind = w.factions[seat].hq;
            let (cx, cy) = (p.0.round() as i32, p.1.round() as i32);
            let fits = (cy - 5..=cy + 2).any(|y| {
                (cx - 5..=cx + 2)
                    .any(|x| w.can_place(kind, x, y, team) && edges((x, y), 4).any(reached))
            });
            if !fits {
                return Err(format!("no reachable legal HQ placement at natural {p:?}"));
            }
        }
    }
    for n in &map.nodes {
        if !edges((n.tx, n.ty), n.s).any(reached) {
            return Err(format!("unreachable mine at {},{}", n.tx, n.ty));
        }
        if n.amount != n.total || sheet.gold.is_some_and(|g| n.total != g) {
            return Err(format!("incorrect gold at mine {}", n.id));
        }
    }
    let rock = |(x, y)| map.in_map(x, y) && map.rock[map.idx(x, y)] != 0;
    for g in &map.lab.pockets {
        for f in -POCKET..=POCKET {
            for s in -POCKET..=POCKET {
                if f.abs().max(s.abs()) != POCKET {
                    continue;
                }
                let p = g.tile(f, s);
                if f == POCKET && s.abs() <= 1 {
                    if !(-1..=1).all(|offset| reached(g.tile(f + offset, s))) {
                        return Err(format!("blocked natural pass at {p:?}"));
                    }
                } else if !rock(p) {
                    return Err(format!("extra natural pocket exit at {p:?}"));
                }
            }
        }
        let inside = |(x, y): Tile| (x - g.origin.0).abs().max((y - g.origin.1).abs()) < POCKET;
        if !map
            .nodes
            .iter()
            .any(|n| inside((n.tx, n.ty)) && inside((n.tx + n.s - 1, n.ty + n.s - 1)))
        {
            return Err(format!("no mine inside natural pocket at {:?}", g.origin));
        }
    }
    if sheet.pocket && map.lab.pockets.len() != k {
        return Err("missing natural pocket".into());
    }
    let found = map
        .lab
        .passes
        .iter()
        .filter(|g| {
            (-2i32..=2).all(|f| {
                (-BANK..=BANK).all(|s| {
                    let p = g.tile(f, s);
                    if f.abs() <= 1 && s.abs() > 1 {
                        rock(p)
                    } else {
                        reached(p)
                    }
                })
            })
        })
        .count();
    if found != k * sheet.chokes {
        return Err(format!(
            "{} of {} symmetric choke passages realized",
            found,
            k * sheet.chokes
        ));
    }
    Ok(Json::obj()
        .with("natural_distance", natural)
        .with("chokes", found / k)
        .with("chokes_total", found)
        .with("pocket_exits", if sheet.pocket { Some(1) } else { None })
        .with("rock_threshold", map.lab.threshold)
        .with("center_field", center_fields > 0)
        .with(
            "gold",
            map.nodes.iter().map(|n| n.amount).collect::<Vec<_>>(),
        )
        .with(
            "seat_starts",
            map.bases[..w.seats()]
                .iter()
                .map(|&(x, y)| vec![x, y])
                .collect::<Vec<_>>(),
        )
        .with("hq_path_tiles", hq_path))
}

fn record(key: Key, world: impl FnOnce() -> World) -> bool {
    let mut results = RESULTS.lock().unwrap();
    let result = results.entry(key).or_insert_with(|| {
        let mut w = world();
        let result = survey(&mut w);
        let label = format!(
            "{:?} {} seed {} side {}",
            w.map_kind, w.map.w, w.seed, w.side
        );
        match &result {
            Ok(row) => eprintln!("{label}: HQ-to-HQ path {} tiles", row.f("hq_path_tiles")),
            Err(reason) => eprintln!("skipped {label}: {reason}"),
        }
        result
    });
    result.is_ok()
}

pub fn feasible(kind: MapKind, size: i32, seed: u32, side: u32) -> bool {
    record((size, kind as usize, seed, side), || {
        World::with_size(
            seed,
            1,
            kind,
            MapSize::square(size),
            side,
            &[&HUMANS, &VAEL],
        )
    })
}

pub fn single(s: &crate::trace::Setup) -> bool {
    record((s.size, s.map as usize, s.seed, s.side), || {
        crate::trace::world(s)
    })
}

pub fn metadata() -> Option<Json> {
    let (mut realized, mut skipped) = (vec![], vec![]);
    for (&(size, kind, seed, side), result) in RESULTS.lock().unwrap().iter() {
        let key = Json::obj()
            .with("size", size)
            .with("map", format!("{:?}", MapKind::ALL[kind]))
            .with("seed", seed)
            .with("side", side);
        match result {
            Ok(row) => realized.push(key.with("values", row.clone())),
            Err(reason) => skipped.push(key.with("reason", reason.clone())),
        }
    }
    Some(
        Json::obj()
            .with("manifest", MANIFEST.get().unwrap().clone())
            .with("revision", std::env::var("EBBFALL_MAP_REVISION").unwrap())
            .with("realized", realized)
            .with("skipped", skipped),
    )
}

pub fn markdown() -> String {
    use std::fmt::Write;
    let mut md = format!(
        "\n## Map sheet\n\n```json\n{}```\n\n",
        MANIFEST.get().unwrap().write()
    );
    md.push_str("| Map | Size | Seed | Side | Natural (tiles, seat 0) | Chokes (total) | Gold per mine (min–max) | HQ path (tiles) |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n");
    for (&(size, kind, seed, side), result) in RESULTS.lock().unwrap().iter() {
        let map = MapKind::ALL[kind];
        match result {
            Ok(v) => {
                let gold = v.get("gold").unwrap().arr().iter().filter_map(Json::num);
                let lo = gold.clone().fold(f64::INFINITY, f64::min);
                let hi = gold.fold(0.0, f64::max);
                let natural = v.get("natural_distance").unwrap().arr()[0].num().unwrap();
                writeln!(
                    md,
                    "| {map:?} | {size} | {seed} | {side} | {natural:.2} | {} | {lo}–{hi} | {} |",
                    v.f("chokes_total"),
                    v.f("hq_path_tiles")
                )
                .unwrap();
            }
            Err(why) => writeln!(
                md,
                "| {map:?} | {size} | {seed} | {side} | Skipped: {why} | — | — | — |"
            )
            .unwrap(),
        }
    }
    md
}
