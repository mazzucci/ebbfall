// The mock voice provider: no model, no network. It hears through the test hint (the transcript the player agent
// attaches to the end of each spoken clip) instead of audio, answers through the shared phrase matcher (`order`: the
// lab's `mockOrder`) and, on urgent news or a minute of game time, the lab's scripted play (`turn`: `mockTurn`), both
// as `plan_edit` tool calls, then speaks its `say` lines: as text events, and as audio when given a voice (`speak`).
// It measures the pipeline (tools, the game, the voice), not a model.
import { VoiceSession } from './session.js';
import { frames } from './pcm.js';

/** A transcript as the matcher reads it: no punctuation, single spaces (a recognizer's punctuation is noise here). */
export const heard = (text) => text.replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();

const isSay = (l) => { try { return 'say' in JSON.parse(l); } catch { return false; } };
const sayOf = (l) => JSON.parse(l).say;

export class MockVoiceSession extends VoiceSession {
  /**
   * @param {object} o
   * @param {(text: string, view: object) => string[]} o.order the phrase matcher: a player's words as JSON lines
   * @param {(view: object) => string[]} [o.turn] scripted play on a wake (the lab's mockTurn)
   * @param {() => object} o.view the game as a turn view: {tick, lines, header, status, people, size}
   * @param {(text: string) => Promise<Int16Array|null>} [o.speak] a voice for its replies, PCM16 at `outputRate`
   * @param {number} [o.outputRate] the voice's rate (24 kHz like the real providers)
   * @param {number} [o.thinkMs] a pause before each answer
   * @param {number} [o.wakeTicks] game ticks between scripted turns on silent news (60 s)
   */
  constructor({ order, turn = null, view, speak = null, outputRate = 24000, thinkMs = 0, wakeTicks = 60 * 30 }) {
    super({ provider: 'mock', inputRate: 16000, outputRate });
    Object.assign(this, { order, turn, view, speak, thinkMs, wakeTicks });
    this.turns = 0;
    this.lastWake = -Infinity;
    this.pending = new Map();
    this.calls = 0;
    this.generation = 0;
    this.chain = Promise.resolve();
    this.open = false;
    this.context = [];
  }

  async connect(config) {
    this.config = config;
    this.open = true;
    this.emit('open', {});
  }

  sendAudio(_pcm, hint) {
    if (!this.open || !hint) return;
    // barge-in: a real provider's voice detection cuts the model off when the player starts talking
    if (hint.utteranceStart && this.busy) this.interrupt();
    if (hint.utteranceEnd && hint.transcript) {
      const text = hint.transcript;
      this.emit('transcript', { role: 'player', text });
      this.enqueue(() => this.respond(v => this.order(heard(text), v)));
    }
  }

  sendContext(text, { respond = false } = {}) {
    if (!this.open) return;
    this.context.push(text);
    const tick = this.view().tick;
    if (this.turn && (respond || tick - this.lastWake >= this.wakeTicks)) this.enqueue(() => this.respond(v => this.turn(v)));
  }

  sendToolResult(id, _name, result) {
    const done = this.pending.get(id);
    if (done) { this.pending.delete(id); done(result); }
  }

  interrupt() {
    this.generation++;
    for (const [id, done] of this.pending) { this.emit('toolCancel', { ids: [id] }); done(null); }
    this.pending.clear();
    this.turnEnded(true);
  }

  close() {
    this.open = false;
    this.generation++;
    this.emit('close', { code: 1000, reason: 'closed' });
  }

  /** One answer at a time, in order. */
  enqueue(fn) {
    this.chain = this.chain.then(fn).catch(e => this.emit('error', { message: e.message }));
  }

  /** Plan lines from `make(view)`: the edits as one plan_edit call, then the say lines spoken. */
  async respond(make) {
    const gen = this.generation;
    if (this.thinkMs) await new Promise(r => setTimeout(r, this.thinkMs));
    if (!this.open || gen !== this.generation) return;
    const view = { ...this.view(), turn: ++this.turns };
    this.lastWake = view.tick;
    const lines = make(view);
    const edits = lines.filter(l => !isSay(l)), says = lines.filter(isSay).map(sayOf);
    if (!edits.length && !says.length) return;
    this.modelOutput();
    if (edits.length) {
      const id = `mock-${++this.calls}`;
      const result = new Promise(r => this.pending.set(id, r));
      this.emit('toolCall', { id, name: 'plan_edit', args: { lines: edits } });
      const r = await result;
      if (gen !== this.generation) return;
      const refused = r?.results?.filter(x => / (refused|error)/.test(x)) ?? [];
      if (refused.length && says.length) says.splice(0, says.length, `That did not go through: ${refused[0].replace(/^[^ ]+ (refused|error): /, '')}`);
    }
    for (const text of says) {
      if (gen !== this.generation) return;
      this.emit('transcript', { role: 'model', text });
      const pcm = this.speak ? await this.speak(text) : null;
      if (gen !== this.generation) return;
      if (pcm) for (const f of frames(pcm, this.outputRate, 40)) this.emit('audio', { pcm: f, rate: this.outputRate });
    }
    if (gen === this.generation) this.turnEnded(false);
  }
}
