//! The AI's hands (ai/hands.rs; Stelian: one brain, a profile per level, never pro speed): every order an AI seat gives
//! is charged against its level's profile (orders a rolling minute and a second, attention areas) and carried out after
//! its reaction delay; its opening and its lapses are the seat's own draws from the match's seeds. These scenes watch
//! the limits from outside (the counts of orders charged and carried out, tick by tick), and replay games with orders
//! in hand.

use super::common::*;

/// Two AIs, the Kingdom against the Expedition at `level` on 96x96, each with `profile` in place of its level's when
/// given (a lab plan: its level's tuning with those hands).
fn game(seed: u32, level: usize, profile: Option<Profile>) -> World {
    let races: [&'static Faction; 2] = [&HUMANS, &VAEL];
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &races,
    );
    assert!(w.set_ai_seats([true, true]));
    if let Some(p) = profile {
        let plan = |f: &Faction| {
            Some(Diff {
                profile: p,
                ..DIFF[level].for_people(f.hq)
            })
        };
        assert!(w.set_ai_plans(&[plan(&HUMANS), plan(&VAEL)]));
    }
    w
}

/// Hands with these limits and no lapses, reacting in `delay` ticks.
fn hands(apm: usize, burst: usize, delay: u32, areas: usize) -> Profile {
    Profile {
        apm,
        burst,
        delay,
        areas,
        slip: 0.0,
        slip_s: (0.0, 0.0),
        late_supply: 0.0,
        late_s: (0.0, 0.0),
        queue: 2,
    }
}

/// Each seat's orders charged so far, after each of `ticks` ticks: [seat][tick].
fn charged_by_tick(w: &mut World, ticks: u32) -> Vec<Vec<u32>> {
    let mut out = vec![Vec::new(), Vec::new()];
    for _ in 0..ticks {
        w.step();
        for (s, v) in out.iter_mut().enumerate() {
            v.push(w.ai_hands(s as u8).unwrap().charged);
        }
        if w.winner >= 0 {
            break;
        }
    }
    out
}

/// The most orders charged within any `window` ticks.
fn most_within(charged: &[u32], window: usize) -> u32 {
    (0..charged.len())
        .map(|i| charged[i] - if i >= window { charged[i - window] } else { 0 })
        .max()
        .unwrap_or(0)
}

#[test]
fn the_apm_cap_holds_over_every_rolling_minute() {
    // Hands of twelve orders a minute (three a second): counted from outside, tick by tick, no minute holds more, and the
    // cap binds (a busy AI would give far more).
    let mut w = game(3, 1, Some(hands(12, 3, 15, 3)));
    let charged = charged_by_tick(&mut w, 8 * 60 * TPS);
    for (s, c) in charged.iter().enumerate() {
        assert_eq!(
            most_within(c, 60 * TPS as usize),
            12,
            "seat {s}: at the cap, never over it"
        );
    }
    // Every level's own hands over ten minutes of play: never more than its APM in a minute.
    for (level, d) in DIFF.iter().enumerate() {
        let mut w = game(5, level, None);
        let charged = charged_by_tick(&mut w, 10 * 60 * TPS);
        let p = d.profile;
        for (s, c) in charged.iter().enumerate() {
            let most = most_within(c, 60 * TPS as usize);
            assert!(
                most as usize <= p.apm && most > 0,
                "level {level} seat {s}: {most} in a minute (cap {})",
                p.apm
            );
            assert_eq!(w.ai_hands(s as u8).unwrap().most_minute, most);
        }
    }
}

#[test]
fn bursts_are_capped_at_the_profiles_orders_a_second() {
    // Plenty a minute, two a second: no second holds three, and two come together (an army and a factory at once).
    let mut w = game(4, 2, Some(hands(1000, 2, 24, 3)));
    let charged = charged_by_tick(&mut w, 6 * 60 * TPS);
    for (s, c) in charged.iter().enumerate() {
        assert_eq!(most_within(c, TPS as usize), 2, "seat {s}");
    }
    // Every level's own: Easy and Medium one a second, Hard two, the level 3 three.
    for (level, d) in DIFF.iter().enumerate() {
        let mut w = game(6, level, None);
        let charged = charged_by_tick(&mut w, 6 * 60 * TPS);
        for c in &charged {
            assert!(most_within(c, TPS as usize) as usize <= d.profile.burst);
        }
    }
}

