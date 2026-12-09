//! Hard's AI, the AI rework's first step (Stelian and the PM, Dec 1): the Kingdom's scouting rounds of the foe's likely
//! expansions (`Diff::rescout`), its hunt of a newly seen one (`Diff::hunt`) and its reinforcing of a winning wave
//! (`Diff::reinforce_every`), its income even with the player's; the Expedition's finishing (`Diff::finish_from`); Easy
//! as it was (no rushes, no early raids, nothing of the above).

use crate::common::*;

const TILE: f64 = 32.0;

/// A Kingdom AI (seat 1) at `level` against an idle Expedition player (seat 0) on a 96x96 duel, the player's Data center
/// unbreakable (so its game never ends).
fn kingdom_against_idle(seed: u32, level: usize) -> World {
    let mut w = World::with_size(
        seed,
        level,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&VAEL, &HUMANS],
    );
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    w
}

fn d(a: (f64, f64), b: (f64, f64)) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
}

fn start(w: &World, seat: u8) -> (f64, f64) {
    let (x, y) = w.map.bases[seat as usize];
    ((x as f64 + 2.0) * TILE, (y as f64 + 2.0) * TILE)
}

/// The player's likely expansion: the mine nearest its start more than 12 tiles from it and more than 22 from the AI's
/// (the AI's own rule for one).
fn likely_expansion(w: &World) -> (f64, f64) {
    let (me, ai) = (start(w, PLAYER), start(w, ENEMY));
    w.map
        .nodes
        .iter()
        .filter(|n| n.amount > 300)
        .map(|n| (n.x, n.y))
        .filter(|&p| d(p, me) > 12.0 * TILE && d(p, ai) > 22.0 * TILE)
        .min_by(|a, b| d(*a, me).total_cmp(&d(*b, me)))
        .expect("a free mine")
}

/// A finished Data center of the player's by `mine` (a set-up): its middle.
fn expansion_at(w: &mut World, mine: (f64, f64)) -> (Id, (f64, f64)) {
    let (mx, my) = ((mine.0 / TILE) as i32, (mine.1 / TILE) as i32);
    w.explored[PLAYER as usize].fill(1); // (a Data center goes up on explored ground)
    for r in 6..13 {
        for k in 0..16 {
            let a = k as f64 / 16.0 * std::f64::consts::TAU;
            let tx = (mx as f64 + a.cos() * r as f64 - 2.0).round() as i32;
            let ty = (my as f64 + a.sin() * r as f64 - 2.0).round() as i32;
            if w.can_place(BldgKind::Conflux, tx, ty, PLAYER) {
                let id = w.make_building(BldgKind::Conflux, PLAYER, tx, ty, true);
                w.recalc_supply(PLAYER);
                let b = w.bldg(id).unwrap();
                return (id, (b.x, b.y));
            }
        }
    }
    panic!("no room by the mine");
}

/// `n` units of `kind` for `team` round (x, y) (a set-up).
fn spawn_at(w: &mut World, kind: UnitKind, team: u8, n: usize, (x, y): (f64, f64)) -> Vec<Id> {
    let ids = (0..n)
        .map(|i| {
            w.make_unit(
                kind,
                team,
                x + (i % 4) as f64 * 24.0,
                y + (i / 4) as f64 * 24.0,
            )
        })
        .collect();
    w.recalc_supply(team);
    ids
}

#[test]
fn hard_s_kingdom_flies_its_balloon_round_the_foe_s_likely_expansions_and_medium_does_not() {
    // `Diff::rescout`: from a minute in, every minute on Hard (35 s on Brutal), its scout unit flies to the next of the
    // free mines nearest the foe's start; Medium's stays at its rally until a wave needs a look (none before 4:00).
    // Over 3:20 against an idle player: Hard's Balloon comes over the foe's likely expansion's mine (within 4 tiles),
    // Medium's never comes near.
    let looked = |level: usize| -> f64 {
        let mut w = kingdom_against_idle(5, level);
        let home = start(&w, ENEMY);
        let balloon = spawn_at(&mut w, UnitKind::Observer, ENEMY, 1, home)[0];
        let exp = likely_expansion(&w);
        let mut nearest = f64::MAX;
        while w.time < 200.0 {
            w.step();
            w.events.clear();
            if let Some(u) = w.unit(balloon) {
                nearest = nearest.min(d((u.x, u.y), exp));
            }
        }
        nearest / TILE
    };
    let (hard, medium) = (looked(2), looked(1));
    assert!(hard < 4.0, "Hard's Balloon looked at it: {hard:.1} tiles");
    assert!(medium > 20.0, "Medium's did not: {medium:.1} tiles");
    assert_eq!(DIFF[2].for_people(BldgKind::Core).rescout, 60.0);
    assert_eq!(DIFF[3].for_people(BldgKind::Core).rescout, 35.0);
}

