//! Player intent as values: every order a player (or, later, the network) can give is a `Command`, applied for a
//! seat (team) by `World::apply`, which checks that what it names belongs to that seat. Commands can be logged with
//! the tick they were applied on, and a log replayed onto a fresh world gives the same game: the basis of lockstep
//! multiplayer, replays and desync reports.

use super::*;

#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    Duty {
        owner: u8,
        order: DutyOrder,
    },
    Move {
        unit: Id,
        x: f64,
        y: f64,
    },
    AttackMove {
        unit: Id,
        x: f64,
        y: f64,
    },
    Attack {
        unit: Id,
        target: Id,
    },
    Stop {
        unit: Id,
    },
    Hold {
        unit: Id,
    },
    Gather {
        unit: Id,
        node: Id,
    },
    Build {
        unit: Id,
        bldg: Id,
    },
    /// Wire slot 7 keeps its original field name. The target ID can identify a building or machine.
    Repair {
        unit: Id,
        bldg: Id,
    },
    Place {
        kind: BldgKind,
        tx: i32,
        ty: i32,
        builder: Option<Id>,
    },
    Queue {
        bldg: Id,
        kind: UnitKind,
    },
    CancelQueue {
        bldg: Id,
        index: usize,
    },
    Research {
        bldg: Id,
        up: Upgrade,
    },
    CancelResearch {
        bldg: Id,
    },
    CancelConstruction {
        bldg: Id,
    },
    Rally {
        bldg: Id,
        x: f64,
        y: f64,
        node: Option<Id>,
    },
    Formation {
        units: Vec<Id>,
        x: f64,
        y: f64,
    },
    /// Every unit of `units` that has `ability` and can use it now does (a one-tap ability for a selection).
    Cast {
        units: Vec<Id>,
        ability: AbilityKind,
    },
    /// Attack-move for a selection, marching together at the pace of its slowest unit.
    GroupAttackMove {
        units: Vec<Id>,
        x: f64,
        y: f64,
    },
    /// The seat gives up the game.
    Concede,
    /// Whether the seat's idle walkers leave ground the flood will cover when it is announced (the tide; on by default).
    SetRetreat {
        on: bool,
    },
    /// An edit of the seat's commander plan (commander/; single player only, refused in lockstep).
    Plan {
        owner: u8,
        edit: PlanEdit,
    },
}

impl Command {
    /// Whether it edits a seat's standing orders or plan (a duty, the commander's plan) rather than ordering units.
    pub fn edits_a_plan(&self) -> bool {
        matches!(self, Command::Duty { .. } | Command::Plan { .. })
    }

    /// How many kinds of order there are (codes 0..KINDS).
    pub const KINDS: u8 = 22;
    /// A small stable number for the kind of order (logs, the network, test coverage). Append only.
    pub fn code(&self) -> u8 {
        match self {
            Command::Duty { .. } => 20,
            Command::Move { .. } => 0,
            Command::AttackMove { .. } => 1,
            Command::Attack { .. } => 2,
            Command::Stop { .. } => 3,
            Command::Hold { .. } => 4,
            Command::Gather { .. } => 5,
            Command::Build { .. } => 6,
            Command::Repair { .. } => 7,
            Command::Place { .. } => 8,
            Command::Queue { .. } => 9,
            Command::CancelQueue { .. } => 10,
            Command::Research { .. } => 11,
            Command::CancelResearch { .. } => 12,
            Command::CancelConstruction { .. } => 13,
            Command::Rally { .. } => 14,
            Command::Formation { .. } => 15,
            Command::Cast { .. } => 16,
            Command::GroupAttackMove { .. } => 17,
            Command::Concede => 18,
            Command::SetRetreat { .. } => 19,
            Command::Plan { .. } => 21,
        }
    }
}

/// A logged command: the tick it was applied on (before that tick's step) and the seat that gave it.
pub type Logged = (u32, u8, Command);

impl World {
    /// Apply a command for `seat`. Units and buildings it names must be that seat's; points must be real numbers; a
    /// seat that is out gives none (an empty Err). Err carries the message to show (only orders that can fail say why:
    /// placing, training, research).
    pub fn apply(&mut self, seat: u8, cmd: &Command) -> Result<(), String> {
        if seat as usize >= self.seats() {
            if cmd.edits_a_plan() {
                return Err("Unknown seat".into());
            }
            return Ok(()); // not a seat (from outside: validated, never trusted)
        }
        if let Some(log) = &mut self.log {
            log.push((self.tick, seat, cmd.clone()));
        }
        if self.out[seat as usize] {
            // A seat that is out (beaten or conceded) gives no more orders: in a team game it cannot play on for its
            // ally (its leftover units are inert: `World::inert`).
            if cmd.edits_a_plan() {
                return Err("Seat is out".into());
            }
            return Err(String::new());
        }
        // Any ordinary order of the seat's player, carried out or refused, takes control from its commander (one driver
        // at a time: commander/); not conceding, nor the tide's retreat setting. Runner orders use execute directly.
        if !cmd.edits_a_plan()
            && !matches!(cmd, Command::Concede | Command::SetRetreat { .. })
            && let Some(c) = self.commander[seat as usize].as_mut()
        {
            c.note_pulled(cmd, self.tick);
            c.player_takes(self.tick);
        }
        self.execute(seat, cmd)?;
        // Only explicit player orders get this grace period. Duty work uses execute directly.
        let now = self.time;
        let mut mark = |id: Id| {
            if let Some(i) = self.ui(id)
                && self.units[i].team == seat
                && self.units[i].kind.def().worker
            {
                self.units[i].told = now;
            }
        };
        match cmd {
            Command::Move { unit, .. }
            | Command::AttackMove { unit, .. }
            | Command::Attack { unit, .. }
            | Command::Stop { unit }
            | Command::Hold { unit }
            | Command::Build { unit, .. }
            | Command::Gather { unit, .. }
            | Command::Repair { unit, .. } => mark(*unit),
            Command::Place {
                builder: Some(unit),
                ..
            } => mark(*unit),
            Command::Formation { units, .. }
            | Command::GroupAttackMove { units, .. }
            | Command::Cast { units, .. } => units.iter().copied().for_each(mark),
            _ => {}
        }
        Ok(())
    }

