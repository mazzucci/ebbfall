//! The commander's second batch (world/commander/, summary/stream*.rs): the home group and quieter idle lines, mine roles
//! and a headquarters by a mine, the header's additions, battle news, falling back behind a group, the end line, and the
//! standing items produce, wave and raze.

use super::commander::*;
use super::common::*;
use endfall_sim::summary::Summary;
use endfall_sim::world::Command;
use endfall_sim::world::commander::*;

/// A stream for seat 0 on `w`.
pub(super) fn stream(w: &World) -> Summary {
    let mut s = Summary::new(w);
    s.stream_for(w, Some(ME));
    s
}
/// `n` ticks, observed; the lines drained meanwhile.
pub(super) fn play(w: &mut World, s: &mut Summary, n: u32) -> String {
    let mut lines = String::new();
    for _ in 0..n {
        w.step();
        s.observe(w);
        let drained = s.take_stream();
        if drained != "[]" {
            lines += &drained;
        }
    }
    lines
}
pub(super) fn bldgs_of(w: &World, team: u8, k: BldgKind) -> Vec<Id> {
    w.bldgs
        .iter()
        .filter(|b| b.team == team && b.kind == k)
        .map(|b| b.id)
        .collect()
}
/// A spot for `kind` of `team` near (x, y) px (any ground: an AI seat may build on the unexplored).
pub(super) fn spot_near(
    w: &World,
    team: u8,
    kind: BldgKind,
    (x, y): (f64, f64),
    skip: &[(i32, i32)],
) -> (i32, i32) {
    let (cx, cy) = ((x / 32.0) as i32, (y / 32.0) as i32);
    for r in 0..12 {
        for dy in -r..=r {
            for dx in -r..=r {
                let (tx, ty) = (cx + dx, cy + dy);
                let clear = skip
                    .iter()
                    .all(|s| (s.0 - tx).abs() > 3 || (s.1 - ty).abs() > 3);
                if clear && w.can_place(kind, tx, ty, team) {
                    return (tx, ty);
                }
            }
        }
    }
    panic!("no spot for {kind:?} near {x},{y}");
}

// ---------------- the home group, idle lines ----------------

#[test]
fn units_trained_at_home_join_the_home_group_and_idle_lines_stay_few() {
    let mut w = world(80);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let mut lines = String::new();
    for i in 0..10 {
        w.make_unit(UnitKind::Trooper, ME, at.0 + i as f64 * 6.0, at.1);
        lines += &play(&mut w, &mut s, 90);
    }
    let idle: Vec<&str> = lines
        .split("\"line\":")
        .skip(1)
        .filter(|l| l.contains("idle:"))
        .collect();
    assert!(idle.len() <= 2, "one line, then one 20 s later: {lines}");
    assert!(idle.iter().all(|l| l.contains("idle: home ")), "{lines}");
    assert!(
        !lines.contains("idle: g"),
        "no fresh label for each new unit: {lines}"
    );
    // Away from home, a unit joining a group folds into its label.
    let away = inward(&w, at, 24.0 * 32.0, 0.0);
    let two = troopers(&mut w, 2, away);
    let lines = play(&mut w, &mut s, 90);
    assert!(lines.contains("idle: g1 2 "), "{lines}");
    let third = w.make_unit(UnitKind::Trooper, ME, away.0 + 30.0, away.1 + 20.0);
    let lines = play(&mut w, &mut s, 30 * 22);
    assert!(lines.contains("idle: g1 3 "), "the same label: {lines}");
    assert!(
        lines.contains(&format!("\"g1\":[{},{},{third}]", two[0], two[1])),
        "its units now: {lines}"
    );
}

// ---------------- mines, a headquarters by a mine ----------------

