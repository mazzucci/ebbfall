//! A setup from a link (a challenge, src/client/challenge.js): the sim's extra guard (linked.rs) takes every setup the
//! menu makes, single player's duel and its boards of up to eight, and refuses what no menu makes (an unknown map
//! character, size or people, too many seats, a second person, a level the menu does not offer, bad teams), without
//! touching a game: a game after a check plays the same as one without.

use super::common::*;
use endfall_sim::linked::{MAX_LINKED_LEVEL, check_linked_setup};

#[test]
fn every_setup_the_menu_makes_passes() {
    // The duel (the client's resetGame: no teams, no per-seat levels), on both sizes, both peoples, every level.
    for size in [96, 128] {
        for kind in 0..6 {
            for diff in 0..=MAX_LINKED_LEVEL {
                for (a, b) in [(0, 1), (1, 0), (0, 0), (1, 1)] {
                    assert_eq!(
                        check_linked_setup(kind, size, &[a, b], &[], &[0, 1], diff, &[]),
                        Ok(())
                    );
                }
            }
        }
    }
    // A board of eight on 128 (teams, a level per seat), and four on 96 free for all.
    assert_eq!(
        check_linked_setup(
            5,
            128,
            &[0, 1, 0, 1, 0, 1, 0, 1],
            &[0, 0, 0, 0, 1, 1, 1, 1],
            &[0, 1, 1, 1, 1, 1, 1, 1],
            2,
            &[0, 2, 1, 0, 2, 1, 0, 2]
        ),
        Ok(())
    );
    assert_eq!(
        check_linked_setup(0, 96, &[1, 0, 0, 1], &[0, 1, 2, 3], &[0, 1, 1, 1], 1, &[]),
        Ok(())
    );
    assert_eq!(MAX_LINKED_LEVEL, 2, "Easy, Medium and Hard");
}

#[test]
fn what_no_menu_makes_is_refused() {
    let ok = |r: Result<(), String>| r.is_ok();
    assert!(
        !ok(check_linked_setup(6, 96, &[0, 1], &[], &[0, 1], 1, &[])),
        "no such map character"
    );
    assert!(
        !ok(check_linked_setup(0, 64, &[0, 1], &[], &[0, 1], 1, &[])),
        "no such size"
    );
    assert!(
        !ok(check_linked_setup(0, 96, &[0], &[], &[0], 1, &[])),
        "alone"
    );
    assert!(
        !ok(check_linked_setup(
            0,
            96,
            &[0, 1, 0, 1, 0],
            &[],
            &[0, 1, 1, 1, 1],
            1,
            &[]
        )),
        "five on four starts"
    );
    assert!(
        !ok(check_linked_setup(
            0,
            128,
            &[0; 9],
            &[],
            &[0, 1, 1, 1, 1, 1, 1, 1, 1],
            1,
            &[]
        )),
        "nine seats"
    );
    assert!(
        !ok(check_linked_setup(0, 96, &[0, 2], &[], &[0, 1], 1, &[])),
        "no such people"
    );
    assert!(
        !ok(check_linked_setup(0, 96, &[0, 1], &[], &[0, 0], 1, &[])),
        "a second person"
    );
    assert!(
        !ok(check_linked_setup(0, 96, &[0, 1], &[], &[1, 1], 1, &[])),
        "nobody to play"
    );
    assert!(
        !ok(check_linked_setup(0, 96, &[0, 1], &[], &[0], 1, &[])),
        "a list of the wrong length"
    );
    assert!(
        !ok(check_linked_setup(0, 96, &[0, 1], &[], &[0, 1], 3, &[])),
        "an older Hard (the client reads it as Hard first)"
    );
    assert!(
        !ok(check_linked_setup(
            0,
            96,
            &[0, 1, 1],
            &[0, 1, 1],
            &[0, 1, 1],
            1,
            &[0, 1, 9]
        )),
        "no such level for a seat"
    );
    assert!(
        !ok(check_linked_setup(
            0,
            96,
            &[0, 1, 1],
            &[0, 1, 1],
            &[0, 1, 1],
            1,
            &[0, 1]
        )),
        "levels of the wrong length"
    );
    assert!(
        !ok(check_linked_setup(
            0,
            96,
            &[0, 1, 1],
            &[0, 0, 0],
            &[0, 1, 1],
            1,
            &[]
        )),
        "everyone on one team"
    );
    assert!(
        !ok(check_linked_setup(
            0,
            96,
            &[0, 1, 1],
            &[0, 1, 7],
            &[0, 1, 1],
            1,
            &[]
        )),
        "a team past the seats"
    );
    assert!(
        !ok(check_linked_setup(
            0,
            96,
            &[0, 1, 1],
            &[0, 1],
            &[0, 1, 1],
            1,
            &[]
        )),
        "teams of the wrong length"
    );
}

#[test]
fn a_check_changes_no_game() {
    let play = |check: bool| {
        if check {
            assert_eq!(
                check_linked_setup(0, 96, &[0, 1], &[], &[0, 1], 2, &[]),
                Ok(())
            );
        }
        let mut g = Game::with_size(4242, 2, 0, 1, 0, 1, 96).unwrap();
        for _ in 0..30 * 20 {
            g.step();
        }
        g.state_hash()
    };
    assert_eq!(play(true), play(false));
}
