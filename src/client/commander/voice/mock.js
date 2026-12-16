// The mock voice provider: the voice layer without a model or a network. It hears through the test hint (the
// transcript the player agent attaches to each spoken clip) instead of audio, and when the app asks for a response it
// routes the words as the real voice model is told to (voice-tools.js): "stop" calls stop, "cancel that" cancel_last,
// anything else dispatch_order, each with two or three spoken words. `speak` says the app's lines. It speaks as text
// events, and as audio when given a voice (`speak` option). It measures the pipeline, not a model.
import { VoiceSession } from './session.js';
import { frames } from './pcm.js';

/** A transcript as a matcher reads it: no punctuation, single spaces. */
export const heard = (text) => text.replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();

const STOP = /^(stop|halt|hold on|wait)\b/i; // ("hold on" is a stop; "hold" alone an order)
const CANCEL = /^(cancel that|cancel it|scrap that|never mind|nevermind|undo that)\b/i;

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** The voice layer's routing of the player's words: [tool call, words to say]. With `direct`, the four kinds it
 *  carries out itself (train N <unit>, hold, your turn; stop always). */
export function route(text, { direct = false, wide = false } = {}) {
  const t = heard(text);
  // (widened: every single-step order is the voice's own; the first sentence, as a model would split two)
  if (wide && !/\b(and|then|but)\b/i.test(t)) {
    const one = heard(String(text).split(/[.!?]/)[0]);
    let m;
    if ((m = /^(?:build|put up|construct) (?:an? |the )?([a-z ]+?) (?:by|near|at) (.+)$/i.exec(one))) return [{ name: 'build', args: { kind: m[1], near: m[2] } }, 'Going up.'];
    if ((m = /^(?:keep (?:making|training)|(?:build|make|train) more) ([a-z ]+)$/i.exec(one))) return [{ name: 'produce', args: { unit: m[1] } }, 'Coming.'];
    if (/^how (many|much)|^where/i.test(one)) {
      const topic = /energy|gold/i.test(one) ? 'income' : /their|enemy/i.test(one) ? 'enemy' : /villager|bot|worker/i.test(one) ? 'workers' : 'army';
      return [{ name: 'details', args: { topic } }, null];
    }
    if ((m = /^attack (.+)$/i.exec(one))) return [{ name: 'attack', args: { group: 'army', place: m[1] } }, 'Attacking.'];
    if ((m = /^(?:burn|raze) (.+)$/i.exec(one))) return [{ name: 'raze', args: { place: m[1] } }, 'Burning it.'];
    if ((m = /^defend (.+)$/i.exec(one))) return [{ name: 'defend', args: { place: m[1] } }, 'Defending.'];
    if ((m = /^scout(?: (.+))?$/i.exec(one))) return [{ name: 'scout', args: m[1] ? { place: m[1] } : {} }, 'Scouting.'];
    direct = true;
  }
  // (a compound order ("train five knights and attack") is the brain's)
  if (direct && !/\b(and|then|but)\b/i.test(t)) {
    let m;
    if ((m = /^(?:train|make) (\d+|one|two|three|four|five|six|seven|eight|nine|ten) ([a-z ]+)$/i.exec(t))) {
      const n = Number(m[1]) || WORDS[m[1].toLowerCase()];
      if (n <= 20) return [{ name: 'train', args: { unit: m[2].trim(), n } }, `${n} ${m[2].trim()}.`];
    }
    if (/^hold\b(?! on\b)/i.test(t)) return [{ name: 'hold', args: {} }, 'Holding.'];
    if (/^(your turn|carry on|go ahead|resume)\b/i.test(t)) return [{ name: 'your_turn', args: {} }, 'Carrying on.'];
  }
  if (STOP.test(t)) return [{ name: 'stop', args: {} }, 'Stopping.'];
  if (CANCEL.test(t)) return [{ name: 'cancel_last', args: {} }, 'Cancelled.'];
  return [{ name: 'dispatch_order', args: { order: text, urgency: /attack|defend|help/i.test(t) ? 'now' : 'normal' } }, 'On it.'];
}

export class MockVoiceSession extends VoiceSession {
  /**
   * @param {object} o
   * @param {(text: string) => Promise<Int16Array|null>} [o.speak] a voice for its words, PCM16 at `outputRate`
   * @param {number} [o.outputRate]  @param {number} [o.thinkMs] a pause before each answer
   */
  constructor({ speak = null, outputRate = 24000, thinkMs = 0, direct = false, wide = false } = {}) {
    super({ provider: 'mock', inputRate: 16000, outputRate });
    Object.assign(this, { voice: speak, thinkMs, direct, wide });
    this.streamsPieces = false; // (whole lines)
    this.calls = 0;
    this.generation = 0;
    this.chain = Promise.resolve();
    this.open = false;
    this.heardText = null;
    this.context = [];
  }

  async connect(config) {
    this.config = config;
    this.open = true;
    this.emit('open', {});
  }

  sendAudio(_pcm, hint) {
    if (!this.open || !hint) return;
    if (hint.utteranceStart) {
      this.emit('speechStart', {});
      if (this.busy) this.interrupt(); // (interrupt_response: the player talking cuts the answer off)
    }
    if (hint.utteranceEnd && hint.transcript) {
      this.heardText = hint.transcript;
      this.emit('speechEnd', { transcript: hint.transcript });
      this.emit('transcript', { role: 'player', text: hint.transcript });
    }
  }

  sendContext(text, { respond = false } = {}) {
    if (!this.open) return;
    this.context.push(text);
    if (respond) this.respond({ audio: false });
  }

  /** The app asks for an answer: route what was heard last (a text-only answer to news routes nothing). */
  respond({ audio = true } = {}) {
    const text = this.heardText;
    this.heardText = null;
    if (!audio || !text) return;
    const [call, words] = route(text, { direct: this.direct, wide: this.wide });
    this.enqueue(() => this.answer(call, words));
  }

  speak(text) { this.enqueue(() => this.answer(null, text)); }

  pushToTalk(down) { this.emit(down ? 'speechStart' : 'speechEnd', {}); }

  sendToolResult() {}

  interrupt() {
    this.generation++;
    this.turnEnded(true);
  }

  close() {
    this.open = false;
    this.generation++;
    this.emit('close', { code: 1000, reason: 'closed' });
  }

  enqueue(fn) {
    this.chain = this.chain.then(fn).catch(e => this.emit('error', { message: e.message }));
  }

  /** A tool call (if any), then the words, spoken. */
  async answer(call, words) {
    const gen = this.generation;
    if (this.thinkMs) await new Promise(r => setTimeout(r, this.thinkMs));
    if (!this.open || gen !== this.generation) return;
    this.modelOutput();
    if (call) this.emit('toolCall', { id: `mock-${++this.calls}`, ...call });
    if (words) {
      this.modelSaid(words);
      const pcm = this.voice ? await this.voice(words) : null;
      if (gen !== this.generation) return;
      if (pcm) for (const f of frames(pcm, this.outputRate, 40)) this.emit('audio', { pcm: f, rate: this.outputRate });
    }
    if (gen === this.generation) this.turnEnded(false);
  }
}
