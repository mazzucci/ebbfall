//! Golden state hashes: whole games (the AI on, so its decisions and RNG draws count) and a scripted player, pinned
//! to literal hashes at a few ticks. Refactors must leave these unchanged; a rule change updates them on purpose
//! (run with `-- --nocapture` and copy the printed table). Dec 6, 2026: re-pinned for house and headquarters
//! supply, the Kingdom cap of 200 and the Cottage trim to 12.

use endfall_sim::Game;
use endfall_sim::data::*;
use endfall_sim::map::{MapKind, MapSize};
use endfall_sim::world::World;

const CHECKS: [u32; 3] = [300, 2700, 9000]; // 10 s, 1.5 min, 5 min

fn world(seed: u32, diff: usize, kind: MapKind, rotated: bool) -> World {
    World::with_size(
        seed,
        diff,
        kind,
        MapSize::DEFAULT,
        rotated as u32,
        &[&HUMANS, &HUMANS],
    )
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

// Re-pinned Nov 29: retired small-map games now play Dust Quarter (seed 1291, Standard) on four starts. Dec 1: the
// two Easy games at 5:00 (its openings and its readability rules, the AI rework step 2), then the two Medium games at
// 5:00 (its openings), as the Expedition, two-against-two and tide games below, each with a Medium AI. Dec 2: dust-hard
// at its third check, Hard's buildings clear of its own crowds (`Diff::clear_crowds`): its Kingdom places a building
// elsewhere than on a clump of its own units. Step 3b: dust-hard and dust-hard-scripted at their third check (10:00), Hard's
// Kingdom AI playing its drawn opening. Dec 2, the honest income bonus (each load times the multiplier with its fraction
// carried per seat, trips as long as anyone's; Hard's at 1.18): dust-hard, dust-hard-scripted and dust-brutal-scripted
// at every check (Hard's and Brutal's workers stay inside a mine as long as a person's from their first trip, so at 10 s
// these games hash as the Easy and Medium ones on the same start); the Easy and Medium games unchanged. Dec 8, how the AI
// spends early (Hard's and Brutal's producers added when kept busy, not by the clock at 5:00): dust-hard,
// dust-hard-scripted and dust-brutal-scripted at their third check (5:00: the clock's extra Barracks no longer placed
// there); the Easy and Medium games unchanged. Dec 9, the medium pass (its Castle watch's two Barracks out from 8:00, its
// Vanguard looking first, its Expedition's natural at saturation before its first wave): dust-medium-rotated and
// dust-medium at their third check (10:00); the Easy, Hard and Brutal games unchanged. Dec 9, phase 4, Hard plays fair
// (its income at the player's 1.0, crews at the knee, its sites by the gold one base reaches, its Expedition's natural at
// saturation, taking control): dust-hard and dust-hard-scripted at their second and third checks (5:00, 10:00); the Easy,
// Medium and Brutal games unchanged. Then Hard's Castle watch held out of the draw until the Hard Kingdom pass: both Hard
// games at their third check (10:00), their Kingdom seat drawing another opening.
const GAMES: [(&str, usize, bool, bool); 7] = [
    ("dust-easy", 0, false, false),
    ("dust-medium-rotated", 1, true, false),
    ("dust-hard", 2, false, false),
    ("dust-medium", 1, false, false),
    ("dust-hard-scripted", 2, true, true),
    ("dust-easy-scripted", 0, false, true),
    ("dust-brutal-scripted", 3, false, true),
];

const EXPECTED: [[u32; 3]; 7] = [
    [3881580690, 1038505278, 2889328159],
    [2095078656, 332138947, 2463531407],
    [3881580690, 2399302245, 4138713562],
    [3881580690, 2925607799, 3313082142],
    [7866312, 1261157319, 4121288316],
    [1956502378, 1853677021, 4052905055],
    [1956502378, 1575364179, 3450035471],
];

#[test]
fn golden_hashes_pin_behaviour_during_refactors() {
    let mut got = [[0u32; 3]; 7];
    for (g, &(label, diff, swap, script)) in GAMES.iter().enumerate() {
        let mut w = world(1291, diff, MapKind::Standard, swap);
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
const EXPECTED_VAEL: [u32; 3] = [1643579267, 3076965778, 1843061964];

#[test]
fn golden_hashes_pin_a_vael_game() {
    let mut w = World::with_setup(1291, 1, MapKind::Standard, false, [&VAEL, &HUMANS]);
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
// Re-pinned Nov 29 on Dust Quarter alongside the Expedition player game; Dec 3 (5:00 only), the Expedition's first eight
// minutes: Medium's motor pool from one Recruiting post, waiting for its Buggies, its natural at its level's time. Dec 9
// (10:00 only), the medium pass: its natural at saturation before its first wave, the Kingdom's Castle watch or Vanguard
// as the medium pass plays them; `EXPECTED_VAEL` (the Medium Kingdom AI against an idle player) at 10:00 with it.
const EXPECTED_VAEL_AI: [u32; 3] = [3382366955, 1978086004, 810997499];

#[test]
fn golden_hashes_pin_a_vael_ai_against_the_human_ai() {
    let mut w = World::with_setup(1291, 1, MapKind::Standard, false, [&VAEL, &HUMANS]);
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

/// Re-pinned Nov 29 on Dust Quarter. With the tide enabled its seeded cycle and switches
/// enter the hash even on dry terrain. Wet terrain behavior lives in the tide gameplay scenarios. (Dec 3, 5:00 only:
/// the Expedition's first eight minutes, as `EXPECTED_VAEL_AI`; golden.js's `NATIVE_TIDE_HASHES` with it; Dec 9, 10:00 only,
/// the medium pass, as `EXPECTED_VAEL_AI`.)
#[test]
fn golden_hashes_pin_the_tide_on_dust_quarter() {
    let mut w = World::with_setup(1291, 1, MapKind::Standard, false, [&VAEL, &HUMANS]);
    w.set_tide(true);
    w.set_ai_seats([true, true]);
    let got = CHECKS.map(|tick| {
        while w.tick < tick {
            w.step();
            w.events.clear();
        }
        w.state_hash()
    });
    assert_eq!(got, [3875738746, 4241193768, 2363668299]);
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
    (1291, 1, MapKind::Standard, false),
    (1291, 3, MapKind::Standard, false),
    (1291, 2, MapKind::Standard, true),
];

// (re-pinned Dec 1, the AI's hands: both AI games now end, Medium's at 16:51 and the level 3's at 7:34, where both ran to
// the 20-minute cap before; the scripted player's loss at 5:55, not 5:39. Dec 2, Medium's openings: its game runs to the
// cap, its seats' first pushes in their windows and their mirror long; the scripted player's loss 24 ticks sooner, 5:54:
// a wave that knows no building of its foe's goes at the workers it sees, and its sweep reaches each stop; Dec 2 again,
// Hard's buildings clear of its own crowds: the scripted player's loss to Hard 2 ticks later; step 3b, Hard's Kingdom
// playing its drawn opening: the scripted player's loss at 9:54, Hard training 41; Dec 2, the honest income bonus: the
// level 3 mirror ends at 15:36, won by the second seat (7:34 and the first seat before), and the scripted player's loss at
// 9:53, Hard training 39: Brutal's x1.3 now 30% more gold, not some 55-75%, and Hard's x1.18 18%; Dec 4, the computer
// balance pass: Hard's Castle watch takes its natural at 8:00 on 96, not 7:00, so the scripted player's loss comes 6
// ticks sooner, Hard training 45; Dec 6, Hard reacts: the Castle watch goes from 6:00 once a look finds its army strong
// enough, not at 9:00 waiting for a Ballista, so the scripted player's loss comes at 8:02, Hard training 37)
// (Dec 8, Hard reacts, step 3: Hard's judgment of what it sees, `Wits`: the level-3 mirror ends at 17:40, won by the
// second seat, where it ran to the 20-minute cap)
// (Dec 8, how the AI spends early, Hard's and Brutal's producers added when kept busy, not by the clock: the level-3
// mirror ends at 14:56, won by the second seat as before (17:40); the scripted player's loss at 7:59, Hard training 38)
// (Dec 9, the medium pass: the Medium mirror (two Kingdom seats) runs to the 20-minute cap, where the first seat won at
// 9:51; the Brutal mirror and the scripted player's loss to Hard unchanged)
// (Dec 9, phase 4, Hard plays fair: the scripted player's loss to Hard at 8:23, Hard training 31 (its crew at the knee, its
// income the player's), at 7:03 with its Castle watch held out of the draw, Hard training 26; the level-3 mirror, two
// Brutal Kingdoms taking control (its waves regrouping before they go again, its quick units harassing), runs to the
// 20-minute cap, where the second seat won at 14:56)
// With field recovery and machine repairs, seat 0 won the Medium mirror at tick 29529.
// The Brutal mirror reaches the cap with two buildings razed by seat 0.
// (Dec 10, the Hard Kingdom pass: its harassers sent home hurt wait at its rally, out of its waves, until mended,
// `Ai::mending`: the Brutal mirror still reaches the cap with two buildings razed by seat 0, fewer units lost on both
// sides, 108 and 114 where 118 and 119)
// (Dec 15, the gathering round never freezes, `World::reach_work`: at 9:25 in the Medium mirror three of seat 0's workers
// coming home loaded stood some 4 s a body and a half short of their Castle, held up by their own Lancer walking to a
// point by it, and now bank after 1 s; the mirror still goes to seat 0, at 17:28, not 16:24)
const EXPECTED_RESULTS: [&str; 3] = [
    "115/72/66/13 lost_to 72 | 62/66/72/0 lost_to 66 | over true winner 0 conceded -1 at 31443",
    "151/108/114/2 lost_to 108 | 148/114/108/0 lost_to 114 | over false winner -1 conceded -1 at 36000",
    "1/5/0/0 lost_to 5 | 26/0/5/1 lost_to 0 | over true winner 1 conceded -1 at 12693",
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
// shoots flyers; Dec 3, play beside allies, ai/team.rs: the team's shared foe, its rendezvous and helping an ally; Dec 3
// again, 5:00 only, the Expedition's first eight minutes, data/opening.rs; Dec 9, 10:00 only, the medium pass)
const EXPECTED_TEAMS_AI: [u32; 3] = [2249821957, 760254457, 4166317610];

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
    let mut g = Game::with_seats(1291, 0, 0, 0, &[0, 0], &[], &[0, 0], 0, Some(96)).unwrap();
    g.set_resources(PLAYER, 100, 0);
    assert!(g.place_building(PLAYER, "depot", 84, 13, 110).is_empty());
    let got = CHECKS.map(|tick| {
        while g.tick() < tick {
            g.step();
        }
        g.state_hash()
    });
    // Dust Quarter: the Villager finishes north of the Cottage and walks around to its south edge.
    assert_eq!(got, [51135086, 3350837637, 1279218474]);
}

/// "field-repairs" in golden.js. Pin paid machine repair and passive recovery across native and WASM.
#[test]
fn golden_hashes_pin_field_repairs() {
    let mut g = Game::with_seats(4242, 1, 0, 0, &[0, 0], &[], &[0, 0], 0, Some(96)).unwrap();
    let worker = g.debug_spawn(PLAYER, "harvester", 900., 1200.);
    let machine = g.debug_spawn(PLAYER, "observer", 929., 1200.);
    let guard = g.debug_spawn(PLAYER, "trooper", 990., 1200.);
    g.set_resources(PLAYER, 100, 0);
    g.debug_set_hp(machine, 5.);
    g.debug_set_hp(guard, 5.);
    g.repair(worker, machine);
    let got = CHECKS.map(|tick| {
        while g.tick() < tick {
            g.step();
        }
        g.state_hash()
    });
    println!("field-repairs: {got:?}");
    assert_eq!(got, [3038989642, 3145840171, 3067613386]);
}
