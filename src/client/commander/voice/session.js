// The voice commander's provider-neutral session: one open, live conversation with a speech model that hears the
// player's microphone, reads the game's headlines as silent text, speaks, and calls the commander's tools
// (tools.js). Each provider (mock.js, gemini-live.js, openai-realtime.js) extends `VoiceSession`; the runner and the
// client only ever talk to this interface. Pure: no DOM beyond what a provider's transport needs, no clock.
//
// Calls:
//   await connect({instructions, tools, voice, model?})  open the session; resolves once the provider is ready
//   sendAudio(pcm, hint?)          the microphone, PCM16 mono at `inputRate`, in small frames (20 ms), sent as it comes;
//                                  `hint` ({utteranceEnd, transcript}) is a test aid the mock reads (it has no ears) and
//                                  real providers ignore: it never goes over the wire
//   sendContext(text, {respond})   game news as text the model reads silently; `respond: true` asks it to answer now
//   sendToolResult(id, name, result)  a tool call's answer (`result`: a plain object)
//   respond({audio, instructions?, tools?})  ask for a response now: the game decides when the model runs (OpenAI:
//                                  turn detection never answers by itself); `audio: false` answers in text only (it
//                                  may call tools without speaking); Gemini answers by itself, so this is a nudge
//   speak(text)                    say this line, briefly (the speech policy's acknowledgments and warnings), no tools
//   pushToTalk(down)               push-to-talk mode: the key went down (listening) or up (the utterance is complete)
//   interrupt(playedMs?)           barge-in: the model stops speaking at once; its queued audio is dropped (playedMs:
//                                  how much of the current answer was heard, so the context keeps only that)
//   close()
//
// Events (`on(type, fn)`):
//   open {}                        ready for input
//   audio {pcm, rate}              the model's speech, PCM16 mono at `rate` (`outputRate`)
//   transcript {role, text, full?} what the player said ('player') or the model says ('model'), as it comes; a model
//                                  piece carries `full`, the turn's words so far, cleanly joined (joinSpeech)
//   speechStart {} / speechEnd {transcript?}  the provider's voice detection: the player began or stopped talking
//   inputTranscript {stage, text}  the provider's transcript of the player as it comes ('delta', then 'completed')
//   toolCall {id, name, args}      a tool call to run (tools.js `runTool`), answered with sendToolResult
//   toolCancel {ids}               calls the provider dropped (an interruption): their results are not wanted
//   turnStart {}                   the model began a response (its first audio, text or tool call)
//   turnEnd {interrupted}          the model's response ended, or was cut off
//   usage {...}                    the provider's token counts, as it reports them
//   error {message}                a protocol or transport problem (the session may still be open)
//   close {code, reason}

/**
 * The words of a turn so far plus a new piece. Streamed pieces (a provider's transcript deltas, which carry their own
 * spaces) join as they are: "Car" + "rying" is "Carrying". Whole lines join with one space. Never a space before
 * punctuation ("On it ." is "On it."), never two spaces.
 */
export function joinSpeech(acc, piece, streamed = true) {
  const a = acc ?? '', p = piece ?? '';
  const glue = !a || streamed || /^\s|^[.,!?;:'’)]/.test(p) || /\s$/.test(a) ? '' : ' ';
  return (a + glue + p).replace(/\s+([.,!?;:])/g, '$1').replace(/\s{2,}/g, ' ').replace(/^\s+/, '');
}

export class VoiceSession {
  /** @param {{provider: string, inputRate: number, outputRate: number}} o */
  constructor({ provider, inputRate, outputRate }) {
    this.provider = provider;
    this.inputRate = inputRate;
    this.outputRate = outputRate;
    this.handlers = new Map();
    /** The model is responding (between turnStart and turnEnd). */
    this.busy = false;
    /** Whether the model's transcript comes as streamed pieces (else whole lines). */
    this.streamsPieces = true;
    this.modelText = '';
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return this;
  }

  off(type, fn) {
    const l = this.handlers.get(type);
    if (l) this.handlers.set(type, l.filter(f => f !== fn));
    return this;
  }

  emit(type, e = {}) {
    for (const fn of this.handlers.get(type) ?? []) fn(e);
  }

  /** A provider calls this on any output of a response: the first one starts the turn. */
  modelOutput() {
    if (this.busy) return;
    this.busy = true;
    this.modelText = '';
    this.emit('turnStart', {});
  }

  /** A provider calls this with each piece of the model's own words: emitted with the turn's clean text so far. */
  modelSaid(piece) {
    this.modelText = joinSpeech(this.modelText, piece, this.streamsPieces);
    this.emit('transcript', { role: 'model', text: piece, full: this.modelText });
  }

  /** A provider calls this when a response ends (or is cut off). */
  turnEnded(interrupted = false) {
    if (!this.busy) return;
    this.busy = false;
    this.emit('turnEnd', { interrupted });
  }

  /* eslint-disable no-unused-vars */
  async connect(config) { throw Error(`${this.provider}: connect not implemented`); }
  sendAudio(pcm, hint) { throw Error(`${this.provider}: sendAudio not implemented`); }
  sendContext(text, opts) { throw Error(`${this.provider}: sendContext not implemented`); }
  /** A note for the model about how to answer (the player's language): a system item where the provider has one,
   *  else silent context. */
  sendNote(text) { this.sendContext(text); }
  sendToolResult(id, name, result, opts) { throw Error(`${this.provider}: sendToolResult not implemented`); }
  respond(opts) { throw Error(`${this.provider}: respond not implemented`); }
  speak(text) { throw Error(`${this.provider}: speak not implemented`); }
  pushToTalk(down) { throw Error(`${this.provider}: pushToTalk not implemented`); }
  interrupt(playedMs) { throw Error(`${this.provider}: interrupt not implemented`); }
  close() { throw Error(`${this.provider}: close not implemented`); }
  /* eslint-enable no-unused-vars */
}
