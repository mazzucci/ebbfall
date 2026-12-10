//! AI play styles (PRD: AI styles and the level ladder): each AI seat draws a style at its first turn from the world's
//! seeded RNG (Pressure, Timing, Boom; Easy never Pressure), a leaning unit, and on Easy its army cap and its climb to
//! the mid tier; every seat's stalled-game push starts at a time of its own. The style changes the plan, never the
//! level's strength, and the player never learns it.

use super::common::*;

/// Two AIs against each other at `level` on 96x96, past their first turns.
fn duel(seed: u32, level: usize, races: [&'static Faction; 2]) -> World {
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &races,
    );
    assert!(w.set_ai_seats([true, true]));
    w
}

#[test]
fn each_ai_seat_draws_its_style_at_its_first_turn_the_same_for_the_same_seed() {
    // Before its first turn a seat has no style and plays its level's own tuning; at it, it draws, and the same seed draws
    // the same (the draws come from the world's RNG, in a fixed order: multiplayer-safe).
    let mut a = duel(3, 1, [&HUMANS, &VAEL]);
    assert_eq!((a.ai_style(0), a.ai_style(1)), (None, None));
    assert_eq!(
        a.tuning(1),
        DIFF[1].for_people(VAEL.hq),
        "its level's own (as its people plays it) before it draws"
    );
    past_first_turns(&mut a);
    let mut b = duel(3, 1, [&HUMANS, &VAEL]);
    past_first_turns(&mut b);
    assert!(a.ai_style(0).is_some() && a.ai_style(1).is_some());
    assert_eq!(
        (a.ai_style(0), a.ai_style(1)),
        (b.ai_style(0), b.ai_style(1))
    );
    assert_eq!(a.tuning(1), b.tuning(1));
    assert_eq!(a.state_hash(), b.state_hash());
    // A person's seat draws nothing.
    let mut w = World::new(3, 1);
    past_first_turns(&mut w);
    assert_eq!(
        (w.ai_style(PLAYER), w.ai_style(ENEMY).is_some()),
        (None, true)
    );
}

#[test]
fn every_level_plays_each_of_its_openings_or_styles_over_many_games_and_easy_never_pressure() {
    // A level with openings (`data::opening`; Easy since Dec 1, Medium since Dec 2, Hard's Expedition since Dec 2 and its
    // Kingdom since step 3b) draws one per seat, each as likely, and plays the style its opening names (Easy: never
    // Pressure); a level without draws its style.
    for level in 0..3 {
        let mut openings: Vec<(&str, BldgKind, usize)> = Vec::new();
        // (each opening counted over as many seats as twenty of them each: 40 seats a people where it draws two, 60 for
        // Hard's Kingdom's three, its Cavalry and siege held out of the draw since Dec 9)
        let seeds = if level == 2 { 60 } else { 40 };
        for seed in 1..=seeds {
            let mut w = duel(seed, level, [&HUMANS, &VAEL]);
            past_first_turns(&mut w);
            for s in 0..2 {
                let hq = w.factions[s as usize].hq;
                let st = w.ai_style(s).unwrap();
                let o = w
                    .ai_opening(s)
                    .unwrap_or_else(|| panic!("level {level}, seat {s}: an opening"));
                if seed as usize > 20 * Opening::drawn(hq, level).len() {
                    continue; // (its openings counted over twenty seats each)
                }
                let row = OPENINGS
                    .iter()
                    .find(|r| r.name == o && r.levels.contains(&level) && r.hq == hq)
                    .unwrap();
                assert_eq!(st, row.style, "{o}: its style");
                if level < 2 {
                    assert_ne!(st, Style::Pressure, "level {level}: no Pressure");
                }
                match openings.iter_mut().find(|p| p.0 == o && p.1 == hq) {
                    Some(p) => p.2 += 1,
                    None => openings.push((o, hq, 1)),
                }
            }
        }
        // (the rows its draw takes, `Opening::drawn`; those held out of it, Hard's Cavalry and siege and Four sellswords
        // since Dec 9, phase 4, until the Hard Kingdom pass, never drawn)
        for hq in [HUMANS.hq, VAEL.hq] {
            for r in Opening::drawn(hq, level) {
                let n = openings
                    .iter()
                    .find(|p| p.0 == r.name && p.1 == r.hq)
                    .map_or(0, |p| p.2);
                assert!((10..=30).contains(&n), "level {level}: {} {n}", r.name);
            }
        }
        for &(name, _) in HELD.iter().filter(|h| h.1 == level) {
            assert!(
                openings.iter().all(|p| p.0 != name),
                "level {level}: {name} held out of the draw"
            );
        }
    }
}