    /// Ordinary order rules shared by logged intent and deterministic duty actions.
    pub(super) fn execute(&mut self, seat: u8, cmd: &Command) -> Result<(), String> {
        let unit = |w: &World, id: Id| w.unit(id).is_some_and(|u| u.team == seat);
        let bldg = |w: &World, id: Id| w.bldg(id).is_some_and(|b| b.team == seat);
        let finite = |x: f64, y: f64| x.is_finite() && y.is_finite();
        match *cmd {
            Command::Duty { owner, ref order } => return self.change_duty(seat, owner, order),
            Command::Plan { owner, ref edit } => return self.change_plan(seat, owner, edit),
            Command::Move { unit: u, x, y } if unit(self, u) && finite(x, y) => {
                self.move_to(u, x, y)
            }
            Command::AttackMove { unit: u, x, y } if unit(self, u) && finite(x, y) => {
                self.attack_move(u, x, y)
            }
            Command::Attack { unit: u, target } if unit(self, u) => self.attack_ent(u, target),
            Command::Stop { unit: u } if unit(self, u) => self.stop_unit(u),
            Command::Hold { unit: u } if unit(self, u) => self.hold_unit(u),
            Command::Gather { unit: u, node } if unit(self, u) => {
                if !self.start_gather(u, node) {
                    return Ok(());
                }
                let now = self.time;
                self.um(u).manual_mine = true;
                self.um(u).gather_told = now; // (its player sent it there: it does not run from it at once)
            }
            Command::Build { unit, bldg } => {
                self.assign_builder(seat, unit, bldg)
                    .map_err(|why| match why {
                        Waiting::NoBuilderFree => "Worker required",
                        _ => "Needs an unfinished friendly site",
                    })?;
            }
            Command::Repair { unit: u, bldg: b } if unit(self, u) => {
                if !self.start_repair(u, b) {
                    return Err("Cannot repair target".into());
                }
            }
            Command::Place {
                kind,
                tx,
                ty,
                builder,
            } => {
                let builder = builder.filter(|&b| unit(self, b));
                return self.place_building(seat, kind, tx, ty, builder).map(|_| ());
            }
            Command::Queue { bldg: b, kind } => {
                if !bldg(self, b) {
                    return Err("Not yours".into());
                }
                return self.queue_unit(b, kind);
            }
            Command::CancelQueue { bldg: b, index } if bldg(self, b) => self.cancel_queue(b, index),
            Command::Research { bldg: b, up } => {
                if !bldg(self, b) {
                    return Err("Not yours".into());
                }
                return self.start_research(b, up);
            }
            Command::CancelResearch { bldg: b } if bldg(self, b) => self.cancel_research(b),
            Command::CancelConstruction { bldg: b } if bldg(self, b) => {
                if self.cancel_construction(b) {
                    self.sfx(seat, "select");
                }
            }
            Command::Rally {
                bldg: b,
                x,
                y,
                node,
            } if bldg(self, b) && finite(x, y) => {
                self.set_rally(b, x, y, node);
                self.bm(b).unwrap().manual_rally = node.is_some();
            }
            Command::Formation { ref units, x, y } if finite(x, y) => {
                let mine: Vec<Id> = units.iter().copied().filter(|&u| unit(self, u)).collect();
                self.formation(&mine, x, y);
            }
            Command::GroupAttackMove { ref units, x, y } if finite(x, y) => {
                let mine: Vec<Id> = units.iter().copied().filter(|&u| unit(self, u)).collect();
                self.attack_move_group(&mine, x, y);
            }
            Command::Concede => self.concede(seat),
            Command::SetRetreat { on } => {
                let bit = 1u8 << seat;
                self.no_retreat = if on {
                    self.no_retreat & !bit
                } else {
                    self.no_retreat | bit
                };
            }
            Command::Cast { ref units, ability } => {
                let mine: Vec<Id> = units.iter().copied().filter(|&u| unit(self, u)).collect();
                return self.cast_group(&mine, ability);
            }
            _ => {} // not this seat's, or not a real point: ignored
        }
        Ok(())
    }

    /// Start (or stop) logging applied commands. Only commands are logged: the debug setters (spawning, hp,
    /// resources, switching the AI off) are not part of a replay.
    pub fn record(&mut self, on: bool) {
        self.log = on.then(Vec::new);
    }
}