#[test]
fn mines_have_fixed_roles_and_walks_and_a_castle_goes_up_by_the_mine_named() {
    let mut w = world(81);
    let mut s = stream(&w);
    play(&mut w, &mut s, 2);
    let header = s.stream_header(&w).unwrap();
    for role in ["your main", "your natural", "their main", "their natural"] {
        assert_eq!(
            header.matches(&format!("\"role\":\"{role}\"")).count(),
            1,
            "{role}: {header}"
        );
    }
    let mines = &header[header.find("\"mines\":").unwrap()..header.find("\"buildings\":").unwrap()];
    assert_eq!(
        mines.matches("\"walk\":").count(),
        w.map.nodes.len(),
        "every mine, from turn 1"
    );
    assert!(!mines.contains("\"walk\":-1"));
    assert!(
        mines.contains("\"workers\":4"),
        "its own crew at its main: {mines}"
    );
    let natural: Id = {
        let i = mines.find("\"role\":\"your natural\"").unwrap();
        let id_at = mines[..i].rfind("\"id\":").unwrap() + 5;
        mines[id_at..].split(',').next().unwrap().parse().unwrap()
    };
    let scout = w.make_unit(
        UnitKind::Trooper,
        ME,
        ground(&w, BldgKind::Depot).0,
        ground(&w, BldgKind::Depot).1,
    );
    add(
        &mut w,
        1,
        None,
        Body::BuildAt {
            kind: BldgKind::Core,
            mine: natural,
            builder: None,
        },
    );
    ticks(&mut w, ACT);
    if state(&w, 1) == Some(State::Waiting(Why::NeedsScouting)) {
        assert!(
            matches!(w.unit(scout).unwrap().task, Task::Move { .. }),
            "one unit sent to look"
        );
        w.explored[0].fill(1);
    }
    let n = w
        .map
        .nodes
        .iter()
        .find(|n| n.id == natural)
        .unwrap()
        .clone();
    assert!(
        run_until(&mut w, 30, |w| w.bldgs.iter().any(|b| b.team == ME
            && b.kind == BldgKind::Core
            && ((b.tx - n.tx).abs() + (b.ty - n.ty).abs()) <= 16)),
        "{:?}",
        state(&w, 1)
    );
}

// ---------------- the header's additions, battle news ----------------

#[test]
fn the_header_names_peoples_income_research_and_fight_lines_name_attackers_and_kills() {
    let mut w = world(82);
    let mut s = stream(&w);
    play(&mut w, &mut s, 30 * 65);
    w.upgrades[0][Upgrade::Armor.index()] = 1;
    let header = s.stream_header(&w).unwrap();
    assert!(header.contains("\"people\":\"Kingdom\""), "{header}");
    let income: i64 = header
        .split("\"income\":")
        .nth(1)
        .unwrap()
        .split(',')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert!(income > 0, "{header}");
    assert!(
        header.contains(&format!(
            "\"research\":[\"{}\"]",
            Upgrade::Armor.level_name(1)
        )),
        "{header}"
    );
    // Attackers by its base: the line names them; what of theirs falls in sight is told with the losses.
    let hq = w
        .bldgs
        .iter()
        .find(|b| b.team == ME && b.kind.def().hq)
        .unwrap();
    let (hx, hy) = (hq.x, hq.y + 96.0);
    let foes: Vec<Id> = (0..2)
        .map(|i| w.make_unit(UnitKind::Trooper, ENEMY, hx + i as f64 * 20.0, hy))
        .collect();
    let guards = troopers(&mut w, 6, (hx, hy + 40.0));
    let lines = play(&mut w, &mut s, 30 * 25);
    assert!(
        lines.contains("attacked: your main base by 2 Guards"),
        "{lines}"
    );
    assert!(
        lines.contains(&format!("\"enemies\":[{},{}]", foes[0], foes[1])),
        "{lines}"
    );
    assert!(foes.iter().all(|&f| w.unit(f).is_none()));
    let _ = guards;
    let lines = lines + &play(&mut w, &mut s, 30 * 21);
    assert!(lines.contains("killed: 2 Guards"), "{lines}");
}

#[test]
fn an_attack_items_status_counts_its_living_units() {
    let mut w = world(83);
    let at = ground(&w, BldgKind::Depot);
    let units = troopers(&mut w, 4, at);
    let far = inward(&w, at, 30.0 * 32.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Attack {
            group: Group::Units(units.clone()),
            target: Target::Area(far.0, far.1),
            r: None,
        },
    );
    ticks(&mut w, ACT);
    assert!(w.plan_json(ME).contains("with 4 units"));
    w.damage(units[0], 1e9, None);
    ticks(&mut w, 1);
    assert!(
        w.plan_json(ME).contains("with 3 units"),
        "{}",
        w.plan_json(ME)
    );
}

