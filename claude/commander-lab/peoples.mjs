// Same exported Rust tables and player-facing roles as tools/docs/data.mjs.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILDINGS, FACTIONS, RADIO, UNITS, UPGRADES } from '../../src/engine/constants.js';

const notes = JSON.parse(readFileSync(new URL('peoples-notes.json', import.meta.url), 'utf8'));

function needs(def) {
  const chain = new Set();
  for (let key = def.req; key; key = BUILDINGS[key].req) {
    if (chain.has(key)) throw new Error(`Cyclic building requirement: ${key}`);
    chain.add(key);
  }
  const names = [...chain].reverse().map(key => BUILDINGS[key].name);
  return names.length ? ' needs ' + names.join('→') : '';
}

function weaponStats(w) {
  if (!w) return 'unarmed';
  const range = w.minRange ? `${w.minRange}–${w.range}` : w.range;
  return `${w.dmg}/${w.dmgAir}@${range}${w.splash ? ' splash' : ''}${w.siege ? ' when deployed' : ''}`;
}

function unitLine(key, note) {
  const u = UNITS[key];
  const role = u.what || (u.mend ? 'Mends allies' : u.heal ? 'Heals infantry' : 'Support');
  return `${u.name} ${u.cost[0]}/${u.supply} ${u.hp}/${u.armor} ${weaponStats(u.weapon)}${needs(u)}. ${u.air ? 'Flying. ' : ''}${note || role + '.'}`;
}

function buildingLine(key) {
  const b = BUILDINGS[key];
  const details = [
    b.supply && `+${b.supply} places`,
    b.weapon && weaponStats(b.weapon),
    b.researches.length && 'research ' + b.researches.map(k => UPGRADES[k].name + needs(UPGRADES[k])).join(', '),
    b.pays && 'income',
    b.perHq && `${b.perHq}/HQ`,
    RADIO.wide.has(key) && 'map-wide signal',
  ].filter(Boolean);
  return [`${b.name} ${b.cost[0]} ${b.hp}/${b.armor}${needs(b)}`, ...details].join(', ');
}

export function renderPeoples(overlay = notes) {
  for (const key of Object.keys(overlay)) {
    if (!Object.hasOwn(UNITS, key) && !Object.hasOwn(BUILDINGS, key)) throw new Error(`Unknown Peoples note: ${key}`);
  }
  const lines = [
    'Buildings train indented units. Read cost (units: cost/places), HP/armor, ground/air damage@range (tiles). Zero damage means cannot hit. Subtract armor per hit, minimum 1.',
  ];
  for (const f of Object.values(FACTIONS)) {
    lines.push('', `**${f.name}** (${f.money})`, '```');
    const buildings = new Set([f.hq, ...f.buildBasic, ...f.buildAdvanced]);
    const listed = new Set();
    for (const key of buildings) {
      lines.push(buildingLine(key) + (overlay[key] ? ' ' + overlay[key] : ''));
      for (const u of BUILDINGS[key].trains) {
        if (listed.has(u)) lines.push(`  Also trains ${UNITS[u].name}`);
        else lines.push('  ' + unitLine(u, overlay[u]));
        listed.add(u);
      }
    }
    // (units no building trains, such as the retained healers, are left out: the commander can't make them)
    lines.push('```');
  }
  return lines.join('\n');
}

export function withPeoples(prompt) {
  const begin = '<!-- peoples:begin -->', end = '<!-- peoples:end -->';
  const parts = prompt.split(begin);
  const tail = parts[1]?.split(end);
  if (parts.length !== 2 || tail?.length !== 2 || parts[0].includes(end)) throw new Error('Expected one Peoples marker pair');
  return parts[0] + begin + '\n' + renderPeoples() + '\n' + end + tail[1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = new URL('PROMPT.md', import.meta.url);
  writeFileSync(path, withPeoples(readFileSync(path, 'utf8')));
}
