use super::*;
use crate::json::Json;
use endfall_sim::{
    data::{FACTIONS, UnitKind},
    world::Event,
};
use std::collections::BTreeSet;

pub(super) fn cell(format: Format) -> Cell {
    Batch {
        formats: vec![format],
        maps: vec![format.menu_maps()[0]],
        mixed: true,
        ..Batch::default()
    }
    .cells()
    .remove(0)
}

#[test]
fn fixed_map_lookup_matches_the_menu_names_seeds_kinds_and_sizes() {
    let client = include_str!("../../../../src/client/maps.js");
    let table = client
        .split_once("export const MAPS = [")
        .unwrap()
        .1
        .split_once("];")
        .unwrap()
        .0;
    let mut fixed = Vec::new();
    for row in table
        .lines()
        .map(str::trim)
        .filter(|s| s.starts_with('{') && !s.contains("random: true"))
    {
        let fields = row
            .trim_end_matches(',')
            .trim_matches(['{', '}'])
            .split(',');
        let field = |name| {
            fields
                .clone()
                .filter_map(|f| f.split_once(':'))
                .find(|(k, _)| k.trim() == name)
                .unwrap()
                .1
                .trim()
        };
        let name = field("name").trim_matches('\'');
        let map = MenuMap::lookup(name).unwrap();
        assert_eq!(map.name, name);
        assert_eq!(map.seed, field("seed").parse::<u32>().unwrap());
        assert_eq!(MenuMap::lookup(field("seed")).unwrap(), map);
        assert_eq!(map.kind as usize, field("kind").parse::<usize>().unwrap());
        match field("size") {
            "96" => assert!(FOUR.contains(&map)),
            "128" => assert!(EIGHT.contains(&map)),
            other => panic!("unexpected many map size {other}"),
        }
        fixed.push(map);
    }
    assert_eq!(fixed.len(), FOUR.len() + EIGHT.len());
    assert!(FOUR.iter().chain(&EIGHT).all(|m| fixed.contains(m)));
    assert!(MenuMap::lookup("Unknown Map").is_err());
}

#[test]
fn selected_maps_fit_each_format_and_omitting_maps_generates_each_seed() {
    let mut b = Batch {
        maps: vec![FOUR[1], EIGHT[0]],
        levels: vec![1],
        ..Batch::default()
    };
    b.select_formats(Some(vec![Format::Teams4v4, Format::Teams2v2]))
        .unwrap();
    let cells = b.cells();
    assert_eq!(cells.len(), 2);
    for (c, m) in cells.iter().zip([FOUR[1], EIGHT[0]]) {
        for seed in [17, 18] {
            let s = c.setup(seed, false);
            assert_eq!((s.map, s.seed), (m.kind, m.seed));
        }
    }
    assert!(b.select_formats(Some(vec![Format::Ffa8])).is_err());
    b.maps.clear();
    for c in b.cells() {
        for seed in [17, 18] {
            assert_eq!(c.setup(seed, false).seed, seed);
        }
    }
}

#[test]
fn split_swaps_peoples_on_the_same_teams_and_ffa_shifts_one_ring_seat() {
    for (format, mode, first, second) in [
        (
            Format::Teams2v2,
            TeamPeoples::Split,
            vec![0, 0, 1, 1],
            vec![1, 1, 0, 0],
        ),
        (
            Format::Teams4v4,
            TeamPeoples::Split,
            vec![0, 0, 0, 0, 1, 1, 1, 1],
            vec![1, 1, 1, 1, 0, 0, 0, 0],
        ),
        (
            Format::Ffa8,
            TeamPeoples::FfaSplit,
            vec![0, 1, 0, 1, 0, 1, 0, 1],
            vec![1, 0, 1, 0, 1, 0, 1, 0],
        ),
    ] {
        let mut batch = Batch {
            maps: vec![format.menu_maps()[0]],
            team_peoples: mode,
            levels: vec![1],
            seed_start: 17,
            seeds: 2,
            cap_min: 0,
            ..Batch::default()
        };
        batch.select_formats(Some(vec![format])).unwrap();
        let run = run(batch, 1, &|_, _| {});
        assert_eq!(run.cells.len(), 2);
        assert_eq!(run.games.len(), 4);
        for (i, seed) in [17, 18].into_iter().enumerate() {
            let a = run.cells[0].setup(seed, false);
            let b = run.cells[1].setup(seed, false);
            assert_eq!((&a.races, &b.races), (&first, &second));
            assert_eq!(
                (a.seed, a.side, a.teams, a.levels),
                (b.seed, b.side, b.teams, b.levels)
            );
            assert_eq!((run.games[i].0, run.games[i].1.seed), (0, seed));
            assert_eq!((run.games[i + 2].0, run.games[i + 2].1.seed), (1, seed));
        }
    }
    let mut b = Batch {
        team_peoples: TeamPeoples::FfaSplit,
        ..Batch::default()
    };
    b.select_formats(None).unwrap();
    assert_eq!(b.formats, [Format::Ffa8]);
    assert!(b.select_formats(Some(vec![Format::Teams2v2])).is_err());
    b.team_peoples = TeamPeoples::Split;
    assert!(b.select_formats(Some(vec![Format::Ffa8])).is_err());
}

