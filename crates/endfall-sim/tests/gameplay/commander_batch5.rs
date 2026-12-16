//! The commander's batch 5a (world/commander/produce.rs, summary/stream.rs): produce never stalls with gold banked (a
//! turn holder short of gold yields), production stalled told as a wake, produce's status; and `!!` kept for what
//! needs the model: pokes and stragglers are news, wakes close together merge.

use super::commander::*;
use super::commander_items::{play, spot_near, stream};
use super::common::*;
use endfall_sim::world::commander::*;

fn item(id: u16, body: Body) -> PlanEdit {
    PlanEdit::Insert {
        at: 255,
        item: Item {
            id,
            when: None,
            body,
            background: false,
        },
    }
}
fn produce(at: Producers, mix: Vec<(UnitKind, u8)>, share: Option<u8>) -> Body {
    Body::Produce {
        at,
        mix,
        supply: false,
        cap: 0,
        rally: None,
        share,
    }
}
fn bought(w: &World, id: u16) -> u16 {
    run_of(w, id).unwrap().count
}
/// The lines of rank `!!` among drained stream JSON.
fn wakes(lines: &str) -> usize {
    lines.matches("\"rank\":\"!!\"").count()
}
/// The income of two mines: four more Villagers on the main, a Castle by the natural with eight there.
fn two_mines(w: &mut World) {
    let (cx, cy) = core(w, ME);
    let mut nodes: Vec<(i32, Id, f64, f64)> = w
        .map
        .nodes
        .iter()
        .map(|n| ((n.tx - cx).abs() + (n.ty - cy).abs(), n.id, n.x, n.y))
        .collect();
    nodes.sort_by_key(|n| (n.0, n.1));
    let (main, natural) = (nodes[0], nodes[1]);
    let toward = |n: (i32, Id, f64, f64), px: f64| {
        let (hx, hy) = ((cx as f64 + 1.5) * 32.0, (cy as f64 + 1.5) * 32.0);
        let d = ((hx - n.2).powi(2) + (hy - n.3).powi(2)).sqrt().max(1.0);
        (n.2 + (hx - n.2) / d * px, n.3 + (hy - n.3) / d * px)
    };
    w.explored[0].fill(1);
    let (tx, ty) = spot_near(w, ME, BldgKind::Core, toward(natural, 6.0 * 32.0), &[]);
    w.make_building(BldgKind::Core, ME, tx, ty, true);
    for (n, count) in [(main, 4), (natural, 8)] {
        let at = toward(n, 3.0 * 32.0);
        for k in 0..count {
            let v = w.make_unit(UnitKind::Harvester, ME, at.0 + (k % 4) as f64 * 12.0, at.1);
            assert!(w.start_gather(v, n.1));
        }
    }
}
/// `n` buildings of `kind`, finished.
fn raise(w: &mut World, kind: BldgKind, n: usize) -> Vec<Id> {
    (0..n)
        .map(|_| {
            let (tx, ty) = spot_for(w, ME, kind);
            w.make_building(kind, ME, tx, ty, true)
        })
        .collect()
}
fn castle(w: &World) -> (f64, f64) {
    let (cx, cy) = core(w, ME);
    ((cx as f64 + 1.5) * 32.0, (cy as f64 + 1.5) * 32.0)
}

// ---------------- produce never stalls with gold banked ----------------

#[test]
fn knights_at_half_with_guards_and_archers_never_leave_a_barracks_idle_with_a_guards_gold_banked() {
    let mut w = world(170);
    let mut s = stream(&w);
    w.res[0] = [0, 0];
    two_mines(&mut w);
    let rax = raise(&mut w, BldgKind::Barracks, 2);
    raise(&mut w, BldgKind::Forge, 1);
    raise(&mut w, BldgKind::Airfield, 1);
    raise(&mut w, BldgKind::Depot, 6);
    w.recalc_supply(ME);
    edit(
        &mut w,
        item(
            1,
            produce(
                Producers::Kind(BldgKind::Airfield),
                vec![(UnitKind::Knight, 1)],
                Some(50),
            ),
        ),
    )
    .unwrap();
    edit(
        &mut w,
        item(
            2,
            produce(
                Producers::Kind(BldgKind::Barracks),
                vec![(UnitKind::Trooper, 2), (UnitKind::Lancer, 1)],
                None,
            ),
        ),
    )
    .unwrap();
    // (each second: a Barracks idle while a Guard's gold is banked; the longest such stretch)
    let (mut idle, mut longest) = (0, 0);
    for _ in 0..240 {
        play(&mut w, &mut s, TPS);
        let free = rax.iter().any(|&b| w.bldg(b).unwrap().queue.is_empty());
        idle = if free && w.res[0][0] >= 50 {
            idle + 1
        } else {
            0
        };
        longest = longest.max(idle);
    }
    assert!(
        longest <= 12,
        "a Barracks idle {longest} s with a Guard's gold banked: {:?} {:?}",
        state(&w, 1),
        state(&w, 2)
    );
    assert!(bought(&w, 1) >= 2, "Knights still: {}", bought(&w, 1));
    assert!(bought(&w, 2) >= 10, "Guards and Archers: {}", bought(&w, 2));
}

