// The details tool's answers: what the voice model pulls when it needs facts (the game pushes only headlines). Each
// answer is a few short sentences built from the commander header (`commanderHeader()`) and the plan status
// (`planStatus()`), so it sees only what the header sees: the seat's own sight and memory. Places in words, never ids
// or tiles (places.js: the model quotes what it reads, and a player reads places, not numbers). Pure.

import { rulesAnswer } from './rules.js';
import { minePhrase, tilePhrase } from './places.js';

export const TOPICS = ['workers', 'army', 'enemy', 'sites', 'buildings', 'income', 'plan', 'mines', 'rules'];

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const d2 = (a, b) => (a.tx - b.tx) ** 2 + (a.ty - b.ty) ** 2;
const plural = (n, w) => `${n} ${w}${n === 1 || w.endsWith('s') ? '' : 's'}`;

/** A place the model names: a mine role ("their natural"), a landmark ("your main base"), "tx,ty" or [tx, ty]. */
export function placeOf(h, near) {
  if (near === undefined || near === null || near === '') return null;
  // (tiles taken, but named in words: an answer never says them back)
  const tiled = (tx, ty) => ({ tx, ty, name: (tilePhrase(h, tx, ty) ?? 'there').replace(/^near /, '') });
  if (Array.isArray(near) && near.length === 2) return tiled(Number(near[0]), Number(near[1]));
  const s = String(near);
  const m = /^\s*(\d+)\s*,\s*(\d+)\s*$/.exec(s);
  if (m) return tiled(Number(m[1]), Number(m[2]));
  // (a mine as the answers name it: "the east mine", "your natural mine")
  const said = h.mines.find(x => norm(minePhrase(h, x)) === norm(s) || norm(minePhrase(h, x)) === norm('the ' + s));
  if (said) return { tx: said.tx, ty: said.ty, name: minePhrase(h, said) };
  // ("their main base" is their main)
  const mine = h.mines.find(x => x.role && (norm(x.role) === norm(s) || norm(x.role) === norm(s).replace(/base$/, '')));
  if (mine) return { tx: mine.tx, ty: mine.ty, name: mine.role };
  const mark = h.landmarks.find(l => norm(l.name) === norm(s) || norm(l.name).includes(norm(s)));
  if (mark) return { tx: mark.tx, ty: mark.ty, name: mark.name };
  return undefined;
}

const home = (h) => h.landmarks.find(l => l.name === 'your main base') ?? h.starts.find(s => s.who === 'you');

/** Units of one name within 8 tiles of the first, as "3 Sellswords near the east mine". */
function clusters(h, units, max = 6) {
  const cs = [];
  for (const u of units) {
    const c = cs.find(c => c.name === u.name && Math.abs(c.tx - u.tx) <= 8 && Math.abs(c.ty - u.ty) <= 8);
    if (c) c.ids.push(u.id); else cs.push({ name: u.name, tx: u.tx, ty: u.ty, ids: [u.id] });
  }
  const out = cs.slice(0, max).map(c => `${plural(c.ids.length, c.name)} ${tilePhrase(h, c.tx, c.ty) ?? 'in sight'}`);
  if (cs.length > max) out.push(`${cs.length - max} more groups`);
  return out;
}