/// The hunt's scene: a Kingdom AI at `level` with six Guards at home, the player's finished Data center at its likely
/// expansion with `defense` set down beside it (Sentry masts and Sellswords), a Balloon of the AI's over it so the AI
/// sees it. Over 70 s: the Guards that came within 12 tiles of the expansion, and whether it was hit.
fn hunt(level: usize, defense: (usize, usize)) -> (usize, bool) {
    let mut w = kingdom_against_idle(9, level);
    let home = start(&w, ENEMY);
    let foe = start(&w, PLAYER);
    let guards = spawn_at(
        &mut w,
        UnitKind::Trooper,
        ENEMY,
        6,
        (
            home.0 + (foe.0 - home.0) * 0.1,
            home.1 + (foe.1 - home.1) * 0.1,
        ),
    );
    let mine = likely_expansion(&w);
    let (exp, at) = expansion_at(&mut w, mine);
    for i in 0..defense.0 {
        let (tx, ty) = (
            (at.0 / TILE) as i32 + 3,
            (at.1 / TILE) as i32 - 2 + 2 * i as i32,
        );
        assert!(
            w.can_place(BldgKind::Ward, tx, ty, PLAYER),
            "room for a mast"
        );
        w.make_building(BldgKind::Ward, PLAYER, tx, ty, true);
    }
    spawn_at(
        &mut w,
        UnitKind::Prism,
        PLAYER,
        defense.1,
        (at.0 - 64.0, at.1 + 64.0),
    );
    spawn_at(&mut w, UnitKind::Observer, ENEMY, 1, at);
    let hp = w.bldg(exp).unwrap().hp;
    let mut came = vec![false; guards.len()];
    while w.time < 70.0 {
        w.step();
        w.events.clear();
        for (i, &g) in guards.iter().enumerate() {
            if let Some(u) = w.unit(g) {
                came[i] |= d((u.x, u.y), at) < 12.0 * TILE;
            }
        }
    }
    let hit = w.bldg(exp).is_none_or(|b| b.hp < hp);
    (came.iter().filter(|&&c| c).count(), hit)
}

#[test]
fn hard_s_kingdom_sends_three_guards_at_a_newly_seen_undefended_expansion() {
    // `Diff::hunt`: an enemy expansion it sees draws three foot units from its army at home at once (four on Brutal),
    // its waves left to their clock; they hit it. The rest stays home.
    let (came, hit) = hunt(2, (0, 0));
    assert_eq!(came, 3, "three of its six Guards went");
    assert!(hit, "and hit the Data center");
    assert_eq!(DIFF[3].for_people(BldgKind::Core).hunt, 4);
}

#[test]
fn no_hunt_against_a_defended_expansion_nor_on_medium() {
    // What it sees of the defense (two Sentry masts and two Sellswords, worth more than three Guards) keeps them home;
    // Medium has no hunt (its waves alone, `Diff::prong` from Hard up).
    assert_eq!(hunt(2, (2, 2)), (0, false), "defended");
    assert_eq!(hunt(1, (0, 0)), (0, false), "Medium");
}

/// A Kingdom AI at `level`, rich, with fourteen Guards at home, against an idle player whose Data center never falls,
/// for `secs`: whether a wave of its grew while it was out (fighters from home joined it).
fn wave_grew(level: usize, secs: f64, opening: Option<&str>) -> bool {
    let mut w = kingdom_against_idle(3, level);
    if let Some(o) = opening {
        assert!(w.set_ai_openings(&[None, Some(o)]));
    }
    let home = start(&w, ENEMY);
    spawn_at(&mut w, UnitKind::Trooper, ENEMY, 14, home);
    let mut last: Vec<Id> = vec![];
    let mut grew = false;
    while w.time < secs {
        w.res[ENEMY as usize] = [3000, 0];
        w.step();
        w.events.clear();
        let now = w.ai_wave_of(ENEMY).map(<[Id]>::to_vec).unwrap_or_default();
        grew |= !last.is_empty() && now.len() > last.len() && now.starts_with(&last);
        last = now;
    }
    grew
}