#[test]
fn formats_deal_consecutive_teams_and_rotate_matched_idle_starts() {
    for (format, size, teams) in [
        (Format::Ffa8, 128, (0..8).collect::<Vec<_>>()),
        (Format::Teams2v2, 96, vec![0, 0, 1, 1]),
        (Format::Teams4v4, 128, vec![0, 0, 0, 0, 1, 1, 1, 1]),
    ] {
        let w = trace::world(&cell(format).setup(1, false));
        assert_eq!((w.teams.clone(), w.map.w), (teams, size));
        for s in 0..w.seats() {
            assert!(w.is_ai(s as u8));
            assert_eq!(w.diff_of(s as u8), s % 3);
            assert_eq!(w.factions[s].name, FACTIONS[s % 2].name);
        }
    }
    let c = cell(Format::Idle);
    let mut starts = BTreeSet::new();
    for seed in 1..=8 {
        let f = (seed - 1) as usize;
        let w = trace::world(&c.setup(seed, true));
        let control = trace::world(&c.setup(seed, false));
        assert_eq!(w.map.bases, control.map.bases);
        assert_eq!(w.teams, control.teams);
        assert_eq!(w.seed, control.seed);
        assert!(starts.insert(w.map.bases[f]));
        for s in 0..8 {
            assert_eq!(w.is_ai(s), s as usize != f);
            assert!(control.is_ai(s));
            assert_eq!(w.diff_of(s), control.diff_of(s));
            assert_eq!(
                w.factions[s as usize].name,
                control.factions[s as usize].name
            );
        }
        assert_eq!(
            w.units
                .iter()
                .filter(|u| u.team as usize == f && u.kind.def().worker)
                .count(),
            w.factions[f].start_workers
        );
    }
    assert_eq!(c.setup(9, true).side, 1);
    let mut b = Batch {
        formats: vec![Format::Idle],
        levels: vec![1, 0],
        ..Batch::default()
    };
    assert_eq!(b.cells().len(), 6);
    assert_eq!(b.cells()[0].setup(1, false).levels, [0; 8]);
    b.mixed = true;
    assert_eq!(b.cells().len(), 3);
    assert_eq!(
        b.cells()[0].setup(1, false).levels,
        [1, 0, 1, 0, 1, 0, 1, 0]
    );
}

#[test]
fn building_alerts_require_a_living_ally_crossing_from_outside_within_the_window() {
    let mut w = trace::world(&cell(Format::Teams2v2).setup(1, false));
    w.units.clear();
    let guard = w.make_unit(UnitKind::Trooper, 1, 0.0, 0.0);
    let own = w.make_unit(UnitKind::Trooper, 0, 400.0, 0.0);
    let foe = w.make_unit(UnitKind::Trooper, 2, 400.0, 0.0);
    let alert = |building| Event::Attacked {
        team: 0,
        x: 0.,
        y: 0.,
        building,
    };
    let mut help = Reinforcements::default();
    w.events = vec![alert(true), alert(false)];
    help.observe(&w, 2);
    w.events.clear();
    w.tick = 1;
    for u in &mut w.units {
        if u.id == guard {
            u.x = 385.0;
        }
        if u.id == foe || u.id == own {
            u.x = 0.0;
        }
    }
    w.make_unit(UnitKind::Trooper, 1, 0.0, 0.0);
    help.observe(&w, 2);
    w.tick = 2;
    w.units.iter_mut().find(|u| u.id == guard).unwrap().x = 384.0;
    w.events.push(alert(true));
    help.observe(&w, 2); // re-entry on the inclusive deadline, then a new episode
    w.events.clear();
    for tick in 3..=4 {
        w.tick = tick;
        help.observe(&w, 2); // the guard already inside never answers again
    }
    w.tick = 5;
    w.events.push(alert(true));
    help.observe(&w, 2); // game ends before this window closes
    w.out[1] = true;
    w.tick = 6;
    help.observe(&w, 2); // no living ally left to answer a new alert
    let r = help.finish();
    assert_eq!((r.eligible, r.latencies, r.censored), (2, vec![2], 1));
}

