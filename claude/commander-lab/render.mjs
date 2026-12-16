// A lab turn as the text the model reads: the patch report, then the stream, header and plan as the relay renders them
// (site/commander/render.js).
import { clock, enemyArmyLine, headerLines, patchLine, planLines, streamLines } from '../../site/commander/render.js';

export { enemyArmyLine, headerLines, patchLine, planLines, streamLines };

/** The whole turn's text. */
export function renderTurn({ turn, cap, told, patches = [], first = false, dir, opponent }) {
  const out = [];
  out.push(`== turn ${turn}/${cap} (${cap - turn} left) at ${clock(told.tick)}`);
  if (first) {
    out.push('rules: claude/commander-lab/PROMPT.md (read it first)');
    if (opponent) out.push('opponent: ' + opponent);
    out.push(`answer: write JSON lines, then: node claude/commander-lab/lab.mjs step ${dir} --patches <file>|-`);
  }
  if (patches.length) out.push('patches: ' + patches.map(patchLine).join(' | '));
  const stream = streamLines(told.lines);
  if (stream.length) out.push('stream:', ...stream.map(l => '  ' + l));
  out.push(...headerLines(told.header));
  out.push(...planLines(told.status));
  return out.join('\n') + '\n';
}

export function renderResult(r, turns) {
  return `== game over: ${r.result.toUpperCase()}${r.how === 'timeout' ? ' (timeout counts as a loss)' : ''} at ${r.at}, ${turns} turns\n`;
}

/** The last output: the patches, the stream's last lines (not after a play-out, which nobody reads) and the result. */
export function renderEnd({ patches, told, result, turns, playedOut }) {
  const out = [];
  if (patches.length) out.push('patches: ' + patches.map(patchLine).join(' | '));
  if (playedOut) out.push(`turn cap reached: the plan played on as it stood`);
  else {
    const stream = streamLines(told.lines).slice(-12);
    if (stream.length) out.push('stream:', ...stream.map(l => '  ' + l));
  }
  return out.join('\n') + (out.length ? '\n' : '') + renderResult(result, turns);
}