#[test]
fn production_stalled_with_gold_banked_wakes_the_model_once() {
    let mut w = world(171);
    let mut s = stream(&w);
    raise(&mut w, BldgKind::Barracks, 1);
    // (every place taken)
    while w.supply[0][0] < w.supply[0][1] {
        let c = castle(&w);
        troopers(&mut w, 1, c);
        w.recalc_supply(ME);
    }
    w.res[0] = [1000, 0];
    add(
        &mut w,
        1,
        None,
        produce(Producers::Every, vec![(UnitKind::Trooper, 1)], None),
    );
    let lines = play(&mut w, &mut s, 24 * TPS);
    assert!(
        lines.contains("!! production stalled: 10")
            && lines.contains("gold banked, nothing bought for 20 s")
            && lines.contains("(#1 needs places)"),
        "{lines}"
    );
    let lines = play(&mut w, &mut s, 30 * TPS);
    assert!(
        !lines.contains("production stalled"),
        "once a stall: {lines}"
    );
}

#[test]
fn produce_tells_its_units_in_the_last_minute_and_a_replace_keeps_its_count() {
    let mut w = world(172);
    raise(&mut w, BldgKind::Barracks, 2);
    raise(&mut w, BldgKind::Depot, 2);
    w.recalc_supply(ME);
    add(
        &mut w,
        1,
        None,
        produce(Producers::Every, vec![(UnitKind::Trooper, 1)], None),
    );
    run(&mut w, 40);
    let before = bought(&w, 1);
    assert!(before >= 4, "{before}");
    let status = w.plan_json(ME);
    assert!(
        status.contains(&format!(
            "{before} queued so far, {before} in the last minute"
        )),
        "{status}"
    );
    edit(
        &mut w,
        PlanEdit::Replace {
            id: 1,
            item: Item {
                id: 1,
                when: None,
                body: produce(Producers::Every, vec![(UnitKind::Lancer, 1)], None),
                background: false,
            },
        },
    )
    .unwrap();
    assert_eq!(bought(&w, 1), before, "the count goes on");
    assert!(w.plan_json(ME).contains(&format!("{before} queued so far")));
}

// ---------------- `!!` for what needs the model ----------------

#[test]
fn drone_pairs_poking_a_base_every_15_s_are_news_not_wakes() {
    let mut w = world(173);
    let mut s = stream(&w);
    let at = castle(&w);
    let mut lines = String::new();
    for k in 0..5 {
        let pair: Vec<Id> = (0..2)
            .map(|i| {
                let d = w.make_unit(
                    UnitKind::Shrike,
                    ENEMY,
                    at.0 + 64.0 + i as f64 * 16.0,
                    at.1 + 64.0 + k as f64 * 8.0,
                );
                w.hold_unit(d);
                d
            })
            .collect();
        lines += &play(&mut w, &mut s, 3 * TPS);
        for d in pair {
            w.damage(d, 1e9, None);
        }
        lines += &play(&mut w, &mut s, 12 * TPS);
    }
    assert!(
        lines.contains("! attacked: your main base by 2 Drones"),
        "{lines}"
    );
    assert_eq!(wakes(&lines), 0, "{lines}");
}

#[test]
fn a_ten_unit_attack_on_a_base_wakes_at_once() {
    let mut w = world(174);
    let mut s = stream(&w);
    let at = castle(&w);
    play(&mut w, &mut s, 5 * TPS);
    for i in 0..10 {
        let e = w.make_unit(
            UnitKind::Trooper,
            ENEMY,
            at.0 + 80.0 + (i % 5) as f64 * 16.0,
            at.1 + 80.0 + (i / 5) as f64 * 16.0,
        );
        w.hold_unit(e);
    }
    let lines = play(&mut w, &mut s, TPS);
    assert!(
        lines.contains("!! attacked: your main base by 10 Guards"),
        "{lines}"
    );
}

#[test]
fn two_wakes_5_s_apart_wake_once_and_a_lost_units_failure_is_news() {
    let mut w = world(175);
    let mut s = stream(&w);
    let at = castle(&w);
    let out = inward(&w, ground(&w, BldgKind::Depot), 26.0 * 32.0, 0.0);
    let ours = troopers(&mut w, 4, out);
    for &u in &ours {
        w.hold_unit(u);
    }
    play(&mut w, &mut s, 5 * TPS);
    // An attack on the base: a wake.
    for i in 0..10 {
        let e = w.make_unit(
            UnitKind::Trooper,
            ENEMY,
            at.0 + 80.0 + (i % 5) as f64 * 16.0,
            at.1 + 80.0 + (i / 5) as f64 * 16.0,
        );
        w.hold_unit(e);
    }
    let mut lines = play(&mut w, &mut s, 5 * TPS);
    // 5 s on, a large enemy group by ours out: told, but within the same wake.
    for i in 0..6 {
        let e = w.make_unit(
            UnitKind::Trooper,
            ENEMY,
            out.0 + i as f64 * 16.0,
            out.1 + 7.0 * 32.0,
        );
        w.hold_unit(e);
    }
    lines += &play(&mut w, &mut s, 4 * TPS);
    assert!(
        lines.contains("\"rank\":\"!\",\"line\":\"0:1")
            && lines.contains("enemy units (300) near g"),
        "{lines}"
    );
    assert_eq!(wakes(&lines), 1, "{lines}");
    // A move whose units fell: news.
    let c = castle(&w);
    let mover = troopers(&mut w, 1, c);
    add(
        &mut w,
        9,
        None,
        Body::Move {
            group: Group::Units(mover.clone()),
            x: at.0 + 300.0,
            y: at.1,
        },
    );
    play(&mut w, &mut s, ACT);
    w.damage(mover[0], 1e9, None);
    let lines = play(&mut w, &mut s, 2 * TPS);
    assert!(
        lines.contains("\"rank\":\"!\",")
            && lines.contains("failed: #9 move")
            && lines.contains("units lost"),
        "{lines}"
    );
}