#[test]
fn hurt_units_far_from_home_fall_back_behind_their_group_not_home() {
    let mut w = world(84);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 36.0 * 32.0, 0.0);
    let units = troopers(&mut w, 5, far);
    let foe_at = inward(&w, far, 8.0 * 32.0, 0.0);
    let foe = w.make_unit(UnitKind::Trooper, ENEMY, foe_at.0, foe_at.1);
    set_hp(&mut w, foe, 5000.0);
    add(
        &mut w,
        1,
        None,
        Body::Rules {
            focus: None,
            retreat_below: 50,
            repairers: 0,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Attack {
            group: Group::Units(units.clone()),
            target: Target::Area(foe_at.0, foe_at.1),
            r: None,
        },
    );
    ticks(&mut w, ACT);
    let hurt = units[0];
    let max = w.unit(hurt).unwrap().maxhp;
    w.units.iter_mut().find(|u| u.id == hurt).unwrap().hp = max * 0.2;
    assert!(run_until(&mut w, 5, |w| matches!(
        w.unit(hurt).map(|u| u.task),
        Some(Task::Move { .. })
    )));
    let Task::Move { x, y } = w.unit(hurt).unwrap().task else {
        unreachable!()
    };
    let home = w.main_base(ME).unwrap();
    let d =
        |a: (f64, f64), b: (f64, f64)| ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt() / 32.0;
    assert!(
        d((x, y), home) > 24.0,
        "not home: {:.1} tiles from it",
        d((x, y), home)
    );
    assert!(
        d((x, y), foe_at) > d(middle_of(&w, &units[1..]), foe_at) - 1.0,
        "behind its group"
    );
}

#[test]
fn the_end_is_told_won_or_lost_and_why() {
    let mut w = world(85);
    let mut s = stream(&w);
    play(&mut w, &mut s, 2);
    w.apply(ENEMY, &Command::Concede).unwrap();
    let lines = play(&mut w, &mut s, 2);
    assert!(
        lines.contains("!! game over: you won (the enemy: conceded)"),
        "{lines}"
    );
    let mut w = world(86);
    let mut s = stream(&w);
    play(&mut w, &mut s, 2);
    w.apply(ME, &Command::Concede).unwrap();
    let lines = play(&mut w, &mut s, 2);
    assert!(
        lines.contains("!! game over: you lost (conceded)"),
        "{lines}"
    );
}

// ---------------- produce ----------------

#[test]
fn produce_keeps_two_barracks_busy_rallies_them_and_raises_supply() {
    let mut w = world(87);
    for _ in 0..2 {
        let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
        w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    }
    let rax = bldgs_of(&w, ME, BldgKind::Barracks);
    let cottages = bldgs_of(&w, ME, BldgKind::Depot).len();
    let rally = inward(&w, ground(&w, BldgKind::Depot), 128.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Produce {
            at: Producers::Kind(BldgKind::Barracks),
            mix: vec![(UnitKind::Trooper, 1)],
            supply: true,
            cap: 0,
            rally: Some(rally),
            share: None,
        },
    );
    let mut busy = [0u32; 2];
    for t in 0..30 * 90 {
        w.step();
        if t > 30 * 3 {
            for (i, &b) in rax.iter().enumerate() {
                busy[i] += !w.bldg(b).unwrap().queue.is_empty() as u32;
            }
        }
    }
    for b in busy {
        assert!(b as f64 >= 0.85 * (30 * 87) as f64, "kept busy: {busy:?}");
    }
    assert!(
        bldgs_of(&w, ME, BldgKind::Depot).len() > cottages,
        "supply raised ahead"
    );
    for &b in &rax {
        let r = w.bldg(b).unwrap().rally.unwrap();
        assert!((r.x - rally.0).abs() < 2.0 && (r.y - rally.1).abs() < 2.0);
    }
    assert_eq!(state(&w, 1), Some(State::Active), "standing");
    assert!(w.plan_json(ME).contains("queued so far"));
}

#[test]
fn produce_yields_to_a_blacksmith_saving_for_20_s_and_resumes_once_it_is_bought() {
    let mut w = world(88);
    let mut s = stream(&w);
    for h in harvesters(&w, ME) {
        w.stop_unit(h); // (no income: the gold is the test's)
    }
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let (fx, fy) = spot_for(&w, ME, BldgKind::Forge);
    w.res[0] = [140, 0];
    add(
        &mut w,
        1,
        None,
        Body::Build {
            kind: BldgKind::Forge,
            tx: fx,
            ty: fy,
            builder: None,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Produce {
            at: Producers::Every,
            mix: vec![(UnitKind::Trooper, 1)],
            supply: false,
            cap: 0,
            rally: None,
            share: None,
        },
    );
    play(&mut w, &mut s, 30 * 5);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::Gold)));
    assert!(
        w.res[0][0] < 140,
        "production goes on while the Blacksmith saves (under 20 s)"
    );
    play(&mut w, &mut s, 30 * 17);
    assert_eq!(state(&w, 2), Some(State::Waiting(Why::Saving(1))));
    w.res[0] = [140, 0];
    let lines = play(&mut w, &mut s, 30 * 30);
    assert_eq!(
        w.res[0][0], 140,
        "nothing more queued: the gold is the Blacksmith's"
    );
    assert!(w.bldg(rax).unwrap().queue.is_empty());
    assert!(
        lines.contains("! Barracks idle: saving for #1 build Blacksmith"),
        "{lines}"
    );
    w.res[0] = [1000, 0];
    assert!(run_until(&mut w, 5, |w| run_of(w, 1)
        .is_some_and(|r| r.site.is_some())));
    assert!(
        run_until(&mut w, 5, |w| !w.bldg(rax).unwrap().queue.is_empty()),
        "production again"
    );
}

