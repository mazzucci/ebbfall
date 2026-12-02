// Survey counts use non-faulted games. For a bot's rate each occupied seat is one appearance,
// so a decided self-match contributes one win in two appearances to its diagonal.
import { SIZES } from '../../src/client/maps.js';

const sides = ['kingdom','expedition'];
const rate = (wins,played) => played ? wins / played : null;

function score(wins,played) {
  return {wins,played,rate:rate(wins,played)};
}

function withInterval(wins,played) {
  const result = score(wins,played);
  if (!played) return {...result,interval:null};
  // Wilson score interval, as in crates/endfall-lab/src/stats.rs.
  const z = 1.959963984540054, p = result.rate, z2 = z*z;
  const center = wins + z2/2;
  const half = z * Math.sqrt(played*p*(1-p) + z2/4);
  return {...result,interval:[Math.max(0,(center-half)/(played+z2)),Math.min(1,(center+half)/(played+z2))]};
}

function countAppearance(counts,key,won) {
  if (!counts.has(key)) counts.set(key,{wins:0,played:0});
  const tally = counts.get(key);
  tally.wins += Number(won);
  tally.played++;
}

function mirrorGrid(map,side,matches) {
  const opponents = new Map();
  for (const m of matches) {
    for (const [seat,{entrant}] of m.players.entries()) {
      if (!opponents.has(entrant)) opponents.set(entrant,new Map());
      if (m.result !== 'fault') countAppearance(opponents.get(entrant),m.players[1-seat].entrant,m.winnerSeat === seat);
    }
  }
  const bots = [...opponents.keys()];
  const rows = bots.map(entrant => {
    const cells = bots.map(other => {
      const {wins,played} = opponents.get(entrant).get(other) ?? {wins:0,played:0};
      return score(wins,played);
    });
    const wins = cells.reduce((n,c) => n+c.wins,0);
    const played = cells.reduce((n,c) => n+c.played,0);
    return {entrant,overall:score(wins,played),cells};
  });
  return {map,side,bots,rows};
}

function summarizeMap(map,matches) {
  const played = matches.filter(m => m.result !== 'fault');
  const cross = played.filter(m => !m.mirror);
  const lengths = played.map(m => m.tick).sort((a,b) => a-b);
  const mid = (lengths.length - 1) / 2;
  const medianTicks = lengths.length ? (lengths[Math.floor(mid)] + lengths[Math.ceil(mid)])/2 : null;

  const field = {kingdom:new Map(),expedition:new Map()};
  for (const m of played) {
    if (m.players.some(p => p.computer)) continue;
    for (const [seat,p] of m.players.entries()) countAppearance(field[p.side],p.entrant,seat === m.winnerSeat);
  }
  const diversity = {};
  for (const side of sides) {
    diversity[side] = [...field[side].values()].filter(c => c.wins/c.played >= 0.4).length;
  }
  const crossRate = side => withInterval(cross.filter(m => m.winner === side).length,cross.length);
  return {map,played:played.length,kingdom:crossRate('kingdom'),expedition:crossRate('expedition'),medianTicks,
    timeoutShare:rate(played.filter(m => m.result === 'capped').length,played.length),diversity};
}

export function surveyTables(matches) {
  const mapSummary = [], mirrors = [], fairness = [];
  for (const [map,all] of Map.groupBy(matches,m => m.map)) {
    mapSummary.push(summarizeMap(map,all));
    const samePeople = all.filter(m => m.mirror);
    if (!samePeople.length) continue;
    const starts = new Map();
    for (const m of samePeople) {
      if (m.result === 'fault') continue;
      for (const [seat,start] of m.starts.entries()) countAppearance(starts,start,seat === m.winnerSeat);
    }
    const count = SIZES.find(m => m.size === samePeople[0].size).seats;
    for (let start = 0; start < count; start++) {
      const {wins,played} = starts.get(start) ?? {wins:0,played:0};
      fairness.push({map,start,...withInterval(wins,played)});
    }
    for (const [side,games] of Map.groupBy(samePeople,m => m.seat0)) mirrors.push(mirrorGrid(map,side,games));
  }
  return {mapSummary,mirrors,fairness};
}
