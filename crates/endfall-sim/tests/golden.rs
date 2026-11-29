//! Golden state hashes: whole games (the AI on, so its decisions and RNG draws count) and a scripted player, pinned
//! to literal hashes at a few ticks. Refactors must leave these unchanged; a rule change updates them on purpose
//! (run with `-- --nocapture` and copy the printed table).

use endfall_sim::Game;
use endfall_sim::data::*;
use endfall_sim::map::MapKind;
use endfall_sim::world::World;

const CHECKS: [u32; 3] = [300, 2700, 9000]; // 10 s, 1.5 min, 5 min

fn world(seed: u32, diff: usize, kind: MapKind, swap: bool) -> World {
    World::with_map_side(seed, diff, kind, swap)
}

/// A player who builds a Depot and a Garrison, trains Troopers and sends them at the enemy.
fn scripted(w: &mut World, tick: u32) {
    let core = w
        .bldgs
        .iter()
        .find(|b| b.team == PLAYER && b.kind == BldgKind::Core)
        .map(|b| (b.id, b.tx, b.ty));
    let Some((core_id, cx, cy)) = core else {
        return;
    };
    let harv: Vec<_> = w
        .units
        .iter()
        .filter(|u| u.team == PLAYER && u.kind == UnitKind::Harvester)
        .map(|u| u.id)
        .collect();
    let place = |w: &mut World, kind: BldgKind, builder| {
        for r in 3..12 {
            for a in 0..16 {
                let ang = a as f64 / 16.0 * std::f64::consts::TAU;
                let (tx, ty) = (
                    (cx as f64 + 2.0 + ang.cos() * r as f64).round() as i32,
                    (cy as f64 + 2.0 + ang.sin() * r as f64).round() as i32,
                );
                if w.can_place(kind, tx, ty, PLAYER) {
                    let _ = w.place_building(PLAYER, kind, tx, ty, Some(builder));
                    return;
                }
            }
        }
    };
    match tick {
        30 => {
            let _ = w.queue_unit(core_id, UnitKind::Harvester);
        }
        900 if !harv.is_empty() => place(w, BldgKind::Depot, harv[0]),
        1500 if harv.len() > 1 => place(w, BldgKind::Barracks, harv[1]),
        t if t > 3000 && t % 300 == 0 => {
            if let Some(rax) = w
                .bldgs
                .iter()
                .find(|b| b.team == PLAYER && b.kind == BldgKind::Barracks && b.done)
                .map(|b| b.id)
            {
                let _ = w.queue_unit(rax, UnitKind::Trooper);
            }
            if t % 1800 == 0 {
                let (ex, ey) = w.map.bases[ENEMY as usize];
                let army: Vec<_> = w
                    .units
                    .iter()
                    .filter(|u| u.team == PLAYER && u.kind == UnitKind::Trooper)
                    .map(|u| u.id)
                    .collect();
                for u in army {
                    w.attack_move(u, ex as f64 * TILE, ey as f64 * TILE);
                }
            }
        }
        _ => {}
    }
}

/// (label, seed, diff, map, swapped, scripted player)
const GAMES: [(&str, u32, usize, MapKind, bool, bool); 7] = [
    ("ashen-easy", 4242, 0, MapKind::Standard, false, false),
    (
        "glass-medium-swapped",
        1998,
        1,
        MapKind::DeepFields,
        true,
        false,
    ),
    ("cinder-hard", 2077, 2, MapKind::Labyrinth, false, false),
    ("storm-medium", 77, 1, MapKind::EtherStorm, false, false),
    (
        "plains-hard-scripted",
        7,
        2,
        MapKind::OpenPlains,
        true,
        true,
    ),
    ("barren-easy-scripted", 21, 0, MapKind::Barren, false, true),
    (
        "ashen-brutal-scripted",
        1234,
        3,
        MapKind::Standard,
        false,
        true,
    ),
];

// (every table here re-pinned Nov 27, on purpose: a headquarters' rally on its nearest mine (new workers mining as they
// come out), the Villager 13.5 s, the Kingdom's foot and horse 10% quicker, a new Castle 300, the Easy Kingdom's first
// wave of five, the Expedition AI's Uplink first and machines home until it stands; the Hard-against-Hard Labyrinth
// result game no longer ends within its 20 minutes)
const EXPECTED: [[u32; 3]; 7] = [
    [4112675731, 4013585347, 569778601],
    [4217339268, 1331958476, 2986757400],
    [1393780712, 123863356, 208180500],
    [2097618426, 3689798585, 3410080778],
    [2033702793, 1869614440, 347059090],
    [2250680363, 3267801842, 2136591893],
    // (re-pinned Nov 18: the Archer's reload 2.2 s, 2.5 before; its slow gone)
    [2894425229, 2919080101, 278762066],
];

