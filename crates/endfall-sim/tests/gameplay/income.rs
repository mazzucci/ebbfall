//! The computer player's income bonus (`Diff::income`, Hard's and Brutal's above 1.0): each load a worker brings home
//! banks its multiplier's share, the rounding's fraction carried per seat (`World::income_frac`, hashed), so over many
//! trips a seat gathers exactly its multiplier more; a seat at 1.0 gathers as it always did.

use super::common::*;

/// The gold seat 1 mines in `secs` with the AI off (its start crew and `extra` more workers on its home mine): as an AI
/// seat at `income`, or a person (None).
fn mined(seed: u32, vael: bool, income: Option<f64>, extra: usize, secs: u32) -> (i64, World) {
    let f: [&'static Faction; 2] = if vael {
        [&HUMANS, &VAEL]
    } else {
        [&HUMANS, &HUMANS]
    };
    let mut w = World::with_setup(seed, 2, MapKind::Standard, false, f);
    match income {
        Some(income) => assert!(w.set_ai_plans(&[
            None,
            Some(Diff {
                income,
                ..DIFF[2].for_people(f[1].hq)
            })
        ])),
        None => assert!(w.set_ai_seats([false, false])),
    }
    w.disable_ai();
    let (x, y, id) = w
        .units
        .iter()
        .find(|u| u.team == 1 && u.kind.def().worker)
        .map(|u| (u.x, u.y, u.id))
        .unwrap();
    let Task::Gather { node, .. } = w.unit(id).unwrap().task else {
        panic!("the start crew mines")
    };
    for _ in 0..extra {
        let h = w.make_unit(f[1].worker, 1, x, y);
        assert!(w.start_gather(h, node));
    }
    w.recalc_supply(1);
    let m0 = w.ledger[1].mined[0];
    run(&mut w, secs);
    (w.ledger[1].mined[0] - m0, w)
}

#[test]
fn the_bonus_over_many_trips_is_the_multiplier_with_no_step() {
    // The PM, Dec 2: the multiplier means what it says. Before, each load was rounded alone (x1.10 took a Villager's 7
    // to 8, x1.05 left it at 7) and the trip inside the mine was shorter by the multiplier too: Hard's x1.10 gathered
    // some 20-25% more, x1.05 5%, nothing between. Now the trips take as long as anyone's and each load banks
    // `carry × income` with the rounding's fraction carried to the seat's next load: the same trips as at 1.0, each
    // banked times the multiplier, within half a gold over the whole game.
    for vael in [false, true] {
        for extra in [0, 6] {
            let (base, _) = mined(1, vael, Some(1.0), extra, 600);
            assert!(base > 1500, "{vael} +{extra}: mined {base}");
            for income in [1.05, 1.08, 1.1, 1.12, 1.15, 1.2, 1.3] {
                let (m, w) = mined(1, vael, Some(income), extra, 600);
                let exact = base as f64 * income;
                assert!(
                    (m as f64 - exact).abs() <= 0.5 + 1e-6,
                    "{vael} +{extra} x{income}: banked {m}, {exact} exact"
                );
                assert!(
                    w.income_frac[1].abs() <= 0.5,
                    "the fraction pending is at most half a gold"
                );
            }
        }
    }
    // No step at 1.05: a Villager's 7 banks 7 or 8, 7.35 on average, and a Bot's 9 banks 9 or 10, 9.45.
    for vael in [false, true] {
        let (base, _) = mined(2, vael, Some(1.0), 4, 600);
        let (m, _) = mined(2, vael, Some(1.05), 4, 600);
        let gain = m as f64 / base as f64 - 1.0;
        assert!(
            (gain - 0.05).abs() < 0.001,
            "{vael}: x1.05 gathers 5% more, {:.2}%",
            gain * 100.0
        );
    }
}

