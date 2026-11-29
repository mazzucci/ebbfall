//! An unseen allocation must not reveal itself in the next friendly handle or in an order refusal.
use super::common::*;
use endfall_sim::world::{Command, bot::View};

fn submit(w: &mut World, v: &View, c: &Command) -> Result<(), String> {
    let resolved = v.checked(w, c.clone())?;
    w.apply(PLAYER, &resolved)
}

#[test]
fn hidden_expansion_changes_neither_observation_nor_receipts_until_discovery() {
    let mut a = rich(42);
    let mut b = rich(42);
    let (tx, ty) = spot_for(&b, ENEMY, BldgKind::Depot);
    let (mut av, mut bv) = (View::new(&a, PLAYER), View::new(&b, PLAYER));
    let hidden = b.make_building(BldgKind::Depot, ENEMY, tx, ty, true);
    assert!(!b.seen_by(PLAYER, hidden));
    let (home_x, home_y) = (a.units[0].x, a.units[0].y);
    let ua = a.make_unit(UnitKind::Trooper, PLAYER, home_x, home_y);
    let ub = b.make_unit(UnitKind::Trooper, PLAYER, home_x, home_y);
    assert_ne!(ua, ub);
    let soldier =
        (a.map.nodes.len() + a.units.iter().filter(|u| u.team == PLAYER).count() + 1) as Id;
    assert_eq!(av.static_map(&a), bv.static_map(&b));
    for _ in 0..32 {
        av.observe(&a);
        bv.observe(&b);
        assert_eq!(av.observation(&a), bv.observation(&b));
        for (command, accepted) in [
            (Command::Hold { unit: soldier }, true),
            (
                Command::Place {
                    kind: BldgKind::Depot,
                    tx,
                    ty,
                    builder: None,
                },
                false,
            ),
            (
                Command::Attack {
                    unit: soldier,
                    target: soldier + 1,
                },
                false,
            ),
            (
                Command::GroupAttackMove {
                    units: vec![soldier, soldier],
                    x: home_x,
                    y: home_y,
                },
                false,
            ),
        ] {
            let receipt = submit(&mut a, &av, &command);
            assert_eq!(receipt, submit(&mut b, &bv, &command));
            assert_eq!(receipt.is_ok(), accepted);
        }
        a.step();
        b.step();
    }
    let (x, y) = ((tx as f64 + 0.5) * TILE, (ty as f64 + 0.5) * TILE);
    a.make_unit(UnitKind::Trooper, PLAYER, x, y);
    let scout = b.make_unit(UnitKind::Trooper, PLAYER, x, y);
    a.update_fog();
    b.update_fog();
    av.observe(&a);
    bv.observe(&b);
    assert_ne!(av.observation(&a), bv.observation(&b));
    assert!(b.seen_by(PLAYER, hidden));
    // Find the discovered building in the seat's handle space, then order a direct attack.
    let direct = (1..=scout)
        .map(|target| Command::Attack {
            unit: soldier,
            target,
        })
        .find(|c| {
            bv.checked(&b, c.clone())
                == Ok(Command::Attack {
                    unit: ub,
                    target: hidden,
                })
        })
        .unwrap();
    assert_eq!(submit(&mut b, &bv, &direct), Ok(()));
    // Hide the scout, then destroy the expansion without sight. The ghost keeps its old condition.
    let last_seen = b.tick;
    let scout_unit = b.units.iter_mut().find(|u| u.id == scout).unwrap();
    scout_unit.x = home_x;
    scout_unit.y = home_y;
    b.update_fog();
    bv.observe(&b);
    assert_eq!(bv.checked(&b, direct), Err("Enemy outside sight"));
    assert!(!bv.observation(&b).contains("\"target\":"));
    b.step();
    b.update_fog();
    bv.observe(&b);
    let remembered = format!("\"lastSeenTick\":{last_seen}");
    assert!(
        bv.observation(&b)
            .split("\"rememberedBuildings\":")
            .nth(1)
            .unwrap()
            .contains(&remembered)
    );
    b.damage(hidden, 1e9, None);
    b.step();
    bv.observe(&b);
    assert!(b.bldg(hidden).is_none() && bv.observation(&b).contains(&remembered));
    b.make_unit(UnitKind::Trooper, PLAYER, x, y);
    b.update_fog();
    bv.observe(&b);
    assert!(!bv.observation(&b).contains(&remembered));
}

#[test]
fn checked_receipts_distinguish_prevalidation_and_recorded_refusals() {
    let mut game = Game::new(1, 0);
    game.bot_static_map().unwrap();
    let accepted = r#"{"ok":true}"#;
    let mines = game.world().map.nodes.len() as f64;
    let worker = mines + 1.;
    let castle = mines + 5.;
    assert_ne!(game.bot_submit(&[0., worker, -1., 0.]), accepted);
    assert_ne!(game.bot_submit(&[10., castle, 0.]), accepted);
    assert_ne!(game.bot_submit(&[8., 0., f64::INFINITY, 0., 0.]), accepted);
    assert_ne!(
        game.bot_submit(&[17., 2., worker, worker, 32., 32.]),
        accepted
    );
    assert_eq!(game.bot_command_log(), "[]");
    assert_ne!(
        game.bot_submit(&[9., castle, UnitKind::Trooper.index() as f64]),
        accepted
    );
    assert_eq!(game.world().log.as_ref().unwrap().len(), 1);
    assert_eq!(
        game.bot_submit(&[17., 2., worker, worker + 1., 32., 32.]),
        accepted
    );
    assert_eq!(game.world().log.as_ref().unwrap().len(), 2);
}

#[test]
fn a_remote_mine_discloses_depletion_only_under_sight() {
    let mut w = rich(17);
    let mut view = View::new(&w, PLAYER);
    let (index, field) = w
        .map
        .nodes
        .iter()
        .enumerate()
        .find(|(_, n)| {
            (n.ty..n.ty + n.s).all(|y| (n.tx..n.tx + n.s).all(|x| w.vis[0][w.map.idx(x, y)] == 0))
        })
        .unwrap();
    let (tx, ty) = (field.tx, field.ty);
    let gather = Command::Gather {
        unit: w.map.nodes.len() as Id + 1,
        node: index as Id + 1,
    };
    let before = view.observation(&w);
    assert_eq!(view.checked(&w, gather.clone()), Err("Mine outside sight"));
    w.map.nodes[index].amount = 0;
    view.observe(&w);
    assert_eq!(view.observation(&w), before);
    assert_eq!(view.checked(&w, gather.clone()), Err("Mine outside sight"));
    w.make_unit(
        UnitKind::Trooper,
        PLAYER,
        (tx as f64 + 0.5) * TILE,
        (ty as f64 + 0.5) * TILE,
    );
    w.update_fog();
    view.observe(&w);
    assert_ne!(view.observation(&w), before);
    assert_eq!(view.checked(&w, gather), Err("Mine depleted"));
}