// ---------------- wave ----------------

#[test]
fn a_wave_goes_at_n_from_home_and_again_for_the_next_n() {
    let mut w = world(89);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 30.0 * 32.0, 0.0);
    add(
        &mut w,
        1,
        None,
        Body::Wave {
            pool: None,
            n: 3,
            target: Target::Area(far.0, far.1),
            repeat: true,
            extra: None,
        },
    );
    let first = troopers(&mut w, 2, at);
    run(&mut w, 3);
    assert_eq!(run_of(&w, 1).unwrap().count, 0, "two of three: it waits");
    let mut first = first;
    first.push(w.make_unit(UnitKind::Trooper, ME, at.0, at.1 + 30.0));
    assert!(run_until(&mut w, 2, |w| run_of(w, 1).unwrap().count == 1));
    assert!(
        first
            .iter()
            .all(|&u| matches!(w.unit(u).unwrap().task, Task::AMove { .. }))
    );
    let second = troopers(&mut w, 3, at);
    assert!(
        run_until(&mut w, 3, |w| run_of(w, 1).unwrap().count == 2),
        "the next three"
    );
    assert!(
        second
            .iter()
            .all(|&u| matches!(w.unit(u).unwrap().task, Task::AMove { .. }))
    );
    assert_eq!(
        state(&w, 1),
        Some(State::Active),
        "standing while it repeats"
    );
    assert!(w.plan_json(ME).contains("2 sent"));
    // Without repeat: one wave, done once its units are home again.
    add(
        &mut w,
        2,
        None,
        Body::Wave {
            pool: None,
            n: 2,
            target: Target::Area(far.0, far.1),
            repeat: false,
            extra: None,
        },
    );
    edit(&mut w, PlanEdit::Cancel { id: 1 }).unwrap();
    let last = troopers(&mut w, 2, at);
    assert!(run_until(&mut w, 5, |w| run_of(w, 2).unwrap().count == 1));
    assert!(run_until(&mut w, 120, |w| done(w, 2)), "{:?}", state(&w, 2));
    assert!(
        last.iter()
            .all(|&u| w.unit(u).is_none_or(|u| w.at_home(ME, u.x, u.y))),
        "home again"
    );
}

// ---------------- raze ----------------

#[test]
fn raze_clears_a_small_base_nearest_first_and_is_done() {
    let mut w = world(90);
    let at = ground(&w, BldgKind::Depot);
    let spot = inward(&w, at, 22.0 * 32.0, 0.0);
    let a = spot_near(&w, ENEMY, BldgKind::Depot, spot, &[]);
    let b = spot_near(
        &w,
        ENEMY,
        BldgKind::Depot,
        (spot.0 + 6.0 * 32.0, spot.1 + 6.0 * 32.0),
        &[a],
    );
    let near = w.make_building(BldgKind::Depot, ENEMY, a.0, a.1, true);
    let further = w.make_building(BldgKind::Depot, ENEMY, b.0, b.1, true);
    // (seen once by a scout, then remembered)
    let scouts = [a, b].map(|(tx, ty)| {
        w.make_unit(
            UnitKind::Trooper,
            ME,
            tx as f64 * 32.0,
            (ty as f64 + 4.0) * 32.0,
        )
    });
    ticks(&mut w, 2 * RUN_EVERY);
    for s in scouts {
        w.damage(s, 1e9, None);
    }
    assert_eq!(w.commander_of(ME).unwrap().known.len(), 2);
    let army = troopers(&mut w, 8, at);
    let d = |id: Id| {
        let g = w.bldg(id).unwrap();
        let m = middle_of(&w, &army);
        ((g.x - m.0).powi(2) + (g.y - m.1).powi(2)).sqrt()
    };
    let (first, second) = if d(near) <= d(further) {
        (near, further)
    } else {
        (further, near)
    };
    add(
        &mut w,
        1,
        None,
        Body::Raze {
            group: None,
            x: spot.0,
            y: spot.1,
            r: 12.0,
            min: None,
        },
    );
    assert!(
        run_until(&mut w, 120, |w| w.bldg(first).is_none()),
        "{:?}",
        state(&w, 1)
    );
    assert!(w.bldg(second).is_some(), "nearest first");
    assert!(run_until(&mut w, 120, |w| done(w, 1)), "{:?}", state(&w, 1));
    assert!(w.bldg(second).is_none());
}

