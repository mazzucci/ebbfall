import { adapt, LIMITS } from '../adapter.js';
import { countOf, utterance } from './language.js';
import { buildAt, canTrain, names, place } from './lexicon.js';

export const FASTPATH_ENABLED = false;

// Initial cutoffs for completed ASR alternatives, to be tuned on player traces.
const threshold = { stop: 0.60, drive: 0.90, cancel: 0.97, train: 0.98, build: 0.98,
  produce: 0.98, attack: 0.99, raze: 0.99 };
const article = /^(?:a|an|the) /;

// Return the recognized command even when a slot failed. Only a resolved edit can go fast.
function match(words, ctx) {
  if (/^(?:stop|halt|hold|hold on|hold fire|pause)$/.test(words)) {
    return { command: 'stop', edit: { op: 'pause' }, say: 'Pausing the plan.' };
  }
  if (/^(?:your turn|you drive|take over)$/.test(words)) {
    return { command: 'drive', edit: { op: 'drive', commander: 1 }, say: 'Taking over.' };
  }
  if (/^(?:undo that|cancel (?:the )?last(?: (?:order|item))?)$/.test(words)) {
    const id = ctx.lastPlayerItemId;
    const live = ctx.plan?.items?.some(it => it.id === id && ['waiting', 'active'].includes(it.state));
    return { command: 'cancel', edit: live && { op: 'cancel', id }, say: 'Cancelling the last order.' };
  }

  let m;
  if ((m = /^(attack|raze) (.+)$/.exec(words))) {
    const command = m[1], dest = place(ctx, m[2]);
    const edit = dest && (command === 'attack' ? { attack: { select: {} }, to: dest.point }
      : { raze: { at: dest.point, r: 12 } });
    return { command, edit, say: command === 'attack' ? 'Ordering the attack.' : 'Ordering the raze.' };
  }
  if ((m = /^build (.+?)(?: (?:at|by) (.+))?$/.exec(words))) {
    const building = names(ctx.vocab).buildings.get(m[1].replace(article, ''));
    return { command: 'build', edit: building && !building.pluralOnly && buildAt(ctx, building, m[2]),
      say: 'Adding the build order.' };
  }
  if ((m = /^keep (?:making|training) (.+)$/.exec(words))) {
    const unit = names(ctx.vocab).units.get(m[1]);
    return { command: 'produce', edit: unit && { produce: { mix: { [unit.name]: 1 } } }, say: 'Starting steady production.' };
  }
  if ((m = /^train (.+?)(?: at (.+))?$/.exec(words))) {
    const book = names(ctx.vocab);
    // Only the count can take two tokens. The complete remaining phrase must be a unit.
    const tokens = m[1].split(' ');
    for (const width of [1, 2]) {
      const n = countOf(tokens.slice(0, width).join(' '));
      const unit = book.units.get(tokens.slice(width).join(' '));
      if (!n || !unit) continue;
      const edit = { train: unit.name, n };
      if (m[2]) {
        const building = book.buildings.get(m[2].replace(/^the /, ''));
        if (!building || !canTrain(building, unit)) break;
        edit.from = building.name; // adapt checks for the nearest finished producer.
      }
      return { command: 'train', edit, say: 'Adding the training order.' };
    }
    return { command: 'train' };
  }
}

/**
 * Pure proposal for one complete typed utterance or one final speech alternative.
 * ctx is the adapter context. Add header.sites / header.landmarks as ctx.sites /
 * ctx.landmarks for placement. For inserts supply ctx.nextItemId from the shared
 * per-game ID allocator. For undo supply ctx.lastPlayerItemId from applied edits.
 * planStatus prunes history and queue order does not establish who caused an item.
 *
 * Omit recognizerConfidence for typed input. For speech with unavailable confidence
 * pass null to defer. Pass {enabled:true} to opt in. Each line is a JSON string to
 * apply through adapt, in order. Show say only after the sim accepts the edits.
 */
export function parse(text, ctx = {}, options = {}) {
  const { enabled = FASTPATH_ENABLED, recognizerConfidence } = options;
  const typed = !Object.hasOwn(options, 'recognizerConfidence');
  const valid = typed || (Number.isFinite(recognizerConfidence) && recognizerConfidence >= 0 && recognizerConfidence <= 1);
  const parts = { recognizerConfidence: valid && !typed ? recognizerConfidence : null,
    grammar: false, fullyConsumed: false, unhedged: false, short: false, command: null, threshold: null };
  const score = { total: 0, parts };
  const defer = reason => ({ decision: 'model', score, reason });
  if (enabled !== true) return defer('disabled');
  const input = utterance(text);
  parts.short = input.short;
  parts.unhedged = input.unhedged;
  if (!parts.short) return defer('length');
  if (!parts.unhedged) return defer('hedge-or-negation');
  if (!input.single) return defer('punctuation');
  if (!ctx?.vocab || !ctx.plan?.on) return defer('missing-context');
  const words = input.words.replace(/^please /, '').replace(/ please$/, '');
  const candidate = match(words, ctx);
  if (!candidate) return defer('grammar');
  const { command, edit, say } = candidate;
  parts.command = command;
  parts.threshold = threshold[command];
  parts.grammar = true;
  if (!edit) return defer('unresolved-slots');
  parts.fullyConsumed = true;

  if (!edit.op) {
    // A clear or cancel can remove even the highest ID from both items and recent.
    // Only the caller has the history to guarantee the prompt's "never reuse".
    const id = ctx.nextItemId, plan = ctx.plan;
    if (!Array.isArray(plan.items) || plan.items.length >= 32) return defer('plan-unavailable');
    if (!Number.isInteger(id) || id < 1 || id > LIMITS.id ||
        [...plan.items, ...(plan.recent ?? [])].some(it => it.id >= id)) return defer('next-item-id');
    Object.assign(edit, { id, pos: 0 });
  }
  const lines = [JSON.stringify(edit)];
  if (command === 'drive' && ctx.plan.paused) lines.push(JSON.stringify({ op: 'resume' }));
  if (lines.some(line => !adapt(line, ctx).wire)) return defer('adapter-refusal');

  // Binary language/context gates multiply the recognizer's score. A strong ASR
  // guess cannot compensate for an unresolved name or leftover words.
  if (!valid) return defer('invalid-confidence');
  score.total = typed ? 1 : recognizerConfidence;
  if (score.total < parts.threshold) return defer('below-threshold');
  return { decision: 'fast', lines, say, score, reason: 'matched' };
}
