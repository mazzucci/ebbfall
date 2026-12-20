//! A game set up from a link (a challenge: src/client/challenge.js; ARCHITECTURE.md, "plans from outside"). Its values
//! come from someone else's link, so the client decodes them strictly and then asks here before it plays one: an extra
//! guard on top of the constructors' own checks and clamps (`Game::withSize`, `withSeats`), which would otherwise clamp
//! a value no link should carry. Pure: it reads nothing of a world and changes nothing, so no game and no golden moves.

use crate::data::{DIFF, FACTIONS, MAX_SEATS};
use crate::map::{MapKind, MapSize, max_starts};

/// The highest level a link may name: the menu's Hard (`DIFF`'s last entry is an older Hard, read as this one).
pub const MAX_LINKED_LEVEL: u32 = (DIFF.len() - 2) as u32;

/// Whether a single-player setup from a link is one the menu could have made: a map character the sim has, a size it
/// plays (96 or 128), two to the map's starts of seats, each seat a known people, seat 0 the one person and every other
/// seat the computer, each computer's level one the menu offers, and (with teams given) a team per seat below the
/// number of seats, two teams at least. Ok, or why not.
pub fn check_linked_setup(
    kind: u32,
    size: u32,
    factions: &[u32],
    teams: &[u8],
    ai: &[u8],
    diff: u32,
    diffs: &[u8],
) -> Result<(), String> {
    if kind as usize >= MapKind::ALL.len() {
        return Err(format!("No map character {kind}"));
    }
    if ![96, 128].contains(&size) {
        return Err(format!("A {size}x{size} map: 96 or 128 tiles across"));
    }
    let n = factions.len();
    let starts = max_starts(MapSize::square(size as i32)).min(MAX_SEATS);
    if !(2..=starts).contains(&n) {
        return Err(format!(
            "{n} seats: a {size}x{size} map has {starts} starts"
        ));
    }
    if factions.iter().any(|&f| f as usize >= FACTIONS.len()) {
        return Err("A people the game does not have".into());
    }
    if ai.len() != n || ai[0] != 0 || ai[1..].iter().any(|&a| a != 1) {
        return Err("One person in seat 0, the computer in every other seat".into());
    }
    if diff > MAX_LINKED_LEVEL
        || !(diffs.is_empty() || diffs.len() == n)
        || diffs.iter().any(|&d| d as u32 > MAX_LINKED_LEVEL)
    {
        return Err("A level the menu does not offer".into());
    }
    if !teams.is_empty() {
        // (the length first: a shorter list would be read past its end)
        let bad = teams.len() != n || teams.iter().any(|&t| t as usize >= n);
        if bad || teams.iter().all(|&t| t == teams[0]) {
            return Err(
                "Teams: an id per seat, below the number of seats, two teams at least".into(),
            );
        }
    }
    Ok(())
}
