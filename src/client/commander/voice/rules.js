// The rules the voice answers from (the details tool's `rules` topic): the game's own tables (constants.js UNITS,
// BUILDINGS, UPGRADES, FACTIONS: names, costs, requirements, limits, build times and the descriptions players read) as
// one short line per unit, building and research, per people. Only what the tables say: a description names no other
// unit (constants.js, Stelian, 2026-11-11), and nothing here adds a matchup. Pure: the page passes its tables in.
import { gameName } from './lang.js';

const word = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const an = (s) => /^[aeiou]/i.test(s) ? `an ${s}` : `a ${s}`;
const stop = (s) => s && !/[.!?]$/.test(s) ? s + '.' : s;
/** A description as players read it, without its "Needs a X." (the line says the requirement already). */
const descOf = (d) => d ? ' ' + stop(d.replace(/\s*Needs an? [^.:]+\./g, '').trim()) : '';

/** A unit's weapon in a few words, from its numbers: what it hits and how far, never what it beats. */
function weaponOf(w) {
  if (!w || (!w.dmg && !w.dmgAir)) return 'unarmed';
  const hits = w.dmg && w.dmgAir ? 'hits ground and air' : w.dmg ? 'ground only' : 'air only';
  const reach = w.melee ? 'up close' : `range ${w.range}`;
  return `damage ${w.dmg || w.dmgAir}, ${reach}, ${hits}${w.splash ? ', splash' : ''}`;
}

/**
 * The rules of each people: `{[people name]: {money, lines: [{names: [lowercase names], text}]}}`.
 * `tables`: {units, buildings, upgrades, factions} as constants.js exports them (UNITS, BUILDINGS, UPGRADES, FACTIONS).
 */
export function rulesBook({ units, buildings, upgrades, factions }) {
  const book = {};
  for (const f of Object.values(factions ?? {})) {
    const money = f.money, supply = f.grid ? 'grid' : 'population';
    const hq = buildings[f.hq]?.name ?? 'base';
    const kinds = [f.hq, ...f.buildBasic, ...f.buildAdvanced].filter((k, i, a) => buildings[k] && a.indexOf(k) === i);
    const lines = [];
    const trainedAt = (u) => kinds.filter(k => buildings[k].trains?.includes(u)).map(k => buildings[k].name);
    for (const k of kinds) {
      const b = buildings[k];
      const parts = [`${b.name}: ${b.cost[0]} ${money}, built in ${b.build} s`];
      if (b.req && buildings[b.req]) parts.push(`needs ${an(buildings[b.req].name)}`);
      if (b.perHq) parts.push(`at most ${b.perHq} per finished ${hq}, sites going up included`);
      if (b.single) parts.push('only one per side');
      if (b.supply) parts.push(`+${b.supply} ${supply}`);
      if (b.trains?.length) parts.push(`${k === f.hq ? 'trains' : 'makes'} ${b.trains.map(u => units[u]?.name).filter(Boolean).join(', ')}`);
      if (b.researches?.length) parts.push(`researches ${b.researches.map(r => upgrades[r]?.name).filter(Boolean).join(', ')}`);
      lines.push({ names: [b.name, b.short].filter(Boolean).map(s => s.toLowerCase()), text: stop(parts.join('; ')) + descOf(b.desc) });
    }
    const unitKeys = kinds.flatMap(k => buildings[k].trains ?? []).filter((u, i, a) => units[u] && a.indexOf(u) === i);
    for (const k of unitKeys) {
      const u = units[k];
      const at = trainedAt(k);
      const parts = [`${u.name}: ${u.cost[0]} ${money}, ${u.supply} ${supply}, ${u.build} s${at.length ? ` at ${an(at[0])}` : ''}`];
      if (u.req && buildings[u.req]) parts.push(`needs ${an(buildings[u.req].name)}`);
      if (u.capital) parts.push('a capital unit');
      parts.push(`${u.hp} health, armor ${u.armor}, ${weaponOf(u.weapon)}${u.air ? ', flies' : ''}`);
      lines.push({ names: [u.name, u.short].filter(Boolean).map(s => s.toLowerCase()), text: stop(parts.join('; ')) + descOf(u.desc) });
    }
    const upKeys = kinds.flatMap(k => buildings[k].researches ?? []).filter((r, i, a) => upgrades[r] && a.indexOf(r) === i);
    for (const k of upKeys) {
      const up = upgrades[k], where = kinds.find(b => buildings[b].researches?.includes(k));
      const costs = (up.cost ?? []).map(c => c[0]).join('/'), times = (up.time ?? []).join('/');
      const levels = up.levels > 1 ? `${word(up.levels, 'level')}, ${costs} ${money}, ${times} s` : `${costs} ${money}, ${times} s`;
      lines.push({ names: [up.name.toLowerCase()],
        text: stop(`${up.name} (research at ${an(buildings[where].name)}): ${levels}`) + descOf(up.desc) });
    }
    book[f.name] = { money, lines };
  }
  return book;
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const singular = (s) => s.replace(/ies$/, 'y').replace(/(?<!s)s$/, '');

/** The lines that name `about` (a unit, building or research, as said: "wind turbines", "the Portal"). */
function linesAbout(lines, about) {
  // (a Romanian name read as the game's: "turbine eoliene", "cavaleri")
  const a = norm(gameName(String(about).replace(/^\s*(a|an|the|o|un)\s+/i, ''))).replace(/^(a|an|the) /, '');
  if (!a) return [];
  const forms = [a, singular(a), a.split(' ').map(singular).join(' ')];
  // (the line's own name first; then any line that names it: "Wind turbine" also finds what the Data center limits)
  const own = lines.filter(l => l.names.some(n => forms.includes(n)));
  if (own.length) return own;
  return lines.filter(l => l.names.some(n => forms.some(f => f.length >= 4 && (n.includes(f) || f.includes(n)))));
}

/**
 * The rules answer: about one unit, building or research when `about` names one (ours first, then theirs), else
 * every line of our people. `people`: our people's name ("Kingdom", "Expedition"); without it, the one whose money is
 * `money`.
 */
export function rulesAnswer(book, { about = '', people = null, money = null } = {}) {
  const names = Object.keys(book ?? {});
  if (!names.length) return { error: 'the rules are not loaded' };
  const ours = people && book[people] ? people : names.find(n => book[n].money === money) ?? names[0];
  const order = [ours, ...names.filter(n => n !== ours)];
  if (about) {
    for (const p of order) {
      const hit = linesAbout(book[p].lines, about);
      // (the enemy's too: the player may ask what theirs cost or do; the answer says whose it is)
      if (hit.length) return { answer: (p === ours ? '' : `The enemy's (the ${p}), answer it: `) + hit.slice(0, 4).map(l => l.text).join(' ') };
    }
    return { answer: `No unit, building or research called "${about}". Ours: ${book[ours].lines.map(l => l.text.split(':')[0]).join(', ')}.` };
  }
  return { answer: `The ${ours}: ` + book[ours].lines.map(l => l.text).join(' ') };
}
