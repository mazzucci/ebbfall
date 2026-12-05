//! Maintain the crew, spare places and (when requested) one expansion.
use super::duties::Work;
use super::*;

impl World {
    pub(super) fn run_economy(&mut self, seat: u8, p: &EconomyDuty, reserve: &mut i32) -> Work {
        let faction = self.factions[seat as usize];
        let [used, cap] = self.sup(seat);
        // Sites already bought will add their places when complete.
        let future = cap
            + self
                .bldgs
                .iter()
                .filter(|b| b.team == seat && !b.done)
                .map(|b| b.kind.def().supply)
                .sum::<i32>();
        let mut result = self.tend_duty_site(seat, |k| {
            (p.buffer > 0 && k == faction.supply) || (p.expand && k == faction.hq)
        });
        if future - used < p.buffer && cap == self.sup_max(seat) {
            result = result.and(Err(Waiting::AtSupplyCap));
        }
        if future - used < p.buffer && future < self.sup_max(seat) {
            let order = self.duty_build(seat, faction.supply, *reserve);
            if order == Err(Waiting::NeedsGold) {
                *reserve += faction.supply.def().cost[0];
            }
            result = result.and(order);
        }

        let cores: Vec<_> = self
            .bldgs
            .iter()
            .filter(|b| b.team == seat && b.kind == faction.hq)
            .map(|b| b.id)
            .collect();
        if p.expand
            && let [main] = cores.as_slice()
            && self.main_saturated(seat, *main)
        {
            let order = self.duty_build(seat, faction.hq, *reserve);
            if order == Err(Waiting::NeedsGold) {
                *reserve += faction.hq.def().cost[0];
            }
            result = result.and(order);
        }
        let mut workers = self.unit_and_queue_count(seat, faction.worker);
        if workers < p.workers as usize && !self.has_bldg(seat, faction.hq) {
            result = result.and(Err(Waiting::NeedsPrerequisite));
        }
        if workers < p.workers as usize
            && self.has_bldg(seat, faction.hq)
            && !cores.iter().any(|&id| {
                self.bldg(id).is_some_and(|b| {
                    b.done && (b.duty_training || (b.idle_producer() && b.research.is_none()))
                })
            })
        {
            result = result.and(Err(Waiting::ProducersBusy));
        }
        for id in cores {
            if workers >= p.workers as usize {
                break;
            }
            if self
                .bldg(id)
                .is_some_and(|b| b.idle_producer() && b.research.is_none())
            {
                let order = self.duty_train(seat, id, faction.worker, *reserve);
                workers += usize::from(order.is_ok());
                result = result.and(order);
            }
        }
        let idle: Vec<_> = self
            .units
            .iter()
            .filter(|u| {
                u.team == seat
                    && u.kind == faction.worker
                    && self.time - u.told >= 20.
                    && u.task == Task::Idle
            })
            .map(|u| (u.id, u.x, u.y))
            .collect();
        for (id, x, y) in idle {
            let node = self.our_side_node(seat, x, y, &|n| self.safe_duty_mine(seat, n));
            if let Some(n) = node {
                // The ordinary gather path, without marking this as an explicit player assignment.
                if self.start_gather(id, n) {
                    self.um(id).manual_mine = false;
                }
            } else {
                result = result.and(Err(Waiting::NeedsPrerequisite));
            }
        }
        result
    }

    fn main_saturated(&self, seat: u8, main: Id) -> bool {
        let Some(b) = self.bldg(main).filter(|b| b.done) else {
            return false;
        };
        let Some(mine) = self.nearest_node(b.x, b.y, 12. * TILE) else {
            return false;
        };
        let worker = self.factions[seat as usize].worker;
        self.units
            .iter()
            .filter(|u| {
                u.team == seat
                    && u.kind == worker
                    && matches!(u.task,Task::Gather {node,..} if node == mine)
            })
            .count()
            >= worker.def().mine_cap as usize
    }

    fn safe_duty_mine(&self, seat: u8, n: &Node) -> bool {
        self.explored[seat as usize][self.map.idx(n.tx, n.ty)] != 0
            && self.armed_foe_near(seat, n.x, n.y, 2., None).is_none()
            && !self.bldgs.iter().any(|b| {
                self.enemies(seat, b.team)
                    && b.done
                    && self.sees_bldg(seat, b)
                    && b.kind.def().weapon.is_some_and(|w| {
                        w.damage_vs(false) > 0. && dist(b.x, b.y, n.x, n.y) <= (w.range + 2.) * TILE
                    })
            })
    }
}