// ---------------- refusals ----------------

#[test]
fn bad_fields_of_the_new_items_are_refused_and_change_nothing() {
    let mut w = world(91);
    let hash = w.state_hash();
    let plan = w.plan_json(ME);
    let bldg = w.bldgs[0].id;
    let produce = |at: Producers, mix: Vec<(UnitKind, u8)>, cap: u16| Body::Produce {
        at,
        mix,
        supply: false,
        cap,
        rally: None,
        share: None,
    };
    let bad: Vec<(Body, &str)> = vec![
        (
            produce(Producers::Every, vec![], 0),
            "Produce: a mix with a weight",
        ),
        (
            produce(Producers::Every, vec![(UnitKind::Trooper, 0)], 0),
            "Produce: a mix with a weight",
        ),
        (
            produce(
                Producers::Kind(BldgKind::Depot),
                vec![(UnitKind::Trooper, 1)],
                0,
            ),
            "Produce at: one of your buildings that trains",
        ),
        (
            produce(Producers::Every, vec![(UnitKind::Trooper, 1)], 500),
            "Cap 0 to 400 places",
        ),
        (
            produce(
                Producers::Every,
                vec![(UnitKind::Trooper, 1), (UnitKind::Trooper, 2)],
                0,
            ),
            "Duplicate kind",
        ),
        (
            Body::Wave {
                pool: None,
                n: 0,
                target: Target::Area(500.0, 500.0),
                repeat: true,
                extra: None,
            },
            "A wave of 1 to 200",
        ),
        (
            Body::Wave {
                pool: Some(Group::Units(vec![1])),
                n: 2,
                target: Target::Area(500.0, 500.0),
                repeat: true,
                extra: None,
            },
            "A wave's pool: home or a selector",
        ),
        (
            Body::Raze {
                group: None,
                x: 500.0,
                y: 500.0,
                r: 1000.0,
                min: None,
            },
            "Radius 0 to 128 tiles",
        ),
        (
            Body::BuildAt {
                kind: BldgKind::Barracks,
                mine: w.map.nodes[0].id,
                builder: None,
            },
            "Build by a mine: one of your headquarters",
        ),
        (
            Body::BuildAt {
                kind: BldgKind::Core,
                mine: bldg,
                builder: None,
            },
            "Unknown mine",
        ),
    ];
    for (body, why) in bad {
        let got = edit(
            &mut w,
            PlanEdit::Insert {
                at: 0,
                item: Item {
                    id: 1,
                    when: None,
                    body: body.clone(),
                    background: false,
                },
            },
        );
        assert_eq!(got, Err(why.into()), "{body:?}");
    }
    assert!(w.commander_of(ME).unwrap().items.is_empty());
    assert_eq!(w.state_hash(), hash);
    assert_eq!(w.plan_json(ME), plan);
}

// ---------------- the review's fixes ----------------

#[test]
fn a_rally_on_its_own_building_counts_as_set_and_never_holds_up_production() {
    let mut w = world(100);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    let rax = w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let (dx, dy) = spot_for(&w, ME, BldgKind::Depot);
    w.make_building(BldgKind::Depot, ME, dx, dy, true);
    w.recalc_supply(ME);
    let (bx, by) = (w.bldg(rax).unwrap().x, w.bldg(rax).unwrap().y);
    add(
        &mut w,
        1,
        None,
        Body::Produce {
            at: Producers::Every,
            mix: vec![(UnitKind::Trooper, 1)],
            supply: false,
            cap: 0,
            rally: Some((bx, by)), // (on the Barracks itself: `set_rally` leaves none)
            share: None,
        },
    );
    let before = count(&w, ME, UnitKind::Trooper);
    let mut busy = 0;
    for _ in 0..30 * 30 {
        w.step();
        busy += !w.bldg(rax).unwrap().queue.is_empty() as u32;
    }
    assert!(busy > 30 * 25, "kept busy: {busy}");
    assert!(count(&w, ME, UnitKind::Trooper) > before);
    let (minute, _) = w.commander_of(ME).unwrap().recent_actions(w.tick);
    assert!(
        minute <= 4,
        "no rally announced again and again: {minute} actions"
    );
}