#[test]
fn golden_hashes_pin_behaviour_during_refactors() {
    let mut got = [[0u32; 3]; 7];
    for (g, &(label, seed, diff, kind, swap, script)) in GAMES.iter().enumerate() {
        let mut w = world(seed, diff, kind, swap);
        let mut c = 0;
        for tick in 1..=CHECKS[2] {
            if script {
                scripted(&mut w, tick);
            }
            w.step();
            if tick == CHECKS[c] {
                got[g][c] = w.state_hash();
                c += 1;
            }
        }
        println!("{label}: {:?}", got[g]);
    }
    println!("const EXPECTED: [[u32; 3]; 7] = {got:?};");
    assert_eq!(
        got, EXPECTED,
        "behavior changed: update EXPECTED only for an intended rule change"
    );
}

/// An Expedition player (the AI on the Kingdom): pinned like the others; an Expedition rule change updates it on
/// purpose.
const EXPECTED_VAEL: [u32; 3] = [1933140853, 1104591569, 3432297592];

#[test]
fn golden_hashes_pin_a_vael_game() {
    let mut w = World::with_setup(4242, 1, MapKind::Standard, false, [&VAEL, &HUMANS]);
    let mut got = [0u32; 3];
    let mut c = 0;
    for tick in 1..=CHECKS[2] {
        w.step();
        if tick == CHECKS[c] {
            got[c] = w.state_hash();
            c += 1;
        }
    }
    println!("const EXPECTED_VAEL: [u32; 3] = {got:?};");
    assert_eq!(
        got, EXPECTED_VAEL,
        "an Expedition game changed: update EXPECTED_VAEL only for an intended rule change"
    );
}

/// The two AIs, the Expedition against the Kingdom: pins the Expedition's units, their AI and the matchup's balance in
/// play.
// (re-pinned Nov 18: no Archer slow, its reload 2.2 s, the Drone at 4, the Ballista 24/56 every 2.4 s, the Buggy
// shoots flyers)
const EXPECTED_VAEL_AI: [u32; 3] = [1191897366, 132395899, 4102302942];

#[test]
fn golden_hashes_pin_a_vael_ai_against_the_human_ai() {
    let mut w = World::with_setup(77, 1, MapKind::Standard, false, [&VAEL, &HUMANS]);
    w.set_ai_seats([true, true]);
    let mut got = [0u32; 3];
    let mut c = 0;
    for tick in 1..=CHECKS[2] {
        w.step();
        w.events.clear();
        if tick == CHECKS[c] {
            got[c] = w.state_hash();
            c += 1;
        }
    }
    println!("const EXPECTED_VAEL_AI: [u32; 3] = {got:?};");
    assert!(
        w.units.iter().any(|u| u.team == 0 && !u.kind.def().worker),
        "the Expedition AI fielded an army"
    );
    assert_eq!(
        got, EXPECTED_VAEL_AI,
        "the Expedition AI game changed: update EXPECTED_VAEL_AI only for an intended rule change"
    );
}

/// The two AIs on the Shore map, the Expedition against the Kingdom: pins water (heights, the movement classes, wading,
/// nothing firing from deep water, buildings by ground) and starts by people (an amphibious people in its reef basin:
/// none since the re-theme).
// (re-pinned Nov 18: no Archer slow, its reload 2.2 s, the Drone at 4, the Ballista 24/56 every 2.4 s, the Buggy
// shoots flyers)
const EXPECTED_SHORE_AI: [u32; 3] = [807831211, 241795199, 3294743327];

#[test]
fn golden_hashes_pin_the_shore() {
    let mut w = World::with_setup(1, 1, MapKind::Shore, false, [&VAEL, &HUMANS]);
    w.set_ai_seats([true, true]);
    let mut got = [0u32; 3];
    let mut c = 0;
    for tick in 1..=CHECKS[2] {
        w.step();
        w.events.clear();
        if tick == CHECKS[c] {
            got[c] = w.state_hash();
            c += 1;
        }
    }
    println!("const EXPECTED_SHORE_AI: [u32; 3] = {got:?};");
    assert!(!w.map.basins.is_empty(), "the Shore map");
    assert_eq!(
        got, EXPECTED_SHORE_AI,
        "the Shore game changed: update EXPECTED_SHORE_AI only for an intended rule change"
    );
}

/// The same game with the tide on (PRD: the tide on the Shore map): the water level's cycle, the warning, the
/// retreat and the sweep, building by the tide. (The game above is the same without it: the tide-off Shore.)
// (re-pinned Nov 18: no Archer slow, its reload 2.2 s, the Drone at 4, the Ballista 24/56 every 2.4 s, the Buggy
// shoots flyers)
const EXPECTED_SHORE_TIDE: [u32; 3] = [750168850, 108238244, 969194906];

#[test]
fn golden_hashes_pin_the_shore_with_the_tide() {
    let mut w = World::with_setup(1, 1, MapKind::Shore, false, [&VAEL, &HUMANS]);
    w.set_tide(true);
    w.set_ai_seats([true, true]);
    let mut got = [0u32; 3];
    let mut c = 0;
    for tick in 1..=CHECKS[2] {
        w.step();
        w.events.clear();
        if tick == CHECKS[c] {
            got[c] = w.state_hash();
            c += 1;
        }
    }
    println!("const EXPECTED_SHORE_TIDE: [u32; 3] = {got:?};");
    assert_eq!(
        got, EXPECTED_SHORE_TIDE,
        "the Shore game with the tide changed: update EXPECTED_SHORE_TIDE only for an intended rule change"
    );
}