const answers = {
  workers(h) {
    const at = h.mines.filter(m => m.workers).map(m => `${m.workers} at ${minePhrase(h, m)}`);
    const mining = h.mines.reduce((n, m) => n + (m.workers ?? 0), 0);
    const other = h.workers - mining;
    return `${plural(h.workers, 'worker')}. ${at.length ? 'Mining: ' + at.join(', ') + '.' : 'None mining.'}`
      + (other > 0 ? ` ${other} building, walking or idle.` : '');
  },
  army(h) {
    const gs = Object.values(h.groups).map((g) => `${g.what} at ${g.at}, `
      + (g.idle === g.units.length ? 'idle' : g.idle ? `${g.idle} idle` : 'busy'));
    return `Army ${h.army}. ${gs.length ? 'In groups: ' + gs.join('; ') + '.' : 'No army groups.'}`;
  },
  enemy(h, _s, near) {
    const out = [];
    const a = h.enemy.army;
    // (the header's enemy army: count 0 with seen and age null until one is seen; `age` seconds since, `peak` the largest)
    if (a && a.count > 0 && a.seen) {
      const kinds = Object.entries(a.units ?? {}).map(([k, n]) => plural(n, k)).join(', ');
      const when = a.seen === h.at || a.age === 0 ? 'now' : Number.isFinite(a.age) ? `${a.age} s ago` : 'at ' + a.seen;
      out.push(`Their largest army lately: ${a.count} (${kinds}) at ${a.at}, seen ${when}, worth ${a.value} gold.`
        + (a.peak && a.peak.count > a.count ? ` The largest seen: ${a.peak.count}.` : ''));
    } else out.push('No enemy army seen yet.');
    if (a?.production && Object.keys(a.production).length) {
      out.push(`Their army buildings we know: ${Object.entries(a.production).map(([k, n]) => `${n} ${k}`).join(', ')}.`);
    }
    const within = (x) => !near || d2(x, near) <= 20 * 20;
    const units = h.enemy.units.filter(within);
    out.push(units.length ? `In sight${near ? ' near ' + near.name : ''}: ${clusters(h, units).join('; ')}.` : `No enemy units in sight${near ? ' near ' + near.name : ''}.`);
    const bs = h.enemy.buildings.filter(within).sort((x, y) => d2(x, near ?? home(h)) - d2(y, near ?? home(h)));
    if (bs.length) {
      out.push(`Their buildings we know${near ? ' near ' + near.name : ''}, nearest first: ` + bs.slice(0, 6).map(b => `${b.name} ${tilePhrase(h, b.tx, b.ty) ?? ''}`.trim()
        + (b.done ? '' : ' unfinished') + (b.seen === 'now' ? '' : ` seen ${b.seen}`)).join('; ') + (bs.length > 6 ? `; ${bs.length - 6} more` : '') + '.');
    } else out.push('No enemy buildings known' + (near ? ' near ' + near.name : '') + '.');
    return out.join(' ');
  },
  sites(h, _s, near, kind) {
    const from = near ?? home(h);
    const entries = Object.entries(h.sites);
    if (kind) {
      const e = entries.find(([k]) => norm(k) === norm(kind) || norm(k) + 's' === norm(kind));
      if (!e) return `No sites for "${kind}" now. Kinds we can build: ${entries.map(([k]) => k).join(', ') || 'none'}.`;
      const list = [...e[1]].sort((a, b) => d2(a, from) - d2(b, from)).slice(0, 3);
      return `${e[0]} sites nearest ${near ? near.name : 'your main base'}: ${list.map(s => s.at ?? tilePhrase(h, s.tx, s.ty)).join('; ')}.`;
    }
    return `Free sites, one per kind, nearest ${near ? near.name : 'your main base'}: ` + entries.map(([k, l]) => {
      const s = [...l].sort((a, b) => d2(a, from) - d2(b, from))[0];
      return `${k} ${s.at ?? tilePhrase(h, s.tx, s.ty)}`;
    }).join('; ') + '.';
  },
  buildings(h) {
    const byName = new Map();
    for (const b of h.buildings) byName.set(b.name, [...(byName.get(b.name) ?? []), b]);
    const parts = [...byName].map(([name, bs]) => {
      if (bs.length > 3 && bs.every(b => b.done && !b.queue)) return plural(bs.length, name);
      return bs.map(b => `${name} ${tilePhrase(h, b.tx, b.ty) ?? ''}`.trim() + (b.done ? (b.queue ? `, ${b.queue} queued` : '')
        : `, building${b.progress !== undefined ? ' ' + Math.round(b.progress * 100) + '%' : ''}`)).join('; ');
    });
    return parts.length ? `Our buildings: ${parts.join('; ')}.` : 'We have no buildings.';
  },
  income(h) {
    const money = h.money === 'gold' ? 'gold' : 'energy';
    return `${h.gold} ${money}, ${h.income} mined in the last minute. Places ${h.places}. ${plural(h.workers, 'worker')}, army ${h.army}.`
      + (h.research?.length ? ` Research: ${h.research.join(', ')}.` : '');
  },
  plan(h, s) {
    if (!s?.on) return 'Nothing planned: I am off for this game.';
    // (an item's tiles as places: "build Barracks 9,4" -> "build Barracks near your main base"; no item ids)
    const words = (t) => String(t ?? '').replace(/(?:\bat\s+)?\b(\d{1,3}),\s?(\d{1,3})\b/g, (m, x, y) => tilePhrase(h, Number(x), Number(y)) ?? 'somewhere');
    const items = s.items.slice(0, 12).map(it => `${words(it.what)}: ${it.state}${it.reason ? ', ' + words(it.reason) : ''}`);
    const who = s.driver === 'player' ? 'The player drives; your items wait.' : 'You drive.';
    return `${s.paused ? 'Plan paused. ' : ''}${who} ${items.length ? `${s.items.length} items: ${items.join('; ')}` : 'The plan is empty'}`
      + `${s.items.length > 12 ? '; ...' : ''}. Hands ${s.actions.minute} of ${s.actions.perMinute} this minute.`;
  },
  mines(h, _s, near) {
    const list = near ? [...h.mines].sort((a, b) => d2(a, near) - d2(b, near)).slice(0, 4)
      : [...h.mines].sort((a, b) => a.walk - b.walk).filter((m, i) => m.role || m.workers || i < 4);
    return 'Mines: ' + list.map(m => `${minePhrase(h, m)} (${m.at}), walk ${m.walk}, `
      + (m.gold === null ? 'not seen yet' : `${m.gold} gold`) + (m.workers ? `, ${m.workers} workers` : '')).join('; ') + '.';
  },
};

/** The details tool: `{topic, near?, kind?, about?}` against the header and plan status, as `{answer}` or `{error}`.
 *  `rules`: the rules book (rules.js `rulesBook`, from the page's tables) for the `rules` topic. */
export function details(args, header, status, rules = null) {
  const topic = String(args?.topic ?? '').toLowerCase();
  if (!TOPICS.includes(topic)) return { error: `topic: one of ${TOPICS.join(', ')}` };
  // (the game's rules: from its tables, with or without a game; our people by the header's money)
  if (topic === 'rules') return rulesAnswer(rules, { about: typeof args.about === 'string' ? args.about : '', money: header?.money ?? null });
  if (!header) return { error: 'no game yet' };
  const near = placeOf(header, args.near);
  if (near === undefined) {
    const names = [...header.mines.filter(m => m.role).map(m => m.role), ...header.landmarks.map(l => l.name)];
    return { error: `near: "${args.near}" is not a place I know (${names.join(', ')}, or "tx,ty")` };
  }
  return { answer: answers[topic](header, status, near, args.kind) };
}