#[test]
fn each_load_banks_its_share_and_carries_the_rest() {
    // A Villager's 7 at x1.05, load by load: 7.35 rounds to 7 (0.35 kept), 7.70 to 8 (-0.30), 7.05 to 7 (0.05)...
    let mut w = World::new(3, 2);
    w.disable_ai();
    let mut banked = 0;
    for k in 1..=40 {
        banked += w.bonus_load(ENEMY, 7, 1.05) as i64;
        let exact = 7.0 * 1.05 * k as f64;
        assert!(
            (banked as f64 - exact).abs() <= 0.5 + 1e-9,
            "load {k}: {banked}, {exact} exact"
        );
        assert!(
            (w.income_frac[ENEMY as usize] - (exact - banked as f64)).abs() < 1e-9,
            "load {k}: the rest is carried"
        );
    }
    assert_eq!(
        banked, 294,
        "forty loads of 7 at x1.05: 294, where 280 rounded each alone"
    );
    // At 1.0 a load is itself and nothing is carried.
    assert_eq!(w.bonus_load(PLAYER, 9, 1.0), 9);
    assert_eq!(w.income_frac[PLAYER as usize], 0.0);
}

#[test]
fn a_seat_at_income_one_gathers_exactly_as_before() {
    // A person, and an AI seat at 1.0 (Easy, Medium): the gold mined in ten minutes, pinned to what the rule before Dec 2
    // gave (main at #472, the same scene), nothing carried, nothing more hashed.
    for (vael, want) in [(false, [3997, 4032, 3997]), (true, [4419, 4428, 4419])] {
        for seed in 1..=3u32 {
            for income in [None, Some(1.0)] {
                let (m, w) = mined(seed, vael, income, 6, 600);
                assert_eq!(m, want[seed as usize - 1], "{vael} seed {seed} {income:?}");
                assert!(w.income_frac.iter().all(|&f| f == 0.0));
            }
        }
    }
    // Whole Easy and Medium games, both AIs on: no seat ever has a fraction pending (the goldens pin their hashes).
    for diff in [0, 1] {
        let mut w = World::with_setup(7, diff, MapKind::Standard, false, [&HUMANS, &VAEL]);
        assert!(w.set_ai_seats([true, true]));
        for _ in 0..30 * 420 {
            w.step();
            w.events.clear();
            assert!(w.income_frac.iter().all(|&f| f == 0.0), "level {diff}");
        }
    }
}

#[test]
fn a_game_with_fractions_pending_replays_exactly() {
    // Brutal (either people; Hard's bonus is gone since Dec 9, phase 4) against a player giving random orders: its
    // fraction is pending most of the game and in the hash; the replay (the same setup and logged orders, played again
    // from the first tick) is tick for tick the same.
    for seed in [5u32, 77] {
        let mut games = [
            Game::with_setup(seed, 3, 0, seed % 2, 0, 1),
            Game::with_setup(seed, 3, 0, seed % 2, 1, 0),
        ];
        for g in &mut games {
            let mut r = Mulberry32::new(seed ^ 0x1c0e);
            let mut hashes = Vec::new();
            let mut pending = 0;
            for tick in 0..30 * 240 {
                if tick % 11 == 0 {
                    random_order_with(g, &mut r, false);
                }
                g.step();
                hashes.push(g.state_hash());
                pending += (g.world().income_frac[ENEMY as usize] != 0.0) as u32;
            }
            assert!(
                pending > 30 * 60,
                "seed {seed}: a fraction pending for {pending} ticks"
            );
            assert!(
                g.world().income_frac[PLAYER as usize] == 0.0,
                "the player has no bonus"
            );
            assert!(g.start_replay(), "watchable");
            for (i, want) in hashes.iter().enumerate() {
                g.step();
                assert_eq!(
                    g.state_hash(),
                    *want,
                    "seed {seed}: the replay diverged at tick {}",
                    i + 1
                );
            }
        }
    }
    // The fraction is in the hash: two worlds alike but for it hash apart.
    let mut a = World::new(9, 2);
    let mut b = World::new(9, 2);
    run(&mut a, 20);
    run(&mut b, 20);
    assert_eq!(a.state_hash(), b.state_hash());
    b.income_frac[ENEMY as usize] += 0.25;
    assert_ne!(
        a.state_hash(),
        b.state_hash(),
        "a pending fraction is hashed"
    );
}