#[test]
fn mine_walks_never_tell_of_buildings_the_seat_has_not_seen() {
    let header = |walled: bool| {
        let mut w = world(101);
        if walled {
            // (enemy buildings boxing in the farthest mine, out of sight)
            let (cx, cy) = core(&w, ME);
            let n = w
                .map
                .nodes
                .iter()
                .max_by_key(|n| (n.tx - cx).abs() + (n.ty - cy).abs())
                .unwrap()
                .clone();
            for y in (n.ty - 3..n.ty + n.s + 3).step_by(2) {
                for x in (n.tx - 3..n.tx + n.s + 3).step_by(2) {
                    let inside =
                        x >= n.tx - 1 && x < n.tx + n.s + 1 && y >= n.ty - 1 && y < n.ty + n.s + 1;
                    if !inside && w.map.in_map(x, y) && w.map.in_map(x + 1, y + 1) {
                        w.make_building(BldgKind::Depot, ENEMY, x, y, true);
                    }
                }
            }
        }
        let mut s = stream(&w);
        play(&mut w, &mut s, 2);
        let h = s.stream_header(&w).unwrap();
        h[h.find("\"mines\":").unwrap()..h.find("\"buildings\":").unwrap()]
            .split("\"walk\":")
            .skip(1)
            .map(|p| p.split(',').next().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(header(false), header(true));
}

#[test]
fn a_raze_gives_up_on_a_target_it_cannot_hurt_for_a_while_and_waits_cant_reach() {
    let mut w = world(102);
    let at = ground(&w, BldgKind::Depot);
    let spot = inward(&w, at, 14.0 * 32.0, 0.0);
    let (tx, ty) = spot_near(&w, ENEMY, BldgKind::Depot, spot, &[]);
    let target = w.make_building(BldgKind::Depot, ENEMY, tx, ty, true);
    // (Balloons see but cannot hurt it: a target out of its reach)
    let eyes: Vec<Id> = (0..2)
        .map(|i| {
            w.make_unit(
                UnitKind::Observer,
                ME,
                spot.0 + i as f64 * 20.0,
                spot.1 + 96.0,
            )
        })
        .collect();
    ticks(&mut w, 2 * RUN_EVERY); // (seen: known)
    add(
        &mut w,
        1,
        None,
        Body::Raze {
            group: Some(Group::Units(eyes)),
            x: spot.0,
            y: spot.1,
            r: 8.0,
            min: None,
        },
    );
    assert!(
        run_until(&mut w, 60, |w| state(w, 1)
            == Some(State::Waiting(Why::Unreachable))),
        "{:?}",
        state(&w, 1)
    );
    let acts = w.commander_of(ME).unwrap().acts.len();
    run(&mut w, 20);
    assert!(
        w.commander_of(ME).unwrap().acts.len() <= acts,
        "no more hands spent on it for a while"
    );
    assert!(w.bldg(target).is_some());
}

#[test]
fn a_headquarters_by_a_mine_sends_a_free_scout_to_its_unexplored_spots_and_goes_up() {
    let mut w = world(103);
    let mut s = stream(&w);
    play(&mut w, &mut s, 2);
    let header = s.stream_header(&w).unwrap();
    let mines = &header[header.find("\"mines\":").unwrap()..header.find("\"buildings\":").unwrap()];
    let natural: Id = {
        let i = mines.find("\"role\":\"your natural\"").unwrap();
        let id_at = mines[..i].rfind("\"id\":").unwrap() + 5;
        mines[id_at..].split(',').next().unwrap().parse().unwrap()
    };
    let at = ground(&w, BldgKind::Depot);
    // (a wave draws on the home pool: its unit is not taken as a scout; one away from home is)
    add(
        &mut w,
        1,
        None,
        Body::Wave {
            pool: None,
            n: 10,
            target: Target::Area(at.0, at.1),
            repeat: true,
            extra: None,
        },
    );
    let home_unit = w.make_unit(UnitKind::Trooper, ME, at.0, at.1);
    let away = inward(&w, at, 20.0 * 32.0, 0.0);
    let scout = w.make_unit(UnitKind::Trooper, ME, away.0, away.1);
    add(
        &mut w,
        2,
        None,
        Body::BuildAt {
            kind: BldgKind::Core,
            mine: natural,
            builder: None,
        },
    );
    ticks(&mut w, ACT);
    if state(&w, 2) == Some(State::Waiting(Why::NeedsScouting)) {
        assert_eq!(
            w.unit(home_unit).unwrap().task,
            Task::Idle,
            "the wave's pool is left alone"
        );
        assert!(
            matches!(w.unit(scout).unwrap().task, Task::Move { .. }),
            "the free unit goes to look"
        );
    }
    let n = w
        .map
        .nodes
        .iter()
        .find(|n| n.id == natural)
        .unwrap()
        .clone();
    assert!(
        run_until(&mut w, 120, |w| w.bldgs.iter().any(|b| b.team == ME
            && b.kind == BldgKind::Core
            && ((b.tx - n.tx).abs() + (b.ty - n.ty).abs()) <= 16)),
        "the scout's look is enough: {:?}",
        state(&w, 2)
    );
}

#[test]
fn produce_yields_to_a_train_item_waiting_on_places_but_still_raises_supply() {
    let mut w = world(104);
    let (tx, ty) = spot_for(&w, ME, BldgKind::Barracks);
    w.make_building(BldgKind::Barracks, ME, tx, ty, true);
    let at = ground(&w, BldgKind::Depot);
    while w.room(ME) > 0 {
        w.make_unit(UnitKind::Trooper, ME, at.0, at.1);
        w.recalc_supply(ME);
    }
    add(
        &mut w,
        1,
        None,
        Body::Train {
            kind: UnitKind::Lancer,
            count: 1,
            at: None,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Produce {
            at: Producers::Every,
            mix: vec![(UnitKind::Trooper, 1)],
            supply: true,
            cap: 0,
            rally: None,
            share: None,
        },
    );
    assert!(
        run_until(&mut w, 25, |w| state(w, 2)
            == Some(State::Waiting(Why::Saving(1)))),
        "{:?}",
        state(&w, 2)
    );
    assert!(
        w.bldgs
            .iter()
            .any(|b| b.team == ME && b.kind == BldgKind::Depot && !b.done),
        "supply still raised"
    );
    assert!(
        run_until(&mut w, 120, |w| done(w, 1)),
        "the train item gets its places first"
    );
}

// ---------------- the mock batch's fixes ----------------

#[test]
fn losses_and_kills_are_told_by_place_and_kills_alone_do_not_wake() {
    let mut w = world(105);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 30.0 * 32.0, 0.0);
    let here = w.make_unit(UnitKind::Trooper, ME, at.0, at.1);
    let there = w.make_unit(UnitKind::Trooper, ME, far.0, far.1);
    play(&mut w, &mut s, 2);
    w.damage(here, 1e9, None);
    w.damage(there, 1e9, None);
    let lines = play(&mut w, &mut s, 2);
    // (two stragglers, no enemy seen: news, not a wake)
    assert!(
        lines.contains(
            "\"rank\":\"!\",\"line\":\"0:00 ! lost: 1 Guard at your main base, 1 Guard at ~"
        ),
        "one clause a place: {lines}"
    );
    // Kills in sight with no losses: news, not a wake.
    play(&mut w, &mut s, 30 * 25);
    let foe = w.make_unit(UnitKind::Trooper, ENEMY, far.0, far.1);
    w.make_unit(UnitKind::Trooper, ME, far.0 + 40.0, far.1);
    play(&mut w, &mut s, 2);
    w.damage(foe, 1e9, None);
    let lines = play(&mut w, &mut s, 30 * 2);
    assert!(
        lines.contains("\"rank\":\"!\",\"line\":\"") && lines.contains("! killed: 1 Guard at ~"),
        "{lines}"
    );
    assert!(!lines.contains("!! killed"), "{lines}");
}

#[test]
fn a_raze_with_no_units_waits_for_them_and_starts_when_some_come() {
    let mut w = world(106);
    let mut s = stream(&w);
    let at = ground(&w, BldgKind::Depot);
    let spot = inward(&w, at, 14.0 * 32.0, 0.0);
    let (tx, ty) = spot_near(&w, ENEMY, BldgKind::Depot, spot, &[]);
    let target = w.make_building(BldgKind::Depot, ENEMY, tx, ty, true);
    let eye = w.make_unit(UnitKind::Observer, ME, spot.0, spot.1);
    play(&mut w, &mut s, 2 * RUN_EVERY);
    w.damage(eye, 1e9, None);
    add(
        &mut w,
        1,
        None,
        Body::Raze {
            group: None,
            x: spot.0,
            y: spot.1,
            r: 8.0,
            min: None,
        },
    );
    let lines = play(&mut w, &mut s, 30 * 10);
    assert_eq!(state(&w, 1), Some(State::Waiting(Why::NoUnits)));
    assert!(!lines.contains("failed: #1"), "{lines}");
    troopers(&mut w, 6, at);
    assert!(
        run_until(&mut w, 120, |w| w.bldg(target).is_none()),
        "{:?}",
        state(&w, 1)
    );
}

// ---------------- a raze's group: once, never the wave's home pool, never a trickle ----------------

/// A known enemy Cottage out from the player's base (seen by a Balloon, then remembered), and the spot.
pub(super) fn known_target(w: &mut World, tiles: f64) -> (Id, (f64, f64)) {
    let at = ground(w, BldgKind::Depot);
    let spot = inward(w, at, tiles * 32.0, 0.0);
    let (tx, ty) = spot_near(w, ENEMY, BldgKind::Depot, spot, &[]);
    let target = w.make_building(BldgKind::Depot, ENEMY, tx, ty, true);
    let eye = w.make_unit(UnitKind::Observer, ME, spot.0, spot.1 + 64.0);
    ticks(w, 2 * RUN_EVERY);
    w.damage(eye, 1e9, None);
    (target, spot)
}

#[test]
fn a_raze_never_takes_the_home_pool_a_repeating_wave_draws_on() {
    let mut w = world(110);
    let (_, spot) = known_target(&mut w, 20.0);
    let at = ground(&w, BldgKind::Depot);
    let far = inward(&w, at, 34.0 * 32.0, 6.0 * 32.0);
    add(
        &mut w,
        1,
        None,
        Body::Wave {
            pool: None,
            n: 3,
            target: Target::Area(far.0, far.1),
            repeat: true,
            extra: None,
        },
    );
    add(
        &mut w,
        2,
        None,
        Body::Raze {
            group: None,
            x: spot.0,
            y: spot.1,
            r: 8.0,
            min: None,
        },
    );
    for round in 0..3 {
        troopers(&mut w, 3, at);
        for _ in 0..30 * 4 {
            w.step();
            let home = w.home_army(ME);
            let raze = run_of(&w, 2).unwrap();
            assert!(
                raze.members.iter().all(|m| home.binary_search(m).is_err()),
                "round {round}: a home unit taken"
            );
        }
        assert_eq!(
            run_of(&w, 1).unwrap().count,
            round + 1,
            "the wave fires at its n"
        );
    }
}

#[test]
fn a_default_raze_never_sends_a_lone_unit_and_after_losing_its_group_waits_for_enough() {
    let mut w = world(111);
    let (target, spot) = known_target(&mut w, 20.0);
    let at = ground(&w, BldgKind::Depot);
    let first = w.make_unit(UnitKind::Trooper, ME, at.0, at.1);
    add(
        &mut w,
        1,
        None,
        Body::Raze {
            group: None,
            x: spot.0,
            y: spot.1,
            r: 8.0,
            min: None,
        },
    );
    run(&mut w, 3);
    assert_eq!(
        state(&w, 1),
        Some(State::Waiting(Why::NoUnits)),
        "no lone unit"
    );
    assert_eq!(w.unit(first).unwrap().task, Task::Idle);
    let mut army = vec![first];
    army.extend(troopers(&mut w, 7, at));
    assert!(
        run_until(&mut w, 3, |w| run_of(w, 1)
            .is_some_and(|r| r.members.len() == 8)),
        "one group of 8"
    );
    // Its group falls: it waits for max(6, 8 / 2) units free, then goes as one group.
    for &u in &army {
        w.damage(u, 1e9, None);
    }
    run(&mut w, 1);
    let mut fresh = Vec::new();
    for n in 1..=5 {
        fresh.push(w.make_unit(UnitKind::Trooper, ME, at.0 + n as f64 * 12.0, at.1));
        run(&mut w, 2);
        assert_eq!(
            state(&w, 1),
            Some(State::Waiting(Why::NoUnits)),
            "{n} free: it waits"
        );
        assert!(
            fresh.iter().all(|&u| w.unit(u).unwrap().task == Task::Idle),
            "no trickle"
        );
    }
    fresh.push(w.make_unit(UnitKind::Trooper, ME, at.0 + 80.0, at.1));
    assert!(run_until(&mut w, 3, |w| run_of(w, 1)
        .is_some_and(|r| r.members.len() == 6)));
    assert!(
        run_until(&mut w, 2, |w| fresh.iter().all(|&u| w
            .unit(u)
            .unwrap()
            .task
            != Task::Idle)),
        "all six go"
    );
    assert!(w.bldg(target).is_some() || done(&w, 1));
}
