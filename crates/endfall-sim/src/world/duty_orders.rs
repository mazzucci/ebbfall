//! Spend, train and assign builders through the ordinary player order rules.
use super::duties::Work;
use super::*;
use Waiting::*;

impl World {
    /// An idle worker or an automatic miner between loads. Manual assignments keep their worker.
    fn duty_builders(&self, seat: u8) -> Vec<Id> {
        self.units
            .iter()
            .filter(|u| {
                u.team == seat
                    && u.kind.def().worker
                    && self.time - u.told >= 20.
                    && u.stun <= 0.
                    && (u.task == Task::Idle
                        || (!u.manual_mine
                            && matches!(
                                u.task,
                                Task::Gather {
                                    phase: Phase::Go | Phase::Wait,
                                    ..
                                }
                            )))
                    && u.carry == 0
                    && u.no_build_until <= self.time
            })
            .map(|u| u.id)
            .collect()
    }

    /// Group free builders by connected ground so a site and the builder chosen for it share a path.
    fn builder_regions(&self, seat: u8, builders: &[Id]) -> Vec<(Vec<bool>, Vec<Id>)> {
        let foot = self.foot(self.factions[seat as usize].worker);
        let mut regions: Vec<(Vec<bool>, Vec<Id>)> = Vec::new();
        for &id in builders {
            let u = self.u(id);
            let (x, y) = self.map.tile_of(u.x, u.y);
            let Some(start) = self.map.nearest_passable_to(foot, x, y, 1, (u.x, u.y)) else {
                continue;
            };
            let i = self.map.idx(start.0, start.1);
            if let Some((_, crew)) = regions.iter_mut().find(|(reach, _)| reach[i]) {
                crew.push(id);
            } else {
                regions.push((self.walkable_from(start, foot), vec![id]));
            }
        }
        regions
    }

    /// Keep one unattended requested site moving. A replacement builder costs nothing.
    pub(super) fn tend_duty_site(
        &mut self,
        seat: u8,
        requested: impl Fn(BldgKind) -> bool,
    ) -> Work {
        let site = self.bldgs.iter().find(|b| {
            b.team == seat
                && !b.done
                && requested(b.kind)
                && !self.units.iter().any(|u| u.task == Task::Build { b: b.id })
        });
        if let Some(b) = site {
            let (id, ours) = (b.id, b.duty_site);
            let builders = self.duty_builders(seat);
            if builders.is_empty() {
                return Err(NoBuilderFree);
            }
            let regions = self.builder_regions(seat, &builders);
            let crew: Vec<_> = regions
                .iter()
                .filter(|(reach, _)| {
                    (b.ty - 1..=b.ty + b.h).any(|y| {
                        (b.tx - 1..=b.tx + b.w)
                            .any(|x| self.map.in_map(x, y) && reach[self.map.idx(x, y)])
                    })
                })
                .flat_map(|(_, crew)| crew.iter().copied())
                .collect();
            let result = self
                .nearest_builder(&crew, b.x, b.y, None)
                .ok_or(NoSpaceToBuild)
                .and_then(|builder| self.assign_builder(seat, builder, id));
            if ours && result.is_err() {
                self.cancel_construction(id);
            }
            return result;
        }
        Ok(())
    }

    pub(super) fn duty_funds(&self, seat: u8, cost: [i32; 2], reserve: i32) -> Work {
        self.can_afford(seat, [cost[0] + reserve, cost[1]])
            .then_some(())
            .ok_or(NeedsGold)
    }

    pub(super) fn duty_train(&mut self, seat: u8, bldg: Id, kind: UnitKind, reserve: i32) -> Work {
        if let Some(req) = kind.def().req.filter(|&r| !self.has_bldg(seat, r)) {
            return Err(NeedsBuilding(req));
        }
        if self.room(seat) < self.takes(seat, kind) {
            return Err(AtSupplyCap);
        }
        self.duty_funds(seat, self.unit_cost(seat, kind), reserve)?;
        self.execute(seat, &Command::Queue { bldg, kind })
            .map_err(|_| NeedsPrerequisite)?;
        self.bm(bldg).unwrap().duty_training = true;
        Ok(())
    }

    pub(super) fn duty_build(&mut self, seat: u8, kind: BldgKind, reserve: i32) -> Work {
        if !self.has_req(seat, kind) || !self.hq_room(seat, kind) {
            return Err(NeedsPrerequisite);
        }
        let bases: Vec<_> = self
            .bldgs
            .iter()
            .filter(|b| b.team == seat && b.kind.def().hq && b.done)
            .map(|b| (b.x / TILE, b.y / TILE))
            .collect();
        if bases.is_empty() {
            return Err(NeedsPrerequisite);
        }
        self.duty_funds(seat, kind.def().cost, reserve)?;
        let builders = self.duty_builders(seat);
        if builders.is_empty() {
            return Err(NoBuilderFree);
        }
        let regions = self.builder_regions(seat, &builders);
        let reachable = |tx, ty| {
            self.map.in_map(tx - 1, ty)
                && regions
                    .iter()
                    .any(|(reach, _)| reach[self.map.idx(tx - 1, ty)])
        };
        let (tx, ty) = bases
            .into_iter()
            .find_map(|center| {
                if kind.def().hq {
                    self.expansion_for(seat, center.0, center.1, &reachable)
                } else {
                    self.spot_for(seat, kind, center, 3.5..26., 0., &|_, x, y| reachable(x, y))
                }
            })
            .ok_or(NoSpaceToBuild)?;
        let (_, crew) = regions
            .iter()
            .find(|(reach, _)| reach[self.map.idx(tx - 1, ty)])
            .ok_or(NoSpaceToBuild)?;
        let builder = self
            .nearest_builder(
                crew,
                (tx as f64 + kind.def().w as f64 / 2.) * TILE,
                (ty as f64 + kind.def().h as f64 / 2.) * TILE,
                None,
            )
            .ok_or(NoBuilderFree)?;
        let site = self
            .place_building(seat, kind, tx, ty, None)
            .map_err(|_| NoSpaceToBuild)?;
        self.bm(site).unwrap().duty_site = true;
        let result = self.assign_builder(seat, builder, site);
        if result.is_err() {
            self.cancel_construction(site);
        }
        result
    }
}