#[test]
fn the_style_is_never_shown_its_draw_emits_nothing() {
    // Stelian, Nov 13: the player never learns the style. The same game with the AI made to play Pressure and Boom emits
    // the same events through its first turns: the draw itself says nothing (no toast, no sound, no event).
    let events = |st: Style| {
        let mut w = World::new(9, 1);
        assert!(w.set_ai_styles(&[None, Some(st)]));
        let mut all = Vec::new();
        for _ in 0..40 {
            w.step();
            all.append(&mut w.events);
        }
        assert_eq!(w.ai_style(ENEMY), Some(st));
        all
    };
    assert_eq!(events(Style::Pressure), events(Style::Boom));
}

#[test]
fn a_forced_style_keeps_the_seat_s_other_draws() {
    // The balance lab's per-style rows (`set_ai_styles`): the style is replaced, its leaning unit, its army cap, its mid
    // tier and its stalled-game push are the same draws.
    let draw = |st: Style| {
        let mut w = duel(5, 0, [&HUMANS, &VAEL]);
        assert!(w.set_ai_styles(&[Some(st), Some(st)]));
        past_first_turns(&mut w);
        w.tuning(1)
    };
    let (t, b) = (draw(Style::Timing), draw(Style::Boom));
    assert_eq!(
        (t.focus, t.army_max, t.tier_at[0], t.stall_from),
        (b.focus, b.army_max, b.tier_at[0], b.stall_from)
    );
    assert_eq!(t.tier_at[1], NEVER, "Easy's Timing: the mid tier at most");
    assert_eq!(b.tier_at[1], 900.0, "Easy's Boom: its top tier from 15:00");
}

#[test]
fn a_lab_plan_is_played_as_it_is() {
    // A seat the balance lab gave a whole plan (`set_ai_plans`) plays it, whatever it draws.
    let plan = Diff {
        first: 600.0,
        ..DIFF[1]
    };
    let mut w = duel(5, 1, [&HUMANS, &VAEL]);
    assert!(w.set_ai_plans(&[None, Some(plan)]));
    past_first_turns(&mut w);
    assert_eq!(w.tuning(1), plan);
    assert!(
        w.ai_style(1).is_some(),
        "it draws all the same: the draws' order is the rules'"
    );
}

#[test]
fn mirrored_ais_start_their_stalled_game_pushes_apart() {
    // The PM, Nov 14: two mirrored AIs' all-ins landed together at 15:00. Each seat draws its push's start between 13:00
    // and 17:00; over a few games the two seats' differ, and Easy (no push) draws none.
    let mut apart = 0;
    for seed in 1..=10 {
        let mut w = duel(seed, 1, [&HUMANS, &HUMANS]);
        past_first_turns(&mut w);
        let (a, b) = (w.tuning(0).stall_from, w.tuning(1).stall_from);
        for t in [a, b] {
            assert!((780.0..=1020.0).contains(&t), "{t}");
        }
        apart += ((a - b).abs() >= 30.0) as usize;
    }
    assert!(
        apart >= 7,
        "{apart} of 10 games a half minute apart or more"
    );
    let mut w = duel(1, 0, [&HUMANS, &HUMANS]);
    past_first_turns(&mut w);
    assert_eq!(w.tuning(0).stall_from, NEVER);
}