/// What the state hash does not cover, pinned too: each seat's end-card stats (built, lost, killed, razed), what it
/// lost to, and the result (over, winner, conceded, the tick it ended) of whole games: two AIs, and the scripted
/// player against the AI. Kill credit and victory rules change these; refactors must not.
fn results(w: &World, tick: u32) -> String {
    let seats = (0..2)
        .map(|s| {
            let st = &w.stats[s];
            let lost: u32 = w.lost_to[s].iter().sum();
            format!(
                "{}/{}/{}/{} lost_to {}",
                st.built, st.lost, st.killed, st.razed, lost
            )
        })
        .collect::<Vec<_>>()
        .join(" | ");
    format!(
        "{seats} | over {} winner {} conceded {} at {tick}",
        w.over, w.winner, w.conceded
    )
}

const RESULT_GAMES: [(u32, usize, MapKind, bool); 3] = [
    (77, 1, MapKind::Standard, false),
    (2077, 3, MapKind::Labyrinth, false),
    (7, 2, MapKind::OpenPlains, true),
];

// (all three re-pinned Nov 18: the Archer's slow gone and its reload 2.2 s, the Drone at 4 a shot, the Ballista 24/56
// every 2.4 s, the Buggy shoots flyers; the second, Hard against Hard on the Labyrinth, again Nov 20: idle guards answer
// a shooter that hits their building (`guards_answer`): the same winner, 4:34 sooner, by 18308 instead of 26514; the
// other two, and every hash table here, did not move)
const EXPECTED_RESULTS: [&str; 3] = [
    "43/47/33/0 lost_to 47 | 51/33/47/7 lost_to 33 | over true winner 1 conceded -1 at 20634",
    "188/153/155/0 lost_to 153 | 185/155/153/0 lost_to 155 | over false winner -1 conceded -1 at 36000",
    "1/5/0/0 lost_to 5 | 26/0/5/1 lost_to 0 | over true winner 1 conceded -1 at 9836",
];

#[test]
fn golden_results_pin_stats_and_victory() {
    let mut got = Vec::new();
    for (g, &(seed, diff, kind, script)) in RESULT_GAMES.iter().enumerate() {
        let mut w = world(seed, diff, kind, false);
        if !script {
            w.set_ai_seats([true, true]);
        }
        let mut tick = 0;
        while !w.over && tick < 36000 {
            tick += 1;
            if script {
                scripted(&mut w, tick);
            }
            w.step();
            w.events.clear();
        }
        let r = results(&w, tick);
        println!("{g}: {r}");
        got.push(r);
    }
    println!("const EXPECTED_RESULTS: [&str; 3] = {got:?};");
    assert_eq!(
        got, EXPECTED_RESULTS,
        "stats or results changed: update EXPECTED_RESULTS only on purpose"
    );
}

/// Two against two, every seat an AI, on 96x96 (built as the menus build it, `Game::with_seats`): pins teams, shared
/// vision and the AIs' play with allies. Its WASM copy is "teams-2v2-ai" in src/engine/golden.js.
// (re-pinned Nov 18: no Archer slow, its reload 2.2 s, the Drone at 4, the Ballista 24/56 every 2.4 s, the Buggy
// shoots flyers)
const EXPECTED_TEAMS_AI: [u32; 3] = [1387331421, 3903805656, 451609593];

#[test]
fn golden_hashes_pin_two_against_two_ais() {
    let mut g = Game::with_seats(
        31,
        1,
        0,
        0,
        &[0, 1, 0, 1],
        &[0, 0, 1, 1],
        &[1, 1, 1, 1],
        0,
        Some(96),
    )
    .unwrap();
    let mut got = [0u32; 3];
    let mut c = 0;
    for tick in 1..=CHECKS[2] {
        g.step();
        let _ = g.drain_events(); // (as a client does)
        if tick == CHECKS[c] {
            got[c] = g.state_hash();
            c += 1;
        }
    }
    println!("const EXPECTED_TEAMS_AI: [u32; 3] = {got:?};");
    assert_eq!(
        got, EXPECTED_TEAMS_AI,
        "the 2v2 AI game changed: update EXPECTED_TEAMS_AI (and golden.js) only for an intended rule change"
    );
}

/// "builder-steps-off" in golden.js. The existing AI games give their builders other work.
/// This Villager has no next order and walks round its Cottage from the back to the front.
#[test]
fn golden_hashes_pin_an_idle_builder_stepping_off() {
    let mut g = Game::with_seats(4242, 0, 0, 0, &[0, 0], &[], &[0, 0], 0, Some(64)).unwrap();
    g.set_resources(PLAYER, 100, 0);
    assert!(g.place_building(PLAYER, "depot", 49, 55, 46).is_empty());
    let got = CHECKS.map(|tick| {
        while g.tick() < tick {
            g.step();
        }
        g.state_hash()
    });
    // Re-pinned Nov 29. Before the walk the last two were 2762330494 and 1624142185.
    assert_eq!(got, [2117559876, 739718215, 869873832]);
}
