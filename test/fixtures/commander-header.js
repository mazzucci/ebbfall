// A commander header (ARCHITECTURE.md "Commander": `commanderHeader()`) for a Kingdom seat at 0:00 on a 128 map, small
// and made up: enough for the mock's opener and the turn text (test/commander-relay.test.js, test/site-commander.test.js).
export const HEADER = {
  seat: 0, at: '0:00', tick: 0, people: 'Kingdom', money: 'gold', gold: 500, places: '5/12', income: 0, workers: 5, army: 0,
  research: [], map: { w: 128, h: 128 },
  starts: [{ seat: 0, who: 'you', people: 'Kingdom', tx: 20, ty: 20 }, { seat: 1, who: 'enemy', people: 'Expedition', tx: 100, ty: 100 }],
  landmarks: [{ name: 'your main base', tx: 20, ty: 20 }],
  mines: [{ id: 7, role: 'your main', at: 'x', tx: 24, ty: 18, walk: 6, gold: 5000 }, { id: 8, role: 'your natural', at: 'x', tx: 40, ty: 30, walk: 25, gold: 5000 },
    { id: 9, role: 'their main', at: 'x', tx: 104, ty: 108, walk: 120, gold: null }, { id: 10, role: 'their natural', at: 'x', tx: 88, ty: 96, walk: 100, gold: null }],
  buildings: [{ id: 1, name: 'Castle', tx: 18, ty: 18, done: true, queue: 0 }],
  enemy: { units: [], buildings: [], army: null }, groups: {},
  sites: { Cottage: [{ tx: 26, ty: 22, at: 'x' }], Barracks: [{ tx: 30, ty: 24, at: 'x' }, { tx: 14, ty: 26, at: 'x' }] },
  plan: { on: true, driver: 'commander', paused: false, items: [], actions: { minute: 0, second: 0, perMinute: 150 } },
};
