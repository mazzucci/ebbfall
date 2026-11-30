// Report from authoritative match results. The first bot is seat 0 even when it plays Expedition.
import { effectiveApm } from './profile.mjs';

const buckets = ['Under 10 min','10 to 18 min','Over 18 min'];
const sides = ['kingdom','expedition'];
function row(labels) {
  return {...labels,games:0,kingdomWins:0,expeditionWins:0,capped:0,faults:0};
}
function add(r,m) {
  r.games++;
  if (m.result === 'fault') r.faults++;
  else if (m.result === 'capped') r.capped++;
  else r[m.winner + 'Wins']++;
}
function finish(r,threshold) {
  const played = r.games - r.faults;
  for (const side of sides) r[side+'Rate'] = played ? r[side+'Wins']/played : null;
  if (threshold) r.flag = sides.find(side => r[side+'Rate'] > threshold) ?? null;
  return r;
}
function group(rows,labels) {
  const key = JSON.stringify(labels);
  if (!rows.has(key)) rows.set(key,row(labels));
  return rows.get(key);
}

export function standings(matches) {
  const pairs = new Map(), maps = new Map(), pairMaps = new Map();
  const lengths = buckets.map(length => row({length}));
  for (const m of matches) {
    const pairing = {kingdom:m.kingdom,expedition:m.expedition};
    add(group(pairs,pairing),m);
    add(group(pairMaps,{...pairing,map:m.map}),m);
    add(group(maps,{map:m.map}),m);
    const index = m.tick < 10*1800 ? 0 : m.tick <= 18*1800 ? 1 : 2;
    add(lengths[index],m);
  }
  return {pairings:Array.from(pairs.values(),r => finish(r,0.70)),
    maps:Array.from(maps.values(),r => finish(r)), pairMaps:Array.from(pairMaps.values(),r => finish(r)),
    lengths:lengths.map(r => finish(r,0.75))};
}

export function botTotals(matches) {
  const totals = new Map();
  for (const m of matches) {
    for (const seat of m.seats) {
      const side = seat.seat === 0 ? m.seat0 : 'expedition'; // Only Kingdom starts a two-bot league match.
      const entrant = m[side];
      const key = JSON.stringify([side,entrant]);
      if (!totals.has(key)) totals.set(key,{entrant,side,profile:seat.profile,games:0,ticks:0,drops:0,delayed:0,applied:0});
      const r = totals.get(key);
      r.games++;
      r.ticks += m.tick;
      r.drops += seat.drops;
      r.delayed += seat.delayed;
      r.applied += seat.applied;
    }
  }
  return Array.from(totals.values(),r => ({...r,effectiveApm:effectiveApm(r.applied,r.ticks)}));
}

export function markdown(report) {
  const text = ['# Ebbfall bot league','',
    `Profile ${report.profile}. ${report.gamesPerPairMap} game(s) per pairing per map, starting at seed ${report.seedStart}.`,'',
    'Rates divide wins by games played, including capped games. Faults are excluded. Pairings above 70% and length buckets above 75% are flagged.',''];
  const line = cells => '| ' + cells.map(c => String(c).replaceAll('|','\\|').replaceAll('\n',' ')).join(' | ') + ' |';
  function table(title,rows,labels,flag) {
    const headers = [...Object.values(labels),'Games','Kingdom wins','Expedition wins','Capped','Faults'];
    if (flag) headers.push('Flag');
    text.push('## '+title,'',line(headers),line(headers.map(() => '---')));
    for (const r of rows) {
      const cells = [...Object.keys(labels).map(k => r[k]),r.games];
      for (const side of sides) {
        const rate = r[side+'Rate'];
        cells.push(r[side+'Wins'] + (rate === null ? ' (—)' : ' ('+(rate*100).toFixed(1)+'%)'));
      }
      cells.push(r.capped,r.faults);
      if (flag) cells.push(r.flag ?? '—');
      text.push(line(cells));
    }
    text.push('');
  }
  const pair = {kingdom:'Kingdom',expedition:'Expedition'};
  table('Pairings',report.pairings,pair,true);
  table('Maps',report.maps,{map:'Map'});
  table('Pairings by map',report.pairMaps,{...pair,map:'Map'});
  table('Game lengths',report.lengths,{length:'Length'},true);
  text.push('## Bot actions','',line(['Bot','Side','Profile','Games','Dropped','Delayed','Applied','Effective APM']),
    line(Array(8).fill('---')));
  for (const r of report.bots) {
    text.push(line([r.entrant,r.side,r.profile,r.games,r.drops,r.delayed,r.applied,r.effectiveApm.toFixed(2)]));
  }
  return text.join('\n')+'\n';
}
