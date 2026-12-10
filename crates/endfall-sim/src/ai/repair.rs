//! One idle worker can service a parked machine at the home rally before it goes mining.
use super::*;

impl World {
    /// Construction can borrow a miner, but must let a worker finish walking to its patient.
    pub(super) fn walking_to_machine(&self, h: Id) -> bool {
        let Task::Move { x, y } = self.ai_task(h) else {
            return false;
        };
        self.units.iter().any(|m| {
            m.team == self.seat() && m.hp < m.maxhp && m.parked_machine() && (m.x, m.y) == (x, y)
        })
    }

    pub(super) fn repair_at_rally(&mut self, b: &Brain) {
        let radius = self.tuning(b.e).repair_rally * TILE;
        if self.res[b.e as usize][0] <= 0 {
            return;
        }
        for m in &self.units {
            if m.team != b.e
                || m.hp >= m.maxhp
                || !m.parked_machine()
                || self.ai_busy(m.id)
                || dist(m.x, m.y, b.rally.x, b.rally.y) > radius
            {
                continue;
            }
            if b.harv
                .iter()
                .any(|&h| self.ai_task(h) == (Task::Repair { b: m.id }))
            {
                continue;
            }
            if let Some(&h) = b
                .harv
                .iter()
                .find(|&&h| matches!(self.ai_task(h), Task::Move {x, y} if (x, y) == (m.x, m.y)))
            {
                if self.can_repair(h, m.id) {
                    self.ai_order(Why::Build, Order::Repair(h, m.id));
                    return;
                }
                continue;
            }
            let home = (b.cx * TILE, b.cy * TILE);
            let home_radius = dist(home.0, home.1, b.rally.x, b.rally.y) + radius;
            let worker = b
                .harv
                .iter()
                .filter_map(|&h| self.unit(h))
                .filter(|u| {
                    u.id != m.id
                        && self.ai_task(u.id) == Task::Idle
                        && u.no_build_until <= self.time
                        && dist(u.x, u.y, home.0, home.1) <= home_radius
                })
                .min_by(|a, b| {
                    dist(a.x, a.y, m.x, m.y)
                        .total_cmp(&dist(b.x, b.y, m.x, m.y))
                        .then(a.id.cmp(&b.id))
                });
            if let Some(u) = worker {
                if self.can_repair(u.id, m.id) {
                    self.ai_order(Why::Build, Order::Repair(u.id, m.id));
                } else {
                    self.ai_move(Why::Build, u.id, m.x, m.y);
                }
                return;
            }
        }
    }
}
