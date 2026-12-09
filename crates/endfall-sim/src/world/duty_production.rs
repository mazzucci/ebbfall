//! Building targets include sites. The mix counts live units and every producer's queue.
use super::duties::Work;
use super::*;
use Waiting::*;

impl World {
    pub(super) fn run_production(&mut self, seat: u8, p: &ProductionDuty, reserve: i32) -> Work {
        // Include prerequisite sites built on behalf of a requested building.
        let mut result = self.tend_duty_site(seat, |site| {
            p.buildings
                .iter()
                .any(|&(k, _)| std::iter::successors(Some(k), |k| k.def().req).any(|k| k == site))
        });

        for &(kind, target) in &p.buildings {
            if self
                .bldgs
                .iter()
                .filter(|b| b.team == seat && b.kind == kind)
                .count()
                >= target as usize
            {
                continue;
            }
            // Buy one outstanding building per pass. Walk its requirement chain to the first missing site.
            let mut next = kind;
            while let Some(req) = next.def().req
                && !self.has_bldg(seat, req)
            {
                next = req;
            }
            if next != kind && self.bldgs.iter().any(|b| b.team == seat && b.kind == next) {
                result = Err(NeedsBuilding(next));
                continue;
            }
            // A headquarters may have fallen since assignment.
            if !self.hq_room(seat, next) {
                result = result.and(Err(NeedsPrerequisite));
                continue;
            }
            let order = self.duty_build(seat, next, reserve);
            if order == Err(NeedsGold) {
                return result.and(order); // Save for the building before training from another factory.
            }
            result = result.and(order);
            if order.is_ok() {
                break;
            }
        }
        result.and(self.duty_mix(seat, p, reserve))
    }

    fn duty_mix(&mut self, seat: u8, p: &ProductionDuty, reserve: i32) -> Work {
        let mut result = Ok(());
        let mut mix = Vec::new();
        for &(kind, weight) in &p.units {
            // The active economy duty controls its own headquarters queues.
            if kind.def().worker
                && self.duties[seat as usize][DutyKind::Economy as usize]
                    .as_ref()
                    .is_some_and(|d| d.status != DutyStatus::Paused)
            {
                continue;
            }
            let factory = self.factions[seat as usize]
                .build_basic
                .iter()
                .chain(self.factions[seat as usize].build_advanced)
                .find(|k| k.def().trains.contains(&kind))
                .copied();
            if let Some(missing) = factory
                .filter(|&k| !self.has_bldg(seat, k))
                .or_else(|| kind.def().req.filter(|&k| !self.has_bldg(seat, k)))
            {
                result = result.and(Err(NeedsBuilding(missing)));
                continue;
            }
            mix.push((
                kind,
                weight as i64,
                self.unit_and_queue_count(seat, kind) as i64,
            ));
        }
        let producers: Vec<_> = self
            .bldgs
            .iter()
            .filter(|b| b.team == seat && b.done && !b.kind.def().trains.is_empty())
            .map(|b| {
                let idle = b.idle_producer() && b.research.is_none();
                let working = b.duty_training
                    && b.queued_kinds()
                        .next()
                        .is_some_and(|k| mix.iter().any(|m| m.0 == *k));
                (b.id, b.kind, idle, working)
            })
            .collect();
        let mut has_producer = false;
        for (id, factory, idle, working) in producers {
            // Least represented per unit of weight. Cross-multiply for exact ties.
            let rank = |a: &(UnitKind, i64, i64), b: &(UnitKind, i64, i64)| {
                (a.2 * b.1)
                    .cmp(&(b.2 * a.1))
                    .then(a.0.index().cmp(&b.0.index()))
            };
            let Some(&(_, min_weight, min_count)) = mix.iter().min_by(|a, b| rank(a, b)) else {
                break;
            };
            let Some(next) = mix
                .iter_mut()
                .filter(|(k, _, _)| factory.def().trains.contains(k))
                .min_by(|a, b| rank(a, b))
            else {
                continue;
            };
            // A fast factory may round up once. Then the other factories must catch up.
            if next.2 * min_weight > min_count * next.1 {
                continue;
            }
            if !idle {
                has_producer |= working;
                continue;
            }
            has_producer = true;
            let order = self.duty_train(seat, id, next.0, reserve);
            next.2 += i64::from(order.is_ok());
            result = result.and(order);
        }
        if !mix.is_empty() && !has_producer {
            result = result.and(Err(ProducersBusy));
        }
        result
    }
}