/// Seat 1, a Kingdom at `level` on its Vanguard (Medium's opening without a unit it waits for) in style `st`, against an
/// idle seat 0 whose buildings never fall, on 96x96: when its first wave went and when its second headquarters stood
/// (s), within `secs`.
fn plan_of(level: usize, st: Style, secs: f64) -> (Option<f64>, Option<f64>) {
    let mut w = World::with_size(
        2,
        level,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&VAEL, &HUMANS],
    );
    assert!(w.set_ai_seats([false, true]));
    assert!(w.set_ai_styles(&[None, Some(st)]));
    assert!(w.set_ai_openings(&[None, Some("Vanguard")]));
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    let (mut wave, mut base) = (None, None);
    while w.time < secs {
        w.step();
        w.events.clear();
        if wave.is_none() && w.ai_wave_of(ENEMY).is_some() {
            wave = Some(w.time);
        }
        let hqs = w
            .bldgs
            .iter()
            .filter(|b| b.team == ENEMY && b.kind.def().hq && b.done)
            .count();
        if base.is_none() && hqs >= 2 {
            base = Some(w.time);
        }
    }
    (wave, base)
}

#[test]
fn pressure_attacks_first_and_expands_last_boom_expands_first() {
    // The styles' plans on Medium (a style the lab forced over its opening, one opening: Dec 1), the same game:
    // Pressure's first wave goes sooner than its level's own (Timing) and its natural later; Boom's natural is due first
    // (`expand_time`; when it stands is the economy's too: a crew and the price saved). Boom's first wave no sooner than
    // Timing's: it waits for a bigger one, but since Dec 2 a Medium opening's first push leaves at its window's start with
    // its whole army once that count is there, so the two may leave together.
    let (p_wave, p_base) = plan_of(1, Style::Pressure, 900.0);
    let (t_wave, t_base) = plan_of(1, Style::Timing, 900.0);
    let (b_wave, b_base) = plan_of(1, Style::Boom, 900.0);
    let (p_wave, t_wave, b_wave) = (p_wave.unwrap(), t_wave.unwrap(), b_wave.unwrap());
    assert!(
        p_wave < t_wave && t_wave <= b_wave,
        "first waves: Pressure {p_wave:.0}, Timing {t_wave:.0}, Boom {b_wave:.0}"
    );
    // (Boom's natural: due sooner, below; in this game it stands when Timing's does, its crew and price the limit)
    let (t_base, _) = (t_base.unwrap(), b_base.unwrap());
    assert!(
        p_base.is_none_or(|p| p > t_base),
        "Pressure's natural {p_base:?}, Timing's {t_base:.0}"
    );
    for f in [&HUMANS, &VAEL] {
        let due = |st: Style| {
            let mut w = duel(2, 1, [&HUMANS, f]);
            assert!(w.set_ai_styles(&[Some(st); 2]));
            openings(&mut w, "Vanguard", "Portal");
            past_first_turns(&mut w);
            w.tuning(1).expand_shift
        };
        assert!(due(Style::Boom) < due(Style::Timing) && due(Style::Timing) < due(Style::Pressure));
    }
}

