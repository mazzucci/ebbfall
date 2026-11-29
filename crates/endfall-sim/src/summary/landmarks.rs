//! Headquarters remembered by one seat. A change in the fog is learned only on a later visit.
use super::Summary;
use super::json::{Base, place_words};
use crate::data::{Obj, TILE, array};
use crate::map::Id;
use crate::world::{Bldg, World};

#[derive(Clone, Debug)]
pub(super) struct Sighting {
    id: Id,
    tx: i32,
    ty: i32,
    width: i32,
    height: i32,
    first: u32,
    last: u32,
    kind: &'static str,
    status: &'static str,
}

pub(super) fn observe(memory: &mut Vec<Sighting>, w: &World, b: &Bldg) {
    let status = if b.done { "finished" } else { "site" };
    if let Some(h) = memory.iter_mut().find(|h| h.id == b.id) {
        h.last = w.tick;
        h.status = status;
    } else {
        let main = w.map.bases.get(b.team as usize) == Some(&(b.tx, b.ty));
        memory.push(Sighting {
            id: b.id,
            tx: b.tx,
            ty: b.ty,
            width: b.w,
            height: b.h,
            first: w.tick,
            last: w.tick,
            kind: if main { "main base" } else { "expansion" },
            status,
        });
    }
}

pub(super) fn revisit(memory: &mut [Sighting], w: &World, me: u8) {
    for h in memory {
        if h.status != "gone"
            && h.last != w.tick
            && w.bldg(h.id).is_none()
            && (0..h.height).any(|y| {
                (0..h.width).any(|x| w.vis[me as usize][w.map.idx(h.tx + x, h.ty + y)] != 0)
            })
        {
            h.status = "gone";
            h.last = w.tick;
        }
    }
}

/// Home is always the first landmark and the reference for open ground.
pub(super) fn known(s: &Summary, w: &World, me: u8) -> Vec<Base> {
    let seat = me as usize;
    let d = w.factions[seat].hq.def();
    let (tx, ty) = w.map.bases[seat];
    let mut places = vec![(
        tx as f64 + d.w as f64 / 2.,
        ty as f64 + d.h as f64 / 2.,
        me,
        "main base",
        0,
        u32::MAX,
    )];
    for b in w
        .bldgs
        .iter()
        .filter(|b| b.team == me && b.kind.def().hq && (b.tx, b.ty) != (tx, ty))
    {
        places.push((b.x / TILE, b.y / TILE, me, "expansion", 0, u32::MAX));
    }
    for (e, saw) in s.seats[seat].saw.iter().enumerate() {
        for h in saw.headquarters.iter().filter(|h| h.status != "gone") {
            places.push((
                h.tx as f64 + h.width as f64 / 2.,
                h.ty as f64 + h.height as f64 / 2.,
                e as u8,
                h.kind,
                h.first,
                u32::MAX,
            ));
        }
    }
    places
}

pub(super) fn words(b: &[Base], tick: u32, x: f64, y: f64) -> String {
    let near = place_words(b, tick, x / TILE, y / TILE);
    if near.starts_with("open ground") {
        place_words(&b[..1], tick, x / TILE, y / TILE)
    } else {
        near
    }
}

pub(super) fn report(memory: &[Sighting], home: &[Base], me: u8) -> String {
    array(memory.iter().map(|h| {
        let location = place_words(
            &home[..1],
            h.last,
            h.tx as f64 + h.width as f64 / 2.,
            h.ty as f64 + h.height as f64 / 2.,
        );
        Obj::new()
            .str("kind", h.kind)
            .str(
                "where",
                &location.replace(&format!("seat {me}'s "), "your "),
            )
            .num("tile_x", h.tx)
            .num("tile_y", h.ty)
            .num("last_seen_tick", h.last)
            .str("status", h.status)
            .done()
    }))
}
