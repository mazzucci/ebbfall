//! Seat-local information acquired through fog. This reader lives on Game, outside the hashed world.
mod checked;
mod entities;
use super::*;
use std::collections::BTreeMap;

pub struct View {
    seat: u8,
    handles: BTreeMap<Id, Id>,
    ids: Vec<Id>,
    mines: Vec<Node>,
    // Only the last public condition and footprint are retained.
    memory: BTreeMap<Id, ([i32; 4], String)>,
}

impl View {
    pub fn new(w: &World, seat: u8) -> Self {
        let mut view = Self {
            seat,
            handles: BTreeMap::new(),
            ids: Vec::new(),
            mines: w.map.nodes.clone(),
            memory: BTreeMap::new(),
        };
        for n in &w.map.nodes {
            view.register(n.id);
        }
        view.observe(w);
        view
    }

    fn register(&mut self, id: Id) -> Id {
        *self.handles.entry(id).or_insert_with(|| {
            self.ids.push(id);
            self.ids.len() as Id
        })
    }

    pub fn observe(&mut self, w: &World) {
        for u in &w.units {
            if w.sees_unit(self.seat, u) {
                self.register(u.id);
            }
        }
        for b in &w.bldgs {
            if !w.sees_bldg(self.seat, b) {
                continue;
            }
            let handle = self.register(b.id);
            if w.enemies(self.seat, b.team) {
                self.memory.insert(
                    handle,
                    (
                        [b.tx, b.ty, b.w, b.h],
                        entities::building(b, handle)
                            .num("lastSeenTick", w.tick)
                            .done(),
                    ),
                );
            }
        }
        // Seeing any tile of an empty footprint is enough to forget it.
        self.memory.retain(|handle, (rect, _)| {
            !footprint_seen(w, self.seat, *rect) || w.bldg(self.ids[*handle as usize - 1]).is_some()
        });
    }

    pub fn static_map(&self, w: &World) -> String {
        let mines = self.mines.iter().map(|n| {
            Obj::new()
                .num("id", self.handles[&n.id])
                .num("tx", n.tx)
                .num("ty", n.ty)
                .num("w", n.s)
                .num("h", n.s)
                .done()
        });
        // Every seat's starting headquarters, in seat order: public map knowledge (the computer reads it too).
        let starts = w
            .map
            .bases
            .iter()
            .take(w.seats())
            .enumerate()
            .map(|(s, &(tx, ty))| {
                let d = w.factions[s].hq.def();
                Obj::new()
                    .num("seat", s)
                    .num("tx", tx)
                    .num("ty", ty)
                    .num("x", (tx as f64 + d.w as f64 / 2.0) * TILE)
                    .num("y", (ty as f64 + d.h as f64 / 2.0) * TILE)
                    .done()
            });
        Obj::new()
            .num("apiVersion", 1)
            .num("seat", self.seat)
            .str(
                "faction",
                &w.factions[self.seat as usize].name.to_ascii_lowercase(),
            )
            .num("width", w.map.w)
            .num("height", w.map.h)
            .num("tileSize", TILE)
            .raw("terrainHeight", array(&w.map.height))
            .raw("rock", array(&w.map.rock))
            .raw("mines", array(mines))
            .raw("starts", array(starts))
            .raw("definitions", data_json())
            .done()
    }

    pub fn observation(&self, w: &World) -> String {
        let seat = self.seat as usize;
        let units = w
            .units
            .iter()
            .filter(|u| u.team == self.seat)
            .map(|u| self.own_unit(w, u));
        let buildings = w
            .bldgs
            .iter()
            .filter(|b| b.team == self.seat)
            .map(|b| self.own_building(b));
        let seen_units = w
            .units
            .iter()
            .filter(|u| w.enemies(self.seat, u.team) && w.sees_unit(self.seat, u))
            .map(|u| entities::unit(u, self.handles[&u.id]).done());
        let sightings = |visible| {
            self.memory
                .values()
                .filter(move |(rect, _)| footprint_seen(w, self.seat, *rect) == visible)
                .map(|(_, json)| json)
        };
        let mines = self
            .mines
            .iter()
            .filter(|n| footprint_seen(w, self.seat, [n.tx, n.ty, n.s, n.s]))
            .map(|n| {
                Obj::new()
                    .num("id", self.handles[&n.id])
                    .num("amount", w.map.node(n.id).map_or(0, |m| m.amount))
                    .done()
            });
        let mask = |grid: &[u8]| {
            grid.iter()
                .map(|&v| if v == 0 { '0' } else { '1' })
                .collect::<String>()
        };
        Obj::new()
            .num("tick", w.tick)
            .num("water", w.water)
            .str("visibility", &mask(&w.vis[seat]))
            .str("exploration", &mask(&w.explored[seat]))
            .raw("resources", array(w.res[seat]))
            .raw("supply", array(w.sup(self.seat)))
            .raw(
                "upgrades",
                UPGRADES
                    .iter()
                    .fold(Obj::new(), |o, k| {
                        o.num(k.def().key, w.upgrades[seat][k.index()])
                    })
                    .done(),
            )
            .raw("units", array(units))
            .raw("buildings", array(buildings))
            .raw("visibleUnits", array(seen_units))
            .raw("visibleBuildings", array(sightings(true)))
            .raw("rememberedBuildings", array(sightings(false)))
            .raw("mines", array(mines))
            .done()
    }
}

fn footprint_seen(w: &World, seat: u8, [tx, ty, width, height]: [i32; 4]) -> bool {
    (ty..ty + height).any(|y| (tx..tx + width).any(|x| w.vis[seat as usize][w.map.idx(x, y)] != 0))
}
