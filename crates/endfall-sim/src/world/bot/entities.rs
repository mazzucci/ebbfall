//! Keep public condition separate from the owning seat's private orders and economy.
use super::*;

pub(super) fn unit(u: &Unit, id: Id) -> Obj {
    Obj::new()
        .num("id", id)
        .num("seat", u.team)
        .str("kind", u.kind.def().key)
        .num("x", u.x)
        .num("y", u.y)
        .num("hp", u.hp)
        .num("maxHp", u.maxhp)
        .num("shields", u.sh)
        .num("maxShields", u.maxsh)
}

pub(super) fn building(b: &Bldg, id: Id) -> Obj {
    Obj::new()
        .num("id", id)
        .num("seat", b.team)
        .str("kind", b.kind.def().key)
        .num("tx", b.tx)
        .num("ty", b.ty)
        .num("w", b.w)
        .num("h", b.h)
        .num("x", b.x)
        .num("y", b.y)
        .num("hp", b.hp)
        .num("maxHp", b.maxhp)
        .num("shields", b.sh)
        .num("maxShields", b.maxsh)
        .num("progress", b.progress)
        .num("done", b.done)
}

impl View {
    pub(super) fn own_unit(&self, w: &World, u: &Unit) -> String {
        let t = Obj::new().str("type", crate::snapshot::TASKS[u.task.code() as usize]);
        let point = |o: Obj, x, y| o.num("x", x).num("y", y);
        let reference = |o: Obj, key, id| match self.handles.get(&id) {
            Some(h) => o.num(key, h),
            None => o,
        };
        let task = match u.task {
            Task::Idle | Task::Hold => t,
            Task::Move { x, y } | Task::AMove { x, y, .. } => point(t, x, y),
            Task::Attack { target, .. } if w.seen_by(self.seat, target) => {
                reference(t, "target", target)
            }
            Task::Attack { .. } => t,
            Task::Gather { node, phase, timer } => reference(t, "node", node)
                .str("phase", crate::snapshot::PHASES[phase as usize])
                .num("timer", timer),
            Task::Flee { x, y, node, .. } => {
                let o = point(t, x, y);
                if let Some(n) = node {
                    reference(o, "node", n)
                } else {
                    o
                }
            }
            Task::Repair { b } if w.unit(b).is_some() => reference(t, "target", b),
            Task::Build { b } | Task::Repair { b } => reference(t, "bldg", b),
        };
        unit(u, self.handles[&u.id])
            .raw("task", task.done())
            .num("cargo", u.carry)
            .num("cooldown", u.cd)
            .raw("abilityCooldowns", array(u.ab_cd))
            .num("stun", u.stun)
            .num("swap", u.swap)
            .raw(
                "mode",
                u.mode.map_or_else(|| "null".into(), |a| quote(a.def().key)),
            )
            .done()
    }

    pub(super) fn own_building(&self, b: &Bldg) -> String {
        let rally = b.rally.map(|r| {
            let o = Obj::new().num("x", r.x).num("y", r.y);
            if let Some(h) = r.node.and_then(|id| self.handles.get(&id)) {
                o.num("node", h).done()
            } else {
                o.done()
            }
        });
        let research = b.research.map(|(up, prog)| {
            Obj::new()
                .str("kind", up.def().key)
                .num("progress", prog)
                .done()
        });
        building(b, self.handles[&b.id])
            .raw("queue", array(b.queued_kinds().map(|k| quote(k.def().key))))
            .num("queueProgress", b.prog)
            .raw("research", research.as_deref().unwrap_or("null"))
            .raw("rally", rally.as_deref().unwrap_or("null"))
            .done()
    }
}