#[test]
fn every_order_is_carried_out_after_the_reaction_delay_and_not_before() {
    // An order charged on tick T falls due on T + delay, for every level's delay (75, 45, 24 and 15 ticks), and is
    // carried out on that tick: none waits past it, none goes sooner (the counts of carried-out orders grow only on
    // ticks some order fell due).
    for (level, d) in DIFF.iter().enumerate() {
        let delay = d.profile.delay;
        let mut w = game(7, level, None);
        let mut seen: Vec<(u8, u32)> = Vec::new();
        let mut due_ticks: Vec<u32> = Vec::new();
        let mut handled = [0u32; 2];
        let mut orders = 0;
        // (six minutes since Dec 1: Easy's openings give 49 orders in its first five, the bound's 50 kept)
        for _ in 0..6 * 60 * TPS {
            w.step();
            let tick = w.tick;
            for s in 0..2u8 {
                for (seq, due, _) in w.ai_pending(s) {
                    assert!(
                        due > tick,
                        "level {level}: an order overdue (due {due}, now {tick})"
                    );
                    if !seen.contains(&(s, seq)) {
                        seen.push((s, seq));
                        assert_eq!(
                            due,
                            tick + delay,
                            "level {level}: charged now, due after the delay"
                        );
                        due_ticks.push(due);
                        orders += 1;
                    }
                }
                let st = w.ai_hands(s).unwrap();
                let now = st.done + st.refused;
                if now > handled[s as usize] {
                    assert!(
                        due_ticks.contains(&tick),
                        "level {level}: an order carried out on tick {tick}, when none fell due"
                    );
                    handled[s as usize] = now;
                }
            }
        }
        assert!(orders > 50, "level {level}: {orders} orders");
    }
}

#[test]
fn attention_is_held_to_the_profiles_areas() {
    // One area at a time (Easy's and Medium's): within any three seconds its orders touch one 24x16-tile area at most,
    // and still it runs its base and sends its waves (an order at the enemy in time).
    let mut w = game(8, 1, Some(hands(80, 1, 45, 1)));
    for _ in 0..12 * 60 * TPS {
        w.step();
        for s in 0..2u8 {
            assert!(w.ai_recent_areas(s) <= 1, "seat {s} at tick {}", w.tick);
        }
        if w.winner >= 0 {
            break;
        }
    }
    for s in 0..2u8 {
        assert!(
            w.ai_hands(s).unwrap().first_hostile > 0,
            "seat {s} went for the enemy"
        );
    }
    // Every level's own areas (one, one, two, three).
    for (level, d) in DIFF.iter().enumerate() {
        let mut w = game(9, level, None);
        for _ in 0..6 * 60 * TPS {
            w.step();
            for s in 0..2u8 {
                assert!(w.ai_recent_areas(s) <= d.profile.areas);
            }
        }
    }
}