#[test]
fn easy_s_boom_fields_two_top_tier_units_at_most_and_none_before_15_00_its_timing_none() {
    // Stelian, Nov 14: some Easy styles may field one or two top-tier units after about 15:00; the others stay at the
    // mid tier. Rich, against an idle player whose buildings never fall, its army kept under its cap as losses would.
    for (st, f) in [
        (Style::Boom, &HUMANS),
        (Style::Boom, &VAEL),
        (Style::Timing, &VAEL),
    ] {
        let mut w = World::with_size(
            4,
            0,
            MapKind::Standard,
            MapSize::square(96),
            0,
            &[&HUMANS, f],
        );
        assert!(w.set_ai_seats([false, true]));
        assert!(w.set_ai_styles(&[None, Some(st)]));
        for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
            (b.hp, b.maxhp) = (1e9, 1e9);
        }
        let (mut most, mut first) = (0, None);
        let top = |w: &World| {
            let queued = w
                .bldgs
                .iter()
                .filter(|b| b.team == ENEMY)
                .flat_map(|b| b.queued_kinds())
                .filter(|k| k.ai_tier() == 2)
                .count();
            queued
                + w.units
                    .iter()
                    .filter(|u| u.team == ENEMY && u.kind.ai_tier() == 2)
                    .count()
        };
        while w.time < 1500.0 {
            w.res[ENEMY as usize][0] = w.res[ENEMY as usize][0].max(1500);
            // (its army kept under its cap: five of its line units (a Knight comes one per four) and its top tier stay)
            if w.tick.is_multiple_of(30 * TPS) {
                let basic = w.factions[ENEMY as usize].ai.basic;
                let fighters: Vec<(bool, Id)> = w
                    .units
                    .iter()
                    .filter(|u| u.team == ENEMY && !u.kind.def().worker && u.kind.ai_tier() < 2)
                    .map(|u| (u.kind != basic, u.id))
                    .collect();
                let mut fighters = fighters;
                fighters.sort();
                for &(_, id) in fighters.iter().skip(5) {
                    w.damage(id, 1e9, None);
                }
            }
            w.step();
            w.events.clear();
            let n = top(&w);
            if n > 0 && first.is_none() {
                first = Some(w.time);
            }
            most = most.max(n);
        }
        let cap = w.tuning(ENEMY).top_max;
        if st == Style::Boom {
            assert!((1..=2).contains(&cap));
            assert!(
                most <= cap,
                "{} Boom: {most} top-tier, {cap} at most",
                f.name
            );
            assert!(
                first.is_none_or(|t| t >= 900.0),
                "{} Boom: from 15:00: {first:?}",
                f.name
            );
            assert!(most >= 1, "{} Boom: it does field one", f.name);
        } else {
            assert_eq!(most, 0, "{} Timing: the mid tier at most", f.name);
        }
    }
}

