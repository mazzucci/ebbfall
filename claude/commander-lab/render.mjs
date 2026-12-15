// A turn as the compact text the model reads: the patch report, the stream's new lines, the header and the plan.
import { clock } from './game.mjs';

/** "42,120 36,117 (your main base) 50,90 (your natural)": tiles, each place said once after its run. */
function spots(list) {
  const out = [];
  for (const [i, s] of list.entries()) {
    const last = i === list.length - 1 || list[i + 1].at !== s.at;
    out.push(`${s.tx},${s.ty}` + (last ? ` (${s.at})` : ''));
  }
  return out.join(' ');
}

/** The plan in one line per item: "#3 train 5 Guards: waiting, needs gold". */
export function planLines(status) {
  if (!status?.on) return ['plan: commander off'];
  const items = status.items.map(it => `#${it.id} ${it.what}: ${it.state}` + (it.reason ? `, ${it.reason}` : '')
    + (it.kind === 'train' && it.state === 'active' ? ` (${it.count} queued)` : ''));
  const head = `plan${status.paused ? ' (paused)' : ''}: ${items.length ? items.length + ' items' : 'empty'}`
    + `, hands ${status.actions.minute}/${status.actions.perMinute} a minute`;
  const yours = [...(status.yours ?? []), ...(status.yoursStanding ?? [])];
  return [head, ...items.map(s => '  ' + s), ...(yours.length ? [`  held by the player: ${yours.join(',')}`] : [])];
}

/** The header as lines (its plan is told by `planLines`). */
export function headerLines(h, size) {
  const out = [];
  out.push(`you: ${h.people}, ${h.money} ${h.gold}, places ${h.places}, map ${size}x${size} tiles`);
  if (h.landmarks.length) out.push('landmarks: ' + h.landmarks.map(l => `${l.name} ${l.tx},${l.ty}`).join('; '));
  if (h.mines.length) out.push('mines: ' + h.mines.map(m => `#${m.id} ${m.tx},${m.ty} ${m.at} (${m.gold})`).join('; '));
  const groups = Object.entries(h.groups);
  out.push('groups: ' + (groups.length ? groups.map(([n, g]) => `${n} ${g.state} ${g.what} at ${g.at} [${g.units.join(',')}]`).join('; ') : 'none'));
  const sites = Object.entries(h.sites);
  if (sites.length) out.push('sites: ' + sites.map(([k, l]) => `${k} ${spots(l)}`).join(' | '));
  return out;
}

/** The stream's lines: every ranked line, and of the `.` state lines only the last (the header says the same). */
export function streamLines(lines) {
  const lastState = lines.findLastIndex(l => l.rank === '.');
  return lines.filter((l, i) => l.rank !== '.' || i === lastState).map(l => l.line);
}

/** One patch's report: "#3 ok", "cancel #2 refused: No item #2", "line 4 error: ...". */
export function patchLine(p, i) {
  const what = p.label ?? `line ${i + 1}`;
  if (p.say !== undefined) return `said: ${p.say}`;
  if (p.error) return `${what} error: ${p.error}`;
  return p.refused ? `${what} refused: ${p.refused}` : `${what} ok`;
}

/** The whole turn's text. */
export function renderTurn({ turn, cap, told, size, patches = [], first = false, dir }) {
  const out = [];
  out.push(`== turn ${turn}/${cap} (${cap - turn} left) at ${clock(told.tick)}`);
  if (first) {
    out.push('rules: claude/commander-lab/PROMPT.md (read it first)');
    out.push(`answer: write JSON lines, then: node claude/commander-lab/lab.mjs step ${dir} --patches <file>|-`);
  }
  if (patches.length) out.push('patches: ' + patches.map(patchLine).join(' | '));
  const stream = streamLines(told.lines);
  if (stream.length) out.push('stream:', ...stream.map(l => '  ' + l));
  out.push(...headerLines(told.header, size));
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
