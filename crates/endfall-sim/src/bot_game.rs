//! The trusted headless adapter. The pipe exposes neither this object nor engine entity IDs.
use super::*;
use crate::data::{Obj, array};
use crate::world::bot::View;

fn decode(wire: &[f64]) -> Result<Command, &'static str> {
    Command::decode(wire)
        .filter(|(_, n)| *n == wire.len())
        .map(|(c, _)| c)
        .ok_or("Malformed order")
}

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(js_name = botStaticMap)]
    pub fn bot_static_map(&mut self) -> Result<String, String> {
        if self.w.tick != 0
            || self.lock.is_some()
            || self.watching
            || self.replay.is_some()
            || self.w.is_ai(self.me)
        {
            return Err("A bot requires a local player seat at setup".into());
        }
        let view = self.bot.get_or_insert_with(|| View::new(&self.w, self.me));
        Ok(view.static_map(&self.w))
    }

    #[wasm_bindgen(js_name = botObservation)]
    pub fn bot_observation(&mut self) -> Result<String, String> {
        let view = self.bot.as_mut().ok_or("Bot seat not initialized")?;
        view.observe(&self.w);
        Ok(view.observation(&self.w))
    }

    /// JSON receipt, including refusals from the normal order path's economic checks.
    #[wasm_bindgen(js_name = botSubmit)]
    pub fn bot_submit(&mut self, wire: &[f64]) -> String {
        let checked = decode(wire).and_then(|c| {
            self.bot
                .as_ref()
                .ok_or("Bot seat not initialized")?
                .checked(&self.w, c)
        });
        let outcome = checked.map_err(String::from).and_then(|command| {
            let result = self.apply(&command);
            self.bot.as_mut().unwrap().observe(&self.w);
            result
        });
        match outcome {
            Ok(()) => Obj::new().num("ok", true).done(),
            Err(reason) => Obj::new().num("ok", false).str("reason", &reason).done(),
        }
    }

    /// The authoritative stream includes economic refusals which reached apply.
    #[wasm_bindgen(js_name = botCommandLog)]
    pub fn bot_command_log(&self) -> String {
        array(self.w.log.iter().flatten().map(|(t, s, c)| {
            Obj::new()
                .num("tick", t)
                .num("seat", s)
                .raw("wire", array(c.encode()))
                .done()
        }))
    }

    /// Replay a recorded command on a fresh local Game with the original setup and issuing seat.
    #[wasm_bindgen(js_name = replayBotCommand)]
    pub fn replay_bot_command(&mut self, seat: u8, wire: &[f64]) -> Result<(), String> {
        if seat != self.me
            || self.lock.is_some()
            || self.bot.is_some()
            || self.replay.is_some()
            || self.watching
        {
            return Err("Wrong replay seat or mode".into());
        }
        let c = decode(wire)?;
        let _ = self.apply(&c);
        Ok(())
    }

    #[wasm_bindgen(js_name = botWinner)]
    pub fn bot_winner(&self) -> i32 {
        self.w.winner
    }

    #[wasm_bindgen(js_name = advanceBot)]
    pub fn advance_bot(&mut self, target: u32) {
        if self.lock.is_none() && self.replay.is_none() && !self.watching {
            while self.w.tick < target && !self.w.over {
                self.step();
                self.w.events.clear();
            }
        }
    }
}