#[test]
fn each_people_plays_its_own_opening_at_a_level_easy_s_kingdom_more_workers_and_the_expedition_s_lab_later()
 {
    // A level's people's own opening (`Diff::people`), applied before its style. Easy's Kingdom (Stelian, Nov 27: a bit
    // stronger): a first wave of five, not four, still at 8:00 (a newcomer is never hit before then), its level's seven
    // workers; the Easy Expedition keeps the level's. Medium's and Hard's Expedition raise their Lab later, 3:30
    // and 4:15 (their Uplink follows it at once since Nov 27); their Kingdom keeps every number of its level's.
    for seed in 1..=6 {
        for (level, l) in DIFF.iter().enumerate().take(3) {
            for races in [[&HUMANS, &VAEL], [&VAEL, &HUMANS]] {
                let mut w = duel(seed, level, races);
                let before: Vec<Diff> = (0..2).map(|s| w.tuning(s)).collect();
                past_first_turns(&mut w);
                for s in 0..2u8 {
                    let kingdom = races[s as usize].hq == HUMANS.hq;
                    let (harv, first, wave) = if level == 0 && kingdom {
                        (l.harv, 480.0, 5)
                    } else {
                        (l.harv, l.first, l.wave)
                    };
                    let tech_at = match (level, kingdom) {
                        (1, false) => 210.0,
                        (2, false) => 255.0,
                        _ => l.tech_at,
                    };
                    let b = before[s as usize];
                    assert_eq!(
                        (b.harv, b.first, b.wave, b.tech_at),
                        (harv, first, wave, tech_at),
                        "seed {seed} level {level} seat {s}: before its first turn"
                    );
                    // (its style over it: Easy's Boom a worker more and its first wave a minute later; Medium's and
                    // Hard's Pressure and Boom move their first wave and its size)
                    let d = w.tuning(s);
                    // (Medium's Portal raises its Lab at 2:30, its motor pool its Lab and its Castle watch its
                    // Blacksmith at 2:00, their openings', Dec 2)
                    // (Hard's Expedition's: its Sellswords' Lab at 5:00, its motor pool's and its Portal's at 2:30; Hard's
                    // Kingdom's Blacksmith at 2:30, its Castle watch's at 2:00 and its two Castles' at 4:00, step 3b)
                    let tech_at = match (level, w.ai_opening(s)) {
                        (2, Some("Four sellswords")) => 300.0,
                        // (the Hard Vanguard's Blacksmith after its company since Dec 9, phase 4: at the player's income
                        // half its price held from 2:30 left its ten-unit first wave five strong)
                        (2, Some("Vanguard")) => 330.0,
                        (2, Some("Castle watch")) => 120.0,
                        (2, Some("Cavalry and siege")) => 240.0,
                        (2, Some(_)) => 150.0,
                        (_, Some("Portal")) => 150.0,
                        (_, Some("Castle watch")) | (_, Some("Motor pool")) => 120.0,
                        _ => tech_at,
                    };
                    assert_eq!(
                        d.tech_at, tech_at,
                        "seed {seed} level {level} seat {s}: its Lab's time"
                    );
                    if level == 0 {
                        // (its opening over it, since Dec 1: Easy's Boom a worker more and its first wave a minute
                        // later, the Kingdom's company still at 8:00, the motor pool's four at 9:30)
                        let (harv, first, wave) = match w.ai_opening(s).unwrap() {
                            "Gentle vanguard" => (harv + 1, first, wave),
                            "Archer line" => (harv + 1, first + 60.0, wave),
                            "Home sellswords" => (harv, first, wave),
                            "Late motor pool" => (harv + 1, 570.0, 6),
                            o => panic!("{o}"),
                        };
                        assert_eq!(
                            (d.harv, d.first, d.wave),
                            (harv, first, wave),
                            "seed {seed} Easy seat {s}"
                        );
                    } else {
                        // (Hard's two Castles: fourteen Villagers a base, step 3b)
                        let harv = if w.ai_opening(s) == Some("Cavalry and siege") {
                            14
                        } else {
                            harv
                        };
                        assert_eq!(
                            d.harv, harv,
                            "seed {seed} level {level} seat {s}: its workers"
                        );
                    }
                }
            }
        }
    }
    // (the Kingdom's numbers at Medium, and at Hard but its scouting rounds, its hunt and its reinforcing of a winning
    // wave (the AI rework, Dec 1); every number of their Expedition but the Lab's time and, at Hard, its finishing: the
    // levels' own; and at Hard each people's answers to what it has seen, `Diff::reacts`, Dec 6; and how the Kingdom
    // spends early, Dec 8: its producers kept busy, its natural and crew by its clock, `Diff::spend`)
    for (level, &d) in DIFF.iter().enumerate().take(3).skip(1) {
        let kingdom = d.for_people(HUMANS.hq);
        assert_eq!(
            Diff {
                rescout: d.rescout,
                hunt: d.hunt,
                reinforce_every: d.reinforce_every,
                reinforce_group: d.reinforce_group,
                reacts: d.reacts,
                spend: d.spend,
                ..kingdom
            },
            d
        );
        assert_eq!(
            (
                kingdom.spend.natural_crew,
                kingdom.spend.base_crew,
                kingdom.spend.busy_share
            ),
            (0, 0, d.spend.busy_share),
            "level {level}: the Kingdom's spending"
        );
        assert_eq!(kingdom.hunt > 0, level == 2, "level {level}: its hunt");
        let exp = d.for_people(VAEL.hq);
        assert_eq!(
            Diff {
                tech_at: d.tech_at,
                finish_from: d.finish_from,
                reacts: d.reacts,
                rescout: d.rescout,
                ..exp
            },
            d
        );
        assert_eq!(
            !kingdom.reacts.is_empty() && !exp.reacts.is_empty(),
            level == 2,
            "level {level}: its answers"
        );
    }
}
