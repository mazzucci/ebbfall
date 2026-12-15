//! The commander's methods for this Game's seat (world/commander/, summary/stream.rs): plan edits as wire numbers, the
//! plan's status, the stream and its header. Thin: the wire decoder is total and the world checks every id, kind and
//! point, so nothing from JS can panic or reach another seat. Experimental, off by default, single player only.
use super::*;
use world::PlanEdit;

/// The most numbers one edit may carry (a group of 255 ids and its item fit well within).
const EDIT_MAX: usize = 600;

impl Game {
    /// Whether this game may carry `Plan` commands: single player only for now. The one place that decides it: lockstep
    /// refuses outgoing plan edits, drops incoming ones and clears every plan when the game goes online (lockstep.rs). A
    /// later step allows a referee-hosted lockstep seat here.
    pub(crate) fn may_carry_plans(&self) -> bool {
        self.lock.is_none()
    }
}

/// An edit in a few words, for a refusal's line in the stream.
fn edit_words(e: &PlanEdit) -> String {
    match e {
        PlanEdit::On => "on".into(),
        PlanEdit::Off => "off".into(),
        PlanEdit::Insert { item, .. } => format!("insert #{} {}", item.id, item.words()),
        PlanEdit::Replace { id, .. } => format!("replace #{id}"),
        PlanEdit::Cancel { id } => format!("cancel #{id}"),
        PlanEdit::Reorder { id, .. } => format!("reorder #{id}"),
        PlanEdit::Clear => "clear".into(),
        PlanEdit::Pause => "pause".into(),
        PlanEdit::Resume => "resume".into(),
        PlanEdit::Drive { commander: true } => "drive: the commander".into(),
        PlanEdit::Drive { commander: false } => "drive: the player".into(),
    }
}

#[wasm_bindgen]
impl Game {
    /// Edit this seat's plan: `edit` is a plan edit's wire numbers without the command code and owner (`[op, ...]`,
    /// world/commander/codec.rs). "" when applied, else why not (a refusal changes nothing and is also told in the
    /// stream as `!!`). Refused during a replay, while watching and online. Turning the commander on starts its stream.
    #[wasm_bindgen(js_name = planEdit)]
    pub fn plan_edit(&mut self, edit: &[f64]) -> String {
        if edit.is_empty() || edit.len() > EDIT_MAX {
            return "Malformed plan edit".into();
        }
        let mut wire = vec![21., self.me as f64];
        wire.extend_from_slice(edit);
        let cmd = match Command::decode(&wire) {
            Some((cmd, n)) if n == wire.len() => cmd,
            _ => return "Malformed plan edit".into(),
        };
        let Command::Plan { edit, .. } = &cmd else {
            return "Malformed plan edit".into();
        };
        let result = if self.may_carry_plans() {
            self.apply(&cmd)
        } else {
            Err("The commander is single player only".into())
        };
        let tick = self.w.tick;
        match &result {
            Ok(()) if *edit == PlanEdit::Drive { commander: true } => {
                if let Some(s) = &mut self.summary {
                    s.stream_handed_back(tick);
                }
            }
            Ok(()) if *edit == PlanEdit::On => {
                let me = self.me;
                self.summary
                    .get_or_insert_with(|| summary::Summary::new(&self.w))
                    .stream_for(&self.w, Some(me));
            }
            Err(why) => {
                if let Some(s) = &mut self.summary {
                    s.stream_note(tick, 2, format!("refused: {}: {why}", edit_words(edit)));
                }
            }
            _ => {}
        }
        res(result)
    }

    /// This seat's plan as JSON: `{on, paused, items: [{id, kind, what, state, reason?, members, given, site, count}],
    /// yours, yoursStanding, actions: {minute, second, perMinute}, focus}`, or `{on: false}`. The debug view's and the
    /// model's; the player never sees it.
    #[wasm_bindgen(js_name = planStatus)]
    pub fn plan_status(&self) -> String {
        self.w.plan_json(self.me)
    }

    /// The commander's new stream lines since the last call, as JSON: `[{tick, rank, line, groups?}]` (`[]` before the
    /// commander was turned on).
    #[wasm_bindgen(js_name = commanderStream)]
    pub fn commander_stream(&mut self) -> String {
        self.summary
            .as_mut()
            .map_or("[]".into(), |s| s.take_stream())
    }

    /// Whether the lines last drained (`commanderStream`) held a `!!`: the model should decide now.
    #[wasm_bindgen(js_name = commanderWake)]
    pub fn commander_wake(&self) -> bool {
        self.summary.as_ref().is_some_and(|s| s.stream_woke())
    }

    /// The commander's header for the model's start and wakes, as JSON: `{seat, at, tick, people, money, gold, places,
    /// landmarks: [{name, tx, ty}], mines: [{id, at, tx, ty, gold}], groups: {g1: {units, what, at, state}}, sites:
    /// {key: [{tx, ty, at}]}, plan}`; null before the commander was turned on.
    #[wasm_bindgen(js_name = commanderHeader)]
    pub fn commander_header(&mut self) -> String {
        self.summary
            .as_mut()
            .and_then(|s| s.stream_header(&self.w))
            .unwrap_or_else(|| "null".into())
    }
}
