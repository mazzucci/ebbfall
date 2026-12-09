//! Easy's first attack must be readable (the AI rework, step 2): it builds and rallies at home, sends one group at a
//! time, never before 8:00, its waves 80 s apart and growing by one fighter only after 12:00 and a first contact; its
//! hands pause an affordable queue now and then and raise a supply building late; and a stalled milestone resumes.
//! Each of its people's openings (`data::opening`) plays by these rules.

use super::common::*;

/// The Easy openings, by people.
const KINGDOM: [&str; 2] = ["Gentle vanguard", "Archer line"];
const EXPEDITION: [&str; 2] = ["Home sellswords", "Late motor pool"];

/// Seat 1, an Easy AI of people `f` playing `opening`, against an idle seat 0 (a person who does nothing) whose
/// buildings never fall, on 96x96.
fn against_idle(seed: u32, f: &'static Faction, opening: &str) -> World {
    let mut w = World::with_size(
        seed,
        0,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, f],
    );
    assert!(w.set_ai_seats([false, true]));
    assert!(w.set_ai_openings(&[None, Some(opening)]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

fn every_opening() -> Vec<(&'static Faction, &'static str)> {
    KINGDOM
        .iter()
        .map(|&o| (&HUMANS, o))
        .chain(EXPEDITION.iter().map(|&o| (&VAEL, o)))
        .collect()
}

/// The fighters (armed, not workers) of seat `s`, queued ones counted.
fn fighters(w: &World, s: u8) -> usize {
    let fighter = |k: UnitKind| !k.def().worker && k.def().armed();
    w.units
        .iter()
        .filter(|u| u.team == s && fighter(u.kind))
        .count()
        + w.bldgs
            .iter()
            .filter(|b| b.team == s)
            .flat_map(|b| b.queued_kinds())
            .filter(|&&k| fighter(k))
            .count()
}

fn home(w: &World, s: u8) -> (f64, f64) {
    let (bx, by) = w.map.bases[s as usize];
    ((bx as f64 + 2.0) * TILE, (by as f64 + 2.0) * TILE)
}

fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
}

#[test]
fn easy_builds_and_rallies_at_home_and_sends_nothing_armed_out_before_its_first_wave() {
    // No forward buildings, no raiders, no armed scouts: every building of its within its headquarters' room
    // (`Diff::home_only`), and before its first wave no fighter of its farther from its start than its rally's reach.
    for (f, opening) in every_opening() {
        let mut w = against_idle(3, f, opening);
        let start = home(&w, ENEMY);
        let mut launched = false;
        while w.time < 900.0 {
            w.step();
            w.events.clear();
            launched |= w.ai_wave_of(ENEMY).is_some();
            if !w.tick.is_multiple_of(TPS) {
                continue;
            }
            let hqs: Vec<(f64, f64)> = w
                .bldgs
                .iter()
                .filter(|b| b.team == ENEMY && b.kind.def().hq)
                .map(|b| (b.x, b.y))
                .collect();
            for b in w.bldgs.iter().filter(|b| b.team == ENEMY) {
                let near = hqs.iter().any(|&h| dist(h, (b.x, b.y)) <= 18.0 * TILE);
                assert!(
                    near,
                    "{opening}: {:?} out past its room at {:.0}",
                    b.kind, w.time
                );
            }
            if !launched {
                for u in w
                    .units
                    .iter()
                    .filter(|u| u.team == ENEMY && u.kind.def().threat())
                {
                    assert!(
                        dist(start, (u.x, u.y)) < 24.0 * TILE,
                        "{opening}: a {:?} out at {:.0} before its first wave",
                        u.kind,
                        w.time
                    );
                }
            }
        }
        assert!(launched, "{opening}: a wave by 15:00");
    }
}

#[test]
fn easy_s_wave_is_one_group_that_never_splits_and_never_kites() {
    // One group (`Diff::one_group`): while a wave is out, its units that attack-move all go to one spot and those that
    // attack all go for one target; none is moved away from the fight (no kiting, no pulling back: it fights on).
    for (f, opening) in every_opening() {
        let mut w = against_idle(5, f, opening);
        let mut out_ticks = 0;
        while w.time < 1080.0 {
            w.step();
            w.events.clear();
            let Some(wave) = w.ai_wave_of(ENEMY).map(|v| v.to_vec()) else {
                continue;
            };
            out_ticks += 1;
            let (mut spots, mut targets) = (Vec::new(), Vec::new());
            for u in wave.iter().filter_map(|&id| w.unit(id)) {
                match u.task {
                    Task::AMove { x, y, .. } => spots.push((x, y)),
                    Task::Attack { target, .. } => targets.push(target),
                    Task::Move { .. } => {
                        panic!("{opening}: a unit of its wave moved off at {:.0}", w.time)
                    }
                    _ => {}
                }
            }
            for p in &spots {
                assert!(
                    dist(*p, spots[0]) <= 4.0 * TILE,
                    "{opening}: attack-moves to two places at {:.0}: {spots:?}",
                    w.time
                );
            }
            // (an attack it was given is on the group's target; one a unit picked itself as it walked is its own)
            targets.sort_unstable();
            targets.dedup();
            assert!(
                targets.len() <= 2,
                "{opening}: {} targets at {:.0}",
                targets.len(),
                w.time
            );
        }
        assert!(out_ticks > 0, "{opening}: a wave out");
    }
}

#[test]
fn easy_s_first_wave_never_leaves_before_8_00_at_full_supply_or_after_winning_a_defense() {
    // Its army big from the start, at its most fighters, and an attack beaten at its base at 3:00: its first wave still
    // leaves at 8:00 or later, and nothing of its goes at the foe before then (the earliest hostile order).
    for (f, opening) in every_opening() {
        let mut w = against_idle(4, f, opening);
        let (bx, by) = w.map.bases[ENEMY as usize];
        let line = if f.hq == HUMANS.hq {
            UnitKind::Trooper
        } else {
            UnitKind::Prism
        };
        for i in 0..16 {
            w.make_unit(
                line,
                ENEMY,
                (bx as f64 + 2.0) * TILE + 70.0 + (i % 4) as f64 * 22.0,
                (by as f64 + 2.0) * TILE + 90.0 + (i / 4) as f64 * 22.0,
            );
        }
        w.recalc_supply(ENEMY);
        let mut first = None;
        while w.time < 600.0 && first.is_none() {
            if w.tick == 180 * TPS {
                // (four Guards of the idle seat's at its Core: beaten by its army at home)
                for i in 0..4 {
                    w.make_unit(
                        UnitKind::Trooper,
                        PLAYER,
                        (bx as f64 + 2.0) * TILE - 120.0,
                        (by as f64 + 2.0) * TILE + i as f64 * 24.0,
                    );
                }
            }
            w.step();
            w.events.clear();
            if w.ai_wave_of(ENEMY).is_some() {
                first = Some(w.time);
            }
        }
        let t = first.unwrap_or_else(|| panic!("{opening}: a first wave by 10:00"));
        assert!(t >= 480.0, "{opening}: its first wave at {t:.0}");
        let hostile = w.ai_hands(ENEMY).unwrap().first_hostile;
        assert!(
            hostile == 0 || hostile >= 480 * TPS,
            "{opening}: an order at the foe at {:.0}",
            hostile as f64 / TPS as f64
        );
        let lost = w
            .units
            .iter()
            .filter(|u| u.team == PLAYER && u.kind == UnitKind::Trooper)
            .count();
        assert_eq!(lost, 0, "{opening}: the attack at its base was beaten");
    }
}

#[test]
fn easy_s_waves_leave_80_s_apart_and_grow_by_one_fighter_only_after_12_00_and_a_contact() {
    // Rich, its fighters dying as in a game (its buildings and the idle foe's never fall): each wave 80 s or more
    // after the one before, its first wave's size until 12:00 (and a contact), then one fighter more a wave.
    for (f, opening) in every_opening() {
        let mut w = against_idle(6, f, opening);
        // (its wave falls once at the idle seat's Castle, as against a defense)
        let foe = home(&w, PLAYER);
        let mut waves: Vec<(f64, usize)> = Vec::new();
        let mut near: Vec<(Id, f64)> = Vec::new();
        let mut out = false;
        while w.time < 1150.0 {
            w.res[ENEMY as usize][0] = w.res[ENEMY as usize][0].max(1500);
            w.step();
            w.events.clear();
            // (a unit of it two seconds within 9 tiles of the Castle falls: its Archers shoot from 8)
            let there: Vec<Id> = w
                .ai_wave_of(ENEMY)
                .unwrap_or(&[])
                .iter()
                .filter(|&&id| {
                    w.unit(id)
                        .is_some_and(|u| dist(foe, (u.x, u.y)) < 9.0 * TILE)
                })
                .copied()
                .collect();
            near.retain(|p| there.contains(&p.0));
            for id in there {
                match near.iter().find(|p| p.0 == id) {
                    Some(&(_, at)) if w.time - at >= 2.0 => w.damage(id, 1e9, None),
                    Some(_) => {}
                    None => near.push((id, w.time)),
                }
            }
            match w.ai_wave_of(ENEMY) {
                Some(v) if !out => {
                    waves.push((w.time, v.len()));
                    out = true;
                }
                None => out = false,
                _ => {}
            }
        }
        assert!(waves.len() >= 4, "{opening}: {waves:?}");
        let first = waves[0].1;
        for p in waves.windows(2) {
            assert!(p[1].0 - p[0].0 >= 80.0, "{opening}: {waves:?}");
            assert!(
                p[1].1 <= p[0].1 + 1,
                "{opening}: one more at most: {waves:?}"
            );
            if p[1].0 < 720.0 {
                assert_eq!(p[1].1, first, "{opening}: before 12:00: {waves:?}");
            }
        }
        assert!(
            waves.iter().any(|w| w.1 > first),
            "{opening}: it grows after 12:00: {waves:?}"
        );
    }
}

#[test]
fn easy_pauses_an_affordable_queue_then_trains_again() {
    // A newcomer's hands (`Profile::queue`, its lapses): it queues one unit at a time, so in a production lapse its
    // finished barracks stands idle with the gold and the room to train, and trains again once the lapse is over.
    for (f, opening) in every_opening() {
        let mut w = against_idle(2, f, opening);
        let rax = f.ai.rax;
        let (mut paused, mut resumed) = (0.0f64, false);
        let mut idle_since: Option<f64> = None;
        while w.time < 720.0 {
            w.res[ENEMY as usize][0] = w.res[ENEMY as usize][0].max(800);
            // (its fighters fall as in a game: it stays under its cap, training)
            if w.tick.is_multiple_of(20 * TPS) {
                let mine: Vec<Id> = w
                    .units
                    .iter()
                    .filter(|u| u.team == ENEMY && u.kind.def().threat())
                    .map(|u| u.id)
                    .collect();
                for &id in mine.iter().skip(3) {
                    w.damage(id, 1e9, None);
                }
            }
            w.step();
            w.events.clear();
            let idle = w
                .bldgs
                .iter()
                .any(|b| b.team == ENEMY && b.kind == rax && b.done && b.queue.is_empty());
            let lapse = w.ai_lapse(ENEMY, w.time) == Some("produce");
            if idle && lapse && w.room(ENEMY) >= 2 {
                let s = *idle_since.get_or_insert(w.time);
                paused = paused.max(w.time - s);
            } else if !lapse && idle_since.take().is_some() && paused >= 5.0 {
                resumed = true;
            }
            if resumed && !idle {
                break;
            }
        }
        assert!(
            paused >= 5.0,
            "{opening}: an affordable queue paused: {paused:.1} s"
        );
        assert!(resumed, "{opening}: and trains again after it");
    }
}

#[test]
fn easy_raises_a_supply_building_late_now_and_then_and_never_for_long() {
    // Now and then its supply building waits until its places have run out, and up to 10 s more
    // (`Profile::late_supply`, drawn per supply building), then goes up: rich, over a few games each opening runs out of
    // places at least once in eight (the Kingdom's: the Easy Expedition's Data center has the grid for most of its
    // capped army, and its few Substations are often raised for the places it keeps for its elite), and each time places
    // its supply building within 15 s (the wait, its reaction, a turn).
    for (f, opening) in every_opening() {
        let (mut late, mut raised) = (0, 0);
        for seed in 1..=8 {
            let mut w = against_idle(seed, f, opening);
            let supply = |w: &World| {
                w.bldgs
                    .iter()
                    .filter(|b| b.team == ENEMY && b.kind == f.supply)
                    .count()
            };
            let mut blocked: Option<(f64, usize)> = None;
            while w.time < 600.0 {
                w.res[ENEMY as usize][0] = w.res[ENEMY as usize][0].max(800);
                w.step();
                w.events.clear();
                let [used, cap] = w.sup(ENEMY);
                let capped = fighters(&w, ENEMY) >= w.tuning(ENEMY).army_max;
                if cap - used < 1 && cap < w.sup_max(ENEMY) && !capped {
                    let (since, had) = *blocked.get_or_insert((w.time, supply(&w)));
                    if supply(&w) == had {
                        assert!(
                            w.time - since <= 15.0,
                            "{opening} seed {seed}: no supply building {:.0} s into a block at {:.0}",
                            w.time - since,
                            w.time
                        );
                    }
                } else if let Some((since, _)) = blocked.take() {
                    late += (w.time - since >= 5.0) as usize;
                }
            }
            raised += supply(&w);
        }
        assert!(
            late >= 1 || f.hq != HUMANS.hq,
            "{opening}: a Cottage late in eight games ({raised} raised)"
        );
    }
}

#[test]
fn a_stalled_milestone_resumes_its_wave_finds_the_foe_without_its_scout_and_its_barracks_rise_again()
 {
    // Its scout killed before it sees anything, its first wave still finds the foe's base (it goes to the foe's start
    // and sweeps); its barracks razed at 6:00, it raises one again before its first wave.
    for (f, opening) in every_opening() {
        let mut w = against_idle(7, f, opening);
        let rax = f.ai.rax;
        let foe = home(&w, PLAYER);
        let mut reached = false;
        let mut rebuilt = false;
        while w.time < 780.0 && !reached {
            w.step();
            w.events.clear();
            // (any worker of its out of its base before 3:00 is its scout: gone)
            if w.time < 180.0 {
                let start = home(&w, ENEMY);
                let scouts: Vec<Id> = w
                    .units
                    .iter()
                    .filter(|u| u.team == ENEMY && u.kind.def().worker)
                    .filter(|u| dist(start, (u.x, u.y)) > 20.0 * TILE)
                    .map(|u| u.id)
                    .collect();
                for id in scouts {
                    w.damage(id, 1e9, None);
                }
            }
            if w.tick == 360 * TPS {
                let mine: Vec<Id> = w
                    .bldgs
                    .iter()
                    .filter(|b| b.team == ENEMY && b.kind == rax)
                    .map(|b| b.id)
                    .collect();
                assert!(!mine.is_empty(), "{opening}: barracks by 6:00");
                for id in mine {
                    w.damage(id, 1e9, None);
                }
            }
            if w.time > 360.0 && w.time < 480.0 {
                rebuilt |= w
                    .bldgs
                    .iter()
                    .any(|b| b.team == ENEMY && b.kind == rax && b.done);
            }
            if let Some(v) = w.ai_wave_of(ENEMY) {
                reached |= v
                    .iter()
                    .filter_map(|&id| w.unit(id))
                    .any(|u| dist(foe, (u.x, u.y)) < 12.0 * TILE);
            }
        }
        assert!(rebuilt, "{opening}: its barracks again by 8:00");
        assert!(reached, "{opening}: its wave at the foe's base by 13:00");
    }
}
