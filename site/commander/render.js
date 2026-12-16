// A turn as the compact text the model reads: the stream's new lines, the header and the plan, each as lines. Pure (no
// engine): shared by the offline lab (claude/commander-lab/render.mjs, which adds its own turn and end texts) and the
// relay (site/commander/session.js), so the model reads the same text in both.

/** A tick (30 a second) as "m:ss". */
export function clock(tick) {
  const s = Math.floor(tick / 30);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const units = (o) => Object.entries(o ?? {}).map(([k, n]) => `${n} ${k}${n > 1 && !k.endsWith('s') ? 's' : ''}`).join(' ');
const ageOf = (secs) => secs ? `seen ${clock(secs * 30)} ago` : 'seen now';

/** The enemy army in one line: the estimate (its age), the largest ever seen, their production; "none seen yet" before
 *  any look, "no army seen there" after a look that found none. */
export function enemyArmyLine(ea) {
  const parts = [];
  if (ea.seen === null || ea.seen === undefined) parts.push('none seen yet');
  else if (!ea.count) parts.push(`no army seen there (${ea.at}, ${ageOf(ea.age)})`);
  else {
    // ("seen now" only for an army in sight now (`now`); else how long ago the army shown was seen (`ago`))
    const when = ea.now === undefined ? ageOf(ea.age) : ea.now ? 'seen now' : `seen ${clock((ea.ago ?? ea.age) * 30)} ago`;
    parts.push(`${when}: ${ea.count} (${units(ea.units)}) at ${ea.at}, value ${ea.value}`);
  }
  if (ea.peak && ea.peak.count) parts.push(`largest seen ~${ea.peak.value} (${ea.peak.count}) at ${ea.peak.seen}`);
  const prod = Object.entries(ea.production ?? {}).map(([k, n]) => `${n} ${k}`).join(', ');
  if (prod) parts.push(`their production: ${prod}`);
  if (ea.partial) parts.push('partial view: none of their army buildings seen');
  return 'enemy army ' + parts.join(' | ');
}

/** Mines listed besides the role mines, those your workers gather at and every one on the enemy's half: our nearest by
 *  walk. */
const NEAR_MINES = 4;
/** The kinds whose sites are all listed (the others list one): headquarters, supply, main production; supply buildings
 *  are told as a count. */
const KEY_SITES = { Kingdom: ['Castle', 'Cottage', 'Barracks'], Expedition: ['Data center', 'Substation', 'Recruiting post', 'Wind turbine'] };
const SUPPLY = { Kingdom: 'Cottage', Expedition: 'Substation' };

/** The plan in one line per item: "#3 train 5 Guards: waiting, needs gold". Ended items are told by the stream. */
export function planLines(status) {
  if (!status?.on) return ['plan: commander off'];
  const items = status.items.map(it => `#${it.id} ${it.what}: ${it.state}` + (it.reason ? `, ${it.reason}` : '')
    + (it.kind === 'train' && it.state === 'active' ? ` (${it.count} queued)` : ''));
  const driver = status.driver === 'player' ? 'the player drives (your items wait)' : 'you drive';
  const head = `plan${status.paused ? ' (paused)' : ''}: ${items.length ? items.length + ' items' : 'empty'}, ${driver}`
    + `, hands ${status.actions.minute}/${status.actions.perMinute} a minute`;
  return [head, ...items.map(s => '  ' + s)];
}

/** Units of one name within 8 tiles of the first of them, as "3 Guards ~40,50 [301,302,303]". */
function clusters(units) {
  const cs = [];
  for (const u of units) {
    const c = cs.find(c => c.name === u.name && Math.abs(c.tx - u.tx) <= 8 && Math.abs(c.ty - u.ty) <= 8);
    if (c) c.ids.push(u.id); else cs.push({ name: u.name, tx: u.tx, ty: u.ty, ids: [u.id] });
  }
  return cs.map(c => `${c.ids.length} ${c.name}${c.ids.length > 1 && !c.name.endsWith('s') ? 's' : ''} ~${c.tx},${c.ty} [${c.ids.join(',')}]`);
}

/** The header as lines (its plan is told by `planLines`). */
export function headerLines(h) {
  const out = [];
  out.push(`you: ${h.people}, ${h.money} ${h.gold} (+${h.income} last minute), places ${h.places}, workers ${h.workers},`
    + ` army ${h.army}, map ${h.map.w}x${h.map.h} tiles`);
  if (h.research?.length) out.push('research: ' + h.research.join(', '));
  out.push('starts: ' + h.starts.map(s => `${s.who === 'you' ? 'you' : `${s.who} seat ${s.seat}`} ${s.people} ${s.tx},${s.ty}`).join('; '));
  if (h.landmarks.length) out.push('landmarks: ' + h.landmarks.map(l => `${l.name} ${l.tx},${l.ty}`).join('; '));
  const supply = h.buildings.filter(b => b.name === SUPPLY[h.people] && b.done);
  out.push('buildings: ' + h.buildings.filter(b => !supply.includes(b)).map(b => `#${b.id} ${b.name} ${b.tx},${b.ty}`
    + (b.done ? (b.queue ? ` (queue ${b.queue})` : '') : ` (building${b.progress !== undefined ? ' ' + Math.round(b.progress * 100) + '%' : ''})`))
    .concat(supply.length ? [`${supply.length} ${SUPPLY[h.people]}${supply.length > 1 ? 's' : ''}`] : []).join('; '));
  // mines, nearest by walk first: the role mines and the nearest others (role, tile, walk from your start, gold as
  // last seen, your workers there), and how many more lie farther
  const byWalk = [...h.mines].sort((a, b) => a.walk - b.walk || a.id - b.id);
  // every mine on the enemy's half (nearer an enemy start than ours), and our nearest others
  const me = h.starts.find(x => x.who === 'you'), foes = h.starts.filter(x => x.who === 'enemy');
  const d2 = (m, x) => (m.tx - x.tx) ** 2 + (m.ty - x.ty) ** 2;
  const theirs = (m) => me && foes.some(f => d2(m, f) < d2(m, me));
  const near = byWalk.filter(m => !m.role && !theirs(m)).slice(0, NEAR_MINES);
  const mines = byWalk.filter(m => m.role || near.includes(m) || m.workers || theirs(m));
  const more = h.mines.length - mines.length;
  out.push('mines (walk from you): ' + mines.map(m => `#${m.id}${m.role ? ' ' + m.role : ''} ${m.tx},${m.ty} w${m.walk}`
    + (m.gold === null && !m.workers ? '' : ` (${[m.gold === null ? null : m.gold + ' gold', m.workers ? m.workers + ' workers' : null]
      .filter(Boolean).join(', ')})`)).join('; ') + (more ? `; +${more} more on our side` : ''));
  const eu = h.enemy.units, eb = h.enemy.buildings;
  if (eu.length) out.push('enemy units in sight: ' + clusters(eu).join('; '));
  const ea = h.enemy.army;
  if (ea) out.push(enemyArmyLine(ea));
  if (eb.length) {
    out.push('enemy buildings: ' + eb.map(b => `#${b.id} ${b.name} ${b.tx},${b.ty}`
      + (b.done ? '' : ' (unfinished)') + (b.seen === 'now' ? '' : ` (seen ${b.seen})`)).join('; '));
  }
  const groups = Object.entries(h.groups);
  // (labels, not ids: edits take "home" and "g1")
  out.push('groups: ' + (groups.length ? groups.map(([n, g]) => `${n} ${g.what} at ${g.at}`
    + (g.idle === g.units.length ? ', idle' : g.idle ? `, ${g.idle} idle` : '')).join('; ') : 'none'));
  // sites: one per kind, three for the headquarters, the supply building and the main production building
  const three = KEY_SITES[h.people] ?? [];
  const sites = Object.entries(h.sites).map(([k, l]) => [k, three.includes(k) ? l : l.slice(0, 1)]);
  if (sites.length) out.push('sites: ' + sites.map(([k, l]) => `${k} ${l.map(x => `${x.tx},${x.ty}`).join(' ')}`).join(' | '));
  return out;
}

/** The stream's ranked lines (not the `.` state lines: the header says the same). A line is the stream's object
 *  (`{rank, line, enemies?}`) or its text alone ("3:42 !! lost: ..."). */
export function streamLines(lines) {
  const rank = (l) => (typeof l === 'string' ? /^\d+:\d\d (\S+)/.exec(l)?.[1] : l.rank);
  return lines.filter(l => rank(l) !== '.')
    .map(l => (typeof l === 'string' ? l : l.line + (l.enemies?.length ? ` [enemy ids ${l.enemies.join(',')}]` : '')));
}

/** One patch's report: "#3 ok", "cancel #2 refused: No item #2", "line 4 error: ...". */
export function patchLine(p, i) {
  const what = p.label ?? `line ${i + 1}`;
  if (p.say !== undefined) return `said: ${p.say}`;
  if (p.error) return `${what} error: ${p.error}`;
  return p.refused ? `${what} refused: ${p.refused}` : `${what} ok`;
}