#[test]
fn an_alert_is_answerable_with_three_attackers_and_a_calm_ally_and_counts_on_the_focal_seat() {
    let mut w = trace::world(&cell(Format::Teams2v2).setup(1, false));
    w.units.clear();
    let (x, y) = (w.bldgs[0].x, w.bldgs[0].y);
    let seat = w.bldgs[0].team;
    let ally = (0..4u8).find(|&s| s != seat && w.allies(seat, s)).unwrap();
    let foe = (0..4u8).find(|&s| w.enemies(seat, s)).unwrap();
    let helper = w.make_unit(UnitKind::Trooper, ally, x + 800.0, y);
    let alert = Event::Attacked {
        team: seat,
        x,
        y,
        building: true,
    };
    let mut help = Reinforcements::new(Some(seat));
    // Two attackers: not answerable; then three: answerable, and answered as the helper walks in.
    w.make_unit(UnitKind::Trooper, foe, x + 40.0, y);
    w.make_unit(UnitKind::Trooper, foe, x + 60.0, y);
    w.events = vec![alert.clone()];
    help.observe(&w, 3);
    w.events.clear();
    w.make_unit(UnitKind::Trooper, foe, x + 80.0, y);
    w.tick = 1;
    help.observe(&w, 3);
    w.tick = 2;
    help.observe(&w, 3);
    w.tick = 3;
    w.events = vec![alert];
    help.observe(&w, 3);
    w.events.clear();
    w.tick = 4;
    w.units.iter_mut().find(|u| u.id == helper).unwrap().x = x + 100.0;
    help.observe(&w, 3);
    for tick in 5..=7 {
        w.tick = tick;
        help.observe(&w, 3);
    }
    let r = help.finish();
    assert_eq!(r.eligible, 2);
    assert_eq!((r.answerable, r.answerable_answered), (1, 1));
    assert_eq!((r.focus_answerable, r.focus_answered), (1, 1));
}

#[test]
fn two_seeds_are_sorted_and_repeat_across_thread_counts() {
    let batch = || Batch {
        formats: vec![Format::Teams2v2],
        levels: vec![0],
        seeds: 2,
        seed_start: 17,
        cap_min: 1,
        ..Batch::default()
    };
    let run = run(batch(), 1, &|_, _| {});
    let again = super::run(batch(), 3, &|_, _| {});
    let (json, md) = run.report("test", "many.timings.json");
    let (other, other_md) = again.report("test", "many.timings.json");
    assert_eq!((json.write(), &md), (other.write(), &other_md));
    assert_eq!(Json::parse(&json.write()).unwrap(), json);
    let games = json.get("games").unwrap().arr();
    assert_eq!(games.len(), 6);
    for pair in games.as_chunks::<2>().0 {
        assert_eq!([pair[0].f("seed"), pair[1].f("seed")], [17., 18.]);
        for g in pair {
            assert_eq!(g.get("over"), Some(&Json::Bool(false)));
            assert_eq!(g.get("winning_team"), Some(&Json::Null));
            assert_eq!(g.f("end_tick"), 1800.);
            assert_eq!(g.get("timeout"), Some(&Json::Bool(true)));
        }
    }
    let times = run.timings("test", 1);
    let timing = &times.get("formats").unwrap().arr()[0];
    assert_eq!(timing.f("steps"), 10800.);
    assert!(timing.f("p99_us") <= timing.get("worst").unwrap().f("ns") / 1000.);
}
