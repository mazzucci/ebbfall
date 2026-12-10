//! A portable copy of the same inputs startReplay uses, taken before the world is replaced.
use super::*;
use crate::data::{Obj, array, quote};

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(js_name = replayInputs)]
    pub fn replay_inputs(&self, staged_test: bool) -> Option<String> {
        let w = &self.w;
        if self.lock.is_some()
            || self.replay.is_some()
            || self.watching
            || self.untracked && !staged_test
            || w.log.is_none()
            // (a forced opening, `setAiOpening`, is not among these inputs)
            || w.ai_openings.iter().any(Option::is_some)
            || !w
                .ai_seats
                .iter()
                .enumerate()
                .all(|(s, &ai)| ai == (s != self.me as usize))
        {
            return None;
        }
        let plans = self
            .plans
            .iter()
            .map(|(seat, code)| Obj::new().num("seat", seat).str("code", code).done());
        let deltas = self.deltas.iter().map(|(tick, seat, code)| {
            Obj::new()
                .num("tick", tick)
                .num("seat", seat)
                .str("code", code)
                .done()
        });
        let setup = Obj::new()
            .num("kind", w.map_kind as u32)
            .num("size", w.map_size.w)
            .num("side", w.side)
            .num("seed", w.seed)
            .raw(
                "gameSeed",
                w.game_seed.map_or("null".into(), |n| n.to_string()),
            )
            .num("diff", w.diff)
            .raw("seats", array(&w.ai_seats))
            .raw("peoples", array(w.factions.iter().map(|f| quote(f.key))))
            .raw("teams", array(&w.teams))
            .raw("levels", array((0..w.seats() as u8).map(|s| w.diff_of(s))))
            .raw("plans", array(plans))
            .done();
        Some(
            Obj::new()
                .raw("setup", setup)
                .raw("commands", self.bot_command_log())
                .raw("deltas", array(deltas))
                .num("ticks", w.tick)
                .done(),
        )
    }
}
