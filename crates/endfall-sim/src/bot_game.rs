//! The trusted headless adapter. The pipe exposes neither this object nor engine entity IDs.
use super::*;
use crate::data::{Obj, array, quote};
use crate::world::bot::View;

impl Game {
    fn local_bot_mode(&self) -> bool {
        self.lock.is_none() && !self.watching && self.replay.is_none()
    }

    fn checked_bot_command(&self, seat: u8, wire: &[f64]) -> Result<Command, &'static str> {
        if !self.local_bot_mode() {
            return Err("Wrong bot mode");
        }
        self.bots
            .get(seat as usize)
            .and_then(Option::as_ref)
            .ok_or("Bot seat not initialized")?
            .checked(&self.w, decode(wire)?)
    }
}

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
        self.bot_static_map_for(self.me)
    }

    #[wasm_bindgen(js_name = botStaticMapFor)]
    pub fn bot_static_map_for(&mut self, seat: u8) -> Result<String, String> {
        if self.w.tick != 0
            || !self.local_bot_mode()
            || self.valid_team(seat).is_none()
            || self.w.is_ai(seat)
        {
            return Err("A bot requires a local player seat at setup".into());
        }
        self.bots.resize_with(self.w.seats(), || None);
        let view = self.bots[seat as usize].get_or_insert_with(|| View::new(&self.w, seat));
        Ok(view.static_map(&self.w))
    }

    #[wasm_bindgen(js_name = botObservation)]
    pub fn bot_observation(&mut self) -> Result<String, String> {
        self.bot_observation_for(self.me)
    }

    #[wasm_bindgen(js_name = botObservationFor)]
    pub fn bot_observation_for(&mut self, seat: u8) -> Result<String, String> {
        let view = self
            .bots
            .get_mut(seat as usize)
            .and_then(Option::as_mut)
            .ok_or("Bot seat not initialized")?;
        view.observe(&self.w);
        Ok(view.observation(&self.w))
    }

    /// Check what the issuing seat can currently reference before delaying a command.
    #[wasm_bindgen(js_name = botCheck)]
    pub fn bot_check(&self, seat: u8, wire: &[f64]) -> String {
        self.checked_bot_command(seat, wire)
            .err()
            .unwrap_or_default()
            .into()
    }

    /// Recheck sight and ownership at execution time, then use the normal logged order path.
    #[wasm_bindgen(js_name = botSubmit)]
    pub fn bot_submit(&mut self, wire: &[f64]) -> String {
        self.bot_submit_for(self.me, wire)
    }

    #[wasm_bindgen(js_name = botSubmitFor)]
    pub fn bot_submit_for(&mut self, seat: u8, wire: &[f64]) -> String {
        let outcome = self
            .checked_bot_command(seat, wire)
            .map_err(String::from)
            .and_then(|command| {
                let result = self.w.apply(seat, &command);
                self.bots[seat as usize].as_mut().unwrap().observe(&self.w);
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
        if !self.local_bot_mode()
            || !self.bots.is_empty()
            || self.valid_team(seat).is_none()
            || self.w.is_ai(seat)
        {
            return Err("Wrong replay seat or mode".into());
        }
        let c = decode(wire)?;
        if matches!(c, Command::Duty { .. }) {
            return Err("Bots cannot assign duties".into());
        }
        let _ = self.w.apply(seat, &c);
        Ok(())
    }

    /// Each seat's AI opening as it drew it at its first turn, by name (null: a seat no AI plays, before its first turn,
    /// or a level without openings), kept through a switch: a JSON array in seat order. Read-only and outside the
    /// state hash. The bot host writes it into the match log's header once the match is over (`openings`), never into
    /// anything a bot sees; a replay forces it (`setAiOpening`) and any switch happens again by itself.
    #[wasm_bindgen(js_name = aiOpenings)]
    pub fn ai_openings(&self) -> String {
        array(
            (0..self.w.seats() as u8)
                .map(|s| self.w.ai_drawn_opening(s).map_or("null".into(), quote)),
        )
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