#[test]
fn hard_s_kingdom_reinforces_a_wave_that_stands_at_the_foe_s_buildings() {
    // `Diff::reinforce_every`: with its wave out at an enemy building it sees, not outmatched, and no foe at home, its
    // idle fighters at home join it four or more at a time, every 30 s at most; Medium's too since step 2 of the
    // rework, in fives every minute at most (`easy_and_medium_keep_their_tuning`).
    assert!(wave_grew(2, 480.0, None), "Hard's wave grew");
    assert!(
        wave_grew(1, 600.0, Some("Vanguard")),
        "Medium's Vanguard did"
    );
    assert_eq!(
        DIFF[2].for_people(BldgKind::Core).reinforce_every,
        30.0,
        "every 30 s"
    );
    assert_eq!(DIFF[2].for_people(BldgKind::Core).reinforce_group, 4);
    assert_eq!(DIFF[2].for_people(BldgKind::Conflux).reinforce_every, NEVER);
}

#[test]
fn hard_s_expedition_finishes_its_wins() {
    // Hard's Expedition finishes from 15:00 (`Diff::finish_from`: its idle fighters at home join a wave out once a wave
    // of its has reached the foe), as Easy does: its won games ran to the 30-minute cap with one attacker left on its
    // wave (from 20:00 until Dec 4: its mirrors still ran to the cap). Hard's Kingdom does not finish so: it reinforces
    // a winning wave instead (`Diff::reinforce_every`).
    let hard = DIFF[2];
    assert_eq!(hard.for_people(BldgKind::Conflux).finish_from, 900.0);
    assert_eq!(hard.for_people(BldgKind::Core).finish_from, NEVER);
}

#[test]
fn hard_plays_by_the_player_s_rules_with_no_income_bonus() {
    // Phase 4, "Hard plays fair" (Stelian, Dec 9): Hard's income multiplier is the player's, for both peoples and in
    // every opening it draws; smarter play and crews at the knee replace the 18% it was given (1.18 from Dec 2). Brutal,
    // off the menus, keeps its bonus.
    for hq in [BldgKind::Core, BldgKind::Conflux] {
        let d = DIFF[2].for_people(hq);
        assert_eq!(d.income, 1.0, "{hq:?}");
        for o in Opening::eligible(hq, 2) {
            assert_eq!((o.tune)(d).income, 1.0, "{}", o.name);
            assert_eq!((o.then)(d).income, 1.0, "{}", o.name);
        }
    }
    assert!(DIFF[3].income > 1.0, "Brutal keeps its bonus");
    // (and in play: a Hard seat banks a load as it is, no fraction carried)
    let mut w = World::with_setup(5, 2, MapKind::Standard, false, [&HUMANS, &VAEL]);
    for _ in 0..30 * 180 {
        w.step();
        w.events.clear();
    }
    assert!(w.ledger[ENEMY as usize].mined[0] > 0);
    assert!(
        w.income_frac.iter().all(|&f| f == 0.0),
        "no fraction pending at 1.0"
    );
}