#[test]
fn the_opening_and_the_lapses_are_each_seats_own_draws_from_the_match_seed() {
    // The same seed draws the same opening for a seat; another seat draws its own; a game seed changes them; and a seat's
    // draw does not depend on who else plays (a person or the AI in the other seat): it never touches the world's RNG.
    let a = game(11, 1, None);
    let b = game(11, 1, None);
    assert_eq!(a.seat_opening(1), b.seat_opening(1));
    assert_ne!(a.seat_opening(0), a.seat_opening(1));
    let mut c = game(11, 1, None);
    c.set_game_seed(99).unwrap();
    assert_ne!(c.seat_opening(1), a.seat_opening(1));
    let mut solo = game(11, 1, None);
    assert!(solo.set_ai_seats([false, true]));
    assert_eq!(solo.seat_opening(1), a.seat_opening(1));
    // The opening each seat plays is its draw's among its people's at its level (`Opening::pick`, Medium's since Dec 1)
    // and its style the opening's, at its first turn; a level without openings plays the style its draw picks
    // (`style_of`, Hard's).
    let mut d = game(11, 1, None);
    run(&mut d, 2);
    for s in 0..2u8 {
        let rows = Opening::eligible(d.factions[s as usize].hq, 1);
        let o = Opening::pick(&rows, d.seat_opening(s)).unwrap();
        assert_eq!(d.ai_opening(s), Some(o.name));
        assert_eq!(d.ai_style(s), Some(o.style));
    }
    // (Hard: its Expedition's openings since Dec 2, its Kingdom's since step 3b; a people without rows would draw a style)
    let mut h = game(11, 2, None);
    run(&mut h, 2);
    for s in 0..2u8 {
        // (its draw's rows: those not held out of it, `Opening::drawn`, since Dec 9)
        let rows = Opening::drawn(h.factions[s as usize].hq, 2);
        match Opening::pick(&rows, h.seat_opening(s)) {
            Some(o) => {
                assert_eq!(h.ai_opening(s), Some(o.name));
                assert_eq!(h.ai_style(s), Some(o.style));
            }
            None => {
                assert_eq!(h.ai_opening(s), None);
                assert_eq!(h.ai_style(s), Some(style_of(2, h.seat_opening(s))));
            }
        }
    }
    // Over many seeds the openings spread over the level's styles, seat by seat apart.
    let styles: Vec<(Style, Style)> = (0..40)
        .map(|seed| {
            let w = game(seed, 2, None);
            (
                style_of(2, w.seat_opening(0)),
                style_of(2, w.seat_opening(1)),
            )
        })
        .collect();
    for st in Style::ALL {
        assert!(styles.iter().any(|p| p.0 == st), "{st:?} drawn");
    }
    assert!(styles.iter().any(|p| p.0 != p.1), "the seats draw apart");
    // The lapses too: the same for the same seed, and another seat's are its own.
    let lapses = |w: &World, s: u8| -> Vec<bool> {
        (0..1800)
            .map(|t| w.ai_lapse(s, t as f64).is_some())
            .collect()
    };
    assert_eq!(lapses(&a, 1), lapses(&b, 1));
    assert_ne!(lapses(&a, 0), lapses(&a, 1));
    assert!(
        lapses(&a, 1).iter().any(|&l| l),
        "Medium slips now and then"
    );
    assert!(
        lapses(&a, 1).iter().filter(|&&l| l).count() < 300,
        "rarely for long"
    );
}

#[test]
fn a_replay_with_orders_in_hand_is_the_same_game_tick_for_tick() {
    // Two worlds from one seed, every AI order delayed: the same state hash on every tick (the hands' backlog, pending
    // orders and recent actions are hashed), with orders waiting out their delay on most ticks.
    for level in [0, 2] {
        let mut a = game(13, level, None);
        let mut b = game(13, level, None);
        let mut held = 0;
        for _ in 0..8 * 60 * TPS {
            a.step();
            b.step();
            assert_eq!(a.state_hash(), b.state_hash(), "tick {}", a.tick);
            if !a.ai_pending(0).is_empty() || !a.ai_pending(1).is_empty() {
                held += 1;
            }
        }
        assert!(
            held > 60 * TPS,
            "level {level}: orders in hand on {held} ticks"
        );
    }
    // The orders in hand are part of the hash: the same game with them carried out at once differs from the first tick an
    // order waits.
    let mut a = game(13, 1, None);
    let mut b = game(13, 1, None);
    b.set_ai_instant(true);
    let mut differ = false;
    for _ in 0..60 * TPS {
        a.step();
        b.step();
        if !a.ai_pending(1).is_empty() {
            differ = a.state_hash() != b.state_hash();
            break;
        }
    }
    assert!(differ, "an order in hand shows in the hash");
}

#[test]
fn the_levels_hands_are_the_league_hosts_profiles() {
    // claude/bots/profile.mjs (the bot league's host): easy, medium, hard and master are Easy, Medium, Hard and the
    // sim's level 3, number for number, so a league profile and a level mean the same thing.
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../claude/bots/profile.mjs");
    let js = std::fs::read_to_string(path).expect("the host's profiles");
    let field = |line: &str, key: &str| -> usize {
        let at = line.find(&format!("{key}:")).expect(key) + key.len() + 1;
        line[at..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse()
            .unwrap()
    };
    for (level, name) in ["easy", "medium", "hard", "master"].iter().enumerate() {
        let line = js
            .lines()
            .find(|l| l.trim_start().starts_with(&format!("{name}:")))
            .expect(name);
        let p = DIFF[level].profile;
        assert_eq!(
            (p.apm, p.burst, p.delay as usize, p.areas),
            (
                field(line, "apm"),
                field(line, "burst"),
                field(line, "delayTicks"),
                field(line, "areas")
            ),
            "{name}"
        );
    }
    assert!(js.contains("/24") && js.contains("/16") && js.contains("3*second"));
    assert_eq!(
        (ATTENTION_W, ATTENTION_H, ATTENTION_TICKS),
        (24.0, 16.0, 90)
    );
}
