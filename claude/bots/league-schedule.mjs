// A pipe bot always controls seat 0, including when Expedition faces the Kingdom computer.
export function scheduleLeague({kingdom, expedition, maps, games, seedStart, settings, computer, mirror}) {
  if (mirror !== undefined && !['kingdom','expedition','both'].includes(mirror)) {
    throw Error('Expected --mirror kingdom, expedition or both');
  }
  for (const [side,entries] of Object.entries({kingdom,expedition})) {
    if (!entries.length && (!mirror || mirror === 'both' || mirror === side)) throw Error('Supply --' + side + ' entrants');
  }
  if (computer !== undefined && !['easy','medium','hard'].includes(computer)) throw Error('Unknown computer level');

  const jobs = [];
  const starts = mirror ? [false,true] : [false];
  function pair(first, second) {
    const players = [first,second].map(({label,side,cmd}) => ({entrant:label,side,computer:!cmd}));
    const samePeople = first.side === second.side;
    for (const map of maps) {
      for (let i = 0; i < games; i++) {
        const seed = (seedStart + i) >>> 0;
        for (const swapStarts of starts) {
          jobs.push({command:first.cmd, opponent:second.cmd, players, map, seed,
            settings:{...settings, faction:first.side, mirror:samePeople, vs:computer, swapStarts}});
        }
      }
    }
  }
  const rosters = {
    kingdom:kingdom.map(entry => ({...entry,side:'kingdom'})),
    expedition:expedition.map(entry => ({...entry,side:'expedition'}))
  };
  for (const k of rosters.kingdom) for (const e of rosters.expedition) pair(k,e);
  for (const [side,entries] of Object.entries(rosters)) {
    if (mirror === side || mirror === 'both') {
      for (const [i,first] of entries.entries()) {
        for (const second of entries.slice(i)) pair(first,second);
      }
    }
    if (computer) {
      const ai = {label:'Computer (' + computer + ')', side:side === 'kingdom' ? 'expedition' : 'kingdom'};
      for (const bot of entries) pair(bot,ai);
    }
  }
  return jobs;
}