#[test]
fn easy_and_medium_keep_their_tuning() {
    // Stelian: Easy stays beginner friendly (no rushes, no early raids on miners; slow, forgiving, still attacks
    // eventually). The Hard step's brief, Dec 1: none of the rework's behaviors on Easy, nor on Medium, for either people,
    // but Medium's reinforcing of a winning wave (step 2, the PM, Dec 2).
    for level in [0, 1] {
        for hq in [BldgKind::Core, BldgKind::Conflux] {
            let d = DIFF[level].for_people(hq);
            assert_eq!(d.rescout, NEVER, "{level} {hq:?}");
            assert_eq!(d.hunt, 0, "{level} {hq:?}");
            // (Medium's waves out grow from home in fives every minute at most since step 2 of the rework, the PM's call,
            // Dec 2: its first waves later than 4:00, a stalled push of one survivor kept its army home for minutes)
            let reinforce = if level == 1 { 60.0 } else { NEVER };
            assert_eq!(d.reinforce_every, reinforce, "{level} {hq:?}");
            assert!(!d.air_first, "{level} {hq:?}");
            assert_eq!(d.income, 1.0, "{level} {hq:?}");
            assert!(!d.raids || level > 0, "no raids on Easy");
        }
    }
    let easy = DIFF[0];
    assert_eq!((easy.first, easy.wave, easy.harv), (480.0, 4, 7));
    assert_eq!(easy.for_people(BldgKind::Core).wave, 5);
    assert_eq!(easy.for_people(BldgKind::Conflux).tech_at, easy.tech_at);
    assert_eq!(easy.for_people(BldgKind::Conflux).finish_from, 1200.0);
}

/// An Expedition AI (seat 1) playing `plan` against an idle Kingdom player for up to `secs`, on its own income: when it
/// placed its first Factory and its first Lab, when its Uplink finished, and whether a combat machine of its stood by
/// then.
fn expedition_opening(seed: u32, plan: Diff, secs: f64) -> (f64, f64, f64, bool) {
    let mut w = World::with_size(
        seed,
        2,
        MapKind::Standard,
        MapSize::square(96),
        0,
        &[&HUMANS, &VAEL],
    );
    for b in w.bldgs.iter_mut().filter(|b| b.team == PLAYER) {
        (b.hp, b.maxhp) = (1e9, 1e9);
    }
    assert!(w.set_ai_plans(&[None, Some(plan)]));
    let placed = |w: &World, k: BldgKind| w.bldgs.iter().any(|b| b.team == ENEMY && b.kind == k);
    let (mut factory, mut lab, mut uplink, mut machine) = (f64::MAX, f64::MAX, f64::MAX, false);
    while w.time < secs && uplink == f64::MAX {
        w.step();
        w.events.clear();
        if factory == f64::MAX && placed(&w, BldgKind::Kiln) {
            factory = w.time;
        }
        if lab == f64::MAX && placed(&w, BldgKind::Loom) {
            lab = w.time;
        }
        if w.bldgs
            .iter()
            .any(|b| b.team == ENEMY && b.kind == BldgKind::Uplink && b.done)
        {
            uplink = w.time;
            machine = w.units.iter().any(|u| {
                u.team == ENEMY
                    && matches!(
                        u.kind,
                        UnitKind::Shrike | UnitKind::Scythe | UnitKind::Monolith | UnitKind::Umbra
                    )
            });
        }
    }
    (factory, lab, uplink, machine)
}

#[test]
fn with_its_factory_first_the_expedition_has_a_machine_when_its_uplink_stands() {
    // `Diff::air_first` (a lab variant for Hard's Expedition, off on every level: the screen in the PR found it short of
    // the bar): its Factory at the sooner of its Lab's time and its own, before the Lab, which waits for it; by the time
    // its Uplink stands (its next building once the Lab does) a Drone stands by. Without it the Lab comes first and the
    // Uplink at once after it, before any machine.
    let hard = DIFF[2].for_people(BldgKind::Conflux);
    for seed in [1, 2, 3] {
        let (factory, lab, uplink, machine) = expedition_opening(
            seed,
            Diff {
                air_first: true,
                ..hard
            },
            720.0,
        );
        assert!(
            factory < lab,
            "seed {seed}: its Factory at {factory:.0} s before its Lab at {lab:.0} s"
        );
        assert!(
            factory > hard.tech_at.min(hard.air_at - VAEL.ai.air_lead),
            "seed {seed}: not before it is due"
        );
        assert!(
            uplink < 720.0 && machine,
            "seed {seed}: a machine by its Uplink at {uplink:.0} s"
        );
        let (factory, lab, uplink, machine) = expedition_opening(seed, hard, 720.0);
        assert!(
            lab < factory,
            "seed {seed}, today's order: its Lab at {lab:.0} s, its Factory at {factory:.0} s"
        );
        assert!(
            uplink < 720.0 && !machine,
            "seed {seed}, today's order: no machine by its Uplink at {uplink:.0} s"
        );
    }
}
