// End-to-end gameplay through the real UI in a headless browser (Chromium; ENDFALL_ENGINE=webkit or firefox runs the
// scenarios marked `engines: true` there). Run: npm run build && npm run test:e2e
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SEAT_COLORS, AIR_PUFF, DUST, HIT_DUST, hitLift, BLDG_DEATH, GRAY_SMOKE, HIT_LOOK, FIRE_SCALE } from '../../src/client/look.js';
import { encode } from '../../src/client/challenge.js';
import { openBoard, test, start, stop, newGame, until, browserContext, baseUrl, board, DESKTOP, PHONE, CDP_TOUCH, ENGINE, notIn, IPHONE } from './harness.mjs';

before(start);
after(stop);

const mine = (s, type) => s.units.filter(u => u.team === 0 && u.type === type);
const myBldg = (s, type) => s.bldgs.filter(b => b.team === 0 && b.type === type);
const coreOf = (s) => myBldg(s, 'core')[0];
/** The player's record on this device as stored (menu.js: [won, lost] per race and difficulty), not shown any more. */
const storedRecord = (page) => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('endfall.record')) || {}; } catch { return {}; } });

/** Build `type` through the UI next to the headquarters and wait until it is finished. Returns the building. (The
 *  Expedition: `{ hq: 'conflux', worker: 'lumen' }`.) */
async function buildAndFinish(d, hotkey, type, harvesterIndex = 0, { hq = 'core', worker = 'harvester' } = {}) {
  let s = await d.state();
  const core = myBldg(s, hq)[0], spot = await d.findSpot(type, { tx: core.tx + 1, ty: core.ty + 1 });
  assert.ok(spot, `room for a ${type}`);
  const h = mine(s, worker)[harvesterIndex];
  await d.buildWithUI(hotkey, type, spot.tx, spot.ty, h.id);
  s = await d.state();
  const b = s.bldgs.find(b => b.team === 0 && b.type === type && b.tx === spot.tx && b.ty === spot.ty);
  assert.ok(b, `${type} placed (toasts: ${(await d.toasts()).join(' | ')})`);
  assert.ok(await d.skipUntil((id) => endfall.G.bldgs.find(x => x.id === id)?.done, b.id, { seconds: 120 }), `${type} to finish within 120 s of game time (toasts: ${(await d.toasts()).join(' | ')})`);
  return b;
}

/** Send every idle worker of ours to the home mine through the UI (a new worker, or a builder by what it built, waits
 *  for an order: Stelian, Nov 12): each selected by a tap or click, then the mine tapped (phone) or right-clicked. */
async function sendIdleToMine(d) {
  const s = await d.state(), core = coreOf(s);
  const node = s.nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - core.x, a.y - core.y) - Math.hypot(b.x - core.x, b.y - core.y))[0];
  for (let i = 0; i < 12; i++) {
    const id = await d.eval(() => endfall.G.units.find(u => u.team === endfall.G.me && u.d.worker && u.task.t === 'idle')?.id);
    if (id == null) return;
    await d.clickEntity(id);
    if (!(await d.selection()).some(e => e.id === id)) continue; // (slipped from under the tap: tried again)
    if (d.touch) await d.clickWorld(node.x, node.y); else await d.rightClickWorld(node.x, node.y);
    await d.key('Escape');
  }
  assert.equal(await d.eval(() => endfall.G.units.filter(u => u.team === endfall.G.me && u.d.worker && u.task.t === 'idle').length), 0, 'no worker left idle');
}

/** The 128x128 maps the menus offer (src/client/maps.js), as their buttons read. */

test('a depot built through the UI finishes and raises supply', { engines: true }, async () => {
  const d = await newGame(DESKTOP);
  try {
    await d.grant(500, 0);
    await buildAndFinish(d, 'w', 'depot');
    assert.deepEqual((await d.state()).sup[1], 28); // (the Castle's 20 and the Cottage's 8)
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('every finished production building offers its unit, and pressing it trains one', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    await buildAndFinish(d, 'w', 'depot', 0); // supply for one of each
    const rax = await buildAndFinish(d, 'c', 'barracks', 0);
    const forge = await buildAndFinish(d, 'k', 'forge', 1);
    await buildAndFinish(d, 'o', 'turret', 2);
    await buildAndFinish(d, 'x', 'extractor', 3); // (the Stables need a Market)
    const airfield = await buildAndFinish(d, 'f', 'airfield', 3);
    const factory = await buildAndFinish(d, 's', 'factory', 0);
    // (the Kingdom's lists: Barracks, Blacksmith, Stables)
    for (const [b, label, unit] of [[coreOf(await d.state()), 'Villager', 'harvester'], [rax, 'Guard', 'trooper'], [rax, 'Archer', 'lancer'], [factory, 'Ballista', 'bastion'], [factory, 'Cannon', 'siegeTank'], [factory, 'Balloon', 'observer'], [airfield, 'Rider', 'rider'], [airfield, 'Knight', 'knight']]) {
      await d.clickEntity(b.id);
      const card = await d.card();
      const why = async () => JSON.stringify({ card, sel: await d.selection(), ui: await d.eval(() => [endfall.ui.mode, endfall.ui.place]), at: b, near: (await d.state()).units.filter(u => Math.hypot(u.x - b.x, u.y - b.y) < 70).map(u => [u.type, Math.round(u.x - b.x), Math.round(u.y - b.y)]) });
      assert.ok(card.some(c => c.label === label && c.enabled), `${b.type} offers ${label}: ${card.some(c => c.label === label) ? '' : await why()}`);
      const before = mine(await d.state(), unit).length;
      await d.pressCard(label);
      assert.equal((await d.state()).bldgs.find(x => x.id === b.id).queue[0], unit, `${label} queued`);
      await until(d, async () => mine(await d.state(), unit).length > before, { seconds: 90, what: `${label} to be trained` });
    }
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the Stables and their Knights come once a Blacksmith stands, and a balloon floats straight across the map', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    await buildAndFinish(d, 'c', 'barracks', 0);
    // (the arc: the Stables after the Blacksmith, the top tier's way serial; not on the Build card before it)
    const h = mine(await d.state(), 'harvester')[1];
    await d.clickEntity(h.id);
    await d.pressCard('Build'); await d.pressCard('Advanced');
    assert.ok(!(await d.card()).some(c => c.label === 'Stables'), `no Stables before a Blacksmith stands: ${JSON.stringify(await d.card())}`);
    await d.key('Escape'); await d.key('Escape'); await d.key('Escape');
    await buildAndFinish(d, 'k', 'forge', 2);
    const airfield = await buildAndFinish(d, 'f', 'airfield', 1);
    await d.clickEntity(airfield.id);
    const card = await d.card();
    assert.ok(card.some(c => c.label === 'Rider' && c.enabled), 'Rider available');
    await d.readyCard('Knight'); // (there at once: the Blacksmith stands)
    const factory = await buildAndFinish(d, 's', 'factory', 3);
    await d.clickEntity(factory.id);
    await d.pressCard('Balloon');
    const raider = await until(d, async () => mine(await d.state(), 'observer')[0], { seconds: 40, what: 'a balloon' });
    // Float it to the far side of the map: a flyer goes straight, so it covers ~1300 px in under 20 s at its slow pace.
    // (it may still be by the Blacksmith: a click there can take the building, so until it is the selection)
    for (let i = 0; i < 8 && !(await d.selection()).some(e => e.id === raider.id); i++) { await d.skip(1); await d.clickEntity(raider.id); }
    assert.ok((await d.selection()).some(e => e.id === raider.id), 'the balloon selected');
    // Straight across the map (through the center, wherever the bases are), over whatever rock lies between.
    const W = await d.eval(() => endfall.engine.WW), H = await d.eval(() => endfall.engine.WH);
    const dx = W / 2 - raider.x, dy = H / 2 - raider.y, len = Math.hypot(dx, dy) || 1; // 1300 px towards (and past) the center
    const target = { x: Math.round(raider.x + dx / len * 1300), y: Math.round(raider.y + dy / len * 1300) };
    await d.rightClickWorld(target.x, target.y);
    await d.skip(21);
    const now = (await d.state()).units.find(u => u.id === raider.id);
    assert.ok(Math.hypot(now.x - target.x, now.y - target.y) < 60, `balloon at ${Math.round(now.x)},${Math.round(now.y)}, target ${target.x},${target.y}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a building under construction shows its progress, and a stalled one can be resumed', async () => {
  const d = await newGame(DESKTOP);
  try {
    await d.grant(1000, 0);
    let s = await d.state();
    const core = coreOf(s), spot = await d.findSpot('depot', { tx: core.tx + 1, ty: core.ty + 1 });
    const h = mine(s, 'harvester')[0];
    await d.buildWithUI('w', 'depot', spot.tx, spot.ty, h.id);
    await d.skip(10);
    assert.ok(myBldg(await d.state(), 'depot')[0]?.progress > 0, 'construction started before we pull the builder away');
    // Pull the builder away: construction must stop and say so.
    await d.clickEntity(h.id);
    await d.rightClickWorld(core.x - 120, core.y - 120);
    s = await d.state();
    const depot = myBldg(s, 'depot')[0];
    await d.skip(8);
    const stalled = (await d.state()).bldgs.find(b => b.id === depot.id);
    assert.ok(!stalled.done && Math.abs(stalled.progress - depot.progress) < 1e-9, 'no builder, no progress');
    await d.key('Escape'); // (its builder let go: with a worker selected a click on a site is an order)
    await d.clickEntity(depot.id);
    assert.match(await d.hudText('#selSub', /Paused/), /Paused/, 'the panel says construction is paused');
    assert.ok((await d.card()).some(c => c.label === 'Resume'), 'a Resume button is offered');
    await d.pressCard('Resume');
    await until(d, async () => (await d.state()).bldgs.find(b => b.id === depot.id)?.done, { seconds: 60, what: 'the resumed depot to finish' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('an unfinished building can be cancelled for a 75% refund', async () => {
  const d = await newGame(DESKTOP);
  try {
    await d.grant(1000, 0);
    const s = await d.state(), core = coreOf(s), spot = await d.findSpot('barracks', { tx: core.tx + 1, ty: core.ty + 1 });
    await d.buildWithUI('c', 'barracks', spot.tx, spot.ty, mine(s, 'harvester')[0].id);
    const rax = myBldg(await d.state(), 'barracks')[0];
    assert.ok(rax && !rax.done, 'barracks under construction');
    const before = (await d.state()).res[0];
    await d.key('Escape'); // (its builder let go: with a worker selected a click on a site is an order)
    await d.clickEntity(rax.id);
    await d.pressCard('Cancel');
    const after = await d.state();
    assert.ok(!after.bldgs.some(b => b.id === rax.id), 'the site is gone');
    assert.ok(after.res[0] - before >= 112 && after.res[0] - before < 130, `refund ${after.res[0] - before} (75% of 150, plus any mining)`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('training shows progress, the queue and the time left in the panel', async () => {
  const d = await newGame(DESKTOP);
  try {
    await d.grant(1000, 0);
    const core = coreOf(await d.state());
    await d.clickEntity(core.id);
    await d.pressCard('Villager'); await d.pressCard('Villager');
    await d.skip(3);
    assert.match(await d.hudText('#selSub', /^Training$/), /Training/);
    assert.equal(await d.page.locator('#queue .qi').count(), 2);
    // Each slot shows the symbol of the button that queued it (what was pressed), not the sprite.
    assert.equal(await d.page.locator('#queue .qi svg.ico.gl').count(), 2, 'the Villager button\'s symbol in each slot');
    assert.equal(await d.page.locator('#queue img').count(), 0, 'no sprite in the queue');
    assert.equal(await d.page.locator('#queue .qi:first-of-type svg.ico.gl').innerHTML(), await d.page.locator('#cmd button', { hasText: 'Villager' }).first().locator('svg.ico.gl').innerHTML(), 'the same symbol as the train button');
    const w0 = await d.page.locator('#queue .prod i').evaluate(e => parseFloat(e.style.width));
    // The unit in training shows the seconds it still needs on its slot (a Villager: 18 s), and only that one.
    assert.equal(await d.page.locator('#queue .qi .left').count(), 1);
    const left = async () => +(await d.page.locator('#queue .qi:first-of-type .left').textContent()).replace(/s$/, '');
    await d.page.waitForFunction(() => /^\d+s$/.test(document.querySelector('#queue .qi .left')?.textContent), null, { timeout: 5000 });
    const t0 = await left();
    assert.ok(t0 >= 1 && t0 <= 18, `at most a Villager's 18 s left: ${t0}`);
    await d.skip(3); // (the panel redraws on the next frame: wait for it)
    await d.page.waitForFunction((w) => parseFloat(document.querySelector('#queue .prod i').style.width) > w, w0, { timeout: 10000 });
    await d.page.waitForFunction((t) => parseInt(document.querySelector('#queue .qi .left').textContent) < t, t0, { timeout: 10000 });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a Market built in the base earns gold by itself; one per Castle', async () => {
  const d = await newGame(DESKTOP);
  try {
    await d.grant(1000, 0);
    // (the Market needs the Barracks; it goes up in the base)
    await buildAndFinish(d, 'c', 'barracks', 3);
    const ext = await buildAndFinish(d, 'x', 'extractor', 0);
    await d.clickEntity(ext.id);
    assert.match(await d.hudText('#selSub', /Earning/), /Earning gold/, 'the panel says it earns');
    // A second one: refused while one Castle stands.
    const s = await d.state(), core = coreOf(s), h = mine(s, 'harvester')[1];
    const spot = await d.findSpot('extractor', { tx: core.tx + 1, ty: core.ty + 1 });
    await d.buildWithUI('x', 'extractor', spot.tx, spot.ty, h.id);
    await d.page.locator('#msg .toast', { hasText: /One Market per Castle/ }).waitFor({ timeout: 5000 });
    assert.equal(myBldg(await d.state(), 'extractor').length, 1, 'still one');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: tap selects, the command card works, the HUD shows status, back asks before leaving', { engines: true }, async () => {
  const d = await newGame(PHONE);
  try {
    await d.grant(1000, 0);
    // A Villager standing still (stopped through the UI): a walking one can leave the tap's point on a slow engine
    // (Firefox), and one inside the gold mine cannot be tapped at all.
    const hId = (await d.state()).units.find(u => u.team === 0 && u.type === 'harvester').id;
    await d.stopByUI([hId]);
    await d.key('Escape');
    const s = await d.state();
    await d.clickEntity(hId);
    assert.equal((await d.selection())[0]?.type, 'harvester', 'tapping a harvester selects it');
    assert.equal(await d.hudText('#selName', /^Villager$/), 'Villager');
    const [mm, info, cmd] = await Promise.all(['#minimap', '#info', '#cmd'].map(q => d.page.locator(q).boundingBox()));
    assert.ok(info.x >= mm.x + mm.width && info.x + info.width <= cmd.x, 'the console sits between the minimap and the command card');
    const vh = await d.eval(() => innerHeight); // (390, or more where full screen takes the whole display: Firefox)
    assert.ok(info.height <= 70 && info.y + info.height <= vh && info.y >= vh - 80, `low, at the bottom of the screen: ${JSON.stringify(info)} in ${vh}`);
    assert.deepEqual((await d.card()).map(c => c.label), ['Build', 'Mine', 'Repair', 'Attack', 'Hold', 'Deselect'], 'a Villager card: three a row, leading with Build, Deselect last');
    await d.pressCard('Build');
    const depot = d.page.locator('#cmd button', { hasText: 'Cottage' });
    assert.ok(await depot.locator('.c').isVisible(), 'costs show on the phone');
    assert.equal(await depot.locator('.c .s').textContent(), '100');
    assert.ok(await depot.locator('svg.ico.gl').count() && !(await depot.locator('img.por').count()), 'the Cottage button has its symbol, no portrait');
    await d.pressCard('Back');
    await d.clickEntity(coreOf(s).id);
    await d.pressCard('Villager');
    await d.skip(2);
    const mini = await d.hudText('#selSub', /Training/);
    const diag = mini.includes('Training') ? '' : JSON.stringify({ core: (await d.state()).bldgs.find(b => b.type === 'core' && b.team === 0), card: await d.card(), sel: await d.selection(), toasts: await d.toasts(), res: (await d.state()).res });
    assert.match(mini, /Training/, diag);
    await d.page.goBack(); await d.page.waitForTimeout(300);
    assert.ok(await d.page.locator('#leave').isVisible(), 'the leave dialog opens instead of leaving');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a whole game against the AI runs to the end without errors', { engines: true }, async () => {
  const d = await newGame(DESKTOP, 2);
  try {
    await until(d, async () => (await d.state()).over, { seconds: 1500, step: 30, what: 'the game to end' });
    // (the end screen comes on a later frame: WebKit and Firefox may take more than a moment, so wait for it)
    await d.page.locator('#end').waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    assert.ok(await d.page.locator('#end').isVisible(), 'the end screen shows');
    assert.equal(await d.page.locator('#result').textContent(), 'DEFEAT');
    assert.match(await d.page.locator('#endMap').textContent(), /balanced fields/, 'the end screen tells the map story');
    await d.page.locator('#btnAgain').click();
    assert.ok(await d.page.locator('#menuSolo').isVisible(), 'New game returns to the customized board that started the game');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

// ---------------- battle awareness and control ----------------

test('an attack raises an alert, and Space jumps to it', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const s = await d.state(), h = mine(s, 'harvester')[0];
    const spot = { x: h.x + 60, y: h.y };
    await d.centerOn(1800, 200); await d.page.mouse.move(640, 300); // look away: a fight on screen gets no siren
    await d.eval(([x, y]) => endfall.engine.debugSpawn(1, 'trooper', x, y), [spot.x, spot.y]);
    await until(d, async () => (await d.toasts()).some(t => /under attack/.test(t)), { seconds: 10, step: 1, what: 'the attack alert' });
    assert.ok(await d.page.locator('#btnAlert').isVisible(), 'the ⚠ chip shows');
    await d.key(' ');
    const view = await d.eval(() => { const c = endfall.cam; return { x0: c.x, y0: c.y, x1: c.x + 1280 / c.zoom, y1: c.y + 480 / c.zoom }; });
    assert.ok(spot.x > view.x0 && spot.x < view.x1 && spot.y > view.y0 && spot.y < view.y1, `camera shows the fight: ${JSON.stringify(view)}`);
    // A second attack far from the first: Space looks at it, then back at the first.
    const core = coreOf(s), far = { x: core.x > 1000 ? core.x - 640 : core.x + 640, y: core.y };
    await d.eval(([x, y]) => { endfall.engine.debugSpawn(0, 'trooper', x, y); endfall.engine.debugSpawn(1, 'trooper', x + 50, y); }, [far.x, far.y]);
    await d.centerOn(1800, 1800);
    await until(d, async () => d.eval((fx) => endfall.G.units.some(u => u.team === 0 && Math.abs(u.x - fx) < 200 && u.hp < u.maxhp), far.x), { seconds: 10, step: 1, what: 'the second attack' });
    await d.page.waitForTimeout(600); // (a frame or two: its alert reaches the client)
    // In view (the camera stops at the map's edge, so not necessarily centered).
    const inView = (p) => d.eval((p) => { const c = endfall.cam, v = endfall.view; return p.x > c.x && p.x < c.x + v.w / c.zoom && p.y > c.y && p.y < c.y + v.h / c.zoom; }, p);
    await d.key(' ');
    assert.ok(await inView(far) && !(await inView(spot)), 'the newest attack first');
    await d.key(' ');
    assert.ok(await inView(spot), 'then the one before');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('Q selects the army, no idle-worker key, and double-click selects all of a type on screen', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const s = await d.state(), core = coreOf(s);
    const ids = await d.eval(([x, y]) => [0, 1, 2].map(i => endfall.engine.debugSpawn(0, 'trooper', x + i * 24, y)), [core.x + 140, core.y - 40]);
    assert.ok(await d.page.locator('#btnArmy').isVisible(), 'ARMY, with Q (mouse.e2e.mjs: the row)');
    await d.key('q');
    assert.deepEqual((await d.selection()).map(u => u.id).sort(), ids.slice().sort(), 'Q selects every combat unit');
    // An idle harvester: no key finds it (Stelian, Nov 12: no idle-worker key or counter); . selects nothing.
    const h = mine(s, 'harvester')[0];
    await d.clickEntity(h.id); await d.key('s');
    await d.key('Escape');
    assert.equal((await d.selection()).length, 0);
    await d.key('.');
    assert.equal((await d.selection()).length, 0, 'the . key selects nothing');
    // Double-click one trooper (two clicks on one precomputed point, back to back): all three are selected.
    await d.key('Escape');
    const [px, py] = await d.screen((await d.state()).units.find(u => u.id === ids[0]).x, (await d.state()).units.find(u => u.id === ids[0]).y);
    await d.page.mouse.click(px, py); await d.page.mouse.click(px, py);
    assert.equal((await d.selection()).filter(u => u.type === 'trooper').length, 3, 'double-click selects all troopers on screen');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('pause stops the game, BACK TO GAME (or P) goes on, and restart begins a new one', async () => {
  const d = await newGame(DESKTOP);
  try {
    await d.page.waitForFunction(() => endfall.G.time > 1);
    await d.key('p');
    assert.ok(await d.page.locator('#pause').isVisible());
    assert.deepEqual([await d.page.locator('#pause h2').textContent(), await d.page.locator('#btnResume').textContent()], ['Paused', 'BACK TO GAME']);
    const t0 = await d.eval(() => endfall.G.time);
    await d.page.waitForTimeout(1200);
    assert.equal(await d.eval(() => endfall.G.time), t0, 'no game time passes while paused');
    await d.key('p');
    assert.ok(!(await d.page.locator('#pause').isVisible()), 'P resumes');
    await d.page.waitForFunction((t0) => endfall.G.time > t0, t0, { timeout: 15000 }); // (throws if time stays still; generous: a busy machine may give the page a frame a second)
    await d.page.locator('#btnPause').click();
    const t1 = await d.eval(() => endfall.G.time);
    await d.page.locator('#btnResume').click();
    assert.ok(await d.page.locator('#pause').isHidden(), 'BACK TO GAME closes the card');
    await d.page.waitForFunction((t1) => endfall.G.time > t1, t1, { timeout: 15000 });
    await d.page.locator('#btnPause').click();
    await d.page.locator('#btnRestart').click();
    await d.page.waitForFunction(() => endfall.G.time < 1, null, { timeout: 5000 }); // a new game started
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: no group tabs; a tap on the ground lets go of a building, the Rally button sets its rally point', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    assert.equal(await d.page.locator('#groups button').count(), 0, 'no control-group tabs on a phone');
    const s = await d.state(), core = coreOf(s);
    // Open ground: clear of resource fields (now selectable) and units.
    const [gx, gy] = [[260, -120], [200, 160], [-160, -200], [300, 60], [0, -260]].map(([dx, dy]) => [core.x + dx, core.y + dy])
      .find(([x, y]) => s.nodes.every(n => Math.hypot(n.x - x, n.y - y) > 80) && s.units.every(u => Math.hypot(u.x - x, u.y - y) > 60));
    // (its rally point: on its nearest mine from the start, Nov 27)
    const before = await d.eval((id) => JSON.stringify(endfall.G.bldgs.find(b => b.id === id).rally && { x: endfall.G.bldgs.find(b => b.id === id).rally.x, y: endfall.G.bldgs.find(b => b.id === id).rally.y }), core.id);
    await d.clickEntity(core.id);
    assert.equal((await d.selection())[0]?.type, 'core');
    await d.clickWorld(gx, gy);
    assert.equal((await d.selection()).length, 0, 'tapping the ground deselects the building');
    assert.equal(await d.eval((id) => JSON.stringify(endfall.G.bldgs.find(b => b.id === id).rally && { x: endfall.G.bldgs.find(b => b.id === id).rally.x, y: endfall.G.bldgs.find(b => b.id === id).rally.y }), core.id), before, 'its rally point not moved by accident');
    await d.clickEntity(core.id);
    await d.pressCard('Rally');
    await d.clickWorld(gx, gy);
    const rally = await d.eval((id) => endfall.G.bldgs.find(b => b.id === id).rally, core.id);
    assert.ok(rally && Math.abs(rally.x - gx) < 20, 'Rally, then a tap, sets the rally point');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the forge researches weapons upgrades, and unit stats show the bonus', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    const rax = await buildAndFinish(d, 'c', 'barracks', 0);
    const forge = await buildAndFinish(d, 'k', 'forge', 1);
    // The Barracks trains the infantry (the machines come from the Workshop, the cavalry from the Stables); the Forge
    // only researches.
    await d.clickEntity(rax.id);
    await d.pressCard('Archer');
    let slots = await d.page.$$eval('#cmd > *', els => els.map(e => e.querySelector('.l')?.textContent || ''));
    assert.deepEqual(slots, ['Guard', 'Archer', '', '', 'Rally', 'Cancel'], 'the Barracks card: its units in the top row, Rally in the middle of the second');
    await d.page.locator('#cmd > :nth-child(6)').click(); // cancel the Archer
    assert.equal((await d.state()).bldgs.find(b => b.id === rax.id).queue.length, 0);
    await d.clickEntity(forge.id);
    assert.ok((await d.card()).some(c => c.label === 'Weapons I' && c.enabled), 'Weapons I offered');
    await d.pressCard('Weapons I');
    assert.match(await d.hudText('#mod', /Weapons I/), /Weapons I/);
    assert.ok(await d.page.locator('#mod .rs').isVisible(), 'the console shows the research with its bar');
    const r0 = await d.page.locator('#mod .res i').evaluate(e => parseFloat(e.style.width));
    await d.skip(4);
    await d.page.waitForFunction((w) => parseFloat(document.querySelector('#mod .res i').style.width) > w, r0, { timeout: 10000 }); // the bar moves
    assert.ok((await d.card()).some(c => c.label === 'Armor I' && !c.enabled), 'one research at a time per forge');
    slots = await d.page.$$eval('#cmd > *', els => els.map(e => e.querySelector('.l')?.textContent || ''));
    assert.deepEqual(slots.filter(Boolean), ['Cancel', 'Armor I', 'Shield Wall'], 'the Blacksmith card: the research\'s button turned into its Cancel, in its place; the others where they were');
    const before = (await d.state()).res;
    await d.page.locator('#cmd > :nth-child(1)').click(); // cancel the research
    const after = (await d.state()).res;
    assert.ok(after[0] - before[0] >= 100 && after[1] === before[1], 'cancel refunds in full (gold; nothing in the second slot)');
    await d.pressCard('Weapons I');
    await until(d, async () => (await d.eval(() => endfall.G.upgrades[0].weapons)) === 1, { seconds: 70, what: 'Weapons I' });
    await d.clickEntity(forge.id);
    assert.ok((await d.card()).some(c => c.label === 'Weapons II'), 'next level offered');
    const id = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'trooper', x, y), [forge.x, forge.y + 90]);
    await d.clickEntity(id);
    assert.match(await d.hudText('#mod', /7\+1/), /7\+1/, 'Guard damage shows the bonus');
    assert.equal(await d.page.locator('#mod .st').count(), 2, 'a few figures: ground, armor (a Guard hits no flyers)');
    // A Guard's Brace waits for Shield Wall, researched at the Forge.
    assert.ok(!(await d.card()).some(c => c.label === 'Brace'), 'no Brace before Shield Wall');
    await d.grant(500, 500);
    await d.clickEntity(forge.id);
    await d.pressCard('Shield Wall');
    await until(d, async () => (await d.eval(() => endfall.G.upgrades[0].entrenching)) === 1, { seconds: 120, what: 'Shield Wall' });
    await d.clickEntity(forge.id);
    assert.ok((await d.card()).some(c => c.label === 'Shield Wall' && !c.enabled), 'a finished tech keeps its slot, grayed out as done');
    await d.clickEntity(id);
    assert.ok((await d.card()).some(c => c.label === 'Brace' && c.enabled), 'Brace once researched');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: Shield Wall researched at the Blacksmith: long-press says what it costs, a tap researches it', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    await buildAndFinish(d, 'c', 'barracks', 0);
    const forge = await buildAndFinish(d, 'k', 'forge', 1);
    await d.clickEntity(forge.id);
    // The Blacksmith's card on a phone, packed from the first slot (no research under way: no Cancel's place kept).
    const slots = await d.page.$$eval('#cmd > *', els => els.map(e => e.querySelector('.l')?.textContent || ''));
    assert.deepEqual(slots.slice(0, 3), ['Weapons I', 'Armor I', 'Shield Wall'], 'the Blacksmith card');
    assert.ok(!slots.includes('Master Builders'), 'Master Builders is gone (Nov 14)');
    const vp = d.page.viewportSize(), box = await d.page.locator('#cmd button', { hasText: 'Shield Wall' }).boundingBox();
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height, 'it fits on the screen');
    // A long-press says what it does and costs, without researching it.
    const cdp = await d.page.context().newCDPSession(d.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await d.page.waitForTimeout(700);
    const text = await d.page.locator('#cmdInfo').textContent();
    assert.match(text, /Shield Wall/); assert.match(text, /125/); assert.match(text, /70 s/);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await d.page.waitForTimeout(150);
    assert.equal(await d.eval((id) => !!endfall.G.bldgs.find(b => b.id === id).research, forge.id), false, 'the long-press did not research it');
    // A tap researches it: paid for, the console shows it with its bar, Cancel in its row.
    const res = (await d.state()).res;
    await d.pressCard('Shield Wall');
    const paid = (await d.state()).res;
    assert.ok(paid[1] === res[1] && paid[0] <= res[0] - 125 + 40, `it costs 125 gold (${res} -> ${paid}; gold still comes in)`);
    assert.match(await d.hudText('#mod', /Shield Wall/), /Shield Wall/);
    assert.ok(await d.page.locator('#mod .rs').isVisible(), 'the console shows the research with its bar');
    const r0 = await d.page.locator('#mod .res i').evaluate(e => parseFloat(e.style.width));
    await d.skip(4);
    await d.page.waitForFunction((w) => parseFloat(document.querySelector('#mod .res i').style.width) > w, r0, { timeout: 10000 }); // the bar moves
    const busy = await d.page.$$eval('#cmd > *', els => els.map(e => e.querySelector('.l')?.textContent || ''));
    assert.deepEqual(busy.slice(0, 3), ['Weapons I', 'Armor I', 'Cancel'], 'the card keeps its shape: Shield Wall\'s button is its Cancel');
    assert.ok((await d.card()).some(c => c.label === 'Weapons I' && !c.enabled), 'one research at a time');
    await until(d, async () => (await d.eval(() => endfall.G.upgrades[0].entrenching)) === 1, { seconds: 80, what: 'Shield Wall' });
    await d.clickEntity(forge.id);
    const done = await d.page.$$eval('#cmd > *', els => els.map(e => e.querySelector('.l')?.textContent || ''));
    assert.deepEqual(done.slice(0, 3), ['Weapons I', 'Armor I', 'Shield Wall'], 'a finished tech keeps its slot');
    assert.ok((await d.card()).some(c => c.label === 'Shield Wall' && !c.enabled), 'grayed out as done');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

// A research finished moves no button (Stelian, Nov 15: the Guard's upgrade moved left once Weapons was done): every
// research building of both peoples, each research finished through its button (a multi-level one set up to its last
// level first), every button and empty slot of the card where it was, the finished one grayed out as done.
for (const [race, R] of [['humans', { hq: 'core', worker: 'harvester', device: DESKTOP, steps: [['c', 'barracks'], ['k', 'forge'], ['f', 'airfield'], ['x', 'extractor']] }],
  ['vael', { hq: 'conflux', worker: 'lumen', device: PHONE, steps: [['i', 'siphon'], ['g', 'loom']] }]]) {
  test(`a research finished moves no button on the card (${race}, ${R.device === PHONE ? 'phone' : 'desktop'})`, async () => {
    const d = await newGame(R.device, 1, 4242, { ai: false, race });
    try {
      await d.grant(5000, 5000);
      const built = [];
      for (const [i, [hot, type]] of R.steps.entries()) built.push(await buildAndFinish(d, hot, type, i, R));
      /** Every slot of the card: its button's id (an empty slot's 'gap'), whether done, and its box. */
      const slots = () => d.page.$$eval('#cmd > *', els => els.map(e => { const b = e.getBoundingClientRect(); return { id: e.dataset.id || 'gap', done: e.classList.contains('done'), disabled: !!e.disabled, box: [b.x, b.y, b.width, b.height].map(Math.round) }; }));
      let checked = 0;
      for (const b of built) {
        const researches = await d.eval((type) => endfall.engine.BUILDINGS[type].researches, b.type);
        for (const r of researches) {
          const levels = await d.eval((r) => endfall.engine.UPGRADES[r].levels, r);
          if (levels > 1) await d.eval(([r, lv]) => endfall.engine.debugResearch(0, r, lv), [r, levels - 1]); // (set-up: up to its last level)
          await d.grant(5000, 5000);
          await d.clickEntity(b.id);
          await d.page.locator(`#cmd button[data-id="r_${r}"]:not([disabled])`).waitFor({ timeout: 5000 });
          const before = await slots();
          await d.page.locator(`#cmd button[data-id="r_${r}"]`)[d.touch ? 'tap' : 'click']();
          assert.ok(await d.skipUntil(([r, lv]) => endfall.G.upgrades[0][r] >= lv, [r, levels], { seconds: 120 }), `${b.type}: ${r} finished`);
          await d.page.locator(`#cmd button[data-id="r_${r}"].done`).waitFor({ timeout: 5000 });
          const after = await slots(), what = `${race} ${b.type}, ${r} finished`;
          assert.deepEqual(after.map(s => [s.id, s.box]), before.map(s => [s.id, s.box]), `${what}: every button where it was`);
          const own = after.find(s => s.id === 'r_' + r);
          assert.ok(own.done && own.disabled, `${what}: its button grayed out as done`);
          checked++;
        }
      }
      assert.equal(checked, { humans: 5, vael: 2 }[race], 'every research of the people\'s buildings');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

test('a game starts over the base, nothing past the map\'s edges at the sides or the top: with a mouse 1050 px of the map across the window (any monitor, never closer than 2.5), never farther out than the zoom-out limit (a tall window), the Castle, its gold mine and its workers in the first screen and a Knight near a tenth of the canvas\'s height; at 1 on a phone (844x390, 667x375)', async () => {
  for (const device of [DESKTOP, { viewport: { width: 1440, height: 900 } }, { viewport: { width: 1920, height: 1080 } }, { viewport: { width: 2560, height: 1440 } }, { viewport: { width: 3440, height: 1440 } }, { viewport: { width: 1000, height: 2400 } }, PHONE, { ...PHONE, viewport: { width: 667, height: 375 } }]) for (const guided of [false, true]) {
    const ctx = await browserContext(device), page = await ctx.newPage(), what = `${device.viewport.width}x${device.viewport.height}${guided ? ', the guided game' : ''}`;
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const press = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
    try {
      await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      if (guided) await press('#btnTutorial'); else { await press('#btnSolo'); await press('#btnBasicPlay'); }
      await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
      const s = await page.evaluate(() => { const c = endfall.cam, v = endfall.view, hq = endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq); return { zoom: c.zoom, x: c.x, y: c.y, vw: v.w / c.zoom, vh: v.h / c.zoom, w: v.w, map: endfall.engine.MW * 32, hq: [hq.x, hq.y], start: endfall.startZoom, limit: endfall.zoomMin,
        // (the frame's world rectangles: the Castle's footprint, its nearest gold mine's, our units' feet; a Knight's drawn height on screen)
        castle: [hq.x - hq.w * 16, hq.y - hq.h * 16, hq.x + hq.w * 16, hq.y + hq.h * 16], knight: endfall.unitTop('knight') * c.zoom / v.h,
        mine: (([n]) => n && [n.x - n.w * 16, n.y - n.h * 16, n.x + n.w * 16, n.y + n.h * 16])(endfall.map.nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - hq.x, a.y - hq.y) - Math.hypot(b.x - hq.x, b.y - hq.y))),
        units: endfall.G.units.filter(u => u.team === endfall.G.me).map(u => [u.x, u.y]) }; });
      const inView = ([x0, y0, x1 = x0, y1 = y0]) => x0 >= s.x && x1 <= s.x + s.vw && y0 >= s.y && y1 <= s.y + s.vh;
      if (device.hasTouch) assert.ok(s.zoom === 1 && s.limit === 0.75, `${what}: a phone at 1, its limit 0.75: ${JSON.stringify(s)}`);
      else {
        assert.ok(Math.abs(s.zoom - Math.max(Math.min(2.5, Math.max(1, s.w / 1050)), s.limit)) < 1e-9 && s.zoom === s.start && s.zoom <= 2.5, `${what}: 1050 px of the map across (between 1 and 2.5), or the limit where it is closer: ${JSON.stringify(s)}`);
        assert.ok(inView(s.castle) && s.mine && inView(s.mine) && s.units.length > 0 && s.units.every(inView), `${what}: the Castle, its gold mine and its workers whole in the first screen: ${JSON.stringify(s)}`);
        // (the span is a width, so the share goes with the window's shape: 9.7% of a 16:9 window's height at 1050 px
        // across, 8.7% at 1440x900, the least of these, 9.9% at 3440x1440, held at 2.5. At 1200 px across it was 8.4% and
        // 7.6%, where the units read as a demo's: under 8.5% is that again; a phone's is 16%)
        if (device.viewport.height !== 2400) assert.ok(s.knight >= 0.085, `${what}: a Knight 8.5% of the canvas's height at least (8.7% at 1440x900, 9.7% on a 16:9 window; edge to edge the canvas is the window): ${JSON.stringify(s)}`);
        if (device.viewport.height === 2400) assert.ok(s.limit > 1 && s.zoom === s.limit, `${what}: a tall window starts at its limit: ${JSON.stringify(s)}`);
        assert.ok(s.zoom > 1 && s.vw <= s.map, `${what}: closer than all the way out, and no wider than the map: ${JSON.stringify(s)}`);
      }
      assert.ok(s.x >= 0 && s.x + s.vw <= s.map + 0.5 && s.y >= 0, `${what}: nothing past the map's edges at the sides or the top: ${JSON.stringify(s)}`);
      assert.ok(s.hq[0] > s.x + s.vw * 0.15 && s.hq[0] < s.x + s.vw * 0.85 && s.hq[1] > s.y + s.vh * 0.15 && s.hq[1] < s.y + s.vh * 0.85, `${what}: the base well inside the window: ${JSON.stringify(s)}`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

/** The most map a window may show (gl/render.js MAX_SPAN x MAX_SPAN_H), world px². */
const MAX_AREA = 1800 * 1800 * 9 / 16;
/** Zoom out with Ctrl+wheel (a trackpad's pinch arrives so) over the map's middle until the zoom stops; the camera then. */
async function wheelOut(d) {
  const st = await d.page.locator('#game').boundingBox();
  await d.page.mouse.move(st.x + st.width / 2, st.y + st.height / 2);
  await d.page.keyboard.down('Control');
  for (let i = 0; i < 16; i++) await d.page.mouse.wheel(0, 100);
  await d.page.keyboard.up('Control');
  await d.page.waitForFunction(() => Math.abs(endfall.cam.zoom - endfall.zoomMin) < 1e-9, null, { timeout: 5000 }).catch(() => {});
  return d.eval(() => { const c = endfall.cam, v = endfall.view; return { zoom: c.zoom, limit: endfall.zoomMin, w: v.w, h: v.h, vw: v.w / c.zoom, vh: v.h / c.zoom, mid: [c.x + v.w / 2 / c.zoom, c.y + v.h / 2 / c.zoom] }; });
}

for (const [w, h] of [[1920, 1080], [1440, 900]]) {
  test(`desktop ${w}x${h}: all the way out with the wheel the window shows no more than the zoom-out limit's area of the map (a bigger monitor, bigger units); a larger window then comes closer, its middle where it was`, async () => {
    const d = await newGame({ viewport: { width: w, height: h } }, 1, 4242, { ai: false });
    try {
      const s = await wheelOut(d), area = s.vw * s.vh;
      s.mid = await d.eval(() => { endfall.centerOn(endfall.engine.WW / 2, endfall.engine.WH / 2); const c = endfall.cam, v = endfall.view; return [c.x + v.w / 2 / c.zoom, c.y + v.h / 2 / c.zoom]; }); // (clear of the edges, where the room past them shrinks as the zoom grows)
      assert.ok(s.limit > 0.75 && Math.abs(s.zoom - s.limit) < 1e-9, `the zoom stops at the limit, closer than 0.75: ${JSON.stringify(s)}`);
      assert.ok(area <= MAX_AREA * (1 + 1e-9) && area > MAX_AREA * 0.995, `the cap's area, no more: ${Math.round(area)} of ${MAX_AREA}: ${JSON.stringify(s)}`);
      await d.page.setViewportSize({ width: 2560, height: 1440 });
      await d.page.waitForFunction((w) => endfall.view.w > w, w, { timeout: 5000 });
      const g = await d.eval(() => { const c = endfall.cam, v = endfall.view; return { zoom: c.zoom, limit: endfall.zoomMin, area: v.w * v.h / c.zoom / c.zoom, mid: [c.x + v.w / 2 / c.zoom, c.y + v.h / 2 / c.zoom] }; });
      assert.ok(g.limit > s.limit && Math.abs(g.zoom - g.limit) < 1e-9 && g.area <= MAX_AREA * (1 + 1e-9), `resized to 2560x1440: closer, at its own limit: ${JSON.stringify(g)}`);
      assert.ok(Math.hypot(g.mid[0] - s.mid[0], g.mid[1] - s.mid[1]) < 40, `the middle stays: ${JSON.stringify([s.mid, g.mid])}`);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

/** The canvas's own pixels along its four edges (a band `band` px deep, every `step` px), drawn now (`endfall.draw`)
 *  and read back from WebGL at once, before the page composites them; each edge's share of pixels in the renderer's
 *  clear color (the dark past the map, 0x0b0f16), within 2 a channel. */
const darkEdges = (d, band = 3, step = 6) => d.eval(([band, step]) => {
  endfall.draw();
  const cv = document.getElementById('game'), gl = cv.getContext('webgl2') || cv.getContext('webgl'), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
  const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const dark = (x, y) => { const i = ((H - 1 - y) * W + x) * 4; return Math.abs(px[i] - 0x0b) <= 2 && Math.abs(px[i + 1] - 0x0f) <= 2 && Math.abs(px[i + 2] - 0x16) <= 2; };
  const share = (pts) => pts.filter(([x, y]) => dark(x, y)).length / pts.length, along = (n) => Array.from({ length: Math.floor(n / step) }, (_, i) => i * step);
  const edge = (f) => share([...Array(band).keys()].flatMap(k => f(k)));
  return { left: edge(k => along(H).map(y => [k, y])), right: edge(k => along(H).map(y => [W - 1 - k, y])), top: edge(k => along(W).map(x => [x, k])), bottom: edge(k => along(W).map(x => [x, H - 1 - k])), size: [W, H] };
}, [band, step]);

for (const [w, h] of [[1440, 900], [1920, 1080], [3440, 1440]]) {
  test(`desktop ${w}x${h} edge to edge: the canvas fills the window under the top bar's corner clusters; all the way out the map is as wide as the window at least; pushed into each corner (the minimap, then the arrow keys) no dark past the map, and a Balloon at each corner comes out from under the bars and the panels and is selected with a click`, async () => {
    const d = await newGame({ viewport: { width: w, height: h } }, 1, 4242, { ai: false });
    try {
      const lay = await d.eval(() => {
        const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
        return { canvas: r('game'), top: r('top'), topPos: getComputedStyle(document.getElementById('top')).position, view: [endfall.view.w, endfall.view.h], win: [innerWidth, innerHeight] };
      });
      assert.deepEqual(lay.canvas, [0, 0, w, h], `the canvas is the whole window: ${JSON.stringify(lay)}`);
      assert.ok(lay.topPos === 'fixed' && lay.top[1] >= 0 && lay.top[3] <= 100, `the top bar's clusters float over the map at the top: ${JSON.stringify(lay)}`);
      assert.deepEqual(lay.view, [w, h], 'render.js sees the window');
      await d.eval(() => {
        endfall.fog(false); // (the dark past the map told from the ground, never from unexplored fog)
        const { WW, WH } = endfall.engine;
        for (const [x, y] of [[20, 20], [WW - 20, 20], [20, WH - 20], [WW - 20, WH - 20]]) endfall.engine.debugSpawn(0, 'observer', x, y); // (flyers: over the border's rock, the farthest out anything stands)
      });
      const s = await wheelOut(d), map = await d.eval(() => [endfall.engine.WW, endfall.engine.WH]);
      assert.ok(s.vw <= map[0] + 1e-6 && s.vh <= map[1] + 1e-6 && Math.abs(s.zoom - s.limit) < 1e-9, `all the way out: no wider or taller than the map (${map}): ${JSON.stringify(s)}`);
      if (w === 3440) assert.ok(Math.abs(s.zoom - w / map[0]) < 1e-9, `3440 px wide: the map's width sets the limit (the area alone saw 2090 px across): ${JSON.stringify(s)}`);
      const mm = await d.page.locator('#minimap').boundingBox(), topBar = lay.top[3];
      for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const where = `${cy ? 'bottom' : 'top'}-${cx ? 'right' : 'left'}`;
        await d.page.mouse.click(mm.x + 4 + cx * (mm.width - 8), mm.y + 4 + cy * (mm.height - 8)); // (the minimap's corner, inside its rounded edge: the camera jumps, clamped)
        await d.page.mouse.move(w / 2, h / 2);
        const keys = [cx ? 'ArrowRight' : 'ArrowLeft', cy ? 'ArrowDown' : 'ArrowUp'];
        for (const k of keys) await d.page.keyboard.down(k);
        await d.page.waitForTimeout(500);
        for (const k of keys) await d.page.keyboard.up(k);
        const c = await d.eval(() => { const c = endfall.cam, v = endfall.view; return { x: c.x, y: c.y, zoom: c.zoom, vw: v.w / c.zoom, vh: v.h / c.zoom }; });
        assert.ok(Math.abs(c.zoom - s.zoom) < 1e-9 && Math.abs(c.x - (cx ? map[0] - c.vw : 0)) < 1e-6, `${where}: the camera at the map's side, not past it: ${JSON.stringify(c)}`);
        const past = cy ? (c.y + c.vh - map[1]) * c.zoom : -c.y * c.zoom; // (screen px past the map's top or foot)
        const card3 = await d.eval(() => { const cmd = document.getElementById('cmd'), cs = getComputedStyle(cmd), px = (v) => parseFloat(v) || 0; return cmd.getBoundingClientRect().bottom - (3 * px(cs.gridAutoRows) + 2 * px(cs.rowGap) + px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth)); });
        const row = (await d.page.locator('#btnBox').boundingBox()).y;
        const foot = h - Math.min(mm.y, row, card3) + 4; // (render.js footRoom: up to the top of the tallest panel at the foot, a three-row card or the row over the minimap, and 4 px)
        assert.ok(cy ? Math.abs(past - foot) < 1 : Math.abs(past - (topBar + 8)) < 1, `${where}: past the ${cy ? `foot only as far as the panels cover (${foot} px)` : 'top only as far as the bar covers'}: ${past}`);
        const dark = await darkEdges(d);
        for (const e of ['left', 'right', 'top', 'bottom']) assert.ok(dark[e] < 0.02, `${where}: no dark along the ${e} edge (${Math.round(dark[e] * 100)}% of it): ${JSON.stringify(dark)}`);
        // the corner's Balloon: on the map, clear of every panel, and a click on its body (low on it: at the top its art
        // rises past the map's edge, under the bar) selects it
        const p = await d.eval(([cx, cy]) => {
          const { G, cam, engine: { WW, WH } } = endfall, u = G.units.find(u => u.type === 'observer' && (u.x > WW / 2) === !!cx && (u.y > WH / 2) === !!cy);
          const y = u.y - endfall.unitTop(u.type) * 0.2, sx = (u.x - cam.x) * cam.zoom, sy = (y - cam.y) * cam.zoom, at = document.elementFromPoint(sx, sy);
          return { id: u.id, sx, sy, on: at?.id };
        }, [cx, cy]);
        assert.equal(p.on, 'game', `${where}: the Balloon is not under a bar or a panel: ${JSON.stringify(p)}`);
        await d.page.mouse.click(p.sx, p.sy); await d.page.waitForTimeout(60);
        assert.deepEqual((await d.selection()).map(e => e.id), [p.id], `${where}: the Balloon selected with a click`);
      }
      // The mouse at the window's edges scrolls the map (the canvas reaches them): from the bottom-right corner, left
      // along the left edge, then up along the top, above the bar.
      const at = () => d.eval(() => [endfall.cam.x, endfall.cam.y]);
      const c0 = await at(), wide = s.vw < map[0] - 1; // (3440 px: the window as wide as the map, nothing to scroll sideways)
      // (waited for, not slept for: a 3440 px window on a software GL draws one or two frames in 400 ms, and a frame scrolls
      // only so far)
      const moved = (cond, arg) => d.page.waitForFunction(cond, arg, { timeout: 20000, polling: 50 }).catch(() => {});
      await d.page.mouse.move(1, h / 2);
      await (wide ? moved((x) => endfall.cam.x < x - 20, c0[0]) : d.page.waitForTimeout(400));
      const c1 = await at();
      await d.page.mouse.move(w / 2, 1); await moved((y) => endfall.cam.y < y - 20, c1[1]);
      const c2 = await at();
      await d.page.mouse.move(w / 2, h / 2);
      assert.ok((wide ? c1[0] < c0[0] - 20 : c1[0] === 0) && c2[1] < c1[1] - 20, `the window's left and top edges scroll the map: ${JSON.stringify([c0, c1, c2])}`);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

test('desktop 1920x1080 HUD: an army selected through the UI, the top bar\'s two corner clusters, the minimap, the selection console and the command card are all on screen and none overlaps another; the card\'s blank slots are quiet wells (no edge), its buttons in their slots, three columns of 88 x 68 units', async () => {
  const d = await newGame({ viewport: { width: 1920, height: 1080 } }, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    await d.eval(([x, y]) => { for (let i = 0; i < 4; i++) endfall.engine.debugSpawn(0, 'trooper', x + i * 28, y); }, [core.x + 150, core.y + 90]);
    await d.key('q'); // (the whole army: the four Guards)
    await d.page.waitForFunction(() => endfall.ui.sel.length === 4 && document.querySelectorAll('#cmd button').length > 0);
    await d.page.mouse.move(960, 400);
    const got = await d.eval(() => {
      const r = (q) => { const e = document.querySelector(q), b = e.getBoundingClientRect(), cs = getComputedStyle(e); return { q, l: b.left, t: b.top, r: b.right, b: b.bottom, shown: cs.display !== 'none' && cs.visibility !== 'hidden' && b.width > 0 && b.height > 0 }; };
      const cmd = document.getElementById('cmd'), cs = getComputedStyle(cmd);
      return { boxes: ['#resShard', '#resSup', '#resClock', '#btnHelp', '#btnFull', '#btnSound', '#btnPause', '#minimap', '#info', '#cmd'].map(r),
        left: r('#resShard').l, cols: cs.gridTemplateColumns, rows: cs.gridTemplateRows, u: Math.max(0.9, Math.min(1.1, innerWidth / 1440, innerHeight / 810)), // (style.css --u)
        army: cmd.classList.contains('army'), wells: cs.backgroundImage, buttons: [...cmd.children].map(e => e.dataset.id || 'gap'), words: getComputedStyle(document.querySelector('#btnFull .t') || document.body).display };
    });
    const what = JSON.stringify(got);
    for (const b of got.boxes) assert.ok(b.shown && b.l >= 0 && b.t >= 0 && b.r <= 1920 && b.b <= 1080, `${b.q} on screen: ${what}`);
    const at = Object.fromEntries(got.boxes.map(b => [b.q, b]));
    // the clusters: gold and POP in the top-left corner, the clock and the four buttons in the top-right, a row each
    assert.ok(at['#resShard'].l < 40 && at['#resSup'].l >= at['#resShard'].r - 1 && at['#resSup'].r < 960, `gold and POP, top left: ${what}`);
    assert.ok(at['#btnPause'].r > 1880 && at['#resClock'].l > 960 && ['#btnHelp', '#btnFull', '#btnSound', '#btnPause'].every((q, i, a) => !i || at[q].l >= at[a[i - 1]].r), `the clock and the buttons, top right: ${what}`);
    assert.ok(got.words === 'none', `the buttons are icons, the word their title: ${what}`);
    // the panels at the foot: the minimap bottom left, the console in the middle, the card bottom right
    assert.ok(at['#minimap'].l < 40 && at['#minimap'].b > 1020 && at['#cmd'].r > 1880 && at['#cmd'].b > 1020 && at['#info'].l >= at['#minimap'].r && at['#info'].r <= at['#cmd'].l, `the minimap, the console and the card along the foot: ${what}`);
    assert.ok(Math.abs(at['#minimap'].r - at['#minimap'].l - 190 * got.u) < 1 && got.u === 1.1, `the minimap 190 units (209 px at 1920, where --u has stopped at 1.1): ${what}`);
    const overlap = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
    for (const [i, a] of got.boxes.entries()) for (const b of got.boxes.slice(i + 1)) assert.ok(!overlap(a, b), `${a.q} and ${b.q} do not overlap: ${what}`);
    // the card: its slots as ever (three columns, Deselect in the corner), each 88 x 68 units; the blank ones quiet
    const px = (v) => v.split(' ').map(parseFloat);
    assert.ok(px(got.cols).length === 3 && px(got.cols).every(c => Math.abs(c - 88 * got.u) < 0.6) && px(got.rows).every(r => Math.abs(r - 68 * got.u) < 0.6), `three columns of 88 x 68 units: ${what}`);
    assert.deepEqual(got.buttons, ['attack', 'hold', 'gap', 'gap', 'gap', 'deselect'], 'an army\'s card: Attack and Hold, Deselect in its corner');
    assert.ok(got.army && /^url\(/.test(got.wells) && !/stroke/.test(got.wells), `an army's blank slots: wells near the panel's tone, no edge: ${what}`);
    // the Castle's card (no army): the wells as wells again, with their edge
    await d.clickEntity(core.id);
    const wells = await d.eval(() => ({ army: document.getElementById('cmd').classList.contains('army'), bg: getComputedStyle(document.getElementById('cmd')).backgroundImage }));
    assert.ok(!wells.army && /stroke/.test(wells.bg), `the Castle's card: the wells with their edge: ${JSON.stringify(wells)}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

/** START's ask for full screen turned down (a Home Screen app has none; a page in full screen cannot be resized). */
const NO_FULL = () => { Element.prototype.requestFullscreen = () => Promise.reject(new Error('(no full screen)')); };
/** A tablet (a coarse pointer, a touch screen) in a Home Screen app: its safe area (`insets`, CSS px: an iPad's home
 *  indicator at the foot, its status bar at the top upright) through CDP, set before the window takes its size, so the
 *  page lays out and render.js measures its rooms with it. */
async function tabletGame(w, h, insets) {
  const d = await newGame({ viewport: { width: w, height: h - 2 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true }, 1, 4242, { ai: false, init: NO_FULL });
  const cdp = await d.page.context().newCDPSession(d.page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, right: 0, bottom: 0, ...insets } });
  await d.page.setViewportSize({ width: w, height: h });
  await d.page.waitForFunction((h) => endfall.view.h === h, h, { timeout: 5000 });
  return { d, cdp };
}

for (const [w, h, insets] of [[1180, 820, { bottom: 20 }], [820, 1180, { top: 24, bottom: 20 }]]) {
  test(`tablet ${w}x${h} edge to edge (an iPad's safe area: its home indicator${insets.top ? ' and its status bar' : ''}): the canvas fills the window, the touch HUD as on a phone's box (the same panels, sizes and places, at the screen's edges inside the safe area); pinched all the way out and pushed into each corner (the minimap, then a finger) no dark past the map, and a Balloon at each corner comes out from under the bars and the panels and is selected with a tap`, { chromium: CDP_TOUCH }, async () => {
    const { d, cdp } = await tabletGame(w, h, insets);
    const safe = { top: 0, bottom: 0, left: 0, right: 0, ...insets };
    try {
      const lay = await d.eval(() => {
        const r = (id) => { const e = document.getElementById(id); if (!e || e.hidden) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
        const cmd = getComputedStyle(document.getElementById('cmd'));
        return { canvas: r('game'), topPos: getComputedStyle(document.getElementById('top')).position, view: [endfall.view.w, endfall.view.h],
          parts: Object.fromEntries(['top', 'btnPause', 'btnSound', 'btnHelp', 'minimap', 'cmd', 'btnBox', 'btnHome', 'btnArmy'].map(id => [id, r(id)])), cols: cmd.gridTemplateColumns, rows: cmd.gridTemplateRows };
      });
      const what = JSON.stringify(lay);
      assert.deepEqual(lay.canvas, [0, 0, w, h], `the canvas is the whole window: ${what}`);
      assert.deepEqual(lay.view, [w, h], 'render.js sees the window');
      assert.equal(lay.topPos, 'fixed', `the top bar floats over the map: ${what}`);
      const p = lay.parts, m = (k) => Math.max(8, safe[k]), f = (k) => Math.max(16, safe[k]);
      // the top bar where the box had it: 8 px (or the safe area) from the edges, 40 px tall
      assert.deepEqual(p.top, [m('left'), m('top'), w - m('right'), m('top') + 40], `the top bar inside the safe area, where it stood: ${what}`);
      // the panels at the foot as on every touch screen: the minimap 150 px bottom left, SELECT, HOME and ARMY over it
      // as wide as it, the command card (three columns of 66 x 52) bottom right, 16 px (or the safe area) from the edges
      assert.deepEqual(p.minimap, [f('left'), h - f('bottom') - 150, f('left') + 150, h - f('bottom')], `the minimap bottom left, inside the safe area: ${what}`);
      assert.ok(Math.abs(p.cmd[2] - (w - f('right'))) < 0.5 && Math.abs(p.cmd[3] - (h - f('bottom'))) < 0.5, `the command card bottom right, inside the safe area: ${what}`);
      assert.ok(lay.cols === '66px 66px 66px' && lay.rows === '52px 52px', `its slots as on a phone's box: ${what}`);
      assert.ok(Math.abs(p.btnBox[0] - p.minimap[0]) <= 1 && Math.abs(p.btnArmy[2] - p.minimap[2]) <= 1 && Math.abs(p.btnBox[3] + 9 - p.minimap[1]) < 0.5 && p.btnBox[3] - p.btnBox[1] === 48, `SELECT, HOME and ARMY 48 px tall 9 px over the minimap, as wide as it: ${what}`);
      for (const [id, b] of Object.entries(p)) if (b) assert.ok(b[0] >= safe.left && b[1] >= safe.top && b[2] <= w - safe.right && b[3] <= h - safe.bottom, `#${id} inside the safe area: ${what}`);
      await d.eval(() => {
        endfall.fog(false); // (the dark past the map told from the ground, never from unexplored fog)
        const { WW, WH } = endfall.engine;
        for (const [x, y] of [[20, 20], [WW - 20, 20], [20, WH - 20], [WW - 20, WH - 20]]) endfall.engine.debugSpawn(0, 'observer', x, y); // (flyers: over the border's rock, the farthest out anything stands)
      });
      // two fingers pinch in over the map's middle until the zoom stops
      const touches = async (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
      for (let k = 0; k < 3; k++) {
        await touches('touchStart', [[w / 2 - 200, h / 2], [w / 2 + 200, h / 2]]);
        for (let i = 1; i <= 6; i++) await touches('touchMove', [[w / 2 - 200 + i * 30, h / 2], [w / 2 + 200 - i * 30, h / 2]]);
        await touches('touchEnd', []); await d.page.waitForTimeout(80);
      }
      const s = await d.eval(() => { const c = endfall.cam, v = endfall.view; return { zoom: c.zoom, limit: endfall.zoomMin, vw: v.w / c.zoom, vh: v.h / c.zoom }; });
      assert.ok(Math.abs(s.zoom - s.limit) < 1e-9, `pinched all the way out: ${JSON.stringify(s)}`);
      const map = await d.eval(() => [endfall.engine.WW, endfall.engine.WH]);
      const topRoom = p.top[3] + 8, footRoom = h - Math.min(p.minimap[1], p.btnBox[1]) + 4; // (render.js: up to the top bar's foot and 8 px; up to SELECT's top and 4 px)
      for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const where = `${cy ? 'bottom' : 'top'}-${cx ? 'right' : 'left'}`;
        await d.tapAt(p.minimap[0] + 4 + cx * 142, p.minimap[1] + 4 + cy * 142); // (the minimap's corner: the camera jumps, clamped)
        await d.page.waitForTimeout(200); // (the minimap shrinks back)
        // a finger drags the map toward the corner, twice (from the middle: clear of every panel)
        for (let k = 0; k < 2; k++) await d.dragTo(w / 2, h / 2, w / 2 + (cx ? -1 : 1) * w / 4, h / 2 + (cy ? -1 : 1) * h / 5);
        await d.page.waitForTimeout(300);
        const c = await d.eval(() => { const c = endfall.cam, v = endfall.view; return { x: c.x, y: c.y, zoom: c.zoom, vw: v.w / c.zoom, vh: v.h / c.zoom }; });
        assert.ok(Math.abs(c.zoom - s.zoom) < 1e-9 && Math.abs(c.x - (cx ? map[0] - c.vw : 0)) < 1e-6, `${where}: the camera at the map's side, not past it: ${JSON.stringify(c)}`);
        const past = cy ? (c.y + c.vh - map[1]) * c.zoom : -c.y * c.zoom; // (screen px past the map's top or foot)
        assert.ok(Math.abs(past - (cy ? footRoom : topRoom)) < 1, `${where}: past the ${cy ? `foot only as far as the panels cover (${footRoom} px)` : `top only as far as the bar covers (${topRoom} px)`}: ${past}`);
        const dark = await darkEdges(d);
        for (const e of ['left', 'right', 'top', 'bottom']) assert.ok(dark[e] < 0.02, `${where}: no dark along the ${e} edge (${Math.round(dark[e] * 100)}% of it): ${JSON.stringify(dark)}`);
        const b = await d.eval(([cx, cy]) => {
          const { G, cam, engine: { WW, WH } } = endfall, u = G.units.find(u => u.type === 'observer' && (u.x > WW / 2) === !!cx && (u.y > WH / 2) === !!cy);
          const y = u.y - endfall.unitTop(u.type) * 0.2, sx = (u.x - cam.x) * cam.zoom, sy = (y - cam.y) * cam.zoom, at = document.elementFromPoint(sx, sy);
          return { id: u.id, sx, sy, on: at?.id };
        }, [cx, cy]);
        assert.equal(b.on, 'game', `${where}: the Balloon is not under a bar or a panel: ${JSON.stringify(b)}`);
        // (a tap the slow software-rendered page takes late can read as a finger held on the map, a box that takes
        // nothing: tapped again, up to three times, as sendIdleToMine does)
        for (let k = 0; k < 3 && (await d.selection()).map(e => e.id).join() !== String(b.id); k++) await d.tapAt(b.sx, b.sy);
        assert.deepEqual((await d.selection()).map(e => e.id), [b.id], `${where}: the Balloon selected with a tap`);
      }
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

test('phones keep their box: on its side (844x390) the map in its box under the top bar, the camera as far past the edges as before (120 px; 60 at the top); upright (390x844) the box over the panels\' band; the split from a tablet (style.css): a coarse pointer at most 500 px tall on its side, or at most 620 px wide', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false, init: NO_FULL });
  try {
    const look = () => d.eval(() => {
      const st = document.getElementById('stage'), cs = getComputedStyle(st), b = st.getBoundingClientRect(), t = document.getElementById('top').getBoundingClientRect();
      endfall.cam.zoom = 1; endfall.centerOn(-1e5, -1e5); const a = [endfall.cam.x, endfall.cam.y];
      endfall.centerOn(1e5, 1e5); const v = endfall.view, z = [endfall.cam.x + v.w - endfall.engine.WW, endfall.cam.y + v.h - endfall.engine.WH];
      return { pos: getComputedStyle(document.getElementById('top')).position, border: cs.borderTopWidth, radius: cs.borderTopLeftRadius, stage: [b.left, b.top, b.right, b.bottom], top: [t.left, t.top, t.right, t.bottom], a, z, win: [innerWidth, innerHeight] };
    });
    const sizeTo = async (w, h) => { await d.page.setViewportSize({ width: w, height: h }); await d.page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h && endfall.view.w === Math.max(200, document.getElementById('stage').getBoundingClientRect().width | 0), [w, h], { timeout: 5000 }); };
    let got = await look();
    assert.ok(got.pos === 'static' && got.border === '1px' && got.radius === '6px', `the top bar in the flow, the stage a box: ${JSON.stringify(got)}`);
    assert.deepEqual(got.stage, [8, 38, 836, 386], `the box where it was: ${JSON.stringify(got)}`);
    assert.deepEqual([got.a, got.z], [[-120, -60], [120, 120]], `the camera's room past the edges as before: ${JSON.stringify(got)}`);
    await sizeTo(390, 844);
    got = await look();
    assert.ok(got.pos === 'static' && got.border === '1px' && got.radius === '6px', `upright: the top bar in the flow, the stage a box: ${JSON.stringify(got)}`);
    assert.ok(got.stage[0] === 8 && got.stage[1] === 56 && got.stage[2] === 382 && got.stage[3] < 844 - 150, `upright: the box over the band, where it was: ${JSON.stringify(got)}`);
    assert.ok([...got.a, ...got.z].every(v => v === 0), `upright: no room past the edges (the panels in a band below): ${JSON.stringify(got)}`);
    for (const [w, h, edge] of [[900, 500, false], [900, 501, true], [620, 900, false], [621, 900, true]]) {
      await sizeTo(w, h);
      got = await look();
      assert.equal(got.pos, edge ? 'fixed' : 'static', `${w}x${h}: ${edge ? 'a tablet, edge to edge' : 'a phone, its box'}: ${JSON.stringify(got)}`);
    }
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop: a held arrow key moves the map as many world px a second on any window at any zoom (the same time across the map)', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    // How fast a held ArrowRight moves the camera at zoom z (from the map's left edge), in world px a second of the game
    // loop's own time: each frame's step over its frame time, capped at 0.1 s as main.js's loop caps it (a busy,
    // software-drawn page draws few frames), the median frame. Read in the page from the frames' own timestamps.
    await d.eval(() => {
      const raf = window.requestAnimationFrame.bind(window), seen = window.__panFrames = [];
      window.requestAnimationFrame = (cb) => raf((t) => { cb(t); const last = seen[seen.length - 1]; if (last && last.t === t) last.x = endfall.cam.x; else seen.push({ t, x: endfall.cam.x }); });
    });
    const speed = async (size, z) => {
      await d.page.setViewportSize(size);
      await d.page.waitForFunction((w) => endfall.view.w <= w && endfall.view.w > w * 0.8, size.width, { timeout: 5000 });
      const st = await d.page.locator('#game').boundingBox();
      await d.page.mouse.move(st.x + st.width / 2, st.y + st.height / 3); // (away from the edges: no edge scroll)
      await d.eval((z) => { endfall.cam.zoom = z; endfall.centerOn(0, endfall.engine.WH / 2); }, z);
      await d.page.keyboard.down('ArrowRight');
      await d.eval(() => { window.__panFrames.length = 0; });
      await d.page.waitForTimeout(800);
      await d.page.waitForFunction(() => window.__panFrames.length >= 6, null, { timeout: 10000 });
      const frames = await d.eval(() => window.__panFrames.slice());
      await d.page.keyboard.up('ArrowRight');
      const steps = frames.slice(2).map((f, i) => (f.x - frames[i + 1].x) / Math.min(0.1, (f.t - frames[i + 1].t) / 1000)).sort((p, q) => p - q);
      return steps[steps.length >> 1];
    };
    const near = await speed({ width: 1280, height: 720 }, 2), far = await speed({ width: 640, height: 360 }, 1);
    assert.ok(Math.abs(near - 520) < 26 && Math.abs(far - 520) < 26, `520 world px a second at zoom 2 and at zoom 1 (before, 310 and 620): ${Math.round(near)} and ${Math.round(far)}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a click or a tap on a unit\'s body, well above its feet, selects it (desktop and phone)', async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      const core = coreOf(await d.state());
      const id = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'trooper', x, y), [core.x + 200, core.y + 40]);
      const u = (await d.state()).units.find(u => u.id === id);
      const { top, r } = await d.eval((id) => { const u = endfall.G.units.find(u => u.id === id); return { top: endfall.unitTop(u.type), r: u.r }; }, id);
      // Three quarters of the way up its art: past the old circle round its feet (its radius at 1.2, and a finger's reach).
      const up = top * 0.75;
      assert.ok(up > r * 1.2 + 16, `the point is on its body, not its feet: ${up} px up, radius ${r}`);
      await d.clickWorld(u.x, u.y - up);
      assert.deepEqual((await d.selection()).map(e => e.id), [id], `${d.touch ? 'phone' : 'desktop'}: the trooper selected`);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('a click or a tap on a building\'s drawn roof, above its footprint, selects it (desktop and phone)', async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      const core = coreOf(await d.state());
      const top = await d.eval((id) => endfall.bldgArtTop(id), core.id);
      // Halfway between the art's top and the footprint's north edge: on the roof, off the footprint.
      const y = (top + core.ty * 32) / 2;
      assert.ok(core.ty * 32 - y > 20, `the point is well above the footprint: ${core.ty * 32 - y} px`);
      await d.clickWorld(core.x, y);
      assert.deepEqual((await d.selection()).map(e => e.id), [core.id], `${d.touch ? 'phone' : 'desktop'}: the Castle selected`);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('chimney smoke only while a building works: an idle Blacksmith puffs nothing, one at a research puffs over its stack', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    await buildAndFinish(d, 'c', 'barracks', 0);
    const forge = await buildAndFinish(d, 'k', 'forge', 1);
    await d.centerOn(forge.x, forge.y); // (effects are made only near the view)
    // The puffs over this Blacksmith: spawned at its chimney's cap (the art's `looks`), over its footprint or just north of it.
    const box = [forge.tx * 32 - 16, forge.ty * 32 - 64, (forge.tx + forge.w) * 32 + 16, (forge.ty + forge.h) * 32];
    const inBox = (box) => endfall.effects().filter(e => e.anim === 'puff' && e.x >= box[0] && e.x < box[2] && e.y >= box[1] && e.y < box[3]).length;
    await d.page.waitForTimeout(1500); // real frames: the chimney puffs on the renderer's clock, not the sim's
    assert.equal(await d.eval(inBox, box), 0, 'idle and whole: no smoke');
    await d.clickEntity(forge.id);
    await d.pressCard('Weapons I');
    assert.ok(await d.eval((id) => !!endfall.G.bldgs.find(b => b.id === id).research, forge.id), 'a research under way');
    await d.page.waitForFunction((box) => endfall.effects().some(e => e.anim === 'puff' && e.x >= box[0] && e.x < box[2] && e.y >= box[1] && e.y < box[3]), box, { timeout: 8000 }); // (one puff every 0.4 s on average)
    assert.ok(await d.eval(inBox, box) > 0, 'working: its stack smokes');
  } finally { await d.close(); }
});

test('a unit north of a tall building is drawn behind it, our own as a silhouette through it; one south of it in front', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), T = 32;
    // Just north of the Castle (its tower rises over them at the 40-degree camera), and just south of it.
    const [behind, foe, front] = await d.eval(([c, T]) => [
      endfall.engine.debugSpawn(0, 'trooper', c.x + 0.5 * T, c.ty * T - 6), endfall.engine.debugSpawn(1, 'trooper', c.x - 0.5 * T, c.ty * T - 6),
      endfall.engine.debugSpawn(0, 'trooper', c.x, (c.ty + c.h) * T + 8)], [core, T]);
    const s = await d.state(), at = (id) => s.units.find(u => u.id === id);
    assert.ok(at(behind).y < core.ty * T + core.h * T && at(front).y >= (core.ty + core.h) * T, `placed north and south: ${at(behind).y}, ${at(front).y}`);
    await d.centerOn(core.x, core.y); await d.skip(0.1);
    // (a unit is in the draw order from the first frame drawn after it came: software WebGL may take longer over that
    // frame than `skip` waits)
    await d.page.waitForFunction((ids) => { const o = endfall.drawOrder(); return ids.every(id => o.some(x => x.id === id)); }, [behind, foe, front], { timeout: 15000 }).catch(() => {});
    const order = await d.eval(() => endfall.drawOrder()), of = (id) => order.find(o => o.id === id);
    const b = of(core.id), u = of(behind), e = of(foe), f = of(front);
    assert.ok(b && u && e && f && b.shown && u.shown && f.shown, `all drawn: ${JSON.stringify([b, u, e, f])}`);
    assert.ok(u.i < b.i && e.i < b.i, `the units north are drawn before (under) the Castle: ${u.i}, ${e.i} < ${b.i}`);
    assert.ok(f.i > b.i, `the unit south is drawn after (over) it: ${f.i} > ${b.i}`);
    assert.equal(u.silhouette, true, 'our own unit behind it shows its silhouette');
    assert.equal(f.silhouette, false, 'the one in front shows none');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('harvesters repair a damaged building (right-click on desktop, the Repair button on a phone)', { chromium: CDP_TOUCH }, async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      await d.grant(1000, 0);
      const depot = await buildAndFinish(d, 'w', 'depot', 0);
      if (d.touch) assert.deepEqual(await d.selection(), [], 'phone: after placing, the worker is let go');
      // (its builder waits beside it now: walked off, set-up, so a tap on the Cottage takes the Cottage)
      await d.eval(([id, x, y]) => endfall.engine.moveTo(endfall.G.units.find(u => u.id === id), x, y), [mine(await d.state(), 'harvester')[0].id, depot.x - 200, depot.y + 200]);
      await d.skip(4);
      const max = await d.eval((id) => endfall.G.bldgs.find(b => b.id === id).maxhp, depot.id);
      await d.eval((id) => endfall.engine.debugSetHp(id, 60), depot.id); // set-up: knock it down
      // The workers stopped (so no gold comes in while the repair's cost is measured, and they stand for a tap); a tap
      // may still pick a neighbor: retry, then follow the one selected.
      await d.stopByUI(mine(await d.state(), 'harvester').map(u => u.id));
      await d.key('Escape'); await d.key('Escape');
      let h = null;
      for (let i = 0; i < 4 && !h; i++) {
        await d.clickEntity(mine(await d.state(), 'harvester')[1 + i % 3].id);
        const sel = await d.selection();
        if (sel[0]?.type === 'harvester') h = sel[0];
      }
      assert.equal(h?.type, 'harvester');
      if (d.touch) { await d.pressCard('Repair'); await d.clickWorld(depot.x, depot.y); } else await d.rightClickWorld(depot.x, depot.y);
      assert.equal((await d.state()).units.find(u => u.id === h.id).task, 'repair', `${d.touch ? 'phone' : 'desktop'}: the harvester goes to repair`);
      if (d.touch) {
        // On a phone the harvester is let go once it has the job, so a tap on the map does not pull it off it.
        assert.equal((await d.selection()).length, 0, 'phone: released after the order');
        const st = await d.state();
        const [gx, gy] = [[220, 160], [-200, 180], [240, -160], [0, 260]].map(([dx, dy]) => [depot.x + dx, depot.y + dy])
          .find(([x, y]) => st.nodes.every(n => Math.hypot(n.x - x, n.y - y) > 80) && st.units.every(u => Math.hypot(u.x - x, u.y - y) > 60) && st.bldgs.every(b => Math.hypot(b.x - x, b.y - y) > 100));
        await d.clickWorld(gx, gy); // open ground
        assert.equal((await d.state()).units.find(u => u.id === h.id).task, 'repair', 'phone: a later tap does not redirect it');
      } else assert.equal((await d.selection())[0]?.id, h.id, 'desktop: the selection stays');
      const gold = (await d.state()).res[0];
      await d.skip(4);
      await d.clickEntity(depot.id);
      assert.match(await d.hudText('#selSub', /Repairing/), /Repairing/, 'the building shows it is being repaired');
      await until(d, async () => (await d.eval((id) => endfall.G.bldgs.find(b => b.id === id).hp, depot.id)) >= max, { seconds: 60, what: 'the repair' });
      assert.ok((await d.state()).res[0] < gold, 'repairs cost gold');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('a gold mine can be selected to see what is left (desktop click, phone tap)', async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      const s = await d.state(), core = coreOf(s);
      // The nearest mine with no worker by it (a tap prefers a unit within reach).
      const node = s.nodes.filter(n => n.type === 'mine' && s.units.every(u => Math.hypot(u.x - n.x, u.y - n.y) > 80))
        .sort((a, b) => Math.hypot(a.x - core.x, a.y - core.y) - Math.hypot(b.x - core.x, b.y - core.y))[0];
      await d.clickWorld(node.x, node.y);
      const sel = await d.selection();
      assert.deepEqual(sel.map(e => e.kind), ['node'], `${d.touch ? 'phone' : 'desktop'}: the mine is selected`);
      const left = await d.eval((id) => endfall.map.nodes.find(n => n.id === id).amount, node.id);
      assert.match(await d.hudText('#selSub', /left/), new RegExp(`^${left} gold left`), 'shows what is left');
      assert.equal((await d.card()).length, 0, 'nothing to command on a mine');
      assert.match(await d.hudText('#selName', /Gold mine/), /Gold mine/);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('control groups: Ctrl+number saves the selection, the number recalls it, a tab shows the saved group', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const h = mine(await d.state(), 'harvester')[0];
    await d.clickEntity(h.id);
    await d.page.keyboard.press('Control+1');
    assert.match((await d.toasts()).join(' '), /Group 1 saved/);
    assert.equal(await d.page.locator('#groups button[data-k="1"]').count(), 1, 'a tab for the saved group');
    await d.key('Escape');
    assert.equal((await d.selection()).length, 0);
    await d.key('1');
    assert.equal((await d.selection())[0]?.id, h.id, 'the number key recalls the group');
    await d.key('Escape');
    await d.page.locator('#groups button[data-k="1"]').click();
    assert.equal((await d.selection())[0]?.id, h.id, 'so does its tab');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the Shore map (64x64, hidden from the list: opened by ?map=): each people starts in its cove (every ground unit walks since the re-theme), water drawn', { engines: true }, async () => {
  const ctx = await browserContext(DESKTOP);
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(`${baseUrl()}?map=12`, { waitUntil: 'networkidle' }); // (12: Mirror Lake, maps.js MAPS)
    await page.waitForFunction(() => !!window.endfall);
    await openBoard(page);
    await board(page).race(1, 'vael');
    assert.equal(await page.locator('#mapSel option:checked').textContent(), 'Mirror Lake · up to 2', 'listed while it is the map chosen');
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    const got = await page.evaluate(() => {
      const { G, map, engine } = endfall;
      const hq = (t) => G.bldgs.find(b => b.team === t && b.d.hq);
      const at = (b) => engine.ground(b.tx + 1, b.ty + 1);
      return { kind: G.mapKind, me: at(hq(0)), foe: at(hq(1)), deep: Array.from(map.height).filter(h => h <= -2).length };
    });
    assert.deepEqual([got.kind, got.me, got.foe], [6, 'land', 'land'], 'the Shore map, both peoples on land');
    assert.ok(got.deep > 50, `deep water on the map: ${got.deep} tiles`);
    await page.evaluate(() => endfall.skip(20));
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('basic single player fits the screen, swaps both factions, and plays the chosen duel', { engines: true }, async () => {
  for (const device of [{ viewport: { width: 1440, height: 900 } }, PHONE, { ...PHONE, viewport: { width: 390, height: 844 } }]) {
    const ctx = await browserContext(device), page = await ctx.newPage();
    const press = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      await press('#btnSolo');
      const brand = page.locator('#menuBasic .brand');
      assert.equal(await brand.innerText(), 'Ebbfall');
      const wordmark = await brand.boundingBox(), heading = await page.locator('#basicTitle').boundingBox();
      assert.ok(wordmark.y >= 0 && wordmark.y + wordmark.height <= heading.y, 'the wordmark is above the heading');
      assert.equal(await page.locator('#basicTitle').innerText(), 'Choose your side');
      assert.ok(await page.locator('#basicSummary').isHidden(), 'a plain duel shows no summary line');
      assert.deepEqual([await page.locator('[name="basicRace"]:checked').inputValue(), await page.locator('[name="basicLevel"]:checked').inputValue()], ['vael', '0']);
      assert.deepEqual(await page.locator('.sideName').allTextContents(), ['Expedition', 'Kingdom']);
      assert.doesNotMatch((await page.locator('.sideCard').allInnerTexts()).join(' '), /\d/);
      assert.deepEqual(await page.locator('.sideRole').allTextContents(), ['You', 'Computer']);
      await page.locator('.sideArt img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
      if (device.viewport.height > 480) {
        // The pictures have set heights (a width-driven height made the menu flicker on Android, Nov 28) and are
        // anchored at the top, where each headquarters stands: whatever is trimmed comes off the bottom.
        const shown = await page.locator('.sideArt img').evaluateAll(imgs => imgs.map(img => {
          const frame = img.parentElement.getBoundingClientRect(), s = getComputedStyle(img);
          const scaled = Math.max(frame.width / img.naturalWidth, frame.height / img.naturalHeight) * img.naturalHeight;
          return { top: s.objectPosition.split(' ')[1] === '0%', share: frame.height / scaled };
        }));
        assert.ok(shown.every(s => s.top && s.share >= 0.55), `each picture shows its top, the headquarters, at least 55% of its height: ${JSON.stringify(shown)}`);
      }
      const indicators = () => page.locator('.sideRadio').evaluateAll(radios => radios.map(radio => ({
        visible: radio.getBoundingClientRect().width > 0 && getComputedStyle(radio).borderRadius === '50%',
        filled: getComputedStyle(radio).backgroundColor === getComputedStyle(radio).borderTopColor,
        check: getComputedStyle(radio, '::after').borderBottomStyle === 'solid',
        border: getComputedStyle(radio.closest('.sideCard')).borderTopWidth,
      })));
      const on = { visible: true, filled: true, check: true, border: '3px' };
      const off = { visible: true, filled: false, check: false, border: '1px' };
      assert.deepEqual(await indicators(), [on, off]);
      const [first, second] = await page.locator('.sideCard').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().toJSON()));
      assert.ok(first.right <= second.left || first.bottom <= second.top, 'Expedition first');
      assert.ok(await page.locator('#start .card').evaluate(c => c.scrollHeight <= c.clientHeight + 1 && c.scrollWidth <= c.clientWidth + 1));
      const misses = await page.locator('#menuBasic input, #menuBasic button:visible').evaluateAll(controls => controls.filter(c => {
        const { left, top, width, height, right, bottom } = c.getBoundingClientRect();
        return width < 44 || height < 44 || left < 0 || top < 0 || right > innerWidth || bottom > innerHeight
          || !c.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      }).map(c => c.id || c.value));
      assert.deepEqual(misses, [], 'every target is reachable without scrolling');

      if (device.hasTouch) {
        await press('[name="basicRace"][value="humans"]');
        await press('[name="basicLevel"][value="2"]');
      } else {
        const kingdom = page.locator('.sideCard').nth(1);
        const brightness = () => kingdom.locator('img').evaluate(img => getComputedStyle(img).filter);
        await brand.hover();
        assert.equal(await brightness(), 'brightness(0.8)');
        await kingdom.hover();
        assert.equal(await brightness(), 'none');
        await brand.hover();
        await kingdom.locator('input').focus();
        assert.equal(await brightness(), 'none');
        await page.locator('[name="basicRace"]:checked').focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator(':focus').inputValue(), 'humans');
        if (process.env.ENDFALL_ENGINE !== 'webkit') assert.equal(await kingdom.evaluate(card => getComputedStyle(card).outlineStyle), 'solid'); // (WebKit keeps :focus-visible off after a scripted focus)
        await page.locator('[name="basicLevel"]:checked').focus();
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); // Easy, Medium, Hard (no wrap: WebKit stops at the ends)
        assert.equal(await page.locator(':focus').inputValue(), '2');
      }
      assert.deepEqual(await indicators(), [off, on]);
      assert.deepEqual(await page.locator('.sideRole').allTextContents(), ['Computer', 'You']);
      assert.deepEqual([await page.locator('[name="basicRace"]:checked').inputValue(), await page.locator('[name="basicLevel"]:checked').inputValue()], ['humans', '2']);
      await press('#btnBasicBack');
      assert.ok(await page.locator('#menuHome').isVisible());
      await press('#btnSolo');
      await press('#btnBasicPlay');
      await page.waitForFunction(() => endfall.G.units.length && document.getElementById('start').hidden);
      assert.deepEqual(await page.evaluate(() => [endfall.G.factions, endfall.G.diff, endfall.G.seed]), [['humans', 'vael'], 2, 1291]);
      if (!device.hasTouch) {
        // Fast-forward the unattended base until the result card appears.
        for (let i = 0; i < 50 && !await page.evaluate(() => endfall.G.over); i++) await page.evaluate(() => endfall.skip(30));
        await press('#btnAgain');
      } else {
        await press('#btnPause'); await press('#btnQuit');
      }
      assert.ok(await page.locator('#menuBasic').isVisible(), 'back at the view that launched the game');
    } finally { await ctx.close(); }
  }
});

test('basic setup links save a duel, yield to challenges, and preserve a custom board', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  const visit = (query) => page.goto(baseUrl() + query, { waitUntil: 'load' });
  const saved = () => page.evaluate(() => localStorage.getItem('endfall.seats'));
  const checkDuel = async () => {
    await page.locator('#btnBasicPlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[name="basicRace"]:checked').inputValue(), 'humans');
    assert.equal(await page.locator('[name="basicLevel"]:checked').inputValue(), '1');
    assert.deepEqual(await page.locator('.sideRole').allTextContents(), ['Computer', 'You']);
  };
  try {
    await visit('?side=Kingdom&level=2&map=4#setup');
    await page.waitForFunction(() => !!window.endfall);
    await checkDuel();
    assert.equal(page.url(), baseUrl() + '?map=4#setup');
    await page.reload();
    await page.locator('#btnSolo').click();
    await checkDuel();
    const duel = await saved();

    const code = encode({ map: 4, side: 0, secs: 60, spots: [{ race: 'vael', team: 0 }, { race: 'humans', team: 1, diff: 0 }] });
    await visit(`?vs=${code}&side=kingdom&level=3`);
    await page.locator('#menuSolo').waitFor({ state: 'visible' });
    assert.match(await page.locator('#soloNote').innerText(), /CHALLENGE/);
    assert.match(await page.locator('#soloBoard [data-k="tok0"]').getAttribute('aria-label'), /EXPEDITION/);
    assert.equal(await saved(), duel, 'the mixed link leaves the saved duel alone');
    assert.equal(new URL(page.url()).search, '');

    await page.reload();
    await openBoard(page);
    await board(page).add();
    const custom = await saved();
    await visit('?side=expedition&level=3');
    await page.locator('#btnResetDuel').waitFor({ state: 'visible' });
    assert.ok(await page.locator('#basicChoices').isHidden());
    assert.match(await page.locator('#basicSummary').innerText(), /Custom match · 3 seats/);
    assert.equal(await saved(), custom);
  } finally { await ctx.close(); }
});

test('basic single player preserves custom seats, remembers the view, and resets only on request', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage(), seats = board(page);
  const press = (sel) => page.locator(sel).click();
  const saved = () => page.evaluate(() => [localStorage.getItem('endfall.seats'), localStorage.getItem('endfall.map')]);
  const custom = async (count, blocked = false) => {
    const before = await saved();
    await press('#btnBasic');
    assert.deepEqual(await saved(), before, 'opening Basic preserves the board and map');
    assert.ok(await page.locator('#basicChoices').isHidden());
    assert.ok(await page.locator('#btnResetDuel').isVisible());
    assert.equal(await page.locator('#basicSummary').innerText(), `Custom match · ${count} seats · Gold Crown${blocked ? ' · Everyone is on one side' : ''}`);
    assert.equal(await page.locator('#btnBasicPlay').isDisabled(), blocked);
  };
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall);
    await openBoard(page);
    await page.selectOption('#mapSel', '5');
    await seats.race(0, 'humans'); // Kingdom mirror
    await custom(2);
    await press('#btnCustomize');
    await seats.race(1, 'random');
    await custom(2);
    await press('#btnCustomize');
    await seats.race(1, 'vael'); await seats.side(1, 0);
    await custom(2, true);
    await press('#btnCustomize');
    await seats.add(); // a third seat on its own team
    await seats.diff(2, 2);
    const before = await saved();
    await page.reload({ waitUntil: 'networkidle' });
    await press('#btnSolo');
    assert.ok(await page.locator('#menuSolo').isVisible(), 'Customize remembered across visits');
    await custom(3);
    await page.reload({ waitUntil: 'networkidle' });
    await press('#btnSolo');
    assert.ok(await page.locator('#menuBasic').isVisible(), 'Basic remembered across visits');
    await press('#btnBasicPlay');
    await page.waitForFunction(() => window.endfall && endfall.G.units.length && document.getElementById('start').hidden);
    assert.deepEqual(await page.evaluate(() => [endfall.G.factions, endfall.G.teams, endfall.engine.diffOf(2), endfall.G.seed]),
      [['humans', 'vael', 'vael'], [0, 0, 1], 2, 2940], 'Play starts the custom board intact');
    await press('#btnPause'); await press('#btnQuit');
    assert.deepEqual(await saved(), before);
    await press('#btnResetDuel');
    assert.ok(await page.locator('#basicChoices').isVisible());
    assert.ok(await page.locator('#basicSummary').isHidden());
    assert.deepEqual([await page.locator('[name="basicRace"]:checked').inputValue(), await page.locator('[name="basicLevel"]:checked').inputValue()], ['humans', '0']);
    await press('#btnCustomize');
    assert.deepEqual(await seats.sides(), [['YOU'], ['COMPUTER 1']]);
    assert.match(await page.locator('#soloBoard [data-k="tok0"]').getAttribute('aria-label'), /^YOU KINGDOM/);
  } finally { await ctx.close(); }
});

test('the menu: every map offered in one list (96x96 first, no 64x64 one), the opponent and sound; the choices start the game', { engines: true }, async () => {
  for (const device of [DESKTOP, PHONE]) {
    const ctx = await browserContext(device);
    const page = await ctx.newPage();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      const touch = !!device.hasTouch, press = (sel) => touch ? page.locator(sel).tap() : page.locator(sel).click();
      assert.ok(await page.locator('#start').isVisible(), 'straight to the menu (no tap-to-play screen)');
      await openBoard(page);
      assert.deepEqual((await page.$$eval('#mapSel option', os => os.map(o => o.textContent))).slice(0, 4), ['Dust Quarter · up to 4', 'Gold Crown · up to 4', 'Long Steppe · up to 4', 'Random · up to 4'], 'named maps, nothing given away');
      assert.equal(await page.locator('#mapSel option').count(), 8, 'every map of the two sizes offered');
      assert.equal(await page.locator('#mapSel').inputValue(), '4', 'the standard map at 96x96 is the default');
      // The opponent's level: in its token's sheet (LEVEL), its name only.
      await board(page).open(1);
      assert.deepEqual(await page.$$eval('#soloSheet [data-k^="diff:"]', bs => bs.map(b => b.textContent)), ['EASY', 'MEDIUM', 'HARD'], 'three levels at launch, exactly');
      assert.equal(await page.locator('#soloSheet [data-k="diff:2"]').textContent(), 'HARD', 'Hard is the sim\'s level 2 (its level 3 is not offered)');
      assert.match(await page.locator('#soloSheet [data-k="diff:2"]').getAttribute('title'), /gathers a little faster than you/, 'Hard\'s bonus told in its chip');
      assert.equal(await page.locator('#soloSheet [data-k^="diff:"].on').textContent(), 'EASY', 'new players start on Easy');
      const level = touch ? 2 : 1; // (Medium on the desktop, Hard on the phone: the sim's level 2)
      await press(`#soloSheet [data-k="diff:${level}"]`);
      assert.deepEqual(await page.$$eval('#soloSheet .opt .lbl', ls => ls.map(l => l.textContent)), ['RACE', 'LEVEL', 'SIDE']);
      assert.equal(await page.locator('#soloSheet .hint, #soloSheet [aria-describedby]').count(), 0, 'no line on what a level means');
      await press('#soloSheet [data-k="done"]');
      assert.ok(await page.locator('#soloSheet').isHidden(), 'DONE closes the sheet');
      await page.locator('#mapSel').selectOption('5');
      await press('#cornerSound'); // (the speaker in the corner)
      assert.equal(await page.locator('#cornerSound').getAttribute('aria-pressed'), 'false');
      await press('#btnStart');
      await page.waitForFunction(() => endfall.G.units.length > 0);
      assert.deepEqual(await page.evaluate(() => [endfall.G.seed, endfall.G.diff, endfall.G.mapKind]), [2940, level, 1], 'the chosen map (always the same layout, its hidden character) and opponent');
      assert.equal(await page.locator('#btnSound').getAttribute('aria-pressed'), 'false', 'sound off in the game too');
      // How to play from the pause menu: the help sheet over it; the game stays paused; back to the pause menu.
      await press('#btnPause'); await press('#btnPauseHelp');
      assert.ok(await page.locator('#helpSheet').isVisible(), 'How to play opens');
      const t0 = await page.evaluate(() => endfall.G.time); await page.waitForTimeout(600);
      assert.equal(await page.evaluate(() => endfall.G.time), t0, 'the game stays paused under it');
      await press('#btnHelpClose');
      assert.ok(await page.locator('#helpSheet').isHidden() && await page.locator('#pause').isVisible(), 'back to the pause menu');
      await press('#btnResume');
      // The choices are remembered.
      await page.reload({ waitUntil: 'networkidle' }); await page.waitForFunction(() => !!window.endfall);
      assert.ok(await page.locator('#menuHome').isVisible() && await page.locator('#menuSolo').isHidden(), 'the menu opens on its first page');
      await press('#btnSolo');
      assert.match(await page.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label'), touch ? /Hard/ : /Medium/, 'opponent remembered');
      assert.equal(await page.locator('#soloBoard [data-k="tok1"] .lvl i.on').count(), [0, 1, 2].indexOf(level) + 1, 'its level as pips (three)');
      assert.equal(await page.locator('#cornerSound').getAttribute('aria-pressed'), 'false', 'sound choice remembered');
      // The random map is a new one each game.
      assert.equal(await page.locator('#mapSel').inputValue(), '5', 'the map remembered');
      await page.locator('#mapSel').selectOption('7'); await press('#btnStart');
      await page.waitForFunction(() => endfall.G.units.length > 0);
      assert.ok(![1291, 2940, 1582].includes(await page.evaluate(() => endfall.G.seed)), 'a freshly generated map');
    } finally { await ctx.close(); }
  }
});

test('no 64x64 map in the list: a new single player game is two players on a 96x96 map, and starts; a saved hidden map opens the default; a challenge on one plays it', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await openBoard(page);
    const options = () => page.$$eval('#mapSel option', os => os.map(o => [+o.value, o.textContent]));
    const listed = await options();
    assert.deepEqual(listed.filter(([i, t]) => [0, 1, 2, 3, 12, 13].includes(i) || / up to 2$/.test(t)), [], `no 64x64 map: ${JSON.stringify(listed)}`);
    assert.equal(await page.locator('#mapSel option:checked').textContent(), 'Dust Quarter · up to 4', 'the default: a 96x96 map');
    assert.deepEqual(await board(page).spots(), ['YOU', 'COMPUTER 1', '+', '', '', '', '', ''], 'two players');
    assert.equal(await page.locator('#mapPreview').evaluate(c => c.width), 96);
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    const got = await page.evaluate(() => [endfall.engine.MW, endfall.G.factions.length, endfall.G.bldgs.filter(b => b.d.hq).map(b => [b.tx, b.ty])]);
    assert.deepEqual(got.slice(0, 2), [96, 2], 'two seats on 96x96');
    assert.equal(got[2].length, 2, 'a headquarters each, two starts free');
    const [[ax, ay], [bx, by]] = got[2];
    assert.ok(Math.hypot(ax - bx, ay - by) > 50, `the two far apart: ${JSON.stringify(got[2])}`);
    await page.evaluate(() => endfall.skip(5));
    // A map saved before they were hidden (Mirror Lake): the default instead.
    await page.evaluate(() => localStorage.setItem('endfall.map', '12'));
    await page.reload({ waitUntil: 'networkidle' }); await page.waitForFunction(() => !!window.endfall);
    await page.locator('#btnSolo').click();
    assert.equal(await page.locator('#mapSel').inputValue(), '4', 'a saved hidden map: the default');
    // A challenge link on a hidden map (Ashen Basin) plays it, listed while chosen; another map picked, gone from the list.
    const code = encode({ map: 0, side: 1, secs: 200, spots: [{ race: 'humans', team: 0 }, { race: 'vael', team: 1, diff: 1 }] });
    await page.goto(`${baseUrl()}?vs=${code}`, { waitUntil: 'networkidle' }); await page.waitForFunction(() => !!window.endfall);
    assert.equal(await page.locator('#mapSel option:checked').textContent(), 'Ashen Basin · up to 2', 'the challenge\'s map');
    await page.locator('#mapSel').selectOption('5');
    assert.deepEqual((await options()).map(([i]) => i), listed.map(([i]) => i), 'once another is picked: the list without it');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('the menu opens on two modes (TUTORIAL, OPTIONS and PLAY OFFLINE small under them, for a newcomer and after a game alike); each opens its page, BACK returns; the sound icon on every page; YOU can be RANDOM', { engines: true, skip: notIn(['webkit'], 'it checks where the focus goes, and a headless WebKit page moves it only while it has the window\'s focus (now and then)') }, async () => {
  for (const device of [DESKTOP, PHONE]) {
    const ctx = await browserContext(device), page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' }); // (on this machine the dev relay's address is known)
      await page.waitForFunction(() => !!window.endfall);
      const press = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
      const shown = (sel) => page.locator(sel).isVisible();
      assert.ok(await shown('#menuHome') && await page.locator('#menuSolo').isHidden(), 'the first page');
      assert.deepEqual(await page.$$eval('#menuHome .mode', bs => bs.map(b => b.textContent)), ['SINGLE PLAYER', 'MULTIPLAYER'], 'two modes');
      assert.ok(await shown('#linkDocs') && !(await shown('#btnStart')) && !(await shown('#soloBoard')), 'Learn more there (the docs home); the game\'s choices are not');
      assert.ok(await shown('#cornerSound'), 'the sound icon on the first page');
      assert.deepEqual(await page.$$eval('#menuHome .row .ib:not([hidden])', bs => bs.map(b => b.textContent)), ['TUTORIAL', 'OPTIONS', 'PLAY OFFLINE'], 'TUTORIAL (the guided game); OPTIONS (NAME, on every device); PLAY OFFLINE (nothing to install here)');
      // Learn more: the docs home, in a new tab (test/e2e/docs.e2e.mjs); the version on the build stamp.
      assert.equal(await page.locator('#linkDocs').getAttribute('href'), './docs/');
      assert.match(await page.locator('#buildStamp').getAttribute('data-build'), /^[0-9a-f]{12}$/, 'the version: the build online play compares');
      // SINGLE PLAYER: its page, the sides board (YOU on your side, AI 1 the enemy), no SOUND row; BACK.
      await openBoard(page);
      assert.ok(await shown('#menuSolo') && await page.locator('#menuHome').isHidden(), 'single player opens its page');
      assert.deepEqual(await board(page).sides(), [['YOU'], ['COMPUTER 1']]);
      assert.deepEqual(await board(page).spots(), ['YOU', 'COMPUTER 1', '+', '', '', '', '', ''], 'eight spots: you, an AI, + SEAT in the next');
      assert.deepEqual(await page.$$eval('#soloBoard .tok', ts => ts.map(t => [t.getAttribute('aria-label'), t.querySelector('.race').textContent])),
        device.hasTouch ? [['YOU EXP, Expedition, Side 1: edit', 'EXP'], ['COMPUTER 1 KING, Kingdom, Easy, Side 2: edit', 'KING']] : [['YOU EXPEDITION, Side 1: edit', 'EXPEDITION'], ['COMPUTER 1 KINGDOM, Easy, Side 2: edit', 'KINGDOM']],
        'each token says what it shows first, then the rest; a phone\'s short race; a first visit: the Expedition against the Kingdom, on Easy');
      assert.equal(await page.locator('#soloBoard .tok b').first().evaluate(b => getComputedStyle(b).fontSize), device.hasTouch ? '16px' : '12px', 'a phone reads 16 px');
      // YOUR sheet: the race (RANDOM too) and the side, a dialog; Escape closes it and gives the focus back to the token.
      await page.locator('#soloBoard [data-k="tok0"]').focus(); await page.keyboard.press('Enter');
      assert.ok(await page.locator('#soloSheet').evaluate(d => d.open && d.matches(':modal') && d.getAttribute('aria-labelledby') === 'sheetTitle'), 'a modal dialog, named by its title');
      assert.deepEqual(await page.$$eval('#soloSheet [role="radiogroup"]', gs => gs.map(g => g.getAttribute('aria-label'))), ['Race', 'Side'], 'your seat: its race and side, no level');
      assert.deepEqual(await page.$$eval('#soloSheet [data-k^="race:"]', bs => bs.map(b => b.textContent)), ['EXPEDITION', 'KINGDOM', 'RANDOM'], 'the Expedition first');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'race:vael', 'the focus on the lit chip (yours on a first visit: the Expedition)');
      for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        assert.ok(await page.evaluate(() => !document.activeElement.closest('#soloBoard, .row, .maprow')), `${key}: nothing behind the sheet takes the focus`);
      }
      await page.locator('#sheetTitle').click(); // (a click on the sheet's own words: Escape still closes it)
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('#soloSheet').isHidden());
      assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'tok0', 'Escape: the focus back on the token');
      assert.equal(await page.locator('#lblSound').count(), 0, 'no SOUND row');
      assert.ok(await shown('#btnStart') && await shown('#cornerSound') && !(await page.locator('#btnFirst').count()), 'START GAME and the sound icon (no TUTORIAL here: it is on the first page)');
      await press('#btnSoloBack');
      assert.ok(await shown('#menuHome') && await page.locator('#menuSolo').isHidden(), 'BACK: the first page');
      // MULTIPLAYER: the lobby's join form, the same sound icon in the corner; BACK.
      await press('#btnOnline');
      assert.ok(await shown('#onlineJoin') && await page.locator('#start').isHidden(), 'multiplayer: the join form');
      assert.equal(await page.locator('#onlineJoin h2').textContent(), 'MULTIPLAYER', 'its title: the button\'s');
      assert.equal(await page.locator('#onlineHow').textContent(), 'Play friends online. NEW ROOM gives you a link to send. Got a link? Open it. A code? Type it, tap JOIN.', 'how it works, in a line or two');
      assert.ok(await shown('#onlineHow'));
      const v = page.viewportSize(), b = await page.locator('#cornerSound').boundingBox();
      assert.ok(b.x + b.width > v.width - 70 && b.y < 70 && b.width >= 44 && b.height >= 44, `the sound icon top right, a finger wide: ${JSON.stringify(b)}`);
      await press('#cornerSound');
      assert.equal(await page.locator('#cornerSound').getAttribute('aria-pressed'), 'false', 'sound off from the lobby');
      await press('#btnOnlineBack');
      assert.ok(await shown('#menuHome'), 'BACK: the first page');
      assert.equal(await page.locator('#cornerSound').getAttribute('aria-pressed'), 'false', 'one setting: the menu\'s icon says off too');
      // YOU = RANDOM: each START draws a race (drawn with Math.random: pinned here to see both).
      await press('#btnSolo'); await board(page).race(0, 'random');
      const startAs = async (r) => {
        await page.evaluate((r) => { Math.random = () => r; }, r);
        await press('#btnStart'); await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
        return page.evaluate(() => endfall.G.factions[endfall.G.me]);
      };
      assert.equal(await startAs(0.9), 'vael', 'RANDOM drew the Expedition');
      assert.equal(await page.locator('#btnSound').getAttribute('aria-pressed'), 'false', 'the game\'s sound follows the menu\'s');
      await press('#btnSound'); // (on again, from the game's top bar)
      await press('#btnPause'); await press('#btnQuit');
      assert.ok(await shown('#menuSolo'), 'leaving a game against the AI: the single player page, one tap from the next');
      await press('#btnSoloBack'); assert.ok(await shown('#menuHome'));
      assert.equal(await page.locator('#cornerSound').getAttribute('aria-pressed'), 'true', 'the top bar\'s setting on the menu');
      // A game played (left: lost): the same first page.
      assert.deepEqual(await page.$$eval('#menuHome .modes .mode.big:not([hidden])', bs => bs.map(b => b.textContent)), ['SINGLE PLAYER', 'MULTIPLAYER'], 'two modes');
      assert.deepEqual(await page.$$eval('#menuHome .row .ib:not([hidden])', bs => bs.map(b => b.textContent)), ['TUTORIAL', 'OPTIONS', 'PLAY OFFLINE'], 'TUTORIAL still there after a game');
      await press('#btnSolo');
      assert.match(await page.locator('#soloBoard [data-k="tok0"]').getAttribute('aria-label'), /^YOU (RND, Random|RANDOM),/, 'RANDOM still chosen');
      assert.equal(await startAs(0.1), 'humans', 'and the next game the Kingdom');
      await press('#btnPause'); await press('#btnQuit'); await press('#btnSoloBack');
      assert.deepEqual(await storedRecord(page), { 'vael:0': [0, 1], 'humans:0': [0, 1] }, 'RANDOM\'s games on the record of the race each drew');
      assert.ok(await page.locator('#btnTutorial').isVisible(), 'games on the record: TUTORIAL stays on the first page');
      assert.equal(await page.locator('#record').count(), 0, 'no record on the first page');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

test('one menu for everyone: SINGLE PLAYER and MULTIPLAYER big, TUTORIAL small beside OPTIONS, the same on a first visit, after a game started and after games played; TUTORIAL starts the guided game, and is on the first page only', { engines: true }, async () => {
  for (const device of [DESKTOP, PHONE, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]) {
    const ctx = await browserContext(device), page = await ctx.newPage(), what = `${device.viewport.width}x${device.viewport.height}`;
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const press = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
    const box = (sel) => page.locator(sel).boundingBox();
    /** The first page as a player reads it: its big buttons, its small ones, its footer's links (innerText: what shows). */
    const rows = () => page.evaluate(() => ['#menuHome .modes > button', '#menuHome .row > button', '#menuLinks > a'].map(sel => [...document.querySelectorAll(sel)].filter(b => b.offsetParent).map(b => b.innerText)));
    const MENU = [['SINGLE PLAYER', 'MULTIPLAYER'], ['TUTORIAL', 'OPTIONS', 'PLAY OFFLINE'], ['Learn more', 'Send feedback']];
    /** The page laid out: the two modes big and amber on one line, the small row under them, everything on screen. */
    const laidOut = async (when) => {
      assert.deepEqual(await rows(), MENU, `${what}, ${when}`);
      const [solo, online, tutorial, options] = [await box('#btnSolo'), await box('#btnOnline'), await box('#btnTutorial'), await box('#btnOptions')], v = page.viewportSize();
      assert.ok(solo.height >= 60 && tutorial.height >= 44 && tutorial.height < solo.height && tutorial.y >= solo.y + solo.height && Math.abs(tutorial.y - options.y) < 1 && Math.abs(tutorial.height - options.height) < 1,
        `${what}, ${when}: the modes big, TUTORIAL a small button like OPTIONS under them: ${JSON.stringify([solo, online, tutorial, options])}`);
      if (!device.hasTouch) await page.mouse.move(1, 1); // (the pointer off the buttons: a hover is not their color)
      assert.deepEqual(await page.evaluate(() => ['btnSolo', 'btnOnline', 'btnTutorial', 'btnOptions'].map(id => getComputedStyle(document.getElementById(id)).backgroundColor)),
        ['rgb(245, 165, 36)', 'rgb(245, 165, 36)', 'rgb(24, 35, 51)', 'rgb(24, 35, 51)'], `${what}, ${when}: the modes amber, TUTORIAL quiet`);
      for (const sel of ['#btnTutorial', '#btnSolo', '#btnOnline', '#btnOptions', '#btnInstall', '#linkDocs', '#linkFeedback']) {
        const b = await box(sel); assert.ok(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width + 0.5 && b.y + b.height <= v.height + 0.5, `${what}, ${when}: ${sel} on screen: ${JSON.stringify(b)}`);
      }
      assert.ok(await page.locator('#start .card.menu').evaluate(c => c.scrollHeight <= c.clientHeight + 1), `${what}, ${when}: the page does not scroll`);
      assert.equal(await page.locator('#menuHero, #btnFirstHome, .hero').count(), 0, 'no first-visit layout');
    };
    try {
      await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      // A first visit: nothing stored.
      assert.deepEqual(await page.evaluate(() => [localStorage.getItem('endfall.games'), localStorage.getItem('endfall.record')]), [null, null], 'a first visit');
      await laidOut('a first visit');
      assert.equal(await page.locator('#btnTutorial').getAttribute('title'), 'A guided game on Easy: a short checklist shows you the way');
      // The footer's words read over the field: a backing behind them.
      assert.notEqual(await page.locator('#menuFoot').evaluate(e => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', `${what}: the footer has a backing`);
      // TUTORIAL is on the first page only.
      await press('#btnSolo');
      assert.ok(await page.locator('#menuBasic').isVisible() && !(await page.locator('#btnTutorial').isVisible()), `${what}: single player, no TUTORIAL there`);
      await press('#btnBasicBack');
      // It starts the guided game, on Easy.
      await press('#btnTutorial');
      await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
      assert.match(await page.locator('#tut').textContent(), /1\/[78]/, `${what}: the guided game`);
      assert.equal(await page.evaluate(() => endfall.G.diff), 0, 'on Easy');
      // Left unfinished (the page closed and opened again): the same menu.
      await page.reload({ waitUntil: 'networkidle' }); await page.waitForFunction(() => !!window.endfall);
      assert.equal(await page.evaluate(() => localStorage.getItem('endfall.games')), '1', 'a game was started here');
      await laidOut('a game started');
      // The tutorial played to its end (conceded: the end is what matters), then a game against the AI lost: the same
      // menu, TUTORIAL still offered; a tutorial is not on the record.
      await press('#btnTutorial');
      await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
      await page.evaluate(() => endfall.engine.concede());
      await page.locator('#end').waitFor({ state: 'visible' });
      await press('#btnAgain');
      assert.ok(await page.locator('#menuHome').isVisible(), `${what}: after the tutorial, the first page`);
      assert.deepEqual(await storedRecord(page), {}, 'a tutorial is not on the record');
      await laidOut('the tutorial over');
      await press('#btnSolo'); await press('#btnBasicPlay');
      await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
      await page.evaluate(() => endfall.engine.concede());
      await page.locator('#end').waitFor({ state: 'visible' });
      assert.notDeepEqual(await storedRecord(page), {}, 'a game on the record');
      await page.reload({ waitUntil: 'networkidle' }); await page.waitForFunction(() => !!window.endfall);
      await laidOut('games played');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

test('a room link and a challenge link on a first visit land where they always did (the lobby\'s join form, the challenge\'s setup), by their plain and their card addresses; BACK from either: the first page', { engines: true }, async () => {
  const code = encode({ map: 4, side: 2, secs: 754, spots: [{ race: 'vael', team: 0 }, { race: 'humans', team: 1, diff: 2 }] });
  for (const device of [DESKTOP, PHONE]) for (const [path, lands] of [['?room=BCDFGH', 'room'], ['r/BCDFGH', 'room'], [`?vs=${code}`, 'vs'], [`vs/${code}`, 'vs']]) {
    const ctx = await browserContext(device), page = await ctx.newPage(), what = `${path} (${device.viewport.width} px)`;
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const press = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
    try {
      await page.goto(baseUrl() + path, { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.endfall && location.pathname === '/', null, { timeout: 60000 }); // (a card address goes on to the game's page)
      assert.deepEqual(await page.evaluate(() => [localStorage.getItem('endfall.games'), localStorage.getItem('endfall.record'), localStorage.getItem('endfall.guided')]), [null, null, null], `${what}: a first visit`);
      if (lands === 'room') {
        await page.locator('#onlineJoin').waitFor({ state: 'visible' });
        assert.ok(await page.locator('#start').isHidden(), `${what}: the lobby, not the menu`);
        assert.equal(await page.locator('#roomCode').inputValue(), 'BCD-FGH', `${what}: the room's code filled in`);
        assert.equal(await page.evaluate(() => location.search), '?room=BCDFGH', `${what}: the room in the address`);
      } else {
        assert.ok(await page.locator('#menuSolo').isVisible() && await page.locator('#menuHome').isHidden(), `${what}: the single-player page`);
        assert.equal(await page.locator('#soloNote').textContent(), 'CHALLENGE · won in 12:34 · beat it', `${what}: the challenge's line`);
        assert.equal(await page.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label').then(t => /Kingdom|KINGDOM/.test(t) && /Hard/.test(t)), true, `${what}: the challenge's board, not a first visit's`);
        assert.equal(await page.evaluate(() => location.search), '', `${what}: the address cleaned`);
      }
      assert.ok(!(await page.locator('#menuHome').isVisible()), `${what}: not the first page`);
      // BACK: the first page.
      await press(lands === 'room' ? '#btnOnlineBack' : '#btnSoloBack');
      assert.ok(await page.locator('#menuHome').isVisible() && await page.locator('#menuHome .modes #btnSolo.big').isVisible() && await page.locator('#btnTutorial').isVisible(), `${what}: BACK, the first page`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

test('the setup names each AI\'s level beside its pips (EASY, MEDIUM, HARD), whole on a desktop and a phone; with no board saved a game is Easy, you the Expedition against the Kingdom; a saved board is kept', async () => {
  for (const device of [DESKTOP, PHONE, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]) {
    const ctx = await browserContext(device), page = await ctx.newPage(), what = `${device.viewport.width}x${device.viewport.height}`;
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const press = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
    const seats = board(page);
    /** Each token: its level in words (null: no level), its lit pips, and whether the words are whole: not cut, inside
     *  the token, clear of the race before them and the side's tag after. */
    const levels = () => page.$$eval('#soloBoard .tok', ts => ts.map(t => {
      const w = t.querySelector('.lw'); if (!w) return [null, 0, true];
      const r = w.getBoundingClientRect(), tok = t.getBoundingClientRect(), tag = t.querySelector('.stag').getBoundingClientRect(), race = t.querySelector('.race').getBoundingClientRect(), pips = t.querySelector('.lvl').getBoundingClientRect();
      return [w.innerText, t.querySelectorAll('.lvl i.on').length, w.scrollWidth <= w.clientWidth + 1 && r.width > 0 && r.right <= tag.left && r.right <= tok.right && pips.left >= race.right && r.left >= pips.right];
    }));
    try {
      await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      await openBoard(page);
      // No board saved: you, the Expedition, against the Kingdom on Easy.
      assert.deepEqual(await levels(), [[null, 0, true], ['EASY', 1, true]], `${what}: EASY beside one pip`);
      assert.match(await page.locator('#soloBoard [data-k="tok0"]').getAttribute('aria-label'), /^YOU (EXP, Expedition|EXPEDITION),/, `${what}: you, the Expedition`);
      assert.match(await page.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label'), /^COMPUTER 1 (KING, Kingdom|KINGDOM), Easy,/, `${what}: against the Kingdom, on Easy`);
      assert.equal(await page.evaluate(() => localStorage.getItem('endfall.seats')), null, 'a default, not a choice: nothing saved');
      await press('#btnStart');
      await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
      assert.deepEqual(await page.evaluate(() => [endfall.G.factions, endfall.G.diff]), [['vael', 'humans'], 0], `${what}: the game the board showed`);
      await press('#btnPause'); await press('#btnQuit');
      await page.locator('#menuSolo').waitFor({ state: 'visible' });
      assert.match(await page.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label'), /^COMPUTER 1 (KING, Kingdom|KINGDOM), Easy,/, `${what}: the same default after a game`);
      // Every level in words, and the widest board: a mirror on Medium, a third seat (as the last AI), Hard.
      await seats.diff(1, 1);
      assert.deepEqual(await levels(), [[null, 0, true], ['MEDIUM', 2, true]], `${what}: MEDIUM`);
      await seats.add();
      await seats.diff(2, 2);
      assert.deepEqual(await levels(), [[null, 0, true], ['MEDIUM', 2, true], ['HARD', 3, true]], `${what}: HARD on the new seat`);
      await seats.race(0, 'humans'); await seats.race(1, 'humans'); await seats.race(2, 'random'); // (you the Kingdom too: a mirror)
      assert.deepEqual(await levels(), [[null, 0, true], ['MEDIUM', 2, true], ['HARD', 3, true]], `${what}: whole beside KINGDOM and RANDOM too`);
      // The board is the player's now: kept on the next visit, a mirror too.
      await page.reload({ waitUntil: 'networkidle' }); await page.waitForFunction(() => !!window.endfall);
      await press('#btnSolo');
      assert.deepEqual((await levels()).map(l => l[0]), [null, 'MEDIUM', 'HARD'], `${what}: the saved levels`);
      assert.match(await page.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label'), /^COMPUTER 1 (KING, Kingdom|KINGDOM), Medium,/, `${what}: the saved mirror kept`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

test('MULTIPLAYER only where a relay is known: none from a strange host, unless the build has the published relay', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    // The game from a host that is not this machine's or a LAN's (the dev relay's address is not guessed there).
    await page.route('http://ebbfall.test/**', async (r) => { const u = new URL(r.request().url()); r.fulfill({ response: await r.fetch({ url: baseUrl() + u.pathname.slice(1) + u.search }) }); });
    await page.goto('http://ebbfall.test/', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    assert.ok(await page.locator('#btnSolo').isVisible(), 'SINGLE PLAYER');
    // (CI builds the published game, VITE_RELAY_URL set: there it must offer MULTIPLAYER from any host)
    const baked = await page.evaluate(() => endfall.online.baked);
    if (baked) assert.ok(await page.locator('#btnOnline').isVisible(), `the published relay (${baked}): MULTIPLAYER`);
    else assert.ok(await page.locator('#btnOnline').isHidden(), 'no MULTIPLAYER');
  } finally { await ctx.close(); }
});

test('the menu works before the game has loaded: MULTIPLAYER at first paint, SINGLE PLAYER, START GAME waits saying so', async () => {
  // First paint: the page's HTML alone, no scripts run (a build with the published relay shows MULTIPLAYER there).
  const bare = await browserContext({ ...DESKTOP, javaScriptEnabled: false }), still = await bare.newPage();
  let painted;
  try { await still.goto(baseUrl()); painted = await still.locator('#btnOnline').isVisible(); } finally { await bare.close(); }
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let release = () => {};
  try {
    // The sim's WASM and the art held back: the game cannot load until they are let through.
    const held = new Promise(r => { release = r; });
    await page.route(/\.wasm$|\/art\//, async (r) => { await held; await r.continue().catch(() => {}); });
    await page.goto(baseUrl(), { waitUntil: 'domcontentloaded' });
    await page.locator('#btnOnline').waitFor({ timeout: 10000 }); // (this machine: the dev relay's address, from online.js)
    await openBoard(page);
    await page.locator('#menuSolo').waitFor({ timeout: 5000 });
    assert.ok(await page.evaluate(() => !window.endfall), 'the single-player page opened before the game loaded');
    await page.locator('#btnStart').click();
    assert.equal(await page.locator('#btnStart').textContent(), 'LOADING…', 'START GAME says it waits');
    assert.ok(await page.locator('#btnStart').isDisabled(), 'and takes no second tap');
    assert.ok(await page.locator('#start').isVisible(), 'the menu stays meanwhile');
    assert.ok(await page.locator('#btnSoloBack').isEnabled(), 'and BACK still works (it would call the start off)');
    release();
    await page.waitForFunction(() => window.endfall && endfall.G.units.length > 0 && document.getElementById('start').hidden, null, { timeout: 60000 });
    assert.equal(await page.locator('#btnStart').textContent(), 'Play', 'the button is itself again');
    const baked = await page.evaluate(() => endfall.online.baked);
    assert.equal(painted, !!baked, baked ? 'the published relay: MULTIPLAYER at first paint' : 'no relay in the build: MULTIPLAYER hidden in the HTML');
    assert.deepEqual(errors, []);
  } finally { release(); await ctx.close(); }
});

test('a game that never finishes loading: START GAME waits, BACK calls it off, and the menu goes on working', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  let release = () => {};
  try {
    const held = new Promise(r => { release = r; });
    await page.route(/assets\/main-[^/]*\.js$/, async (r) => { await held; await r.continue().catch(() => {}); }); // (the game's chunk: stalled)
    await page.goto(baseUrl(), { waitUntil: 'domcontentloaded' });
    await page.locator('#btnSolo').click(); await page.locator('#menuBasic').waitFor();
    await page.locator('#btnBasicPlay').click();
    assert.equal(await page.locator('#btnBasicPlay').textContent(), 'LOADING…');
    await page.locator('#btnBasicBack').click();
    assert.ok(await page.locator('#menuHome').isVisible(), 'BACK works while the game loads');
    await page.locator('#btnInstall').click(); // (PLAY OFFLINE: nothing to install here; the service worker is registered once the game's load is over: not yet)
    await page.waitForFunction(() => /^Saving for offline…/.test(document.getElementById('homeOfflineMsg').textContent), null, { timeout: 10000 });
    await page.locator('#btnSolo').click();
    assert.equal(await page.locator('#btnBasicPlay').textContent(), 'Play', 'the start was called off: the button is itself again');
    assert.ok(await page.locator('#btnBasicPlay').isEnabled());
    release(); // (now it loads: nothing starts by itself)
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await page.waitForTimeout(300);
    assert.ok(await page.locator('#start').isVisible() && await page.evaluate(() => endfall.G.units.length === 0), 'no game started behind the menu');
    await page.locator('#btnBasicPlay').click();
    await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden, null, { timeout: 30000 });
  } finally { release(); await ctx.close(); }
});

test('a game that could not load says so on the menu: START GAME reads RELOAD, and reloads', async () => {
  const ctx = await browserContext({ ...DESKTOP, serviceWorkers: 'block' }), page = await ctx.newPage(); // (the service worker, registered all the same, would fetch the game past the route)
  try {
    let tries = 0;
    await page.route(/assets\/main-[^/]*\.js$/, (r) => { tries++; return r.abort(); });
    await page.goto(baseUrl(), { waitUntil: 'domcontentloaded' });
    await page.locator('#loadFailed').waitFor({ timeout: 10000 });
    assert.match(await page.locator('#loadFailed').textContent(), /could not load/);
    const top = await page.evaluate(() => { const b = document.getElementById('loadFailed').getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('#loadFailed') !== null; });
    assert.ok(top, 'the line is on the menu, not under it');
    await page.locator('#btnSolo').click();
    assert.equal(await page.locator('#btnBasicPlay').textContent(), 'RELOAD');
    const before = tries;
    await Promise.all([page.waitForEvent('load'), page.locator('#btnBasicPlay').click()]);
    await page.waitForFunction(() => !!document.getElementById('loadFailed'), null, { timeout: 10000 });
    assert.ok(tries > before, 'RELOAD loaded the page again (and the game with it)');
  } finally { await ctx.close(); }
});

test('a queued unit is cancelled with a click or tap on it, for a full refund', async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      await d.grant(1000, 0);
      const core = coreOf(await d.state());
      await d.clickEntity(core.id);
      await d.pressCard('Villager'); await d.pressCard('Villager'); await d.pressCard('Villager');
      assert.equal((await d.state()).bldgs.find(b => b.id === core.id).queue.length, 3);
      const gold = (await d.state()).res[0];
      const box = '#queue';
      assert.equal(await d.page.locator(`${box} .qi`).count(), 3, `${d.touch ? 'phone' : 'desktop'}: the queue shows`);
      assert.equal(await d.page.locator(`${box} .qi svg.ico.gl`).count(), 3, 'each slot shows its train button\'s symbol');
      const second = d.page.locator(`${box} .qi[data-i="1"]`);
      await (d.touch ? second.tap() : second.click());
      const after = await d.state();
      assert.equal(after.bldgs.find(b => b.id === core.id).queue.length, 2, 'one unit cancelled');
      assert.ok(after.res[0] >= gold + 50, 'refunded');
      assert.equal(await d.page.locator(`${box} .qi`).count(), 2, 'the queue updates');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('phone: a long-press on a command button shows what it is and costs, without pressing it', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(2000, 0);
    await buildAndFinish(d, 'c', 'barracks', 1); // (the advanced page opens with a Barracks)
    const h = mine(await d.state(), 'harvester')[0];
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === h.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(h.id); } // (a miner moves: again until it is picked)
    await d.pressCard('Build'); await d.readyCard('Advanced'); await d.pressCard('Advanced'); // the Blacksmith is on the advanced page
    const forge = d.page.locator('#cmd button', { hasText: 'Blacksmith' });
    const b = await forge.boundingBox();
    const cdp = await d.page.context().newCDPSession(d.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
    await d.page.waitForTimeout(700);
    const info = d.page.locator('#cmdInfo');
    assert.ok(await info.isVisible(), 'details show while held');
    const text = await info.textContent();
    assert.match(text, /Blacksmith/); assert.match(text, /300/); assert.match(text, /Needs a Barracks/);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await d.page.waitForTimeout(150);
    assert.equal(await d.eval(() => endfall.ui.place), null, 'the long-press did not start placing a Blacksmith');
    await info.waitFor({ state: 'hidden', timeout: 5000 }); // the details go a moment after the finger lifts
    // Hold a grayed-out button while the money arrives (the card is rebuilt under the finger): no error, no press.
    await d.grant(0, 0);
    await d.pressCard('Back'); // to the basic page
    const depot = await d.page.locator('#cmd button', { hasText: 'Cottage' }).boundingBox();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: depot.x + depot.width / 2, y: depot.y + depot.height / 2 }] });
    await d.page.waitForTimeout(200); await d.grant(5000, 5000); await d.page.waitForTimeout(500);
    assert.ok(await info.isVisible(), 'details still show after the rebuild');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await info.waitFor({ state: 'hidden', timeout: 5000 }); // and go after the lift
    assert.equal(await d.eval(() => endfall.ui.place), null, 'no Cottage placement started');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

/** Every box inside the selection console lies within it (nothing spills out or is cut off). */
async function insideConsole(d, sel) {
  const box = await d.page.locator('#info').boundingBox();
  for (const b of await d.page.locator(sel).evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, c: e.className || e.id }; }).filter(b => b.w > 0))) // (hidden ones are fine)
    assert.ok(b.x >= box.x - 1 && b.y >= box.y - 1 && b.x + b.w <= box.x + box.width + 1 && b.y + b.h <= box.y + box.height + 1, `${b.c} inside the console: ${JSON.stringify(b)} vs ${JSON.stringify(box)}`);
}

for (const [label, device] of [['phone', PHONE], ['small phone', { ...PHONE, viewport: { width: 667, height: 375 } }]]) {
  test(`${label}: the console fits a full queue, a turret's figures and long names`, async () => {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      await d.grant(5000, 5000);
      const core = coreOf(await d.state());
      await d.clickEntity(core.id);
      for (let i = 0; i < 5; i++) await d.pressCard('Villager');
      assert.equal(await d.page.locator('#queue .qi').count(), 5);
      await insideConsole(d, '#queue .qi, #queue .prod, #selPor, #hpNum');
      const id = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'trooper', x, y), [core.x + 140, core.y + 140]);
      await d.clickEntity(id);
      await insideConsole(d, '#mod .st, #hpNum, #selName');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

/** The console's who side (portrait, name, health) and its production queue: the boxes, each unit's x, every slot. */
const queueLayout = (d) => d.page.evaluate(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }, q = document.querySelector('#queue');
  return {
    who: Object.fromEntries(['selPor', 'selName', 'life'].map(id => [id, box(document.getElementById(id))])),
    queue: box(q), units: [...q.querySelectorAll('.qi')].map(e => box(e)[0]), slots: [...q.querySelectorAll('.qi, .qe')].map(box),
  };
});

// The production queue fills from the left, the unit in training first, in a fixed row of slots (the free ones empty
// outlines): the portrait, the name and the health stay where they are from the first unit queued to a full queue and
// as units finish, on a desktop and on a phone, for both races. Idle, a factory shows no slots: its line has the room.
for (const [race, R] of [['humans', { hq: 'core', worker: 'harvester', factory: ['c', 'barracks'], unit: 'Guard' }],
  ['vael', { hq: 'conflux', worker: 'lumen', factory: ['i', 'siphon'], unit: 'Sellsword' }]]) { // (a Recruiting post's six places hold five Sellswords)
  test(`the production queue fills from the left and nothing in the console moves (${race})`, { chromium: CDP_TOUCH }, async () => {
    for (const device of [DESKTOP, PHONE]) {
      const d = await newGame(device, 1, 4242, { ai: false, race });
      const where = `${race}, ${d.touch ? 'phone' : 'desktop'}`;
      try {
        await d.grant(5000, 5000);
        if (R.supply) await buildAndFinish(d, ...R.supply, 0, R); // (room for five 2-supply Sellswords)
        const f = await buildAndFinish(d, ...R.factory, 1, R);
        await d.clickEntity(f.id);
        const queued = async () => (await d.state()).bldgs.find(b => b.id === f.id).queue.length;
        const shown = (n) => d.page.waitForFunction((n) => document.querySelectorAll('#queue .qi').length === n, n, { timeout: 5000 });
        await d.page.waitForFunction(() => !document.querySelector('#queue'), null, { timeout: 5000 });
        const max = await d.eval(() => endfall.engine.QUEUE_MAX);
        assert.equal(max, 5, 'the queue holds five');
        await d.pressCard(R.unit);
        assert.equal(await queued(), 1, `${where}: 1 queued (toasts: ${(await d.toasts()).join(' | ')})`);
        await shown(1);
        const empty = await queueLayout(d); // (the layout from the first unit on)
        assert.equal(empty.slots.length, max, `${where}: every slot is drawn once one is queued`);
        const check = async (n, what) => {
          await shown(n);
          const l = await queueLayout(d);
          assert.equal(l.units.length, n, `${where}, ${what}: ${n} queued`);
          assert.ok(l.units.every((x, i) => !i || x > l.units[i - 1]), `${where}, ${what}: left to right ${l.units}`);
          if (n) assert.ok(Math.abs(l.units[0] - l.queue[0]) < 0.5, `${where}, ${what}: the first at the queue's left edge (${l.units[0]} vs ${l.queue[0]})`);
          assert.deepEqual(l.who, empty.who, `${where}, ${what}: the portrait, name and health stay put`);
          assert.deepEqual([l.queue, l.slots], [empty.queue, empty.slots], `${where}, ${what}: the queue keeps its place and its slots`);
        };
        for (let n = 2; n <= max; n++) {
          await d.pressCard(R.unit);
          assert.equal(await queued(), n, `${where}: ${n} queued (toasts: ${(await d.toasts()).join(' | ')})`);
          if (n === 3 || n === max) await check(n, `${n} queued`);
        }
        await d.pressCard(R.unit); // one more than it holds
        assert.equal(await queued(), max, `${where}: a full queue takes no more`);
        await until(d, async () => (await queued()) === max - 1, { seconds: 60, step: 1, what: `the first ${R.unit} to finish` });
        await check(max - 1, 'the first one finished');
        assert.deepEqual(d.errors, []);
      } finally { await d.close(); }
    }
  });
}

// A factory that also researches (the Kingdom's Stables; no Expedition factory does) shows its research beside its queue (over it on small phones): the queued units stay in their slots, the
// research shows with its own bar, and nothing in the console moves when the research starts or ends; a queued unit is
// still cancelled with a tap. All four screens.
const SMALL_PHONE = { ...PHONE, viewport: { width: 667, height: 375 } }, UPRIGHT = { ...PHONE, viewport: { width: 412, height: 915 } };
for (const [race, R] of [['humans', { hq: 'core', worker: 'harvester', steps: [['c', 'barracks'], ['k', 'forge'], ['f', 'airfield']], unit: 'Rider', tech: 'Horseshoes', name: 'Horseshoes', devices: [DESKTOP, SMALL_PHONE, PHONE, UPRIGHT] }]]) {
  test(`a factory's research shows beside its queue, and nothing in the console moves as it starts and ends (${race})`, async () => {
    for (const device of R.devices) {
      const d = await newGame(device, 1, 4242, { ai: false, race });
      const where = `${race}, ${device.viewport.width}x${device.viewport.height}`;
      try {
        await d.grant(5000, 5000);
        let f; for (const [i, [hot, type]] of R.steps.entries()) f = await buildAndFinish(d, hot, type, i, R);
        await d.clickEntity(f.id);
        const layout = () => d.page.evaluate(() => {
          const box = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }, q = document.querySelector('#queue'), r = document.querySelector('#qres');
          return {
            who: Object.fromEntries(['selPor', 'selName', 'life'].map(id => [id, box(document.getElementById(id))])),
            queue: box(q), slots: [...q.querySelectorAll('.qi, .qe')].map(box), units: [...q.querySelectorAll('.qi')].map(e => box(e)[0]),
            res: r && box(r), researching: !!r && !r.classList.contains('idle') && getComputedStyle(r).visibility === 'visible', title: r?.title,
          };
        });
        const shown = (n) => d.page.waitForFunction((n) => document.querySelectorAll('#queue .qi').length === n, n, { timeout: 5000 });
        await d.page.waitForFunction(() => !document.querySelector('#queue'), null, { timeout: 5000 }); // (idle: no slots, its line instead)
        await d.pressCard(R.unit);
        await shown(1);
        const idle = await layout(); // (the layout from the first unit on: `idle`, nothing researching)
        assert.ok(idle.res, `${where}: the research has its room beside the queue`);
        assert.equal(idle.researching, false, `${where}: nothing researching, nothing shown`);
        await d.pressCard(R.unit);
        await shown(2);
        const queued = await layout();
        assert.deepEqual([queued.who, queued.queue, queued.slots, queued.res], [idle.who, idle.queue, idle.slots, idle.res], `${where}: two queued, nothing moved`);
        // The research, started from the card.
        await d.pressCard(R.tech);
        assert.ok(await d.eval((id) => !!endfall.G.bldgs.find(b => b.id === id).research, f.id), `${where}: researching (toasts: ${(await d.toasts()).join(' | ')})`);
        await d.page.waitForFunction(() => document.querySelector('#qres:not(.idle)'), null, { timeout: 5000 });
        const both = await layout();
        assert.ok(both.researching, `${where}: the research shows`);
        assert.equal(both.title, 'Researching ' + R.name, `${where}: it says which`);
        assert.equal(both.units.length, 2, `${where}: the queued units still show`);
        assert.deepEqual(both.units, queued.units, `${where}: in their slots`);
        assert.deepEqual([both.who, both.queue, both.slots, both.res], [idle.who, idle.queue, idle.slots, idle.res], `${where}: the research started, nothing moved`);
        await insideConsole(d, '#queue .qi, #queue .qe, #queue .prod, #qres, #selPor, #hpNum');
        const [num, life] = await d.page.evaluate(() => ['hpNum', 'life'].map(id => document.getElementById(id).getBoundingClientRect().right));
        assert.ok(num <= life + 0.5, `${where}: the health figure whole (${num} vs ${life})`);
        await d.page.screenshot({ path: `/tmp/qres-shots/${race}-${device.viewport.width}x${device.viewport.height}.png` }).catch(() => {});
        // A tap on the second unit still cancels it; the research goes on.
        const second = d.page.locator('#queue .qi[data-i="1"]');
        await (d.touch ? second.tap() : second.click());
        const now = (await d.state()).bldgs.find(b => b.id === f.id);
        assert.equal(now.queue.length, 1, `${where}: the tapped unit cancelled`);
        assert.ok(await d.eval((id) => !!endfall.G.bldgs.find(b => b.id === id).research, f.id), `${where}: the research goes on`);
        // The research ends: its tile goes, its room stays.
        await until(d, async () => !(await d.eval((id) => endfall.G.bldgs.find(b => b.id === id).research, f.id)), { seconds: 90, step: 5, what: `${R.name} to finish` });
        // (the unit left in the queue may have finished first: with nothing queued and nothing researching, the factory is
        // idle, its slots gone and its line in their room)
        if ((await d.state()).bldgs.find(b => b.id === f.id).queue.length) {
          await d.page.waitForFunction(() => document.querySelector('#qres.idle'), null, { timeout: 5000 });
          const done = await layout();
          assert.equal(done.researching, false, `${where}: done, the research tile goes`);
          assert.deepEqual([done.who, done.queue, done.slots, done.res], [idle.who, idle.queue, idle.slots, idle.res], `${where}: the research ended, nothing moved`);
        } else await d.page.waitForFunction(() => !document.querySelector('#queue') && !document.querySelector('#qres'), null, { timeout: 5000 });
        assert.deepEqual(d.errors, []);
      } finally { await d.close(); }
    }
  });
}

// The console fits every phone, fluidly: the Stables with a full queue and a research (the Expedition's Factory, its
// Drones: its queue alone, as it researches nothing), at every landscape
// width from 640 to 900 (360 and 390 high) and upright from 360 to 430 wide: the name and the health figure whole,
// everything inside the console (and its module), clear of the command card and the minimap. Every unit's and
// building's name of both races is tried in that console too (the widest module there is), and every unit's name in a
// capital unit's (the most figures): whole, on one line or two, inside the console.
for (const [race, R] of [['humans', { hq: 'core', worker: 'harvester', steps: [['w', 'depot'], ['c', 'barracks'], ['k', 'forge'], ['f', 'airfield']], unit: 'Rider', tech: 'Horseshoes', capital: 'knight' }],
  ['vael', { hq: 'conflux', worker: 'lumen', steps: [['w', 'substation'], ['i', 'siphon'], ['g', 'loom'], ['c', 'kiln']], unit: 'Drone', tech: null, capital: 'bruiser' }]]) {
  test(`the console fits every phone width with a full queue and a research (${race})`, async () => {
    const d = await newGame(PHONE, 1, 4242, { ai: false, race });
    try {
      await d.grant(5000, 5000);
      let f; for (const [i, [hot, type]] of R.steps.entries()) f = await buildAndFinish(d, hot, type, i, R);
      await d.clickEntity(f.id);
      const queued = async () => (await d.state()).bldgs.find(b => b.id === f.id).queue.length;
      for (let i = 0; i < 5; i++) await d.pressCard(R.unit);
      assert.equal(await queued(), 5, `a full queue (toasts: ${(await d.toasts()).join(' | ')})`);
      if (R.tech) {
        await d.pressCard(R.tech);
        await d.page.waitForFunction(() => document.querySelector('#qres:not(.idle)'), null, { timeout: 5000 });
      }
      await d.page.evaluate(() => document.fullscreenElement && document.exitFullscreen()); // (a page in full screen keeps its size)
      await d.page.waitForFunction(() => !document.fullscreenElement);
      /** Each name of both races in the console as it stands (set in one go, measured and put back before a frame
       *  can draw it again): the ones cut off or spilling out of the console. */
      const names = (kinds) => d.page.evaluate((kinds) => {
        const E = endfall.engine, h = document.getElementById('selName'), was = h.textContent, bad = [];
        const box = (id) => document.getElementById(id).getBoundingClientRect(), info = box('info');
        for (const k of kinds) for (const { name } of Object.values(E[k])) {
          h.textContent = name;
          const cut = h.scrollWidth > h.clientWidth || h.scrollHeight > h.clientHeight + 1; // (a third line, clamped)
          const out = ['selName', 'life', 'hpNum'].some(id => { const b = box(id); return b.top < info.top - 0.5 || b.bottom > info.bottom + 0.5 || b.left < info.left - 0.5 || b.right > info.right + 0.5; });
          if (cut || out || box('hpNum').right > box('life').right + 0.5) bad.push(name + (cut ? ' cut' : ' outside'));
        }
        h.textContent = was;
        return bad;
      }, kinds);
      const sizes = [];
      for (const h of [360, 390]) for (let w = 640; w <= 900; w += 20) sizes.push([w, h]);
      for (let w = 360; w <= 430; w += 10) sizes.push([w, 860]);
      for (const [w, h] of sizes) {
        const where = `${race}, ${w}x${h}`;
        await d.page.setViewportSize({ width: w, height: h });
        // (keep it full: units finish meanwhile, a Drone every 12 s; measured again if one finished in between)
        let m;
        for (let tries = 0; tries < 4 && !(m && m.units === 5); tries++) {
          while (await queued() < 5) await d.pressCard(R.unit);
          await d.page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
          m = await d.page.evaluate(() => {
            const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom, c: e.id || e.className.baseVal || e.className }; }, $ = (id) => document.getElementById(id);
            const name = $('selName'), num = $('hpNum');
            return {
              info: r($('info')), mod: r($('mod')), life: r($('life')), num: r(num), cmd: r($('cmd')), minimap: r($('minimap')),
              parts: [...document.querySelectorAll('#queue .qi, #queue .qe, #queue .prod, #qres, #qres > *, #selPor, #selName, #life, #hpNum')].map(r),
              slots: [...document.querySelectorAll('#queue .qi, #queue .qe, #queue .prod, #qres, #qres > *')].map(r),
              units: document.querySelectorAll('#queue .qi').length, researching: !!document.querySelector('#qres:not(.idle)'),
              nameCut: name.scrollWidth > name.clientWidth, numCut: num.scrollWidth > num.clientWidth,
            };
          });
        }
        const inside = (a, o) => a.x >= o.x - 0.5 && a.y >= o.y - 0.5 && a.r <= o.r + 0.5 && a.b <= o.b + 0.5;
        const apart = (a, o) => a.r <= o.x + 0.5 || o.r <= a.x + 0.5 || a.b <= o.y + 0.5 || o.b <= a.y + 0.5;
        assert.equal(m.units, 5, `${where}: the full queue shows`);
        assert.equal(m.researching, !!R.tech, `${where}: the research shows (if any)`);
        assert.ok(!m.nameCut, `${where}: the name whole`);
        assert.ok(!m.numCut && m.num.r <= m.life.r + 0.5, `${where}: the health figure whole (${m.num.r} vs ${m.life.r})`);
        for (const p of m.parts) assert.ok(inside(p, m.info), `${where}: ${p.c} inside the console ${JSON.stringify([p, m.info])}`);
        for (const p of m.slots) assert.ok(inside(p, m.mod), `${where}: ${p.c} inside its module ${JSON.stringify([p, m.mod])}`);
        assert.ok(apart(m.info, m.cmd), `${where}: clear of the command card ${JSON.stringify([m.info, m.cmd])}`);
        assert.ok(apart(m.info, m.minimap), `${where}: clear of the minimap ${JSON.stringify([m.info, m.minimap])}`);
        assert.deepEqual(await names(['UNITS', 'BUILDINGS']), [], `${where}: every name whole and inside the console`);
        if ([640, 740, 760, 780, 360, 430].includes(w) && h !== 390) await d.page.screenshot({ path: `/tmp/qres-shots/fit-${race}-${w}x${h}.png` }).catch(() => {});
      }
      // A capital unit (its figures the most a unit shows): every unit's name in its console, at the narrowest sizes.
      const f0 = await d.eval((id) => endfall.G.bldgs.find(b => b.id === id), f.id);
      const cap = await d.eval(([k, x, y]) => endfall.engine.debugSpawn(0, k, x, y), [R.capital, f0.x - 260, f0.y - 200]); // (clear of the new flyers)
      assert.ok(cap, `a ${R.capital}`);
      for (const [w, h] of [[640, 360], [720, 360], [740, 360], [360, 860], [430, 860]]) {
        await d.page.setViewportSize({ width: w, height: h });
        for (let i = 0; i < 5 && !(await d.selection()).some(e => e.id === cap); i++) await d.clickEntity(cap);
        assert.deepEqual((await d.selection()).map(e => e.id), [cap], `${race}, ${w}x${h}: the ${R.capital} selected`);
        await d.page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.deepEqual(await names(['UNITS']), [], `${race}, ${w}x${h}, a ${R.capital}'s console: every unit's name whole and inside`);
      }
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

test('a box over units and buildings selects only the units, and only the fighters among them', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.skip(5);
    // (a crew of four inside the mine for 7.5 s at a time: a moment with two of them out)
    await d.skipUntil(() => endfall.G.units.filter(u => u.team === 0 && u.d.worker && !u.inside).length >= 2, null, { seconds: 30, step: 0.2 });
    const out = await d.eval(() => endfall.G.units.filter(u => u.team === 0 && u.d.worker && !u.inside).map(u => u.id));
    const s = await d.state(), core = coreOf(s), hs = mine(s, 'harvester').filter(h => out.includes(h.id));
    // A box round the Core and its harvesters out of the mine, wherever the gold lies (a clump to one flank).
    const xs = [core.x, ...hs.map(h => h.x)], ys = [core.y, ...hs.map(h => h.y)];
    const box = [Math.min(...xs) - 30, Math.min(...ys) - 30, Math.max(...xs) + 30, Math.max(...ys) + 30];
    await d.boxSelect(...box); // the Core and the harvesters beside it
    const sel = await d.selection();
    assert.ok(sel.length >= 1 && sel.every(e => e.kind === 'unit'), `units only: ${JSON.stringify(sel)}`);
    await d.boxSelect(core.x - 20, core.y - 20, core.x + 20, core.y + 20); // the Core alone
    assert.deepEqual((await d.selection()).map(e => e.type), ['core'], 'a box with no units selects the building');
    // A soldier among the workers: the box takes the soldier only.
    const id = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'trooper', x, y), [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]);
    await d.boxSelect(...box);
    assert.deepEqual((await d.selection()).map(e => e.id), [id], 'fighters in the box: the workers are left out');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

// What a unit or building is for: a short line under the health bar on the console where it fits whole (a desktop,
// with or without a queue; a phone without one: an idle factory shows no empty slots, its line has their room), else none; its full description on the portrait, by hover (its title)
// or a long press (the command card's details panel). Never does the command card move or shrink.
for (const [label, device] of [['desktop', DESKTOP], ['landscape phone', { ...PHONE, viewport: { width: 667, height: 375 } }]]) {
  test(`the console says what the selection is for: a Cottage's line under its health; an idle Barracks's too, its queue's slots once it trains (the line where it fits); the full words on the portrait (${label})`, { chromium: device.hasTouch ? CDP_TOUCH : undefined }, async () => {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      await d.grant(5000, 5000);
      const depot = await buildAndFinish(d, 'w', 'depot', 0), rax = await buildAndFinish(d, 'c', 'barracks', 1);
      const line = () => d.page.evaluate(() => { const w = document.getElementById('selWhat'); return getComputedStyle(w).display !== 'none' ? w.textContent : null; });
      const cardBox = () => d.page.locator('#cmd').boundingBox();
      const pick = async (b) => { for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === b.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(b.id); } };
      await pick(depot);
      await d.page.waitForFunction(() => document.getElementById('selWhat').textContent === 'Supplies +8 population');
      assert.equal(await line(), 'Supplies +8 population', 'the Cottage says what it is for');
      const [life, what] = await Promise.all([d.page.locator('#life').boundingBox(), d.page.locator('#selWhat').boundingBox()]);
      assert.ok(what.y >= life.y + life.height - 0.5, `under the health bar: ${JSON.stringify([life, what])}`);
      assert.equal(await d.page.locator('#selInfo').count(), 0, 'no "i"');
      await pick(rax);
      await d.page.waitForFunction(() => document.getElementById('selWhat').textContent === 'Trains Guards and Archers');
      await d.page.waitForTimeout(200);
      const card = await cardBox();
      assert.equal(await line(), 'Trains Guards and Archers', 'an idle Barracks: its line');
      assert.equal(await d.page.locator('#queue').count(), 0, 'and no empty queue slots');
      await d.pressCard('Guard');
      await d.page.locator('#queue').waitFor({ state: 'visible', timeout: 3000 });
      assert.deepEqual(await cardBox(), card, 'one queued: the command card neither moved nor shrank');
      await d.pressCard('Guard'); await d.pressCard('Archer');
      await d.page.waitForTimeout(300);
      assert.ok(await d.page.locator('#queue').isVisible(), 'the queue is shown');
      assert.deepEqual(await cardBox(), card, 'the command card neither moved nor shrank');
      assert.equal(await line(), device.hasTouch ? null : 'Trains Guards and Archers', device.hasTouch ? 'a phone: the queue has the room, no line' : 'a desktop: room for the line beside the queue');
      // The full words on the portrait: its title for a mouse, the details panel on a long press.
      assert.equal(await d.page.locator('#selPor').getAttribute('title'), 'Barracks: Trains Guards and Archers.');
      if (device.hasTouch) {
        const cdp = await d.page.context().newCDPSession(d.page), p = await d.page.locator('#selPor').boundingBox();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x + p.width / 2, y: p.y + p.height / 2 }] });
        await d.page.locator('#cmdInfo').waitFor({ state: 'visible', timeout: 3000 });
        assert.match(await d.page.locator('#cmdInfo').textContent(), /^Barracks.*Trains Guards and Archers\./, 'a long press: its name and words');
        assert.deepEqual(await cardBox(), card, 'over the game: the card stays');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await d.page.locator('#cmdInfo').waitFor({ state: 'hidden', timeout: 4000 });
      }
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

test('the Build list packs its buttons in the order they open: a newly opened building comes last and moves none of the others; the Watchtower on the basic page', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    await buildAndFinish(d, 'c', 'barracks', 0);
    // A worker's Build list, basic or advanced: each button with its slot.
    const page = async (adv) => {
      const h = mine(await d.state(), 'harvester')[2];
      for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === h.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(h.id); } // (a miner moves: again until it is picked)
      await d.pressCard('Build');
      if (adv) { await d.readyCard('Advanced'); await d.pressCard('Advanced'); }
      const got = (await cardKeys(d)).map(([at, , l]) => `${l} ${at}`);
      await d.pressCard('Back'); if (adv) await d.pressCard('Back');
      return got;
    };
    assert.deepEqual(await page(false), ['Castle 0', 'Barracks 1', 'Cottage 2', 'Watchtower 3', 'Advanced 4', 'Back 5'], 'the basic page: the Watchtower (a defense is basic, as the Sentry mast), then Advanced, Back in the corner');
    assert.deepEqual(await page(true), ['Blacksmith 0', 'Workshop 1', 'Market 2', 'Back 5'], 'the advanced page packed from the first slot, no gap for the Stables');
    await buildAndFinish(d, 'k', 'forge', 1);
    assert.deepEqual(await page(true), ['Blacksmith 0', 'Workshop 1', 'Market 2', 'Stables 3', 'Back 5'], 'the Stables open last (once a Blacksmith stands); the others keep their slots');
    assert.deepEqual(await page(false), ['Castle 0', 'Barracks 1', 'Cottage 2', 'Watchtower 3', 'Advanced 4', 'Back 5'], 'the basic page unchanged');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

// Build, Advanced with every building open (the Expedition's five fill all but the corner), then Back: the basic page.
// On the phone Back is a quick tap the page handles late (a busy frame outlasting the long press's timer): still a tap.
for (const [race, V, steps, full, basic] of [
  ['vael', { hq: 'conflux', worker: 'lumen' }, [['i', 'siphon'], ['g', 'loom']], ['Factory', 'Lab', 'Turbine', 'Uplink', 'Portal'], 'Substation'],
  ['humans', { hq: 'core', worker: 'harvester' }, [['c', 'barracks'], ['k', 'forge']], ['Blacksmith', 'Workshop', 'Market', 'Stables'], 'Cottage']]) {
  for (const [where, layout] of [['desktop', DESKTOP], ['phone', PHONE]]) {
    test(`${where}, as ${race === 'vael' ? 'the Expedition' : 'the Kingdom'}: Build, Advanced with every building open, then Back lands on the basic page${where === 'phone' ? ' (a quick tap handled late)' : ''}`, where === 'phone' ? { chromium: CDP_TOUCH } : {}, async () => {
      const d = await newGame(layout, 0, 4242, { ai: false, race });
      try {
        await d.grant(9000, 0);
        for (const [i, [k, t]] of steps.entries()) await buildAndFinish(d, k, t, i, V);
        const w = mine(await d.state(), V.worker)[3];
        for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === w.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(w.id); } // (a worker moves: again until it is picked)
        await d.pressCard('Build'); await d.readyCard('Advanced'); await d.pressCard('Advanced');
        await d.readyCard(full.at(-1));
        assert.deepEqual((await cardKeys(d)).map(([at, , l]) => `${l} ${at}`), [...full.map((l, i) => `${l} ${i}`), 'Back 5'], 'the advanced page full, Back in the corner');
        if (d.touch) { const r = await d.page.locator('#cmd [data-id="build1"]').boundingBox(); await d.lateTap(r.x + r.width / 2, r.y + r.height / 2); } else await d.pressCard('Back');
        await d.readyCard(basic);
        assert.equal(await d.eval(() => endfall.ui.mode), 'build', 'Back: the basic page');
        if (d.touch) assert.ok(await d.page.locator('#cmdInfo').isHidden(), 'no details left over from the tap'); // (a mouse left over the card shows its hover details, as it should)
        assert.deepEqual(d.errors, []);
      } finally { await d.close(); }
    });
  }
}

test('phone: three buttons a row; the Build list has a basic and an advanced page; an armed order turns into Cancel', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    assert.ok(await d.page.locator('#info').isHidden(), 'no console with nothing selected');
    const h = mine(await d.state(), 'harvester')[0];
    await d.clickEntity(h.id);
    await d.pressCard('Build');
    assert.deepEqual((await d.card()).map(c => c.label), ['Castle', 'Barracks', 'Cottage', 'Back'], 'the basic page: the Castle first (a new base), then the Barracks; all it holds is there from the start; no Advanced (nor the Market) before a Barracks');
    await d.pressCard('Cottage');
    assert.equal((await d.card())[0].label, 'Cancel', 'placing: the Build button is Cancel');
    await d.pressCard('Cancel');
    assert.equal(await d.eval(() => endfall.ui.place), null, 'and it stops the placing');
    await buildAndFinish(d, 'c', 'barracks', 1);
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === h.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(h.id); } // (a miner moves: again until it is picked)
    await d.pressCard('Build');
    await d.readyCard('Advanced'); // (once the Barracks stands)
    await d.pressCard('Advanced');
    assert.deepEqual((await d.card()).map(c => c.label), ['Blacksmith', 'Workshop', 'Market', 'Back'], 'the advanced page (the Market: it needs the Barracks; no Stables before a Blacksmith stands; the Watchtower on the basic page)');
    await d.pressCard('Back');
    assert.ok((await d.card()).some(c => c.label === 'Cottage'), 'back to the basic page');
    await d.pressCard('Back');
    const cols = await d.page.$$eval('#cmd > *', els => new Set(els.map(e => Math.round(e.getBoundingClientRect().x))).size);
    assert.equal(cols, 3, 'three columns');
    await d.pressCard('Mine');
    let card = await d.card();
    assert.deepEqual(card.map(c => c.label), ['Build', 'Cancel', 'Repair', 'Attack', 'Hold', 'Deselect'], 'Mine armed: its button is Cancel, in place');
    await d.pressCard('Cancel');
    assert.equal(await d.eval(() => endfall.ui.mode), null, 'Cancel disarms');
    await d.pressCard('Deselect');
    assert.deepEqual(await d.selection(), [], 'Deselect lets go of the harvester');
    assert.ok(await d.page.locator('#info').isHidden(), 'and the console goes');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: a site that loses its builder says so once; no keyboard letters; group tiles by type', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(2000, 0);
    const s = await d.state(), core = coreOf(s), h = mine(s, 'harvester')[0];
    const spot = await d.findSpot('depot', { tx: core.tx + 1, ty: core.ty + 1 });
    await d.buildWithUI('w', 'depot', spot.tx, spot.ty, h.id);
    await d.skip(2);
    // Pull the builder off: select it and send it to a gold mine.
    const node = (await d.state()).nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - core.x, a.y - core.y) - Math.hypot(b.x - core.x, b.y - core.y))[0];
    // (the builder stands on its site: a tap can take the site instead, so tap until the builder is the selection)
    for (let i = 0; i < 8; i++) { await d.clickEntity(h.id); if ((await d.selection()).some(e => e.id === h.id)) break; await d.page.waitForTimeout(200); }
    assert.ok((await d.selection()).some(e => e.id === h.id), 'the builder selected');
    await d.clickWorld(node.x, node.y);
    await until(d, async () => (await d.toasts()).some(t => /^Cottage paused at \d+%$/.test(t)), { seconds: 10, what: 'the paused-site toast' });
    await d.skip(3);
    assert.ok((await d.toasts()).filter(t => /paused at \d+%/.test(t)).length <= 1, 'never stacked');
    assert.equal(await d.page.locator('#cmd .cb .k').first().isVisible().catch(() => false), false, 'no keyboard letters on touch');
    // A mixed army: one tile per type with its count, inside the console.
    await d.eval(([x, y]) => { for (let i = 0; i < 10; i++) endfall.engine.debugSpawn(0, 'trooper', x + (i % 5) * 22, y + Math.floor(i / 5) * 22); for (let i = 0; i < 2; i++) endfall.engine.debugSpawn(0, 'lancer', x + i * 22, y + 50); }, [core.x + 160, core.y + 150]);
    await d.boxSelect(core.x + 140, core.y + 130, core.x + 270, core.y + 215); // (a box over them)
    await d.page.waitForTimeout(400);
    assert.deepEqual(await d.page.$$eval('#group .gt b', bs => bs.map(b => b.textContent)), ['10', '2'], 'Guards x10, Archers x2');
    await insideConsole(d, '#group .gt');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('offline: once loaded, the game opens and plays with no connection', async () => {
  const ctx = await browserContext(DESKTOP);
  // The board it plays, set here (not the default's): you, the Kingdom, against the Expedition.
  await ctx.addInitScript(() => { try { if (localStorage.getItem('endfall.seats') === null) localStorage.setItem('endfall.seats', JSON.stringify([{ race: 'humans', team: 0 }, { race: 'vael', team: 1, diff: 0 }])); } catch { /* no storage */ } });
  const page = await ctx.newPage();
  try {
    await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return !!r.active; });
    await page.waitForFunction(async () => (await caches.keys()).some(k => k.startsWith('endfall-')), null, { timeout: 30000 });
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await page.locator('#btnSolo').click();
    await page.locator('.sideArt img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
    await page.locator('#btnBasicPlay').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.ok(await page.evaluate(() => endfall.G.bldgs.some(b => b.team === 0 && b.type === 'core')), 'a game started offline');
    // The typefaces come with the game, so they load offline too (and online, no font service is asked).
    assert.ok(await page.evaluate(async () => { await document.fonts.ready; return ['Chakra Petch', 'Share Tech Mono'].every(fam => [...document.fonts].some(f => f.family.replace(/"/g, '') === fam && f.status === 'loaded')); }), 'fonts loaded offline');
  } finally { await ctx.close(); }
});

test('phone held upright: no card asks to turn it, and the game runs on', async () => {
  const d = await newGame({ ...PHONE, viewport: { width: 390, height: 844 } }, 1, 4242, { ai: false }); // held upright
  try {
    const t0 = await d.eval(() => endfall.G.time);
    await d.page.waitForFunction((t0) => endfall.G.time > t0 + 0.5, t0, { timeout: 15000 });
    assert.equal(await d.page.locator('#rotate').count(), 0, 'no turn-your-phone card');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the menu offers the Expedition: their base, workers and Build list', async () => {
  const ctx = await browserContext(DESKTOP);
  // The board it starts from, set here (not the default's): you, the Kingdom, against the Expedition.
  await ctx.addInitScript(() => { try { if (localStorage.getItem('endfall.seats') === null) localStorage.setItem('endfall.seats', JSON.stringify([{ race: 'humans', team: 0 }, { race: 'vael', team: 1, diff: 0 }])); } catch { /* no storage */ } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall);
    await openBoard(page);
    await board(page).race(0, 'vael');
    assert.match(await page.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label'), /^COMPUTER 1 EXPEDITION,/, 'the opponent stays the one the board had (the one set up here: the Expedition) unless chosen');
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    const mine = await page.evaluate(() => ({ b: endfall.G.bldgs.filter(b => b.team === 0).map(b => b.type), u: [...new Set(endfall.G.units.filter(u => u.team === 0).map(u => u.type))], f: endfall.G.factions }));
    assert.deepEqual(mine.b, ['conflux']); assert.deepEqual(mine.u, ['lumen']); assert.deepEqual(mine.f, ['vael', 'vael'], 'the AI plays what its token said');
    await page.evaluate(() => { endfall.ui.sel = endfall.G.units.filter(u => u.team === 0).slice(0, 1); endfall.ui.mode = 'build'; });
    await page.waitForFunction(() => [...document.querySelectorAll('#cmd button .l')].some(l => l.textContent === 'Substation'), null, { timeout: 10000 }); // (the card redraws on the next frame)
    const labels = await page.$$eval('#cmd button .l', ls => ls.map(l => l.textContent));
    assert.deepEqual(labels, ['Data center', 'Recruiting', 'Substation', 'Sentry mast', 'Back'], 'the Expedition\'s Build list (Advanced once its Recruiting post stands)');
    await page.evaluate(() => { endfall.ui.mode = null; });
    await page.waitForFunction(() => ![...document.querySelectorAll('#cmd button .l')].some(l => l.textContent === 'Substation'), null, { timeout: 10000 });
    assert.ok(!(await page.locator('#shBar').isVisible()), 'a Bot has no shields to show (none since the re-theme)');
    const card = await page.$$eval('#cmd button .l', ls => ls.map(l => l.textContent));
    assert.ok(card.includes('Repair'), `a Bot repairs buildings: ${card}`);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('phone: as the Expedition, a Bot stays at its Substation; pulled away, the site pauses and Resume sends one back', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false, race: 'vael' });
  try {
    await d.grant(1000, 0);
    const s = await d.state(), hq = s.bldgs.find(b => b.team === 0 && b.type === 'conflux');
    const lumen = s.units.find(u => u.team === 0 && u.type === 'lumen');
    const spot = await d.findSpot('substation', { tx: hq.tx + 1, ty: hq.ty + 1 });
    await d.buildWithUI('w', 'substation', spot.tx, spot.ty, lumen.id);
    const spire = () => d.state().then(st => st.bldgs.find(b => b.team === 0 && b.type === 'substation'));
    await until(d, async () => (await spire())?.progress > 0.2, { seconds: 30, what: 'the Substation to rise' });
    const task = async () => (await d.state()).units.find(u => u.id === lumen.id).task;
    assert.equal(await task(), 'build', 'the Bot stays on its site');
    // Pull the Bot off (tap until it, not the site it stands on, is the selection) and send it to the gold mine.
    const node = (await d.state()).nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - hq.x, a.y - hq.y) - Math.hypot(b.x - hq.x, b.y - hq.y))[0];
    for (let i = 0; i < 8; i++) { await d.clickEntity(lumen.id); if ((await d.selection()).some(e => e.id === lumen.id)) break; await d.page.waitForTimeout(200); }
    assert.ok((await d.selection()).some(e => e.id === lumen.id), 'the Bot selected');
    await d.clickWorld(node.x, node.y);
    await until(d, async () => (await d.toasts()).some(t => /^Substation paused at \d+%$/.test(t)), { seconds: 10, what: 'the paused-site toast' });
    const p = (await spire()).progress;
    await d.skip(4);
    assert.equal((await spire()).progress, p, 'no Bot, no progress');
    await d.clickEntity((await spire()).id);
    assert.match(await d.hudText('#selSub', /Paused/), /^Paused at \d+%$/, 'the panel says so');
    const labels = (await d.card()).map(c => c.label);
    assert.ok(labels.includes('Resume') && !labels.includes('Plant'), `Resume on the card: ${labels}`);
    await d.pressCard('Resume');
    await until(d, async () => (await spire())?.done, { seconds: 60, what: 'the resumed Substation to finish' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the menu can pit you against an Expedition opponent', async () => {
  const ctx = await browserContext(DESKTOP);
  // The board it starts from, set here (not the default's): a mirror, you and the AI the Kingdom, so the Expedition
  // below is a choice.
  await ctx.addInitScript(() => { try { if (localStorage.getItem('endfall.seats') === null) localStorage.setItem('endfall.seats', JSON.stringify([{ race: 'humans', team: 0 }, { race: 'humans', team: 1, diff: 0 }])); } catch { /* no storage */ } });
  const page = await ctx.newPage();
  try {
    await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall);
    await openBoard(page);
    await board(page).race(1, 'vael');
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.deepEqual(await page.evaluate(() => endfall.G.factions), ['humans', 'vael']);
    assert.deepEqual(await page.evaluate(() => endfall.G.bldgs.filter(b => b.team === 1).map(b => b.type)), ['conflux'], 'the enemy starts with a Data center');
  } finally { await ctx.close(); }
});

test('phone: placing a building lets the worker go; a tap on a blocked spot says why and keeps placing', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    let s = await d.state();
    const core = coreOf(s), h = mine(s, 'harvester')[0];
    // A tap on the Core (blocked) while placing a Cottage: told why, still placing (Cancel on the card stops it).
    await d.clickEntity(h.id);
    await d.pressCard('Build'); await d.pressCard('Cottage');
    await d.clickWorld(core.x, core.y);
    assert.ok(await d.eval(() => !!endfall.ui.place), 'a blocked tap keeps placing');
    assert.match((await d.toasts()).join(' | '), /Blocked by a building/);
    assert.deepEqual((await d.selection()).map(e => e.id), [h.id], 'the worker is still selected');
    assert.ok((await d.card()).some(c => c.label === 'Cancel'), 'its Build button is a Cancel');
    await d.pressCard('Cancel');
    assert.equal(await d.eval(() => endfall.ui.place), null, 'Cancel stops placing');
    // A good spot: the site is placed and the worker let go, so it is clear the order took.
    const spot = await d.findSpot('depot', { tx: core.tx + 1, ty: core.ty + 1 });
    await d.buildWithUI('w', 'depot', spot.tx, spot.ty, h.id);
    s = await d.state();
    assert.ok(myBldg(s, 'depot').some(b => b.tx === spot.tx && b.ty === spot.ty), 'the Cottage site is placed');
    assert.deepEqual(await d.selection(), [], 'the worker is let go after placing');
    assert.equal(s.units.find(u => u.id === h.id).task, 'build', 'and it goes to build');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('placing over a refused spot says why on the hint line (the sim\'s words), and a click there says the same', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 0);
    const s = await d.state(), core = coreOf(s), h = mine(s, 'harvester')[0];
    await d.clickEntity(h.id);
    await d.pressCard('Build'); await d.pressCard('Cottage');
    const hover = async (wx, wy) => { const [x, y] = await d.screen(wx, wy); await d.page.mouse.move(x, y); };
    const hint = (re) => d.page.waitForFunction((src) => { const h = document.querySelector('#hint'); return new RegExp(src).test(h.textContent) && h.classList.contains('bad'); }, re.source, { timeout: 5000 });
    // Over the Castle: blocked by a building, in red; a click there says the same and keeps placing.
    await hover(core.x, core.y);
    await hint(/^Blocked by a building$/);
    await d.page.mouse.down(); await d.page.mouse.up(); await d.page.waitForTimeout(60);
    assert.match((await d.toasts()).join(' | '), /Blocked by a building/);
    assert.ok(await d.eval(() => !!endfall.ui.place), 'still placing');
    // Over the far side of the map, never seen: unexplored ground (nothing said of what lies there).
    const foe = s.bldgs.find(b => b.team !== 0 && b.type === 'core');
    await hover(foe.x, foe.y);
    await hint(/^Cannot build on unexplored ground$/);
    // Over open ground by the base: the plain hint again, not red.
    const spot = await d.findSpot('depot', { tx: core.tx + 1, ty: core.ty + 1 });
    await hover((spot.tx + 1) * 32, (spot.ty + 1) * 32);
    await d.page.waitForFunction(() => { const h = document.querySelector('#hint'); return /place the Cottage/.test(h.textContent) && !h.classList.contains('bad'); }, null, { timeout: 5000 });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: a building that trains keeps its Cancel in one place, grayed out with nothing queued', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(5000, 5000);
    await d.clickEntity(coreOf(await d.state()).id);
    let card = await d.card();
    assert.deepEqual(card.map(c => c.label), ['Villager', 'Rally', 'Cancel'], 'Cancel is there before anything is queued');
    assert.equal(card[2].enabled, false, 'grayed out');
    const slot = () => d.eval(() => endfall.cardItems().find(i => i.id === 'cancelq')?.slot);
    const before = await slot();
    await d.pressCard('Villager');
    card = await d.card();
    assert.equal(card.find(c => c.label === 'Cancel').enabled, true, 'it lights up with a unit queued');
    assert.equal(await slot(), before, 'in the same place');
    await d.pressCard('Rally');
    assert.equal(await slot(), before, 'and while Rally is armed (grayed out, the card keeps its shape)');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: with a worker selected, a tap on a mine where another worker stands sends it to gather there', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    let s = await d.state();
    const core = coreOf(s);
    const node = s.nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - core.x, a.y - core.y) - Math.hypot(b.x - core.x, b.y - core.y))[0];
    // A worker standing at the mine's side (stopped there: set-up), as one waiting its turn does.
    const ws = s.units.filter(u => u.team === 0 && u.type === 'harvester');
    const by = ws[0], side = [node.x, node.y + node.h * 16 + 10];
    await d.skipUntil((id) => !endfall.G.units.find(u => u.id === id).inside, by.id, { seconds: 10, step: 1 / 30 });
    await d.eval(([id, x, y]) => endfall.engine.moveTo(endfall.G.units.find(u => u.id === id), x, y), [by.id, ...side]);
    assert.ok(await d.skipUntil(([id, x, y]) => { const u = endfall.G.units.find(u => u.id === id); return Math.hypot(u.x - x, u.y - y) < 12 && u.task.t === 'idle'; }, [by.id, ...side], { seconds: 10, step: 0.1 }), 'a worker at the mine\'s side');
    // Another worker, sent off away from the mine (set-up), selected by a tap.
    const h = ws[1], hk = Math.hypot(h.x - node.x, h.y - node.y) || 1;
    await d.skipUntil((id) => !endfall.G.units.find(u => u.id === id).inside, h.id, { seconds: 10, step: 1 / 30 });
    const hp = (await d.state()).units.find(u => u.id === h.id);
    await d.eval(([id, x, y]) => endfall.engine.moveTo(endfall.G.units.find(u => u.id === id), x, y), [h.id, hp.x + (hp.x - node.x) / hk * 220, hp.y + (hp.y - node.y) / hk * 220]);
    assert.ok(await d.skipUntil((id) => { const u = endfall.G.units.find(u => u.id === id); return endfall.G.units.every(v => v === u || v.inside || Math.hypot(v.x - u.x, v.y - u.y) > 48); }, h.id, { seconds: 8, step: 0.1 }), 'the worker clear of the others');
    await d.clickEntity(h.id);
    assert.deepEqual((await d.selection()).map(e => e.id), [h.id]);
    // Tap on the mine's bottom edge, right over the worker standing there: a plain pick would take that worker; with
    // workers selected the mine wins.
    const tap = [node.x, node.y + node.h * 16 - 4];
    await d.clickWorld(...tap);
    s = await d.state();
    const task = await d.eval((id) => { const u = endfall.G.units.find(u => u.id === id); return [u.task.t, u.task.node?.id]; }, h.id);
    assert.deepEqual(task, ['gather', node.id], `the selected worker goes to gather at the mine (${JSON.stringify(s.units.filter(u => Math.hypot(u.x - tap[0], u.y - tap[1]) < 90).map(u => [u.id, Math.round(u.x), Math.round(u.y), u.task]))})`);
    assert.ok(!(await d.selection()).some(e => e.id === by.id), 'the worker by the mine was not selected instead');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a gold mine ordered, worked or selected is marked along its painted outline: clear of the paint and near it all round, never a square through it', async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      const s = await d.state(), core = coreOf(s);
      const node = s.nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - core.x, a.y - core.y) - Math.hypot(b.x - core.x, b.y - core.y))[0];
      const marks = () => d.eval(() => { endfall.draw(); return endfall.targetsMarked(); });
      assert.deepEqual(await marks(), [], 'nothing selected: no mark');
      // The outline against the frame's own paint: from each of its points, the nearest solid pixel (world px).
      const check = async (m, what) => {
        const got = await d.eval(async ([m, n]) => {
          const j = await (await fetch('art/new/land-0.json')).json(), img = await createImageBitmap(await (await fetch('art/new/land-0.webp')).blob());
          const { frame: f, anchor: a } = j.frames.mine_full, k = m.scale / (+j.meta.scale || 1), c = document.createElement('canvas'); c.width = f.w; c.height = f.h;
          const g = c.getContext('2d'); g.drawImage(img, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
          const px = g.getImageData(0, 0, f.w, f.h).data, solid = [];
          for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) if (px[(y * f.w + x) * 4 + 3] > 200) solid.push([n.x + (x - a.x * f.w) * k, n.y + (y - a.y * f.h) * k]);
          const gap = []; for (let i = 0; i < m.pts.length; i += 2) gap.push(Math.min(...solid.map(([x, y]) => Math.hypot(x - m.pts[i], y - m.pts[i + 1]))));
          return { min: Math.min(...gap), max: Math.max(...gap), left: Math.min(...m.pts.filter((_, i) => !(i % 2))), right: Math.max(...m.pts.filter((_, i) => !(i % 2))), l: Math.min(...solid.map(p => p[0])), r: Math.max(...solid.map(p => p[0])) };
        }, [m, node]);
        assert.ok(got.min > 0.8 && got.max < 16, `${what}: 1 to 16 px from the paint all round: ${JSON.stringify(got)}`);
        assert.ok(got.left < got.l && got.right > got.r, `${what}: all of the mine inside it: ${JSON.stringify(got)}`);
      };
      // A mine looked at, then a worker working it, then ordered there (the blink).
      await d.clickWorld(node.x, node.y - 4);
      let m = await marks();
      assert.deepEqual(m.map(q => q.id), [node.id], 'the mine selected: marked');
      await check(m[0], 'selected');
      await d.key('Escape');
      const w = s.units.find(u => u.team === 0 && u.type === 'harvester').id;
      await d.eval(([id, n]) => { const u = endfall.G.units.find(u => u.id === id); endfall.engine.startGather(u, endfall.map.nodes.find(q => q.id === n)); endfall.skip(0.1); endfall.ui.sel = [endfall.G.units.find(u => u.id === id)]; }, [w, node.id]);
      m = await marks();
      assert.ok(m.length && m.every(q => q.id === node.id), `its worker selected: marked: ${JSON.stringify(m.map(q => q.id))}`);
      await check(m[0], 'worked');
      // A building to work on: along its picture too (wider than its square up the screen).
      await d.eval(([id, b]) => { const E = endfall.engine; E.debugSetHp(b, 300); endfall.skip(0.1); E.repair(endfall.G.units.find(u => u.id === id), endfall.G.bldgs.find(x => x.id === b)); endfall.skip(0.1); endfall.ui.sel = [endfall.G.units.find(u => u.id === id)]; }, [w, core.id]);
      m = await marks();
      assert.deepEqual(m.map(q => q.id), [core.id], 'the Castle under repair: marked');
      const top = Math.min(...m[0].pts.filter((_, i) => i % 2)), art = await d.eval((id) => endfall.bldgArtTop(id), core.id);
      assert.ok(top < core.ty * 32 - 24 && top > art - 16, `along its picture, up to its roof: ${top}, the art's top ${art}`);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('a worker sent to a gold mine (desktop right-click, phone tap) goes inside and comes out with gold', async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      const s = await d.state(), core = coreOf(s);
      // The home mine (the one explored at the start); a worker sent off from it first (set-up), out of the mine.
      const node = s.nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - core.x, a.y - core.y) - Math.hypot(b.x - core.x, b.y - core.y))[0];
      const h = s.units.find(u => u.team === 0 && u.type === 'harvester');
      await d.skipUntil((id) => !endfall.G.units.find(u => u.id === id).inside, h.id, { seconds: 10, step: 1 / 30 });
      await d.eval(([id, x, y]) => endfall.engine.moveTo(endfall.G.units.find(u => u.id === id), x, y), [h.id, core.x, core.y + 110]);
      await d.skip(3);
      await d.clickEntity(h.id);
      assert.deepEqual((await d.selection()).map(e => e.id), [h.id], `${d.touch ? 'phone' : 'desktop'}: the worker selected`);
      if (d.touch) await d.clickWorld(node.x, node.y); else await d.rightClickWorld(node.x, node.y);
      const at = await d.eval((id) => { const u = endfall.G.units.find(u => u.id === id); return [u.task.t, u.task.node?.id]; }, h.id);
      assert.deepEqual(at, ['gather', node.id], 'it gathers there');
      assert.ok(await d.skipUntil(([id, n]) => { const u = endfall.G.units.find(u => u.id === id); return u.inside && u.task.node?.id === n; }, [h.id, node.id], { seconds: 90, step: 1 / 10 }), 'it goes inside the mine');
      // (the next frames drawn: inside for four seconds of game time, it is not drawn)
      await d.page.waitForFunction((id) => !endfall.teamLayers().some(l => l.id === id && l.shown), h.id, { timeout: 2000 }).catch(() => {});
      const seen = await d.eval((id) => [endfall.G.units.find(u => u.id === id).inside, endfall.teamLayers().filter(l => l.id === id)], h.id);
      assert.ok(seen[0] && !seen[1].some(l => l.shown), `not drawn while inside: ${JSON.stringify(seen)}`);
      assert.ok(await d.skipUntil((id) => { const u = endfall.G.units.find(u => u.id === id); return !u.inside && u.carry > 0; }, h.id, { seconds: 10, step: 1 / 10 }), 'and comes out with gold');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('a worker sent to an empty mine (desktop right-click, phone tap) is told the mine is empty', async () => {
  for (const device of [DESKTOP, PHONE]) {
    const d = await newGame(device, 1, 4242, { ai: false });
    try {
      const s = await d.state(), core = coreOf(s);
      const node = s.nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - core.x, a.y - core.y) - Math.hypot(b.x - core.x, b.y - core.y))[0];
      const h = s.units.find(u => u.team === 0 && u.type === 'harvester');
      // (set-up: the home mine emptied, the worker out of it and off to one side)
      await d.eval((id) => endfall.engine.debugSetGold(id, 0), node.id);
      await d.skipUntil((id) => !endfall.G.units.find(u => u.id === id).inside, h.id, { seconds: 10, step: 1 / 30 });
      await d.eval(([id, x, y]) => endfall.engine.moveTo(endfall.G.units.find(u => u.id === id), x, y), [h.id, core.x, core.y + 110]);
      await d.skip(2);
      await d.clickEntity(h.id);
      if (d.touch) await d.clickWorld(node.x, node.y); else await d.rightClickWorld(node.x, node.y);
      await d.page.locator('#msg .toast', { hasText: 'This mine is empty' }).waitFor({ timeout: 5000 });
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('an Expedition unit\'s health figure is its hull (no shields since the re-theme)', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false, race: 'vael' });
  try {
    const hq = (await d.state()).bldgs.find(b => b.team === 0);
    const id = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'scythe', x, y), [hq.x + 150, hq.y + 110]);
    await d.clickEntity(id);
    const total = await d.eval(() => endfall.engine.UNITS.scythe.hp);
    assert.equal(await d.eval(() => endfall.engine.UNITS.scythe.shields), 0);
    assert.equal(await d.hudText('#hpNum', new RegExp(`^${total}/${total}$`)), `${total}/${total}`, 'its hull, over its maximum');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('as the Expedition with no Uplink: a selected machine or Data center shows the Data center\'s area as circles, a machine outside it shows no signal, and loses the mark once back inside', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false, race: 'vael' });
  try {
    const s = await d.state(), hq = s.bldgs.find(b => b.team === 0 && b.type === 'conflux');
    const reach = await d.eval(() => endfall.engine.RADIO.areas.conflux);
    const range = () => d.eval(() => endfall.rangeShown());
    assert.equal((await range()).shown, false, 'nothing selected: no range drawn');
    // Two Rovers towards the map's middle: one a little past the Data center's range (slowed), one a little inside
    // it, the view between them.
    const [W, H, T] = await d.eval(() => [endfall.engine.WW, endfall.engine.WH, endfall.engine.TILE]);
    const dx = W / 2 - hq.x, dy = H / 2 - hq.y, len = Math.hypot(dx, dy), at = (k) => [hq.x + dx / len * k * T, hq.y + dy / len * k * T];
    // (each on open ground, three tiles clear of rock and mines all round: a Rover spawned against rock stays stuck)
    const clear = (k) => d.eval(([x, y]) => { const tx = Math.floor(x / 32), ty = Math.floor(y / 32), M = endfall.engine.MW;
      return [-2, -1, 0, 1, 2].every(dy => [-2, -1, 0, 1, 2].every(dx => !endfall.map.rock[(ty + dy) * M + tx + dx] && !endfall.map.occ[(ty + dy) * M + tx + dx])); }, at(k));
    const open = async (ks) => { for (const k of ks) if (await clear(k)) return k; return ks[0]; };
    const [kOut, kIn] = [await open([3, 4, 5, 2].map(k => reach + k)), await open([3, 4, 5, 2].map(k => reach - k))];
    const [p1, p2] = [at(kOut), at(kIn)];
    await d.centerOn((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2);
    const [out, inside] = await d.eval(([a, b]) => [endfall.engine.debugSpawn(0, 'monolith', ...a), endfall.engine.debugSpawn(0, 'monolith', ...b)], [p1, p2]);
    await d.page.waitForFunction((id) => endfall.rangeShown().marked.includes(id), out, { timeout: 15000 });
    assert.ok(!(await range()).marked.includes(inside), 'the Rover inside coverage: no mark');
    // Both selected with a box: the range drawn.
    const lo = [Math.min(p1[0], p2[0]) - 30, Math.min(p1[1], p2[1]) - 30], hi = [Math.max(p1[0], p2[0]) + 30, Math.max(p1[1], p2[1]) + 30];
    await d.boxSelect(lo[0], lo[1], hi[0], hi[1]);
    assert.deepEqual((await d.selection()).map(e => e.id).sort(), [out, inside].sort());
    await d.page.waitForFunction(() => endfall.rangeShown().shown, null, { timeout: 5000 }); // machines selected: the range is drawn
    const camera = await wheelOut(d);
    assert.equal(camera.zoom, camera.limit);
    const slashWidth = await d.eval(id => {
      endfall.draw();
      const { cam, view, G } = endfall, u = G.units.find(u => u.id === id);
      const cv = document.getElementById('game'), gl = cv.getContext('webgl2') || cv.getContext('webgl');
      // Read a square just above the Rover's health bar and measure the red slash in CSS pixels.
      const size = Math.round(40 * view.dpr);
      const x = Math.round((u.x - cam.x) * cam.zoom * view.dpr - size / 2);
      const barTop = (u.y - endfall.unitTop(u.type) - 3 - cam.y) * cam.zoom - 4;
      const pixels = new Uint8Array(size * size * 4);
      gl.readPixels(x, gl.drawingBufferHeight - Math.floor(barTop * view.dpr), size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let left = size, right = -1;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] !== 255 || pixels[i + 1] !== 90 || pixels[i + 2] !== 79) continue;
        const col = (i / 4) % size;
        left = Math.min(left, col); right = Math.max(right, col);
      }
      return (right - left + 1) / view.dpr;
    }, out);
    assert.ok(slashWidth >= 18, `the no-signal slash spans at least 18 screen px above the bar at minimum zoom: ${slashWidth}`);
    // The mark goes by the sim's rule: whatever is marked is out of range (exact distance).
    const marked = await d.eval(() => endfall.rangeShown().marked.map(id => { const u = endfall.G.units.find(u => u.id === id), c = endfall.G.radio[0]; return [id, Math.hypot(u.x - c.x, u.y - c.y) > c.r]; }));
    assert.ok(marked.length && marked.every(([, o]) => o), `only machines out of range are marked: ${JSON.stringify(marked)}`);
    // Sent far past the edge (a right click): they go out there (slower, nothing stops them), and nobody is told.
    await d.rightClickWorld(...at(reach + 12));
    assert.ok(await d.skipUntil((ids) => ids.every(id => { const u = endfall.G.units.find(u => u.id === id), c = endfall.G.radio[0]; return Math.hypot(u.x - c.x, u.y - c.y) > c.r + 6 * 32; }), [out, inside], { seconds: 60 }), 'both well out of coverage');
    assert.doesNotMatch((await d.toasts()).join(' | '), /signal/i, 'no toast about the signal');
    // Sent back towards the Data center through the UI (a right click): once inside, the mark goes.
    await d.rightClickWorld(...at(reach - 6));
    // (back inside coverage, fast-forwarded: out of coverage it is slow, and the way back may wind round rock)
    assert.ok(await d.skipUntil((id) => { const u = endfall.G.units.find(u => u.id === id), c = endfall.G.radio[0]; return Math.hypot(u.x - c.x, u.y - c.y) <= c.r; }, out, { seconds: 60 }), 'back inside coverage');
    await d.centerOn(...at(reach - 3));
    await d.page.waitForFunction((id) => !endfall.rangeShown().marked.includes(id), out, { timeout: 5000 });
    // The Data center selected with a click: its circle, the reach in the sim's own numbers.
    await d.clickEntity(hq.id);
    await d.page.waitForFunction(() => endfall.rangeShown().shown, null, { timeout: 15000 });
    const { circles, arcs } = await range();
    assert.deepEqual(circles, [{ x: hq.x, y: hq.y, r: reach * T }], 'one circle round the Data center\'s center, its reach');
    assert.equal(arcs, 1, 'its outline: one whole circle');
    // On the ground, under the units; over the fog only a thin line, and only where nothing was seen yet.
    const fog = await d.eval(() => { const s = endfall.rangeShown(), M = endfall.engine.MW; return { under: s.under, runs: s.fogRuns.map(([x, y, r, a, b]) => [0.02, 0.5, 0.98].map(k => { const t = a + (b - a) * k; return !!endfall.G.explored[Math.floor((y + Math.sin(t) * r) / 32) * M + Math.floor((x + Math.cos(t) * r) / 32)]; })) }; });
    assert.ok(fog.under && fog.runs.length > 0, `the rim under the units, a line over the fog where nothing was seen: ${JSON.stringify(fog)}`);
    assert.ok(fog.runs.every(r => !r[1]) , `only there: ${JSON.stringify(fog.runs)}`);
    await d.eval(() => { endfall.fog(false); endfall.draw(); });
    assert.deepEqual((await range()).fogRuns, [], 'no fog: no line over it');
    await d.eval(() => endfall.fog(true));
    // Something else selected (a Sellsword, not a machine): no range drawn.
    const sw = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'prism', x, y), [hq.x + 130, hq.y + 110]);
    await d.clickEntity(sw);
    await d.page.waitForFunction(() => !endfall.rangeShown().shown, null, { timeout: 15000 });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});


test('as the Expedition with an Uplink: its player is told, its machines show no mark and selecting them draws no rim; placing a building still shows the Data center\'s area; the Uplink falls and the mark is back', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false, race: 'vael' });
  const V = { hq: 'conflux', worker: 'lumen' };
  try {
    await d.grant(4000, 0);
    await buildAndFinish(d, 'i', 'siphon', 0, V);
    await buildAndFinish(d, 'g', 'loom', 1, V);
    const s = await d.state(), hq = myBldg(s, 'conflux')[0];
    const [W, H, T, reach] = await d.eval(() => [endfall.engine.WW, endfall.engine.WH, endfall.engine.TILE, endfall.engine.RADIO.areas.conflux]);
    // A Rover 8 tiles past the Data center's area towards the map's middle: marked while no Uplink stands.
    const dx = W / 2 - hq.x, dy = H / 2 - hq.y, len = Math.hypot(dx, dy), at = (k) => [hq.x + dx / len * k * T, hq.y + dy / len * k * T];
    const rover = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'monolith', x, y), at(reach + 8));
    await d.centerOn(...at(reach + 8));
    await d.page.waitForFunction((id) => endfall.rangeShown().marked.includes(id), rover, { timeout: 15000 });
    // The Uplink through the UI: once it stands, its player is told, and the mark goes.
    const up = await buildAndFinish(d, 'u', 'uplink', 2, V);
    assert.ok(await d.skipUntil(() => endfall.G.signalWide, null, { seconds: 5 }), 'the signal everywhere');
    assert.match((await d.toasts()).join(' | '), /Uplink online: your machines have the signal across the whole map/);
    await d.centerOn(...at(reach + 8));
    await d.page.waitForFunction((id) => !endfall.rangeShown().marked.includes(id), rover, { timeout: 15000 });
    // The Rover selected: no rim (it means nothing while an Uplink stands); nor with the Data center selected.
    await d.clickEntity(rover);
    assert.deepEqual((await d.selection()).map(e => e.id), [rover]);
    await d.page.waitForTimeout(200);
    assert.equal((await d.eval(() => endfall.rangeShown())).shown, false, 'a machine selected: no rim');
    assert.equal((await d.eval(() => endfall.rangeShown())).mmRim, 0, 'nor on the minimap');
    await d.centerOn(hq.x, hq.y);
    await d.clickEntity(hq.id);
    await d.page.waitForTimeout(200);
    assert.equal((await d.eval(() => endfall.rangeShown())).shown, false, 'the Data center selected: no rim');
    // Placing a Substation: the Data center's area, where it may go.
    const w = mine(await d.state(), 'lumen')[0];
    for (let i = 0; i < 10 && !(await d.selection()).some(e => e.id === w.id); i++) { await d.clickEntity(w.id); await d.skip(0.5); }
    await d.pressCard('Build'); await d.pressCard('Substation');
    const [x, y] = await d.screen(hq.x + 6 * T, hq.y);
    await d.page.mouse.move(x, y); await d.page.waitForTimeout(200);
    const shown = await d.eval(() => endfall.rangeShown());
    assert.ok(shown.shown && shown.circles.length === 1 && shown.circles[0].x === hq.x && shown.circles[0].r === reach * T, `placing: the Data center's area (${JSON.stringify(shown.circles)})`);
    assert.ok(shown.mmRim >= 1, 'and on the minimap');
    await d.key('Escape');
    // The Uplink falls (set-up: an enemy's Knights at a one-hp Uplink): the mark is back (the sim's toast for it is
    // pinned in the gameplay tests: here the attack's own alerts crowd it out).
    await d.eval(([id, x, y]) => { endfall.engine.debugSetHp(id, 1); for (let i = 0; i < 3; i++) endfall.engine.debugSpawn(1, 'knight', x + 40, y + i * 20); }, [up.id, up.x, up.y]);
    assert.ok(await d.skipUntil((id) => !endfall.G.bldgs.some(b => b.id === id), up.id, { seconds: 30 }), 'the Uplink fell');
    assert.ok(await d.skipUntil(() => !endfall.G.signalWide, null, { seconds: 5 }), 'no signal everywhere now');
    await d.centerOn(...at(reach + 8));
    await d.page.waitForFunction((id) => endfall.rangeShown().marked.includes(id), rover, { timeout: 15000 });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('as the Expedition: the top bar shows energy as a bolt and the grid, whole, on a desktop, a small phone and upright phones', async () => {
  const NARROW = { ...PHONE, viewport: { width: 360, height: 780 } };
  for (const dev of [DESKTOP, SMALL_PHONE, UPRIGHT, NARROW]) {
    const d = await newGame(dev, 0, 4242, { ai: false, race: 'vael' });
    try {
      await d.page.waitForFunction(() => document.getElementById('lSupply').textContent === 'GRID', null, { timeout: 5000 });
      const s = await d.state();
      assert.equal(await d.page.locator('#rSupply').textContent(), `${s.sup[0]}/${s.sup[1]}`, 'the grid: drawn over made');
      assert.equal(await d.page.locator('#resSup').getAttribute('title'), 'Grid');
      assert.equal(await d.page.locator('#resShard').getAttribute('title'), 'Energy');
      assert.equal(await d.page.locator('#top .res:not(#resClock)').count(), 2, 'energy and the grid only (and the clock)');
      assert.ok(await d.eval(() => document.querySelector('#resShard .dot').classList.contains('bolt') && getComputedStyle(document.querySelector('#resShard .dot')).backgroundImage.includes('svg')), 'energy shown with its bolt');
      // Every figure and button whole and on the screen, with wide figures (set and measured in one go: the HUD
      // writes its own back on its next tick).
      const boxes = await d.eval(() => {
        document.getElementById('rShard').textContent = '12500'; document.getElementById('rSupply').textContent = '76/80'; document.getElementById('rClock').textContent = '58:58';
        return [...document.querySelectorAll('#top > *')].filter(e => e.offsetParent !== null && !e.classList.contains('spacer')).map(e => { const r = e.getBoundingClientRect(); return { id: e.id, l: r.left, r: r.right, cut: [...e.querySelectorAll('*')].some(c => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).display !== 'inline') }; });
      });
      const bar = await d.eval(() => { const r = document.getElementById('top').getBoundingClientRect(); return [Math.max(0, r.left), Math.min(innerWidth, r.right)]; }); // (and on the screen)
      assert.deepEqual(boxes.map(b => b.id).filter(id => id.startsWith('res')), ['resShard', 'resSup', 'resClock']);
      assert.ok(boxes.some(b => b.id === 'btnPause'), 'Pause shown');
      for (const [i, b] of boxes.entries()) {
        assert.ok(b.l >= bar[0] && b.r <= bar[1], `${b.id} inside the bar on screen (${JSON.stringify(b)} in ${bar})`);
        assert.ok(!b.cut, `${b.id}: nothing cut`);
        if (i) assert.ok(b.l >= boxes[i - 1].r, `${b.id} clear of ${boxes[i - 1].id}`);
      }
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

test('as the Expedition: a Bot refused on a full grid says so, a Substation built, the Bot trains; Advanced in slot 4', async () => {
  const d = await newGame(SMALL_PHONE, 0, 4242, { ai: false, race: 'vael' });
  const V = { hq: 'conflux', worker: 'lumen' };
  try {
    await d.grant(3000, 0);
    const hq = myBldg(await d.state(), 'conflux')[0];
    // Set up: Bots until the Data center's grid is all drawn.
    await d.eval(([x, y]) => { const need = endfall.engine.UNITS.lumen.supply; for (let i = 0; i < 40 && endfall.G.sup[0][0] + need <= endfall.G.sup[0][1]; i++) endfall.engine.debugSpawn(0, 'lumen', x + (i % 6) * 14, y); }, [hq.x - 40, hq.y + 110]);
    await d.page.waitForTimeout(300);
    await d.hudText('#rSupply', /^22\/22$/);
    assert.ok(await d.page.locator('#resSup.low').isVisible(), 'the grid full (none left for a Bot\'s one): the figure warns');
    await d.clickEntity(hq.id);
    await d.pressCard('Bot');
    await d.page.waitForFunction(() => [...document.querySelectorAll('#msg .toast')].some(t => /Not enough grid: build a Substation\./.test(t.textContent)), null, { timeout: 5000 }).catch(async (e) => { throw new Error(`${e.message} (toasts: ${(await d.toasts()).join(' | ')}; grid ${JSON.stringify((await d.state()).sup)}; card ${JSON.stringify(await d.card())})`); });
    assert.deepEqual((await d.state()).bldgs.find(b => b.id === hq.id).queue, [], 'refused: nothing queued');
    // The refusal shows whole on this small phone.
    const t = await d.eval(() => { const e = [...document.querySelectorAll('#msg .toast')].find(t => /grid/.test(t.textContent)), r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight, cut: e.scrollWidth > e.clientWidth + 1 }; });
    assert.ok(t.l >= 0 && t.r <= t.w && t.t >= 0 && t.b <= t.h && !t.cut, `the toast whole on screen: ${JSON.stringify(t)}`);
    await buildAndFinish(d, 'w', 'substation', 0, V);
    await d.hudText('#rSupply', /\/32$/);
    await d.clickEntity(hq.id);
    await d.pressCard('Bot');
    assert.deepEqual((await d.state()).bldgs.find(b => b.id === hq.id).queue, ['lumen'], `a Substation up: the Bot trains (toasts: ${(await d.toasts()).join(' | ')})`);
    // The Build card: four open buildings, then Advanced in slot 4 once the Recruiting post stands; Back in the corner.
    await buildAndFinish(d, 'i', 'siphon', 1, V);
    const w = mine(await d.state(), 'lumen')[2];
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === w.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(w.id); }
    await d.pressCard('Build');
    await d.readyCard('Advanced');
    assert.deepEqual((await cardKeys(d)).map(([at, , l]) => `${l} ${at}`), ['Data center 0', 'Recruiting 1', 'Substation 2', 'Sentry mast 3', 'Advanced 4', 'Back 5'], 'Advanced packed into slot 4');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('as the Expedition: a Wind turbine, once a Recruiting post stands, earns energy by itself and says so; five a Data center, a sixth refused', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false, race: 'vael' });
  const V = { hq: 'conflux', worker: 'lumen' };
  try {
    await d.grant(3000, 0);
    await buildAndFinish(d, 'i', 'siphon', 0, V);
    const turbine = await buildAndFinish(d, 's', 'spire', 1, V);
    // (its Bot waits beside it: off to the mine first, so the click picks the turbine)
    const hq = myBldg(await d.state(), 'conflux')[0], builder = mine(await d.state(), 'lumen')[1];
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === builder.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(builder.id); }
    const gold = (await d.state()).nodes.filter(n => n.type === 'mine').sort((a, b) => Math.hypot(a.x - hq.x, a.y - hq.y) - Math.hypot(b.x - hq.x, b.y - hq.y))[0];
    await d.rightClickWorld(gold.x, gold.y);
    await d.skip(3);
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === turbine.id && e.kind === 'bldg'); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(turbine.id); }
    await d.page.waitForFunction(() => document.getElementById('selSub').textContent === 'Generating energy: 1 every 13.9 s', null, { timeout: 5000 }).catch(async (e) => { throw new Error(`${e.message} (it reads: ${await d.page.locator('#selSub').textContent()}; selection ${JSON.stringify(await d.selection())})`); });
    // Four more, then a sixth: refused in the sim's words (the card checks as the sim does), and nothing to place.
    for (const i of [2, 3, 0, 2]) await buildAndFinish(d, 's', 'spire', i, V);
    const w = mine(await d.state(), 'lumen')[3];
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === w.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(w.id); }
    await d.pressCard('Build'); await d.pressCard('Advanced'); await d.pressCard('Turbine');
    await d.page.locator('#msg .toast', { hasText: 'Maximum of 5 turbines per Data center reached.' }).waitFor({ timeout: 5000 });
    assert.equal(await d.eval(() => endfall.ui.place), null, 'no ghost for a sixth');
    assert.equal((await d.state()).bldgs.filter(b => b.team === 0 && b.type === 'spire').length, 5);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the price shows each unit\'s population or grid beside it (tooltip and button); buildings draw no grid; the Lab offers Energy efficiency', async () => {
  // (Stelian, Nov 14: "1 population" for the Kingdom, "2 grid" for the Expedition, with an icon; buildings take none)
  const hoverInfo = async (d, label) => {
    const btn = d.page.locator('#cmd button', { hasText: label }).first();
    await btn.hover();
    const info = d.page.locator('#cmdInfo');
    await info.waitFor({ state: 'visible', timeout: 2000 });
    const got = await d.eval(() => ({ text: document.getElementById('cmdInfo').textContent, pl: document.querySelector('#cmdInfo .pl')?.textContent ?? null, ico: !!document.querySelector('#cmdInfo .pl svg') }));
    await d.page.mouse.move(5, 300);
    await info.waitFor({ state: 'hidden', timeout: 2000 });
    return got;
  };
  const k = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await k.clickEntity(coreOf(await k.state()).id);
    await k.readyCard('Villager');
    assert.deepEqual(await hoverInfo(k, 'Villager').then(g => [g.pl, g.ico]), ['1 population', true], 'the Kingdom: population');
    assert.equal(await k.page.locator('#cmd button', { hasText: 'Villager' }).locator('.c .p').getAttribute('title'), '1 population', 'on the button too');
    assert.deepEqual(k.errors, []);
  } finally { await k.close(); }
  const d = await newGame(DESKTOP, 0, 4242, { ai: false, race: 'vael' });
  const V = { hq: 'conflux', worker: 'lumen' };
  try {
    await d.grant(4000, 0);
    const before = (await d.state()).sup[0][0];
    await buildAndFinish(d, 'i', 'siphon', 0, V);
    const post = await buildAndFinish(d, 'i', 'siphon', 1, V);
    await buildAndFinish(d, 'g', 'loom', 2, V);
    assert.equal((await d.state()).sup[0][0], before, 'buildings draw no grid');
    // The Build card: the Recruiting post's new words; the Factory's say nothing of the grid.
    const w = mine(await d.state(), 'lumen')[3];
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === w.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(w.id); }
    await d.pressCard('Build');
    await d.readyCard('Recruiting');
    const recruiting = await hoverInfo(d, 'Recruiting');
    assert.match(recruiting.text, /Locals sign on here for the Expedition's pay\. Hires Sellswords, and Bruisers once a Lab stands\./);
    assert.doesNotMatch(recruiting.text, /coin|as many as you like/i);
    assert.equal(recruiting.pl, null, 'a building: no places beside its price');
    await d.pressCard('Advanced'); await d.readyCard('Factory');
    const factory = await hoverInfo(d, 'Factory');
    assert.doesNotMatch(factory.text, /grid/i, 'the Factory draws no grid');
    assert.match((await hoverInfo(d, 'Turbine')).text, /Generates energy over time, with no workers\. Each Data center's computers run up to 5\./);
    await d.pressCard('Back'); await d.pressCard('Back');
    // A Sellsword at the post: "1 grid", the Bruiser "2 grid".
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === post.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(post.id); }
    await d.readyCard('Bruiser');
    assert.deepEqual(await hoverInfo(d, 'Sellsword').then(g => [g.pl, g.ico]), ['1 grid', true], 'the Expedition: grid');
    assert.equal((await hoverInfo(d, 'Bruiser')).pl, '2 grid');
    // The Lab: Energy efficiency, its words.
    const lab = myBldg(await d.state(), 'loom')[0];
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === lab.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(lab.id); }
    await d.readyCard('Energy');
    assert.match((await hoverInfo(d, 'Energy')).text, /Machines cost 10% less energy per level\./);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone (667x375): a unit\'s grid figure fits on its button beside the price, nothing cut', async () => {
  const d = await newGame(SMALL_PHONE, 0, 4242, { ai: false, race: 'vael' });
  try {
    await d.clickEntity(myBldg(await d.state(), 'conflux')[0].id);
    await d.readyCard('Bot');
    const fit = await d.eval(() => { const b = [...document.querySelectorAll('#cmd button')].find(b => /Bot/.test(b.textContent)), c = b.querySelector('.c'), p = c.querySelector('.p'), s = c.querySelector('.s'), bb = b.getBoundingClientRect(), pb = p.getBoundingClientRect(), sb = s.getBoundingClientRect();
      return { text: p.textContent, inside: pb.left >= bb.left && pb.right <= bb.right, apart: sb.right <= pb.left, cut: c.scrollWidth > c.clientWidth + 1 || b.scrollWidth > b.clientWidth + 1 }; });
    assert.deepEqual(fit, { text: '1', inside: true, apart: true, cut: false }, 'the grid figure on the button, clear of the price');
    // A wide price: still clear (the Expedition's dearest, the Rover's 550 and its 6 grid, shown the same way).
    const wide = await d.eval(() => { const c = document.querySelector('#cmd button .c'); c.querySelector('.s').lastChild.textContent = '550'; c.querySelector('.p').lastChild.textContent = '6'; const pb = c.querySelector('.p').getBoundingClientRect(), sb = c.querySelector('.s').getBoundingClientRect(); return { apart: sb.right <= pb.left, cut: c.scrollWidth > c.clientWidth + 1 }; });
    assert.deepEqual(wide, { apart: true, cut: false });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('as the Expedition: the Uplink and the Portal open with the Lab on the Build card (appended, no button moves); placing the Uplink draws no circle (it gives no area)', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false, race: 'vael' });
  const V = { hq: 'conflux', worker: 'lumen' };
  try {
    await d.grant(4000, 0);
    await buildAndFinish(d, 'i', 'siphon', 0, V);
    // The Build card's advanced page, as a Bot shows it: each button with its slot.
    const advanced = async () => {
      const w = mine(await d.state(), 'lumen')[2];
      for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === w.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(w.id); } // (a Bot moves: again until it is picked)
      await d.pressCard('Build'); await d.readyCard('Advanced'); await d.pressCard('Advanced');
      await d.readyCard('Factory');
      const got = (await cardKeys(d)).map(([at, , l]) => `${l} ${at}`);
      await d.pressCard('Back'); await d.pressCard('Back');
      return got;
    };
    assert.deepEqual(await advanced(), ['Factory 0', 'Lab 1', 'Turbine 2', 'Back 5'], 'the advanced page before the Lab: no Uplink, no Portal');
    await buildAndFinish(d, 'g', 'loom', 1, V);
    // The Uplink and the Portal: open now, appended; nothing else moved. Armed, the Uplink's ghost follows the mouse.
    assert.deepEqual(await advanced(), ['Factory 0', 'Lab 1', 'Turbine 2', 'Uplink 3', 'Portal 4', 'Back 5'], 'the Uplink and the Portal appended once the Lab stands; nothing moved');
    const hq = myBldg(await d.state(), 'conflux')[0];
    const w = mine(await d.state(), 'lumen')[2];
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === w.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(w.id); }
    await d.centerOn(hq.x, hq.y);
    await d.pressCard('Build'); await d.pressCard('Advanced');
    await d.pressCard('Uplink');
    const [x, y] = await d.screen(hq.x + 12 * 32, hq.y);
    await d.page.mouse.move(x, y); await d.page.waitForTimeout(200);
    assert.equal(await d.eval(() => endfall.engine.areaOf('uplink')), 0, 'the Uplink gives no area');
    assert.ok(await d.eval(() => endfall.engine.RADIO.wide.has('uplink') && !endfall.engine.needsArea('uplink')), 'it gives the signal everywhere, and goes up anywhere explored');
    const shown = await d.eval(() => endfall.rangeShown());
    assert.ok(!shown.shown && !shown.mmExtra, `placing the Uplink: no circle (${JSON.stringify(shown.circles)})`);
    const head = await d.eval(() => { endfall.draw(); const p = endfall.ui.place, b = endfall.engine.BUILDINGS.uplink; return [endfall.ghostHeadShown(), (p.tx + b.w / 2) * 32, (p.ty + b.h / 2) * 32]; });
    assert.deepEqual(head[0] && [head[0].frame, head[0].x, head[0].y], ['uplink_head_2', head[1], head[2]], 'the ghost has its dish');
    await d.key('Escape');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('as the Expedition: placing a Substation shows the Data center\'s area, outside it the ghost is red and a click says "Build near a Data center"; inside it goes up', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false, race: 'vael' });
  try {
    await d.grant(4000, 0);
    const s = await d.state(), hq = myBldg(s, 'conflux')[0], w = mine(s, 'lumen')[0];
    const [W, H, T] = await d.eval(() => [endfall.engine.WW, endfall.engine.WH, endfall.engine.TILE]);
    const reach = await d.eval(() => endfall.engine.RADIO.areas.conflux);
    // Ground 4 tiles past the Data center's area towards the map's middle, explored (set-up: a Sellsword there),
    // and a spot on it refused for coverage alone (the sim's other rules all pass there).
    const dx = W / 2 - hq.x, dy = H / 2 - hq.y, len = Math.hypot(dx, dy);
    const px = hq.x + dx / len * (reach + 4) * T, py = hq.y + dy / len * (reach + 4) * T;
    await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'prism', x, y), [px, py]);
    await d.skip(1);
    const out = await d.eval(([x, y, T]) => {
      for (let r = 0; r < 6; r++) for (let a = 0; a < 24; a++) {
        const tx = Math.round(x / T + Math.cos(a / 24 * 6.283) * r) - 1, ty = Math.round(y / T + Math.sin(a / 24 * 6.283) * r) - 1;
        if (endfall.engine.placeRefusal('substation', tx, ty, 0) === 'Build near a Data center') return { tx, ty };
      }
      return null;
    }, [px, py, T]);
    assert.ok(out, 'open, explored ground past coverage');
    const cx = (out.tx + 1) * T, cy = (out.ty + 1) * T;
    assert.ok(Math.hypot(cx - hq.x, cy - hq.y) > reach * T, 'that spot is out of coverage');
    // Armed through the UI: coverage is drawn while placing. (The Bot clicked until it is the selection: by its mine's
    // side a click can take the mine.)
    for (let i = 0; i < 10 && !(await d.selection()).some(e => e.id === w.id); i++) { await d.clickEntity(w.id); await d.skip(0.5); }
    await d.pressCard('Build'); await d.pressCard('Substation');
    await d.centerOn(cx, cy);
    const [x, y] = await d.screen(cx, cy);
    await d.page.mouse.move(x, y); await d.page.waitForTimeout(200);
    const shown = await d.eval(() => endfall.rangeShown());
    assert.ok(shown.shown && shown.circles.length === 1 && shown.circles[0].x === hq.x && shown.circles[0].r === reach * T, `placing a Substation: the Data center's coverage (${JSON.stringify(shown.circles)})`);
    assert.ok(shown.mmRim >= 1, 'the minimap outlines coverage');
    assert.deepEqual([shown.mmRimWidth.line, shown.mmRimWidth.halo], [1.75, 3.5], 'the minimap\'s rim in CSS px');
    assert.ok(Math.abs(shown.mmRimWidth.canvasPerCss - await d.eval(() => { const m = document.getElementById('minimap'); return m.width / m.clientWidth; })) < 1e-9, 'scaled by the minimap\'s box');
    assert.deepEqual([shown.band.px, shown.band.alpha, shown.band.rings > 0], [28, 0.36, true], 'the feathered band inside the rim');
    // Over the fog, unexplored black included: the minimap's pixel on the rim where the ground is unexplored is the rim's light.
    const lit = await d.eval(([cx, cy, r]) => {
      const m = document.getElementById('minimap'), S = m.width / endfall.engine.WW, T = endfall.engine.TILE;
      for (let a = 0; a < 6.283; a += 0.05) {
        const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r, tx = Math.floor(x / T), ty = Math.floor(y / T);
        if (tx < 0 || ty < 0 || tx >= endfall.engine.MW || ty >= endfall.engine.MH || endfall.G.explored[ty * endfall.engine.MW + tx]) continue;
        // (the rim is 1.25 CSS px wide: on the desktop HUD's 171 px minimap at 1280x720 the one pixel under a point of the
        // circle can lie half off the line, so the brightest of the nine round it)
        const q = m.getContext('2d').getImageData(Math.floor(x * S) - 1, Math.floor(y * S) - 1, 3, 3).data;
        let p = [0, 0, 0, 0]; for (let i = 0; i < q.length; i += 4) if (q[i + 2] > p[2]) p = [...q.slice(i, i + 4)];
        return { a, p };
      }
      return null;
    }, [hq.x, hq.y, reach * T]);
    assert.ok(lit && lit.p[2] > 120 && lit.p[1] > 100, `the rim lit over unexplored ground on the minimap: ${JSON.stringify(lit)}`);
    assert.match(await d.eval(() => document.getElementById('hint').className), /placing/, 'the placing hint (a figure\'s size: 15.3 px at 1280x720, never under the 15 px of a smaller window)');
    assert.equal(await d.eval(() => getComputedStyle(document.getElementById('hint')).fontSize), '15.3px');
    await d.page.waitForFunction(() => { const h = document.querySelector('#hint'); return /^Build near a Data center$/.test(h.textContent) && h.classList.contains('bad'); }, null, { timeout: 5000 });
    await d.page.mouse.down(); await d.page.mouse.up(); await d.page.waitForTimeout(60);
    assert.match((await d.toasts()).join(' | '), /Build near a Data center/);
    assert.ok(await d.eval(() => !!endfall.ui.place), 'still placing');
    assert.ok(!(await d.state()).bldgs.some(b => b.team === 0 && b.type === 'substation'), 'nothing placed');
    await d.key('Escape');
    // Inside coverage, by the Data center: it goes up.
    const b = await buildAndFinish(d, 'w', 'substation', 1, { hq: 'conflux', worker: 'lumen' });
    assert.ok(Math.hypot(b.x - hq.x, b.y - hq.y) <= reach * T, 'inside coverage');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: one tap on the card uses an ability for the selection (Brace); Cannons anchor by themselves (no button)', async () => {
  const d = await newGame(PHONE, 0, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    const ids = await d.eval(([x, y]) => [0, 1, 2].map(i => endfall.engine.debugSpawn(0, 'trooper', x + i * 26, y)), [core.x + 180, core.y + 120]);
    const tanks = await d.eval(([x, y]) => [0, 1].map(i => endfall.engine.debugSpawn(0, 'siegeTank', x + i * 40, y)), [core.x + 180, core.y + 210]);
    await d.boxSelect(core.x + 150, core.y + 90, core.x + 260, core.y + 150); // (the troopers only)
    const units = () => d.eval((ids) => endfall.G.units.filter(u => ids.includes(u.id)).map(u => ({ hp: u.hp, mode: u.mode, swap: u.swap })), [...ids, ...tanks]);
    assert.deepEqual((await d.selection()).map(e => e.id).sort(), ids.slice().sort());
    await d.eval(() => endfall.engine.debugResearch(0, 'entrenching')); // (set-up: Shield Wall researched)
    await d.skip(0.1);
    await d.pressCard('Brace');
    await d.skip(2.5);
    const after = await units();
    assert.ok(after.slice(0, 3).every(u => u.mode === 'entrench'), `all three braced: ${JSON.stringify(after)}`);
    // Two Cannons standing: they set up by themselves, and their card has no Deploy or Undeploy.
    await d.skip(3.5);
    await d.boxSelect(core.x + 150, core.y + 180, core.x + 260, core.y + 240);
    assert.deepEqual((await d.selection()).map(e => e.id).sort(), tanks.slice().sort());
    const labels = (await d.card()).map(c => c.label);
    assert.ok(!labels.includes('Set Up') && !labels.includes('Undeploy'), `no Deploy button: ${labels}`);
    const [a, b] = (await units()).slice(3);
    assert.ok(a.mode === 'deploy' && b.mode === 'deploy', `both set up by themselves: ${JSON.stringify([a, b])}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a Cannon deploys by itself where it stands (no button, D does nothing), shells what is in reach but not inside its blind ring, and a move packs it up', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), T = 32; // (a tile, px)
    const tank = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'siegeTank', x, y), [core.x + 180, core.y + 200]);
    const me = () => d.eval((id) => { const u = endfall.G.units.find(u => u.id === id); return u && { x: u.x, y: u.y, mode: u.mode, swap: u.swap, task: u.task.t }; }, tank);
    await d.clickEntity(tank);
    assert.ok(!(await d.card()).some(c => c.label === 'Set Up' || c.label === 'Undeploy'), `no Deploy on the card: ${JSON.stringify(await d.card())}`);
    assert.equal((await me()).mode, 'deploy', 'standing, it sets up by itself');
    assert.match(await d.hudText('#selSub', /Deploying/), /Deploying/, 'the console says it is deploying');
    await d.skip(3.5);
    assert.match(await d.hudText('#selSub', /Deployed/), /Deployed/);
    await d.page.keyboard.press('d');
    assert.equal((await me()).mode, 'deploy', 'D does nothing: it stays deployed');
    // An enemy 7 tiles off is shelled; one inside the blind ring (1.5 tiles) is not.
    const at = await me();
    const [far, near] = await d.eval(([x, y, T]) => [endfall.engine.debugSpawn(1, 'medic', x + 7 * T, y), endfall.engine.debugSpawn(1, 'medic', x - 1.5 * T, y)], [at.x, at.y, T]);
    const hp = (id) => d.eval((id) => endfall.G.units.find(u => u.id === id)?.hp ?? 0, id);
    const full = await hp(near);
    await until(d, async () => (await hp(far)) === 0, { seconds: 20, what: 'the far Healer to fall' });
    assert.equal(await hp(near), full, 'nothing inside its blind ring is hit');
    // A move order packs it up first, then it drives.
    await d.rightClickWorld(at.x, at.y - 6 * T);
    const packing = await me();
    assert.ok(packing.mode === null && packing.swap > 0, `packing up: ${JSON.stringify(packing)}`);
    await d.skip(5);
    const moved = await me();
    assert.ok(at.y - moved.y > T, `on its way once packed up: ${JSON.stringify(moved)}`);
    await until(d, async () => (await me()).mode === 'deploy', { seconds: 20, what: 'the tank to set up again where it stopped' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the end screen says what ended the game, counts the result on the menu, and Rematch replays the same map', async () => {
  const d = await newGame(DESKTOP, 0, 4242);
  try {
    await d.eval(() => localStorage.removeItem('endfall.record'));
    const setup = () => d.eval(() => { const c = endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq); return JSON.stringify([endfall.G.seed, endfall.G.factions, c.tx, c.ty]); });
    const before = await setup();
    // A few Guards, then a short game: the enemy's Core nearly down, and our Archers beside it.
    await d.skip(25);
    const s = await d.state(), foeCore = s.bldgs.find(b => b.team !== 0 && b.type === 'core');
    await d.eval(([id, x, y]) => { endfall.engine.debugSetHp(id, 5); for (let i = 0; i < 4; i++) endfall.engine.debugSpawn(0, 'lancer', x + i * 20, y + 90); }, [foeCore.id, foeCore.x, foeCore.y]);
    await until(d, async () => (await d.state()).over, { seconds: 60, step: 1, what: 'the game to end' });
    await d.page.locator('#end').waitFor({ state: 'visible' });
    assert.equal(await d.page.locator('#result').textContent(), 'VICTORY');
    // What ended it, in the sim's words: its last building fell, or (its workers gone too) nothing was left to it.
    const why = await d.eval(() => endfall.G.outWhy[1]);
    assert.ok(['buildings', 'helpless'].includes(why), `the enemy is out for a reason: ${why}`);
    assert.match(await d.page.locator('#endSub').textContent(), why === 'buildings' ? /^Their last building fell after \d\d:\d\d\.$/ : /^The enemy had nothing left to fight with, and no gold to train more, after \d\d:\d\d\.$/);
    await d.page.locator('#btnRematch').click();
    await until(d, async () => !(await d.state()).over, { seconds: 10, step: 0.5, what: 'the rematch' });
    assert.ok(await d.page.locator('#end').isHidden(), 'Rematch starts at once');
    assert.equal(await setup(), before, 'the same map, races and starting base');
    assert.ok(await d.eval(() => endfall.G.time < 5), 'from the start');
    // Back on the menu: on the record for this race and difficulty.
    await d.page.locator('#btnPause').click();
    await d.page.locator('#btnQuit').click();
    assert.deepEqual(Object.values(await storedRecord(d.page)), [[1, 1]]); // (the win, and the rematch left: leaving gives a game up)
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a double-click on a factory selects all of them and they train as one; the idle-factory key (,) finds the idle ones', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { ai: false });
  try {
    await d.grant(3000, 500);
    const s = await d.state(), core = coreOf(s), hs = mine(s, 'harvester');
    assert.equal(await d.page.locator('#btnProd').count(), 0, 'no idle-factory chip in the top bar');
    const a = await d.findSpot('barracks', { tx: core.tx + 6, ty: core.ty });
    await d.buildWithUI('c', 'barracks', a.tx, a.ty, hs[0].id);
    const b = await d.findSpot('barracks', { tx: a.tx + 4, ty: a.ty });
    await d.buildWithUI('c', 'barracks', b.tx, b.ty, hs[1].id);
    const rax = () => d.state().then(st => st.bldgs.filter(x => x.team === 0 && x.type === 'barracks'));
    await until(d, async () => (await rax()).filter(x => x.done).length === 2, { seconds: 120, what: 'two Crew Halls' });
    await d.key('Escape');
    // The key selects one, then the next.
    await d.key(',');
    const first = (await d.selection())[0];
    await d.key(',');
    const second = (await d.selection())[0];
    assert.ok(first.type === 'barracks' && second.type === 'barracks' && first.id !== second.id, 'it cycles through them');
    // Double-click one: both are selected; two Guards go one to each.
    const [g0, g1] = await rax();
    await d.centerOn((g0.x + g1.x) / 2, (g0.y + g1.y) / 2);
    const [px, py] = await d.screen(g0.x, g0.y, false); // (both in view)
    await d.page.mouse.click(px, py); await d.page.mouse.click(px, py);
    assert.equal((await d.selection()).filter(e => e.type === 'barracks').length, 2, 'double-click selects both Crew Halls');
    await d.pressCard('Guard'); await d.pressCard('Guard');
    assert.deepEqual((await rax()).map(x => x.queue.length), [1, 1], 'one Guard in each queue');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: a double-tap on a factory selects all of them, the console shows them, and they train as one', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 0, 4242, { ai: false });
  try {
    await d.grant(3000, 500);
    const s = await d.state(), core = coreOf(s), hs = mine(s, 'harvester');
    const a = await d.findSpot('barracks', { tx: core.tx + 6, ty: core.ty });
    await d.buildWithUI('c', 'barracks', a.tx, a.ty, hs[0].id);
    const b = await d.findSpot('barracks', { tx: a.tx + 4, ty: a.ty });
    await d.buildWithUI('c', 'barracks', b.tx, b.ty, hs[1].id);
    const rax = () => d.state().then(st => st.bldgs.filter(x => x.team === 0 && x.type === 'barracks'));
    await until(d, async () => (await rax()).filter(x => x.done).length === 2, { seconds: 120, what: 'two Crew Halls' });
    const [g0, g1] = await rax();
    await d.centerOn((g0.x + g1.x) / 2, (g0.y + g1.y) / 2);
    const top = g0.y < g1.y ? g0 : g1; // (the upper one: the console that the first tap brings up covers the bottom)
    const [px, py] = await d.screen(top.x, top.y, false);
    await d.doubleTapAt(px, py);
    assert.equal((await d.selection()).filter(e => e.type === 'barracks').length, 2, 'both Crew Halls');
    await d.hudText('#selName', /2 buildings/);
    const t0 = await d.eval(() => endfall.G.time);
    await d.pressCard('Guard'); await d.pressCard('Guard');
    assert.deepEqual((await rax()).map(x => x.queue.length), [1, 1], 'one Guard in each queue');
    await d.page.waitForFunction((t0) => endfall.G.time > t0, t0, { timeout: 15000 }).catch(() => assert.fail('the game runs on')); // (waited for: a busy machine may give the page a frame a second)
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: a long-press on a unit to train shows what it is and costs, its base stats in two rows, and its strengths and weaknesses in general terms', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(1000, 0);
    const s = await d.state(), core = coreOf(s), h = mine(s, 'harvester')[0];
    const spot = await d.findSpot('barracks', { tx: core.tx + 6, ty: core.ty });
    await d.buildWithUI('c', 'barracks', spot.tx, spot.ty, h.id);
    const rax = () => d.state().then(st => st.bldgs.find(b => b.team === 0 && b.type === 'barracks'));
    await until(d, async () => (await rax())?.done, { seconds: 90, what: 'the Barracks' });
    await d.clickEntity((await rax()).id);
    await d.readyCard('Guard');
    const cdp = await d.page.context().newCDPSession(d.page);
    const info = d.page.locator('#cmdInfo');
    // Held on a unit's button: its card, and its stat chips by row (each chip's label and its offset in the card).
    const hold = async (label) => {
      const b = await d.page.locator('#cmd button', { hasText: label }).boundingBox();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
      await d.page.waitForTimeout(700);
      const card = await info.evaluate(box => {
        const r = box.getBoundingClientRect();
        return { box: [r.left, r.top, r.right, r.bottom], vw: innerWidth, vh: innerHeight, rows: [...box.querySelectorAll('.sr')].map(row => ({
          one: row.getBoundingClientRect().height < 26, chips: [...row.children].map(c => ({ label: c.getAttribute('aria-label'), text: c.textContent, x: Math.round(c.getBoundingClientRect().left - r.left) })) })) };
      });
      return { text: await info.textContent(), ...card };
    };
    const release = async () => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await info.waitFor({ state: 'hidden', timeout: 5000 }); };
    const T = await d.eval(() => endfall.engine.UNITS.trooper), M = await d.eval(() => endfall.engine.UNITS.observer);
    const trooper = await hold('Guard');
    assert.match(trooper.text, /^Guard\s*50/, 'its name and cost first');
    assert.match(trooper.text, /Cheap and steady\./, 'and what it does');
    assert.match(trooper.text, /Weak against splash\./, 'its weakness in general terms');
    assert.doesNotMatch(trooper.text, /Best with|Beaten by/, 'and never another unit by name');
    assert.equal(await info.locator('img').count(), 1, 'its own sprite, no portraits of other units');
    assert.doesNotMatch(await d.page.locator('#cmd button', { hasText: 'Guard' }).getAttribute('title'), /Best with|Beaten by|Health|Damage/i, 'nor another unit or stats in the tooltip');
    // Its base stats, from the sim's tables: toughness (no Shields slot), then attack.
    assert.deepEqual(trooper.rows.map(r => r.chips.map(c => c.label)), [[`Health ${T.hp}`, `Armor ${T.armor}`], [`Damage ${T.weapon.dmg}`, 'Hits ground']]); // (the Guard strikes the ground only)
    assert.ok(trooper.rows.every(r => r.one), 'each row on one line');
    assert.ok(trooper.box[0] >= 0 && trooper.box[1] >= 0 && trooper.box[2] <= trooper.vw && trooper.box[3] <= trooper.vh, `the card fits the screen: ${trooper.box}`);
    await release();
    // An unarmed unit (the Balloon, at the Blacksmith): a dash, then its tags, every slot where the Guard's is.
    await d.grant(1000, 500);
    const factory = await buildAndFinish(d, 's', 'factory', 1);
    await d.clickEntity(factory.id);
    await d.readyCard('Balloon');
    const medic = await hold('Balloon');
    assert.deepEqual(medic.rows.map(r => r.chips.map(c => c.text)), [[String(M.hp), String(M.armor)], ['—', 'Flying']]);
    assert.deepEqual(medic.rows.map(r => r.chips.map(c => c.x)), trooper.rows.map(r => r.chips.map(c => c.x)), 'the same positions as the Guard\'s');
    await release();
    assert.equal(await d.eval(() => endfall.G.bldgs.filter(b => b.team === 0).reduce((n, b) => n + b.queue.length, 0)), 0, 'the long-presses trained nothing');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

// The details panel shows the kind's sprite (the selection console's portrait, larger) beside its name, gold and stats,
// so a symbol on the card is tied to what walks the map: a long press on a phone, hover with a mouse.
// `ENDFALL_SHOTS` (a folder): screenshots of the panels, for a look by eye.
const SPRITE_PX = 72; // (card.js SPRITE)
const spriteOf = (d) => d.page.locator('#cmdInfo .pic img').evaluate(i => { const r = i.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), loaded: i.complete && i.naturalWidth > 0, png: i.src.startsWith('data:image/png') }; });
const shot = async (d, name) => { if (process.env.ENDFALL_SHOTS) await d.page.screenshot({ path: `${process.env.ENDFALL_SHOTS}/${name}.png` }).catch(() => {}); };
for (const [race, hq, worker, unit, bldg] of [['humans', 'core', 'harvester', 'Villager', 'Cottage'], ['vael', 'conflux', 'lumen', 'Bot', 'Substation']]) {
  test(`phone, ${race}: a long-press on a unit's or a building's button shows its sprite in the details`, { chromium: CDP_TOUCH }, async () => {
    const d = await newGame(PHONE, 1, 4242, { ai: false, race });
    try {
      await d.grant(2000, 0);
      const cdp = await d.page.context().newCDPSession(d.page), info = d.page.locator('#cmdInfo');
      const hold = async (label) => {
        const b = await d.page.locator('#cmd button', { hasText: label }).first().boundingBox();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
        await d.page.waitForTimeout(700);
        assert.ok(await info.isVisible(), `${label}: details show while held`);
      };
      const release = async () => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await info.waitFor({ state: 'hidden', timeout: 5000 }); };
      // A unit (its headquarters trains it): the sprite, at its size, before the name.
      await d.clickEntity(myBldg(await d.state(), hq)[0].id);
      await d.readyCard(unit);
      await hold(unit);
      assert.deepEqual(await spriteOf(d), { w: SPRITE_PX, h: SPRITE_PX, loaded: true, png: true }, `${unit}: its sprite`);
      assert.equal(await info.locator('img').count(), 1, 'one picture: its own');
      assert.match(await info.textContent(), new RegExp(`^${unit}`), 'its name first in the text');
      const box = await info.boundingBox(), vp = d.page.viewportSize();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height, `the panel fits the screen: ${JSON.stringify(box)}`);
      await shot(d, `phone-${race}-unit`);
      await release();
      // A building (a worker's Build page): its sprite as well.
      const h = mine(await d.state(), worker)[0];
      for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === h.id); i++) { if (i) await d.page.waitForTimeout(150 + 50 * i); await d.clickEntity(h.id); } // (a miner moves: again until it is picked)
      await d.pressCard('Build'); await d.readyCard(bldg);
      await hold(bldg);
      assert.deepEqual(await spriteOf(d), { w: SPRITE_PX, h: SPRITE_PX, loaded: true, png: true }, `${bldg}: its sprite`);
      await shot(d, `phone-${race}-building`);
      await release();
      assert.equal(await d.eval(() => endfall.ui.place), null, 'the long-presses placed nothing');
      assert.equal(await d.eval(() => endfall.G.bldgs.filter(b => b.team === 0).reduce((n, b) => n + b.queue.length, 0)), 0, 'and trained nothing');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}

test('desktop: hovering a command button shows the same details with the sprite in place of its title; they stay through a rebuild and go on leave', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const info = d.page.locator('#cmdInfo');
    await d.clickEntity(coreOf(await d.state()).id);
    await d.readyCard('Villager');
    const btn = d.page.locator('#cmd button', { hasText: 'Villager' });
    assert.match(await btn.getAttribute('title'), /^Villager/, 'a title before the mouse comes');
    await btn.hover();
    await info.waitFor({ state: 'visible', timeout: 2000 });
    assert.deepEqual(await spriteOf(d), { w: SPRITE_PX, h: SPRITE_PX, loaded: true, png: true }, 'its sprite');
    assert.match(await info.textContent(), /^Villager/, 'its name');
    assert.equal(await d.page.locator('#cmd button', { hasText: 'Villager' }).getAttribute('title'), null, 'no browser tooltip over the panel');
    await shot(d, 'desktop-humans-unit');
    // The card rebuilt under the mouse (the gold changes what it can afford): the panel stays.
    await d.grant(0, 0); await d.page.waitForTimeout(250); await d.grant(5000, 0); await d.page.waitForTimeout(250);
    assert.ok(await info.isVisible(), 'still shown after a rebuild');
    // Off the card: gone, and nothing was trained.
    const canvas = await d.page.locator('#game').boundingBox();
    await d.page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 3, { steps: 4 });
    await info.waitFor({ state: 'hidden', timeout: 2000 });
    assert.equal(await d.eval(() => endfall.G.bldgs.filter(b => b.team === 0).reduce((n, b) => n + b.queue.length, 0)), 0, 'hovering trained nothing');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: SELECT, HOME and ARMY one row of three alike above the minimap; Home looks at the base, Army selects the whole army and a second tap looks at it', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    const view = () => d.eval(() => { const c = endfall.cam, v = endfall.view; return { x: c.x + v.w / c.zoom / 2, y: c.y + v.h / c.zoom / 2 }; });
    const box = await d.eval(() => Object.fromEntries(['btnBox', 'btnHome', 'btnArmy', 'minimap', 'msg'].map(id => { const b = document.getElementById(id).getBoundingClientRect(); return [id, { l: b.left, r: b.right, t: b.top, b: b.bottom }]; })));
    const [s, h, a] = [box.btnBox, box.btnHome, box.btnArmy], size = (b) => [Math.round(b.r - b.l), Math.round(b.b - b.t)];
    assert.ok(size(s)[0] >= 40 && size(s)[1] >= 44 && [h, a].every(b => size(b).join() === size(s).join() && Math.abs(b.t - s.t) < 1), `three alike, a finger each, in one row: ${JSON.stringify(box)}`);
    assert.ok(s.r < h.l && h.r < a.l && s.b <= box.minimap.t && box.msg.b <= s.t + 0.5, `SELECT, HOME, ARMY left to right above the minimap, the toasts above them: ${JSON.stringify(box)}`);
    assert.ok(Math.abs(s.l - box.minimap.l) <= 1.5 && Math.abs(a.r - box.minimap.r) <= 1.5, `the row as wide as the minimap: ${JSON.stringify(box)}`);
    assert.deepEqual(await d.eval(() => ['btnBox', 'btnHome', 'btnArmy'].map(id => document.getElementById(id).innerText.trim())), ['SELECT', 'HOME', 'ARMY'], 'an icon and its word each');
    await d.centerOn(core.x > 1000 ? 300 : 1700, core.y > 1000 ? 300 : 1700);
    await d.page.locator('#btnHome').tap();
    const v = await view();
    assert.ok(Math.hypot(v.x - core.x, v.y - core.y) < 64, `Home centers on the Core: ${JSON.stringify(v)}`);
    // Army: every combat unit, wherever it is (not the harvesters); a second tap looks at them.
    const far = { x: core.x > 1000 ? 700 : 1350, y: core.y > 1000 ? 700 : 1350 }; // (clear of the map's edge: the view can center there)
    const ids = await d.eval(([x, y]) => [0, 1, 2].map(i => endfall.engine.debugSpawn(0, 'trooper', x + i * 24, y)), [far.x, far.y]);
    await d.page.locator('#btnArmy').tap();
    assert.deepEqual(await d.eval(() => endfall.ui.sel.map(e => e.id).sort((a, b) => a - b)), [...ids].sort((a, b) => a - b), 'Army: the three Guards, no harvester');
    assert.ok(Math.hypot((await view()).x - core.x, (await view()).y - core.y) < 64, 'one tap: the view stays home');
    await d.eval(() => { const b = document.getElementById('btnArmy'); b.click(); b.click(); }); // (two presses within the second: a busy machine's taps may not be)
    const w = await view();
    assert.ok(Math.hypot(w.x - far.x - 24, w.y - far.y) < 64, `a second tap looks at the army: ${JSON.stringify(w)}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: the pause card has five buttons (BACK TO GAME across, four equal below) and fits a small phone; PAUSE leaves full screen, BACK TO GAME goes back into it; Leave game goes back to the menu and counts as a defeat', { skip: notIn(['webkit'], IPHONE) }, async () => {
  const d = await newGame({ ...PHONE, viewport: { width: 667, height: 375 } }, 1, 4242);
  try {
    // Full screen (stood in for: headless browsers have none, or a real one START may have entered).
    await d.eval(() => {
      for (const k of ['fullscreenElement', 'webkitFullscreenElement']) Object.defineProperty(document, k, { configurable: true, get: () => (window.fs ? document.documentElement : null) });
      document.exitFullscreen = async () => { window.fs = false; window.fsOut = (window.fsOut || 0) + 1; document.dispatchEvent(new Event('fullscreenchange')); };
      document.documentElement.requestFullscreen = async () => { window.fs = true; window.fsIn = (window.fsIn || 0) + 1; document.dispatchEvent(new Event('fullscreenchange')); };
      window.fs = true; document.dispatchEvent(new Event('fullscreenchange'));
    });
    const fs = () => d.eval(() => [!!window.fs, window.fsOut || 0, window.fsIn || 0]);
    await d.page.locator('#btnPause').tap();
    assert.deepEqual(await fs(), [false, 1, 0], 'PAUSE leaves full screen');
    const boxes = await d.page.$$eval('#pause .pausegrid button', bs => bs.filter(b => !b.hidden).map(b => { const r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.width), Math.round(r.height)]; }));
    assert.deepEqual(boxes.map(b => b[0]), ['BACK TO GAME', 'HOW TO PLAY', 'OPTIONS', 'RESTART', 'LEAVE GAME']);
    assert.ok(boxes.every(b => b[2] === boxes[0][2] && b[2] >= 44), `one height, big enough: ${JSON.stringify(boxes)}`);
    assert.ok(boxes.slice(1).every(b => b[1] === boxes[1][1]) && boxes[0][1] > 2 * boxes[1][1], `four of one width, BACK TO GAME across: ${JSON.stringify(boxes)}`);
    const sc = await d.page.locator('#pause .card').evaluate(e => [e.scrollHeight, e.clientHeight]);
    assert.ok(sc[0] <= sc[1] + 1, `fits without scrolling: ${sc}`);
    assert.equal(await d.page.locator('#btnConcede').count(), 0, 'no Concede (leaving is giving up)');
    await d.page.locator('#btnResume').tap();
    assert.deepEqual(await fs(), [true, 1, 1], 'BACK TO GAME: full screen again');
    // Out of full screen when paused: BACK TO GAME leaves it so.
    await d.eval(() => document.exitFullscreen());
    await d.page.locator('#btnPause').tap(); await d.page.locator('#btnResume').tap();
    assert.deepEqual(await fs(), [false, 2, 1], 'not full screen before: not after either');
    await d.page.locator('#btnPause').tap();
    await d.page.locator('#btnQuit').tap();
    await d.page.locator('#start').waitFor({ state: 'visible' });
    assert.ok(Object.values(await storedRecord(d.page)).some(([, l]) => l === 1), 'counted as a defeat');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: a tap on a type tile keeps only that type, a long-press drops it', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    await d.eval(([x, y]) => { for (let i = 0; i < 3; i++) endfall.engine.debugSpawn(0, 'trooper', x + i * 24, y); endfall.engine.debugSpawn(0, 'medic', x, y + 30); }, [core.x + 160, core.y + 100]);
    await d.page.waitForTimeout(300);
    const types = async () => (await d.selection()).map(e => e.type).sort();
    const all = () => d.boxSelect(core.x + 140, core.y + 80, core.x + 230, core.y + 150);
    await all();
    assert.deepEqual(await types(), ['medic', 'trooper', 'trooper', 'trooper']);
    await d.page.locator('#group .gi[data-t="trooper"]').tap();
    assert.deepEqual(await types(), ['trooper', 'trooper', 'trooper'], 'tap: only the Guards');
    await all();
    const tile = await d.page.locator('#group .gi[data-t="trooper"]').boundingBox();
    const cdp = await d.page.context().newCDPSession(d.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tile.x + tile.width / 2, y: tile.y + tile.height / 2 }] });
    await d.page.waitForTimeout(700);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await d.page.waitForTimeout(200);
    assert.deepEqual(await types(), ['medic'], 'long-press: the Guards dropped');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a click on a unit tile selects that unit alone, Shift+click drops it', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    const ids = await d.eval(([x, y]) => [0, 1, 2].map(i => endfall.engine.debugSpawn(0, 'trooper', x + i * 24, y)), [core.x + 160, core.y + 100]);
    await d.page.waitForTimeout(300);
    await d.key('q');
    assert.equal((await d.selection()).length, 3);
    await d.page.locator(`#group .gi[data-id="${ids[1]}"]`).click({ modifiers: ['Shift'] });
    assert.deepEqual((await d.selection()).map(e => e.id).sort(), [ids[0], ids[2]].sort(), 'Shift+click drops it');
    await d.page.locator(`#group .gi[data-id="${ids[2]}"]`).click();
    assert.deepEqual((await d.selection()).map(e => e.id), [ids[2]], 'a click keeps it alone');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the group grid: tiles in kind order, the hotkey pill off the sprite, the bar colored by health', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), at = [core.x + 180, core.y + 120];
    // Spawned Archer, Guard, Archer, Guard, Guard, Guard, Knight, Knight: the tiles come in runs of a kind, in the
    // roster's order (Guards before Archers), each run by id.
    const kinds = ['lancer', 'trooper', 'lancer', 'trooper', 'trooper', 'trooper', 'knight', 'knight'];
    const ids = await d.eval(([x, y, kinds]) => kinds.map((t, i) => endfall.engine.debugSpawn(0, t, x + (i % 4) * 24, y + Math.floor(i / 4) * 24)), [...at, kinds]);
    await d.skip(0.2);
    await d.key('q');
    assert.deepEqual((await d.selection()).map(e => e.id).sort((a, b) => a - b), ids.slice().sort((a, b) => a - b), 'the eight selected');
    const tiles = await d.page.$$eval('#group .gi', els => els.map(e => ({ id: +e.dataset.id, b: e.querySelector('b').getBoundingClientRect().toJSON(), img: e.querySelector('img').getBoundingClientRect().toJSON() })));
    const order = tiles.map(t => kinds[ids.indexOf(t.id)]);
    assert.deepEqual(order.slice(0, 4), ['trooper', 'trooper', 'trooper', 'trooper'], `Guards first: ${order}`);
    assert.deepEqual(order.filter((k, i) => k !== order[i - 1]).length, 3, `each kind in one run: ${order}`);
    for (const k of new Set(kinds)) { const run = tiles.filter(t => kinds[ids.indexOf(t.id)] === k).map(t => t.id); assert.deepEqual(run, run.slice().sort((a, b) => a - b), `${k} by id`); }
    for (const t of tiles) assert.ok(t.b.top >= t.img.top + t.img.height * 0.55 && t.b.left >= t.img.left + t.img.width * 0.5, `the hotkey pill in the tile's bottom-right, off the sprite's head: ${JSON.stringify([t.b, t.img])}`);
    // Wounds from a real fight (no debug hook sets a unit's health): an enemy Knight charges the group and dies to its
    // Knights; what it hit stays hit (no Healer here). Then every tile's color is its unit's health: green, amber under
    // 60%, red under 30%.
    let pairs = [];
    for (let round = 0; round < 3 && !pairs.some(([, h]) => h); round++) {
      await d.eval(([x, y]) => endfall.engine.debugSpawn(1, 'knight', x + 36, y + 60), at);
      assert.ok(await d.skipUntil(() => !endfall.G.units.some(u => u.team === 1 && u.type === 'knight'), null, { seconds: 60 }), 'the Knight died');
      await d.key('q'); await d.skip(0.3); // (the selection again: some fell; the HUD has ticked since the last hit)
      pairs = await d.eval(() => [...document.querySelectorAll('#group .gi')].map(e => { const u = endfall.G.units.find(u => u.id === +e.dataset.id); return [u.hp / u.maxhp, e.dataset.h || '']; }));
    }
    assert.ok(pairs.length >= 2, 'some of the group survived');
    assert.ok(pairs.some(([, h]) => h), `a wounded survivor: ${JSON.stringify(pairs)}`);
    for (const [f, h] of pairs) assert.equal(h, f > 0.6 ? '' : f > 0.3 ? 'mid' : 'low', `the bar's color follows the health ${f}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: six types fit whole in the console (the words line gives its room to the tiles)', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    await d.eval(([x, y]) => ['trooper', 'lancer', 'rider', 'knight', 'siegeTank', 'bastion'].forEach((t, i) => endfall.engine.debugSpawn(0, t, x + (i % 3) * 30, y + Math.floor(i / 3) * 30)), [core.x + 160, core.y + 100]);
    await d.skip(0.2);
    await d.boxSelect(core.x + 130, core.y + 70, core.x + 250, core.y + 170);
    assert.equal(new Set((await d.selection()).map(e => e.type)).size, 6, 'six types selected');
    await d.page.waitForTimeout(400);
    assert.equal(await d.page.locator('#group .gt').count(), 6, 'a tile per type');
    await insideConsole(d, '#group .gt'); // (none cut by the console's edge)
    assert.equal(await d.page.locator('#selSub').isVisible(), false, 'the words line is hidden: the tiles say the types and counts');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: the tutorial guides step by step, pulsing the button it wants (the army selected as one: SELECT and ARMY), and holds the first wave', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 0, 4242, { tutorial: true });
  try {
    assert.equal(await d.eval(() => endfall.G.diff), 0, 'Easy');
    await d.hudText('#tut', /1\/8/);
    assert.match(await d.page.locator('#tut').textContent(), /train a Villager, and another once you have 50 gold again: they go to the gold mine by themselves/);
    // Step 1: the Core, then Villager twice (the button pulses).
    await d.grant(1000, 0);
    const s = await d.state(), core = coreOf(s);
    await d.clickEntity(core.id);
    await d.page.waitForTimeout(300);
    assert.equal(await d.page.locator('#cmd button.pulse').getAttribute('data-id'), 't_harvester', 'the Villager button pulses');
    await d.pressCard('Villager'); await d.pressCard('Villager');
    await d.skip(30); // (two Villagers, 13.5 s each)
    await d.hudText('#tut', /2\/8/);
    // The new Villagers went mining by themselves (the Castle's rally point is on its nearest mine): none waits.
    assert.equal(await d.eval(() => endfall.G.units.filter(u => u.team === 0 && u.d.worker && u.task.t === 'idle').length), 0, 'no Villager idle');
    // Step 2: a Villager, Build: the Build button pulses; a Barracks, then its builder back on the mine, end the step.
    // A Villager (one on the move can slip from under the tap: tried again; one inside the mine is waited for).
    for (let i = 0; i < 8 && !(await d.selection()).some(e => e.type === 'harvester'); i++) {
      const id = await d.eval(() => endfall.G.units.find(u => u.team === 0 && u.d.worker).id);
      await d.clickEntity(id);
    }
    assert.ok((await d.selection()).some(e => e.type === 'harvester'), 'a Villager selected');
    const h = (await d.selection()).find(e => e.type === 'harvester');
    await d.page.waitForTimeout(300);
    assert.equal(await d.page.locator('#cmd button.pulse').first().getAttribute('data-id'), 'build');
    const spot = await d.findSpot('barracks', { tx: core.tx + 5, ty: core.ty });
    await d.buildWithUI('c', 'barracks', spot.tx, spot.ty, h.id);
    await until(d, async () => (await d.state()).bldgs.some(b => b.team === 0 && b.type === 'barracks' && b.done), { seconds: 90, what: 'the Barracks' });
    await d.page.waitForTimeout(1000);
    assert.match(await d.page.locator('#tut').textContent(), /Your Villager waits by the Barracks: select it, tap Mine, then the gold mine.*2\/8/, 'its builder waits by it: the step goes on, saying how to send it back');
    const idle = await d.eval(() => endfall.G.units.find(u => u.team === 0 && u.d.worker && u.task.t === 'idle').id);
    await d.clickEntity(idle);
    await d.page.waitForTimeout(300);
    assert.equal(await d.page.locator('#cmd button.pulse').getAttribute('data-id'), 'gather', 'the Mine button pulses');
    await d.key('Escape');
    await sendIdleToMine(d);
    await d.hudText('#tut', /3\/8/);
    assert.match(await d.page.locator('#tut').textContent(), /Train 6 Guards and 2 Archers at the Barracks/, 'then the army');
    // Step 3: the army (spawned: the training is another test's), out of the way mid-map.
    await d.eval(() => { const c = 32 * 32; for (let i = 0; i < 6; i++) endfall.engine.debugSpawn(0, 'trooper', c, c); for (let i = 0; i < 2; i++) endfall.engine.debugSpawn(0, 'lancer', c, c); });
    // Step 4 (a touch screen's): the army selected as one, SELECT and ARMY pulsing; ARMY ends it.
    await d.hudText('#tut', /4\/8/);
    assert.match(await d.page.locator('#tut').textContent(), /Select your army at once: hold a finger on the ground, then drag a box over it, or tap ARMY/, 'then the army as one');
    await d.page.waitForTimeout(300);
    for (const id of ['#btnBox', '#btnArmy']) assert.match(await d.page.locator(id).getAttribute('class'), /\bpulse\b/, `${id} pulses`);
    await d.page.locator('#btnArmy').tap();
    assert.equal((await d.selection()).length, 8, 'ARMY selects the eight');
    await d.hudText('#tut', /5\/8/);
    assert.match(await d.page.locator('#tut').textContent(), /Build a Market in your base: it earns gold by itself/, 'then a Market (it needs the Barracks)');
    // The opponent waits: by 5:30, with the Market not built, none of its fighters has crossed to our half.
    await d.skip(Math.max(0, 330 - await d.eval(() => endfall.G.time)));
    assert.equal(await d.eval(() => { const me = endfall.G.bldgs.find(b => b.team === 0 && b.d.hq), foe = endfall.G.bldgs.find(b => b.team === 1 && b.d.hq); return endfall.G.units.filter(u => u.team === 1 && !u.d.worker && Math.hypot(u.x - me.x, u.y - me.y) < Math.hypot(u.x - foe.x, u.y - foe.y)).length; }), 0, 'no attack yet');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

/** The guided game on a desktop at its army step, the opponent off: two Villagers spawned and sent to the mine, the
 *  Barracks through the UI, its builder back on the mine. `step(n)`: wait for step n of 7. */
async function guidedToArmyStep() {
  const d = await newGame(DESKTOP, 0, 4242, { tutorial: true, ai: false });
  // (the checklist moves on in the HUD's tick, in real time: a slow software-WebGL frame may hold it a while)
  const step = (n) => d.page.locator('#tut').filter({ hasText: new RegExp(`${n}/7`) }).waitFor({ timeout: 30000 });
  await step(1);
  await d.grant(3000, 0);
  const core = coreOf(await d.state());
  await d.eval(([x, y]) => { endfall.engine.debugSpawn(0, 'harvester', x, y); endfall.engine.debugSpawn(0, 'harvester', x, y); }, [core.x, core.y + 80]);
  await d.skip(1);
  await step(2);
  await sendIdleToMine(d); // (spawned, not trained: they wait)
  const rax = await buildAndFinish(d, 'c', 'barracks', 2);
  await sendIdleToMine(d); // (its builder, waiting by it)
  await step(3);
  return { d, step, rax };
}
/** The command card's pulsing buttons, by id, once the checklist has looked (its tick is the HUD's, in real time). */
async function pulsing(d, want) {
  const read = () => d.page.$$eval('#cmd button.pulse', bs => bs.map(b => b.dataset.id));
  for (let i = 0; i < 40 && JSON.stringify(await read()) !== JSON.stringify(want); i++) await d.page.waitForTimeout(250);
  return read();
}

test('the tutorial\'s army step: the Guard button pulses until the sixth Guard is ordered, then the Archer button, then neither; trained, the step is done', async () => {
  const { d, step, rax } = await guidedToArmyStep();
  try {
    assert.match(await d.page.locator('#tut').textContent(), /Train 6 Guards and 2 Archers at the Barracks/);
    await d.clickEntity(rax.id);
    assert.deepEqual(await pulsing(d, ['t_trooper']), ['t_trooper'], 'Guards first: the Guard button alone');
    // Five Guards fill the Barracks' queue: still the Guard button. One trained, the sixth ordered: the Archer button.
    for (let i = 0; i < 5; i++) await d.pressCard('Guard');
    assert.deepEqual((await d.state()).bldgs.find(b => b.id === rax.id).queue, Array(5).fill('trooper'), 'five ordered');
    await d.page.waitForTimeout(600);
    assert.deepEqual(await pulsing(d, ['t_trooper']), ['t_trooper'], 'five of six: still Guards');
    assert.ok(await d.skipUntil(() => endfall.G.units.filter(u => u.team === 0 && u.type === 'trooper').length >= 1, null, { seconds: 40 }), 'the first Guard out');
    await d.pressCard('Guard');
    assert.deepEqual(await pulsing(d, ['t_lancer']), ['t_lancer'], 'the sixth Guard ordered (one out, five in training): the pulse moves to Archers');
    assert.match(await d.page.locator('#tut').textContent(), /3\/7/, 'the step goes on until they stand');
    // Both Archers ordered (the queue takes one more with each Guard out): nothing left to order, nothing pulses.
    for (let n = 1; n <= 2; n++) {
      assert.ok(await d.skipUntil((id) => endfall.G.bldgs.find(b => b.id === id).queue.length < 5, rax.id, { seconds: 40 }), 'room in the queue');
      await d.pressCard('Archer');
      assert.equal((await d.state()).bldgs.find(b => b.id === rax.id).queue.filter(k => k === 'lancer').length + mine(await d.state(), 'lancer').length, n, `Archer ${n} ordered`);
    }
    assert.deepEqual(await pulsing(d, []), [], 'all ordered: no button pulses');
    // Trained: six Guards and two Archers, and the step is done (the Market next, on a desktop).
    assert.ok(await d.skipUntil(() => endfall.G.units.filter(u => u.team === 0 && u.type === 'trooper').length >= 6 && endfall.G.units.filter(u => u.team === 0 && u.type === 'lancer').length >= 2, null, { seconds: 200 }), 'the army trained');
    await step(4);
    assert.deepEqual([mine(await d.state(), 'trooper').length, mine(await d.state(), 'lancer').length], [6, 2], 'exactly what the step asked for');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the tutorial\'s army step with no population left: too few fighters, it asks for a Cottage (Build pulses) and goes back to the army once there is room; fighters enough without the Archers, it moves on', async () => {
  const { d, step, rax } = await guidedToArmyStep();
  try {
    // The population full of Villagers (trained on and on): 20 of 20, no fighter yet.
    const core = coreOf(await d.state());
    const free = await d.eval(() => endfall.G.sup[0][1] - endfall.G.sup[0][0]);
    await d.eval(([x, y, n]) => { for (let i = 0; i < n; i++) endfall.engine.debugSpawn(0, 'harvester', x, y); }, [core.x, core.y + 110, free]);
    await d.skip(0.5);
    assert.deepEqual(await d.eval(() => endfall.G.sup[0].slice()), [20, 20], 'the Castle\'s population, full');
    await d.page.locator('#tut').filter({ hasText: 'Your population is full: select a Villager and Build a Cottage, then train 6 Guards and 2 Archers' }).waitFor({ timeout: 30000 });
    assert.match(await d.page.locator('#tut').textContent(), /3\/7/, 'the same step, its other line');
    await d.clickEntity(rax.id);
    await d.page.waitForTimeout(800);
    assert.deepEqual(await pulsing(d, []), [], 'the Barracks: no button pulses (nothing can be trained)');
    // A Villager: Build pulses; the Cottage built, the step asks for the army again and Guard pulses.
    const worker = await d.eval(() => endfall.G.units.find(u => u.team === 0 && u.d.worker && u.task.t === 'idle').id);
    await d.clickEntity(worker);
    assert.deepEqual(await pulsing(d, ['build']), ['build'], 'a Villager selected: Build pulses');
    await d.key('Escape');
    await buildAndFinish(d, 'w', 'depot', 0);
    await d.page.locator('#tut').filter({ hasText: 'Train 6 Guards and 2 Archers at the Barracks' }).waitFor({ timeout: 30000 });
    await d.clickEntity(rax.id);
    assert.deepEqual(await pulsing(d, ['t_trooper']), ['t_trooper'], 'room again: the Guard button');
    // Guards trained on past the six until the population is full again, no Archer: an army already (eight fighters
    // and more), the step does not wait for Archers that cannot be trained.
    const room = await d.eval(() => endfall.G.sup[0][1] - endfall.G.sup[0][0]);
    assert.ok(room >= 8, `room for eight (${room})`);
    await d.eval(([n]) => { const c = 32 * 32; for (let i = 0; i < n; i++) endfall.engine.debugSpawn(0, 'trooper', c, c); }, [room]);
    await step(4);
    assert.equal(mine(await d.state(), 'lancer').length, 0, 'no Archer, and the guide moved on');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone on its side: the tutorial\'s step card is a narrow column in the corner, clear of the Castle the game starts over; no ground past the map\'s edge on the first screen', async () => {
  for (const device of [PHONE, { ...PHONE, viewport: { width: 667, height: 375 } }]) {
    const ctx = await browserContext(device), page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
      await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      await page.locator('#btnTutorial').tap();
      await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
      await page.locator('#tut').filter({ hasText: /1\/[78]/ }).waitFor({ timeout: 30000 });
      // The view the game starts on, once the Castle is drawn.
      await page.waitForFunction(() => endfall.bldgArtTop(endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq).id) !== null, null, { timeout: 30000 });
      const got = await page.evaluate(() => {
        const b = endfall.G.bldgs.find(x => x.team === endfall.G.me && x.d.hq), c = endfall.cam, v = endfall.view, cv = document.getElementById('game').getBoundingClientRect(), t = document.getElementById('tut').getBoundingClientRect();
        const sx = (x) => cv.left + (x - c.x) * c.zoom, sy = (y) => cv.top + (y - c.y) * c.zoom;
        return { card: [t.left, t.top, t.right, t.bottom].map(Math.round), castle: [sx(b.x - b.w * 16 - 8), sy(endfall.bldgArtTop(b.id)), sx(b.x + b.w * 16 + 8), sy(b.y + b.h * 16)].map(Math.round), vw: innerWidth, cam: [c.x, c.y, c.zoom], seen: [v.w / c.zoom, v.h / c.zoom], map: endfall.engine.MW * 32 };
      });
      const { card, castle } = got, what = `${device.viewport.width}x${device.viewport.height}: ${JSON.stringify(got)}`;
      assert.ok(card[2] <= castle[0] || card[3] <= castle[1], `the card is left of the Castle or above its top: ${what}`);
      assert.ok(card[2] - card[0] <= got.vw * 0.31 + 1 && card[2] - card[0] <= 270, `a narrow column: ${what}`);
      assert.ok(await page.locator('#tut .t').evaluate(e => e.scrollWidth <= e.clientWidth + 1 && parseFloat(getComputedStyle(e).fontSize) >= 12), 'its line whole, 12 px');
      // The first screen is the map: the base sits by its right edge, and the view stops there (no dark strip past it).
      assert.ok(got.cam[2] === 1 && got.cam[0] >= 0 && got.cam[0] + got.seen[0] <= got.map + 0.5 && got.cam[1] >= 0, `nothing past the map's edges at the sides or the top: ${what}`);
      assert.ok(castle[0] > 0 && castle[2] < got.vw && castle[1] > 0, `the Castle whole on screen: ${what}`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  }
});

test('the tutorial\'s "hold your base" lasts while an enemy army is at the base, past its 150 s, and ends once it is gone; then train more and attack', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { tutorial: true, ai: false });
  // (the checklist moves on in the HUD's tick, in real time: a slow software-WebGL frame may hold it a while)
  const step = (n) => d.page.locator('#tut').filter({ hasText: new RegExp(`${n}/7`) }).waitFor({ timeout: 30000 });
  try {
    await step(1);
    await d.grant(3000, 0);
    let s = await d.state();
    const core = coreOf(s);
    // The scene up to the step: two workers spawned, the Barracks through the UI, the army spawned, the Market
    // through the UI.
    await d.eval(([x, y]) => { endfall.engine.debugSpawn(0, 'harvester', x, y); endfall.engine.debugSpawn(0, 'harvester', x, y); }, [core.x, core.y + 80]);
    await d.skip(1);
    await step(2);
    await sendIdleToMine(d); // (spawned, not trained: they wait)
    await buildAndFinish(d, 'c', 'barracks', 2);
    await sendIdleToMine(d); // (its builder, waiting by it)
    await step(3);
    // The guide's army, spawned out of the way (mid-map: it must not meet the enemy below), makes the step.
    await d.eval(() => { const c = 32 * 32; for (let i = 0; i < 6; i++) endfall.engine.debugSpawn(0, 'trooper', c, c); for (let i = 0; i < 2; i++) endfall.engine.debugSpawn(0, 'lancer', c, c); });
    await step(4);
    await buildAndFinish(d, 'x', 'extractor', 1);
    await step(5);
    assert.match(await d.page.locator('#tut').textContent(), /hold your base.*5\/7/);
    // Three enemy Guards at the base (within 12 tiles of a building of ours) but beyond what they or we would pick a
    // fight with (nearer 12 tiles of a building's middle, past 8.2 of its footprint's edge: an idle Guard looks 7.65 out
    // from its own spot to a building's edge): they stand there.
    const at = await d.eval(() => {
      const G = endfall.G, mineB = G.bldgs.filter(b => b.team === 0), core = mineB.find(b => b.d.hq);
      const near = (x, y, xs) => Math.min(...xs.map(e => Math.hypot(e.x - x, e.y - y))) / 32;
      const others = [...G.units.filter(u => u.team === 0 && u.d.worker), ...endfall.map.nodes];
      let best = null;
      for (let r = 6; r <= 14; r += 0.5) for (let a = 0; a < 48; a++) {
        const x = core.x + Math.cos(a / 48 * 6.283) * r * 32, y = core.y + Math.sin(a / 48 * 6.283) * r * 32;
        const tx = Math.floor(x / 32), ty = Math.floor(y / 32), b = near(x, y, mineB), o = near(x, y, others);
        const edge = Math.min(...mineB.map(e => Math.hypot(Math.max(e.tx * 32 - x, 0, x - (e.tx + e.w) * 32), Math.max(e.ty * 32 - y, 0, y - (e.ty + e.h) * 32)))) / 32;
        // (on the map: off it, a spawn is clamped back onto it, nearer the base than chosen)
        const inMap = tx >= 2 && ty >= 2 && tx < endfall.engine.MW - 2 && ty < endfall.engine.MH - 2;
        const open = inMap && [-1, 0, 1].every(dy => [-1, 0, 1].every(dx => { const i = (ty + dy) * endfall.engine.MW + tx + dx; return !endfall.map.rock[i] && !endfall.map.occ[i]; }));
        if (b > 11.5 || edge < 8.2 || !open) continue;
        if (!best || o > best.o) best = { x, y, o };
      }
      for (let i = 0; i < 3; i++) endfall.engine.debugSpawn(1, 'trooper', best.x, best.y);
      return best;
    });
    assert.ok(at && at.o > 9, `a spot at the base out of everyone's way (${JSON.stringify(at)})`);
    const foesAtBase = () => endfall.G.units.filter(u => u.team === 1 && !u.d.worker && endfall.G.bldgs.some(b => b.team === 0 && Math.hypot(u.x - b.x, u.y - b.y) < 12 * 32)).length;
    await d.skip(160);
    await d.page.waitForTimeout(1500); // (a few of the HUD's ticks: the checklist has looked)
    assert.equal(await d.eval(foesAtBase), 3, 'they are still at the base');
    assert.match(await d.page.locator('#tut').textContent(), /5\/7/, 'the step goes on past its 150 s while they are there');
    // Gone (a strike force spawned on them), the step ends.
    await d.eval(([x, y]) => { for (let i = 0; i < 10; i++) endfall.engine.debugSpawn(0, 'trooper', x, y); }, [at.x, at.y]);
    assert.ok(await d.skipUntil(() => endfall.G.units.filter(u => u.team === 1 && !u.d.worker && endfall.G.bldgs.some(b => b.team === 0 && Math.hypot(u.x - b.x, u.y - b.y) < 12 * 32)).length === 0, null, { seconds: 60 }), 'the enemy at the base destroyed'); // (foesAtBase, inline: no eval in the page under the site's CSP)
    await d.skip(1);
    // Then population, where it runs out: the Castle's 20 hold the guide's six workers and eight soldiers, not the
    // army of 15 the last step asks for.
    await step(6);
    assert.match(await d.page.locator('#tut').textContent(), /The army of 15 needs more population: select a Villager and Build a Cottage/);
    await buildAndFinish(d, 'w', 'depot');
    await step(7);
    assert.match(await d.page.locator('#tut').textContent(), /Spend your gold on Guards \(an army of 15\), then select it \(ARMY or Q\) and Attack their base/);
    // Eighteen strong already (the guide's eight and the strike force): with the army selected, Attack pulses.
    await d.key('q');
    await d.page.locator('#cmd button.pulse[data-id="attack"]').waitFor({ timeout: 10000 });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the HUD tells the first enemy flyer seen, and an army wiped out', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    const x = core.x > 1000 ? core.x - 220 : core.x + 220;
    await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'trooper', x, y), [x, core.y]);
    await d.page.waitForTimeout(400); // (the HUD counts it)
    await d.eval(([x, y]) => { endfall.engine.debugSpawn(1, 'shrike', x + 60, y - 40); endfall.engine.debugSpawn(1, 'knight', x + 40, y); }, [x, core.y]);
    await d.page.waitForFunction(() => [...document.querySelectorAll('#msg .toast')].some(t => /Enemy flyers spotted/.test(t.textContent)), null, { timeout: 5000 });
    await until(d, async () => (await d.state()).units.every(u => u.team !== 0 || u.type !== 'trooper'), { seconds: 20, step: 1, what: 'the Guard to fall' });
    await d.page.waitForFunction(() => [...document.querySelectorAll('#msg .toast')].some(t => /No army left/.test(t.textContent)), null, { timeout: 5000 });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the screen is lean: resources, supply, the game clock, the ?, full screen, sound and pause on top, no empty panel; the clock in the pause card too', async () => {
  for (const dev of [DESKTOP, PHONE]) {
    const d = await newGame(dev, 1, 4242, { ai: false });
    try {
      const shown = await d.eval(() => [...document.querySelectorAll('#top > *')].filter(e => e.offsetParent !== null && getComputedStyle(e).display !== 'none' && !e.classList.contains('spacer')).map(e => e.id || e.className));
      const want = ['resShard', 'resSup', 'resClock', 'btnHelp', ...(await d.eval(() => !document.getElementById('btnFull').hidden) ? ['btnFull'] : []), 'btnSound', 'btnPause'];
      assert.deepEqual(shown, want, 'the top bar at the start: ' + shown.join(' '));
      assert.ok(await d.page.locator('#info').isHidden(), 'nothing selected: no panel');
      await d.skip(30);
      await (d.touch ? d.page.locator('#btnPause').tap() : d.page.locator('#btnPause').click());
      assert.match(await d.page.locator('#pauseTime').textContent(), /0:3\d into the game/, 'the clock, on demand');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});


test('the top bar keeps still when SOUND ON turns to SOUND OFF (a tablet on its side shows the words; the desktop HUD\'s buttons are icons)', async () => {
  const d = await newGame({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 1, 4242, { ai: false });
  try {
    const boxes = () => d.eval(() => ['btnFull', 'btnSound', 'btnPause'].map(id => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }));
    assert.ok(await d.page.locator('#btnSound .t').isVisible(), 'the words show at this width');
    const on = await boxes();
    await d.page.locator('#btnSound').tap();
    assert.match(await d.page.locator('#btnSound .t > span:first-child').textContent(), /SOUND OFF/);
    assert.deepEqual(await boxes(), on, 'nothing moved');
    await d.page.locator('#btnSound').tap();
    assert.deepEqual(await boxes(), on, 'nor back');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the menu shows a thumbnail of the chosen map, and a question mark for a random one', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    const pixels = () => page.evaluate(() => { const c = document.getElementById('mapPreview'); return Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data).join(','); });
    await openBoard(page);
    const first = await pixels();
    await page.locator('#mapSel').selectOption({ label: 'Gold Crown · up to 4' });
    const second = await pixels();
    assert.notEqual(first, second, 'another map, another thumbnail');
    assert.ok(new Set(second.split(',')).size > 8, 'rock, fields and starts in it');
    await page.locator('#mapSel').selectOption({ label: 'Random · up to 4' });
    assert.equal(await page.locator('#mapPreview').getAttribute('title'), 'A new map every time');
  } finally { await ctx.close(); }
});

// Single player's board (src/client/seats.js, menu.js): eight fixed spots, + SEAT in the lowest empty one, a seat's sheet
// (race, level, side), the map list.
/** In the page: the board's words cut (by as little as a pixel's fraction: the text is wider than its box, scrolls,
 *  or ends in an ellipsis) and anything of a token past its edge; installed on every page by `cutCheck`. */
const cutCheck = (page) => page.addInitScript(() => {
  window.cutWords = () => {
    const words = [...document.querySelectorAll('#soloBoard .tok > *, #soloBoard .add, #mapSel')].filter(e => e.textContent.trim());
    const cut = words.filter(e => {
      if (e.tagName === 'SELECT') { const o = e.selectedOptions[0], c = document.createElement('canvas').getContext('2d'), st = getComputedStyle(e); c.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; return c.measureText(o.textContent).width + (o.textContent.length * parseFloat(st.letterSpacing || 0) || 0) > e.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) + 0.5; }
      const r = document.createRange(); r.selectNodeContents(e);
      return r.getBoundingClientRect().width > e.getBoundingClientRect().width + 0.01 || e.scrollWidth > e.clientWidth || (getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth);
    }).map(e => e.textContent);
    const out = [...document.querySelectorAll('#soloBoard .tok')].filter(t => [...t.children].some(c => c.getBoundingClientRect().right > t.getBoundingClientRect().right + 0.5 || c.getBoundingClientRect().bottom > t.getBoundingClientRect().bottom + 0.5)).map(t => t.dataset.k + ' past its edge');
    return [...cut, ...out];
  };
});
/** The open sheet is on the screen, top to bottom, and needs no scrolling. */
const sheetFits = (page) => page.locator('#soloSheet .sheet').evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 0.5 && e.scrollHeight <= e.clientHeight + 1; });
const fitsPage = async (page, what) => {
  const [sh, ch, sw, cw] = await page.locator('#start .card.menu').evaluate(e => [e.scrollHeight, e.clientHeight, e.scrollWidth, e.clientWidth]);
  assert.ok(sh <= ch + 1 && sw <= cw + 1, `${what}: fits (${sh} > ${ch} or ${sw} > ${cw})`);
};
/** A board as saved: a side number per spot (null: empty), you in spot 0, the AIs Expedition on Hard. */
const saved = (...teams) => Array.from({ length: 8 }, (_, i) => (teams[i] == null ? null : i ? { race: 'vael', team: teams[i], diff: 2 } : { race: 'humans', team: teams[i] }));
/** Each seat's Core (tile center), by seat. */
const cores = (page) => page.evaluate(() => endfall.G.teams.map((_, s) => { const b = endfall.G.bldgs.find(x => x.team === s && x.d.hq); return [b.tx + 2, b.ty + 2]; }));
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test('single player: eight fixed spots; + SEAT fills the lowest empty one on a side of its own; sides, levels and REMOVE in the sheet; the map list (any map that seats them, the smallest that does when they outgrow it); a duel on an eight-start map', async () => {
  const ctx = await browserContext({ ...PHONE, viewport: { width: 667, height: 375 } }), page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    const seats = board(page), label = (i) => page.locator(`#soloBoard [data-k="tok${i}"]`).getAttribute('aria-label');
    const usable = () => page.$$eval('#mapSel option', os => os.filter(o => !o.disabled).map(o => o.textContent));
    await openBoard(page);
    assert.deepEqual(await seats.spots(), ['YOU', 'COMPUTER 1', '+', '', '', '', '', ''], 'a duel by default; + SEAT in the next spot');
    assert.equal((await usable()).length, 8, 'two players: every map offered (96x96 and 128x128)');
    await seats.open(1);
    assert.equal(await page.locator('#soloSheet [data-k="remove"]').count(), 0, 'the last enemy stays');
    assert.deepEqual(await page.$$eval('#soloSheet [data-k^="side:"]', bs => bs.map(b => b.textContent)), ['SIDE 1', 'SIDE 2'], 'as many sides as players');
    assert.ok(await sheetFits(page), 'the sheet fits the screen');
    await page.locator('#soloSheet [data-k="close"]').tap();
    await seats.diff(1, 1); await seats.race(0, 'humans'); await seats.race(1, 'vael'); // (you the Kingdom, the AI the Expedition)
    // + AI: AI 2 in spot 2, on a side of its own, like the last AI. Three players: the default map seats them.
    await seats.add();
    assert.deepEqual(await seats.spots(), ['YOU', 'COMPUTER 1', 'COMPUTER 2', '+', '', '', '', '']);
    assert.equal(await label(2), 'COMPUTER 2 EXP, Expedition, Medium, Side 3: edit', 'a new AI: a side of its own, like the last AI');
    assert.equal(await page.locator('#mapSel option:checked').textContent(), 'Dust Quarter · up to 4', 'the default map seats three');
    assert.deepEqual(await page.$$eval('#mapSel option:disabled', os => os.map(o => o.textContent)), [], 'every map offered seats three');
    assert.equal(await page.locator('#mapPreview').evaluate(c => c.width), 96, 'the preview at the map\'s size');
    await seats.add();
    // Sides through the sheet: two against two, each token's tag; nothing on the board moved.
    const bands = await seats.bands();
    await seats.side(2, 0); await seats.side(3, 1);
    assert.deepEqual(await seats.sides(), [['YOU', 'COMPUTER 2'], ['COMPUTER 1', 'COMPUTER 3']]);
    assert.deepEqual(await page.$$eval('#soloBoard .tok .stag', ts => ts.map(t => t.innerText)), ['S1', 'S2', 'S1', 'S2'], 'a side tag on each (short on a narrow token)');
    assert.deepEqual(await seats.bands(), bands, 'every player keeps its color');
    assert.deepEqual(await seats.spots(), ['YOU', 'COMPUTER 1', 'COMPUTER 2', 'COMPUTER 3', '+', '', '', '']);
    // Everyone on one side: START GAME waits, and says why.
    await seats.side(1, 0); await seats.side(3, 0);
    assert.ok(await page.locator('#btnStart').isDisabled());
    assert.equal(await page.locator('#soloNote').textContent(), 'Everyone is on one side');
    await seats.side(1, 1); await seats.side(3, 1);
    assert.ok(await page.locator('#btnStart').isEnabled()); assert.equal(await page.locator('#soloNote').textContent(), '');
    await fitsPage(page, 'four players, two against two');
    await page.locator('#btnStart').tap();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.deepEqual(await page.evaluate(() => [endfall.G.teams, endfall.engine.MW, endfall.G.me, endfall.engine.foes(), endfall.G.factions]), [[0, 0, 1, 1], 96, 0, [2, 3], ['humans', 'vael', 'vael', 'vael']]);
    // Back to the menu (leaving counts as a defeat): the board remembered. REMOVE: the AIs after it move up a spot.
    await page.evaluate(() => { document.getElementById('btnPause').click(); });
    await page.locator('#btnQuit').tap();
    await page.locator('#menuSolo').waitFor({ state: 'visible' });
    assert.deepEqual(await seats.sides(), [['YOU', 'COMPUTER 2'], ['COMPUTER 1', 'COMPUTER 3']], 'the sides remembered');
    await seats.remove(2);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'add', 'REMOVE: the focus on + SEAT, after the last player');
    assert.deepEqual(await seats.spots(), ['YOU', 'COMPUTER 1', 'COMPUTER 2', '+', '', '', '', '']);
    await seats.remove(2);
    assert.deepEqual(await seats.spots(), ['YOU', 'COMPUTER 1', '+', '', '', '', '', '']);
    assert.equal(await page.locator('#mapSel option:checked').textContent(), 'Dust Quarter · up to 4', 'fewer players: the map stays');
    // A duel on an eight-start map: the map as previewed, the two far apart.
    await page.locator('#mapSel').selectOption({ label: 'Iron Compass · up to 8' });
    assert.equal(await page.locator('#mapPreview').evaluate(c => c.width), 128);
    await page.locator('#btnStart').tap();
    await page.waitForFunction(() => endfall.G.units.length > 0 && endfall.G.teams.length === 2 && endfall.engine.MW === 128);
    const [a, b] = await cores(page);
    assert.ok(apart(a, b) > 70, `two seats on opposite starts (${Math.round(apart(a, b))} tiles apart)`);
    assert.deepEqual(await page.evaluate(() => [endfall.G.seed, endfall.G.bldgs.filter(x => x.d.hq).length]), [5, 2], 'Iron Compass, a Core each, six starts free');
  } finally { await ctx.close(); }
});

test('single player: the board\'s eight spots stay put (upright and on its side) when a player comes, goes or changes side', async () => {
  for (const viewport of [{ width: 412, height: 915 }, { width: 844, height: 390 }]) {
    const ctx = await browserContext({ ...PHONE, viewport }), page = await ctx.newPage();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
      const seats = board(page), at = `${viewport.width}x${viewport.height}`;
      await openBoard(page);
      const first = await seats.boxes();
      assert.equal(first.length, 8, `${at}: eight spots`);
      assert.equal(new Set(first.map(b => `${b[2]}x${b[3]}`)).size, 1, `${at}: all one size`);
      assert.ok(first.every(b => b[2] > 0 && b[3] > 0), `${at}: laid out: ${JSON.stringify(first)}`);
      assert.equal(new Set(first.map(b => b[0])).size, viewport.width > viewport.height ? 4 : 2, `${at}: four abreast on its side, two upright`);
      const same = async (what) => assert.deepEqual(await seats.boxes(), first, `${at}, ${what}: every spot where it was`);
      await seats.add(); await same('an AI added');
      await seats.add(); await same('another (a side of its own)');
      await seats.side(2, 0); await same('an AI to your side');
      await seats.side(3, 1); await same('another to the enemies');
      await seats.remove(2); await same('an AI removed');
      await seats.add(); await same('the spot filled again');
      assert.deepEqual(await seats.spots(), ['YOU', 'COMPUTER 1', 'COMPUTER 2', 'COMPUTER 3', '+', '', '', '']);
      await fitsPage(page, at);
    } finally { await ctx.close(); }
  }
});

test('single player: a seat that outgrows the map moves to a bigger one with no line in the footer, and START GAME stays put (desktop and a 667x375 phone)', async () => {
  for (const device of [DESKTOP, { ...PHONE, viewport: { width: 667, height: 375 } }]) {
    const ctx = await browserContext(device), page = await ctx.newPage();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
      const seats = board(page), at = `${device.viewport.width}x${device.viewport.height}`;
      await openBoard(page);
      const start = () => page.locator('#btnStart').boundingBox(), map = () => page.locator('#mapSel option:checked').textContent();
      const before = await start();
      // Every line the footer's note shows from here on, however briefly.
      await page.evaluate(() => { window.notes = []; new MutationObserver(() => window.notes.push(document.getElementById('soloNote').textContent)).observe(document.getElementById('soloNote'), { childList: true, characterData: true, subtree: true }); });
      assert.equal(await map(), 'Dust Quarter · up to 4', `${at}: the default map`);
      await seats.add();
      assert.equal(await map(), 'Dust Quarter · up to 4', `${at}: three players: the same map`);
      assert.deepEqual(await start(), before, `${at}: START GAME where it was`);
      await seats.add(); await seats.add();
      assert.equal(await map(), 'Iron Compass · up to 8', `${at}: five players: an eight-start map`);
      assert.deepEqual(await start(), before, `${at}: START GAME still where it was`);
      await page.waitForTimeout(500); // (a line said a moment would be up by now)
      assert.deepEqual(await page.evaluate(() => [window.notes.filter(Boolean), document.getElementById('soloNote').textContent]), [[], ''], `${at}: no line about the map, ever`);
      assert.deepEqual(await start(), before, `${at}: nothing came and went`);
    } finally { await ctx.close(); }
  }
});

test('single player: REMOVE moves the AIs after it up a spot (no gap) and numbers the sides again; the game seats what the board shows', async () => {
  const ctx = await browserContext(DESKTOP);
  // The board it starts from, set here (not the default's): you, the Kingdom, against the Expedition.
  await ctx.addInitScript(() => { try { if (localStorage.getItem('endfall.seats') === null) localStorage.setItem('endfall.seats', JSON.stringify([{ race: 'humans', team: 0 }, { race: 'vael', team: 1, diff: 0 }])); } catch { /* no storage */ } });
  const page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    const seats = board(page), tags = () => page.$$eval('#soloBoard .tok .stag', ts => ts.map(t => t.textContent));
    await openBoard(page);
    // You and three AIs, each on a side of its own; then COMPUTER 1 with you, and COMPUTER 3 on Hard as the Expedition.
    await seats.add(); await seats.add();
    await seats.side(1, 0); await seats.race(3, 'vael'); await seats.diff(3, 2);
    assert.deepEqual(await tags(), ['SIDE 1', 'SIDE 1', 'SIDE 3', 'SIDE 4']);
    const bands = await seats.bands();
    // COMPUTER 2 goes: COMPUTER 3 moves up into spot 2 (its name and color the spot's), and its SIDE 4 is SIDE 2.
    await seats.remove(2);
    assert.deepEqual(await seats.spots(), ['YOU', 'COMPUTER 1', 'COMPUTER 2', '+', '', '', '', ''], 'no gap');
    assert.deepEqual(await tags(), ['SIDE 1', 'SIDE 1', 'SIDE 2'], 'no side number past the sides there are');
    assert.equal(await page.locator('#soloBoard [data-k="tok2"]').getAttribute('aria-label'), 'COMPUTER 2 EXPEDITION, Hard, Side 2: edit', 'the Hard Expedition AI, a spot up');
    assert.deepEqual(await seats.bands(), bands.slice(0, 3), 'each spot its own color');
    assert.deepEqual(await seats.sides(), [['YOU', 'COMPUTER 1'], ['COMPUTER 2']]);
    await seats.open(2);
    assert.deepEqual(await page.$$eval('#soloSheet [data-k^="side:"]', bs => bs.map(b => [b.textContent, b.classList.contains('on')])), [['SIDE 1', false], ['SIDE 2', true], ['SIDE 3', false]], 'its sheet: as many sides as players, its own lit');
    await page.locator('#soloSheet [data-k="done"]').click();
    // The game: you and COMPUTER 1 against COMPUTER 2, the Hard Expedition AI; each in its spot's color.
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    const game = await page.evaluate(() => [endfall.G.teams, endfall.G.factions, [1, 2].map(s => endfall.engine.diffOf(s)), endfall.G.diff, endfall.engine.MW]);
    assert.deepEqual(game, [[0, 0, 1], ['humans', 'vael', 'vael'], [0, 2], 2, 96], 'the seats and teams the board shows (COMPUTER 1 the Expedition, as the board set up here has it)');
    assert.deepEqual(await page.evaluate(() => [0, 1, 2].map(s => endfall.seatTint(s) === endfall.spotTint(s))), [true, true, true], 'each seat in its spot\'s color');
  } finally { await ctx.close(); }
});

test('single player: each player plays in its spot\'s color whatever its side; two against two and one against three start with the allies side by side', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    // Two against two across the spots: you and AI 2 against AI 1 and AI 3 (the game seats you and AI 2 first).
    await page.addInitScript((r) => { if (!sessionStorage.getItem('once')) { sessionStorage.setItem('once', '1'); localStorage.setItem('endfall.seats', JSON.stringify(r)); localStorage.setItem('endfall.map', '4'); } }, saved(0, 1, 0, 1));
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await openBoard(page);
    const bands = await board(page).bands();
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.deepEqual(await page.evaluate(() => [endfall.G.teams, endfall.engine.MW]), [[0, 0, 1, 1], 96]);
    const spots = [0, 2, 1, 3]; // (seat by seat, the spot each came from)
    assert.deepEqual(await page.evaluate((sp) => endfall.G.teams.map((_, s) => endfall.seatTint(s) === endfall.spotTint(sp[s])), spots), [true, true, true, true], 'each seat in its spot\'s paint');
    assert.deepEqual(await page.evaluate(() => [1, 2].map(s => endfall.seatTint(s) === endfall.spotTint(s))), [false, false], 'not its seat number\'s');
    assert.equal(new Set(bands).size, 4, 'four colors on the board');
    let c = await cores(page);
    const diag = Math.max(...[1, 2, 3].map(s => apart(c[0], c[s])));
    assert.ok(apart(c[0], c[1]) < diag - 10 && apart(c[2], c[3]) < diag - 10, `allies on neighboring starts: ${JSON.stringify(c)}`);
    // One against three on an eight-start map: the three side by side.
    await page.evaluate(() => { document.getElementById('btnPause').click(); document.getElementById('btnQuit').click(); });
    await page.locator('#menuSolo').waitFor({ state: 'visible' });
    await board(page).side(2, 1);
    await page.locator('#mapSel').selectOption({ label: 'Sunken Court · up to 8' });
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0 && endfall.engine.MW === 128);
    assert.deepEqual(await page.evaluate(() => endfall.G.teams), [0, 1, 1, 1]);
    c = await cores(page);
    const near = (s, others) => Math.min(...others.filter(o => o !== s).map(o => apart(c[s], c[o])));
    assert.ok([1, 2, 3].every(s => near(s, [1, 2, 3]) < 50), `each of the three beside another: ${JSON.stringify(c)}`);
    assert.ok(near(0, [0, 1, 2, 3]) > 50, 'a free start between you and them');
  } finally { await ctx.close(); }
});

test('single player, you alone against three AIs teamed up at mixed difficulties: they are allies, each at its own level', async () => {
  const ctx = await browserContext(PHONE), page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    const seats = board(page);
    await openBoard(page);
    await seats.add(); await seats.add(); await seats.side(2, 1); await seats.side(3, 1); // (1v3)
    assert.deepEqual(await seats.sides(), [['YOU'], ['COMPUTER 1', 'COMPUTER 2', 'COMPUTER 3']]);
    await seats.diff(2, 1); await seats.diff(3, 2);
    assert.deepEqual(await page.$$eval('#soloBoard .tok', ts => ts.map(t => t.querySelectorAll('.lvl i.on').length)), [0, 1, 2, 3], 'the levels as pips (three levels)');
    await fitsPage(page, 'one against three');
    await page.locator('#btnStart').tap();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    const game = await page.evaluate(() => [endfall.G.teams, endfall.G.me, endfall.engine.foes(), [1, 2, 3].map(s => endfall.engine.diffOf(s)), endfall.G.diff, endfall.engine.MW, [0, 1, 2, 3].map(t => endfall.G.bldgs.filter(b => b.team === t && b.d.hq).length)]);
    assert.deepEqual(game, [[0, 1, 1, 1], 0, [1, 2, 3], [0, 1, 2], 2, 96, [1, 1, 1, 1]], 'seat 0 alone, seats 1 to 3 one team at Easy, Medium and Hard (the game counted at Hard, the sim\'s 2)');
    await page.evaluate(() => endfall.skip(20));
    assert.ok(await page.evaluate(() => [1, 2, 3].every(t => endfall.G.stats[t].built > 0) && !endfall.G.over), 'three allied AIs at work');
  } finally { await ctx.close(); }
});

test('single player, five to eight (M4 2e): the 128x128 maps; free for all, four pairs and four against four fit a small phone; eight start on 128x128', async () => {
  const ctx = await browserContext({ ...PHONE, viewport: { width: 667, height: 375 } }), page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    const seats = board(page);
    await openBoard(page);
    for (let n = 3; n <= 8; n++) {
      await seats.add(); // (each on a side of its own: free for all)
      if (n < 5) continue;
      assert.deepEqual(await page.$$eval('#mapSel option:not(:disabled)', os => os.map(o => o.textContent)), ['Iron Compass · up to 8', 'Sunken Court · up to 8', 'Gray Warrens · up to 8', 'Random · up to 8'], `${n}: the 128x128 maps`);
      await fitsPage(page, `${n} players, each alone`);
    }
    assert.equal(await page.locator('#soloBoard .add').count(), 0, 'eight: no room for another');
    assert.equal((await seats.sides()).length, 8, 'eight sides');
    assert.equal(await page.locator('#mapPreview').evaluate(c => c.width), 128, 'the preview at the map\'s size');
    for (const i of [1, 3, 5, 7]) await seats.side(i, i - 1); // (four pairs)
    assert.deepEqual(await seats.sides(), [['YOU', 'COMPUTER 1'], ['COMPUTER 2', 'COMPUTER 3'], ['COMPUTER 4', 'COMPUTER 5'], ['COMPUTER 6', 'COMPUTER 7']]);
    await fitsPage(page, 'four pairs');
    for (const [i, t] of [[2, 0], [3, 0], [5, 4], [6, 4], [7, 4]]) await seats.side(i, t);
    assert.deepEqual(await seats.sides(), [['YOU', 'COMPUTER 1', 'COMPUTER 2', 'COMPUTER 3'], ['COMPUTER 4', 'COMPUTER 5', 'COMPUTER 6', 'COMPUTER 7']]);
    await fitsPage(page, 'four against four');
    await page.locator('#btnStart').tap();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    const eight = await page.evaluate(() => [endfall.G.teams, endfall.engine.MW, endfall.G.me, endfall.engine.foes(), [0, 1, 2, 3, 4, 5, 6, 7].map(t => endfall.G.bldgs.filter(b => b.team === t && b.d.hq).length)]);
    assert.deepEqual(eight, [[0, 0, 0, 0, 1, 1, 1, 1], 128, 0, [4, 5, 6, 7], [1, 1, 1, 1, 1, 1, 1, 1]], 'four against four, a base each, on 128x128');
    await page.evaluate(() => endfall.skip(20));
    assert.ok(await page.evaluate(() => [1, 2, 3, 4, 5, 6, 7].every(t => endfall.G.stats[t].built > 0)), 'seven AIs at work');
  } finally { await ctx.close(); }
});

test('single player: the board and an open sheet fit every phone (667x375, 844x390, 412x915), eight seats included', async () => {
  const setups = { '1v1': saved(0, 1), '4v4': saved(0, 0, 0, 0, 1, 1, 1, 1), '2v2v2v2': saved(0, 0, 1, 1, 2, 2, 3, 3), ffa8: saved(0, 1, 2, 3, 4, 5, 6, 7), 'spread': saved(0, null, 1, null, 2, null, null, 1) };
  for (const [width, height] of [[667, 375], [844, 390], [412, 915]]) {
    for (const [name, rows] of Object.entries(setups)) {
      const ctx = await browserContext({ ...PHONE, viewport: { width, height } }), page = await ctx.newPage(); await cutCheck(page);
      try {
        await page.addInitScript((r) => localStorage.setItem('endfall.seats', JSON.stringify(r)), rows);
        await page.goto(baseUrl(), { waitUntil: 'networkidle' });
        await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
        await openBoard(page);
        await fitsPage(page, `${name} on ${width}x${height}`);
        assert.deepEqual(await page.evaluate(() => cutWords()), [], `${name} on ${width}x${height}: no word cut`);
        await board(page).open(rows.findLastIndex(Boolean)); await page.locator('#soloSheet [data-k="diff:1"]').tap();
        assert.ok(await sheetFits(page), `${name} on ${width}x${height}: the sheet fits the screen`);
      } finally { await ctx.close(); }
    }
  }
});

test('single player, the sheet: a modal one; a double click changes nothing, a scrim tap closes it (one that began there), the arrow keys move along a row; a bad saved setup', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    await page.addInitScript(() => { if (!sessionStorage.getItem('once')) { sessionStorage.setItem('once', '1'); localStorage.setItem('endfall.seats', '[{"race":"orcs"'); } });
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await openBoard(page);
    assert.deepEqual(await board(page).sides(), [['YOU'], ['COMPUTER 1']], 'a saved setup that is not one: you and an AI');
    assert.match(await page.locator('#soloBoard [data-k="tok0"]').getAttribute('aria-label'), /^YOU (EXPEDITION|EXP, Expedition),/, 'the default\'s: you the Expedition');
    const stored = () => page.evaluate(() => localStorage.getItem('endfall.seats'));
    await board(page).add(); const before = await stored();
    // A double click on a token opens its sheet and changes nothing (its second click lands on a chip).
    const tok = await page.locator('#soloBoard [data-k="tok1"]').boundingBox();
    await page.mouse.dblclick(tok.x + tok.width / 2, tok.y + tok.height / 2);
    assert.ok(await page.locator('#soloSheet').evaluate(d => d.open), 'open');
    assert.equal(await stored(), before, 'nothing changed');
    // The arrow keys: along RACE, each step a choice.
    assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'race:humans', 'the lit chip (with no good board saved, the default\'s: COMPUTER 1 the Kingdom)');
    await page.keyboard.press('ArrowLeft'); // (EXPEDITION, KINGDOM, RANDOM: the Expedition on the left)
    assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'race:vael');
    assert.match(await page.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label'), /^COMPUTER 1 (EXPEDITION|EXP, Expedition),/);
    await page.keyboard.press('ArrowRight');
    assert.equal(await stored(), before, 'and back');
    assert.deepEqual(await page.$$eval('#soloSheet [role="radiogroup"][aria-label="Side"] [role="radio"]', bs => bs.map(b => b.textContent)), ['SIDE 1', 'SIDE 2', 'SIDE 3'], 'three players: up to three sides');
    // A press on the sheet let go on the scrim: still open. A click on the scrim: closed, the focus back on the token.
    const sh = await page.locator('#soloSheet .sheet').boundingBox();
    await page.mouse.move(sh.x + 30, sh.y + 15); await page.mouse.down(); await page.mouse.move(5, 5); await page.mouse.up();
    assert.ok(await page.locator('#soloSheet').evaluate(d => d.open), 'a drag out of the sheet does not close it');
    await page.waitForTimeout(400); await page.mouse.click(5, 5);
    assert.ok(await page.locator('#soloSheet').isHidden(), 'a click on the scrim closes it');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'tok1');
  } finally { await ctx.close(); }
  // A phone: a double tap on a token leaves its sheet open.
  const phone = await browserContext(PHONE), p2 = await phone.newPage();
  try {
    await p2.goto(baseUrl(), { waitUntil: 'networkidle' });
    await p2.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await openBoard(p2);
    await p2.locator('#soloBoard [data-k="tok1"]').tap(); await p2.waitForTimeout(80); await p2.touchscreen.tap(...await p2.locator('#soloBoard [data-k="tok1"]').boundingBox().then(b => [b.x + b.width / 2, b.y + b.height / 2]));
    assert.ok(await p2.locator('#soloSheet').evaluate(d => d.open), 'a double tap: the sheet stays open');
    // Later, a chip and DONE tapped quickly one after the other (the browser may count them as a double tap): both count.
    await p2.waitForTimeout(700);
    const mid = (k) => p2.locator(`#soloSheet [data-k="${k}"]`).boundingBox().then(b => [b.x + b.width / 2, b.y + b.height / 2]);
    const [chip, done] = [await mid('race:vael'), await mid('done')];
    await p2.touchscreen.tap(...chip); await p2.waitForTimeout(150); await p2.touchscreen.tap(...done);
    await p2.waitForFunction(() => !document.getElementById('soloSheet').open, null, { timeout: 3000 });
    assert.match(await p2.locator('#soloBoard [data-k="tok1"]').getAttribute('aria-label'), /EXPEDITION|EXP, Expedition/);
  } finally { await phone.close(); }
});

test('single player: the record counts a game at its enemies\' level (a Hard ally against an Easy enemy is an Easy game)', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    await page.goto(`${baseUrl()}?seed=4242`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await openBoard(page);
    const seats = board(page);
    await seats.add(); await seats.side(2, 0); await seats.diff(2, 2); // (AI 2 on your side, Hard; AI 1 the enemy, Easy)
    assert.deepEqual(await seats.sides(), [['YOU', 'COMPUTER 2'], ['COMPUTER 1']]);
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.deepEqual(await page.evaluate(() => [endfall.G.diff, endfall.engine.diffOf(1), endfall.engine.diffOf(2)]), [0, 2, 0], 'the game\'s level Easy, the ally Hard');
    await page.evaluate(() => { document.getElementById('btnPause').click(); });
    await page.locator('#btnQuit').click(); await page.locator('#btnSoloBack').click();
    const r = await storedRecord(page);
    assert.deepEqual(Object.values(r), [[0, 1]], 'one game lost');
    assert.ok(Object.keys(r).every(k => k.endsWith(':0')), `counted at Easy: ${JSON.stringify(r)}`);
  } finally { await ctx.close(); }
});

test('single player: every split of five to eight, over any spots, fits 667x375, 844x390 and 412x915: no scrolling, no word cut', async () => {
  const parts = (n, max = n) => (n === 0 ? [[]] : Array.from({ length: Math.min(n, max) }, (_, j) => Math.min(n, max) - j).flatMap(k => parts(n - k, k).map(p => [k, ...p])));
  const splits = [5, 6, 7, 8].flatMap(n => Array.from({ length: n - 1 }, (_, m) => m + 1).flatMap(mine => parts(n - mine).map(p => [mine, ...p])));
  // (the players spread over the spots, an empty one between where there is room, the sides taken in turn)
  const rowsOf = (s, k) => {
    const teams = s.flatMap((c, t) => Array.from({ length: c }, () => t)), r = Array(8).fill(null);
    let gaps = 8 - teams.length, at = 0;
    teams.forEach((team, i) => { r[at++] = i ? { race: 'vael', team, diff: 2 } : { race: 'humans', team }; if (gaps && (k + i) % 2) { at++; gaps--; } });
    return r;
  };
  assert.equal(splits.length, 102);
  for (const [width, height] of [[667, 375], [844, 390], [412, 915]]) {
    const ctx = await browserContext({ ...PHONE, viewport: { width, height } }), page = await ctx.newPage(); await cutCheck(page);
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
      const bad = [];
      for (const [k, s] of splits.entries()) {
        await page.evaluate((r) => localStorage.setItem('endfall.seats', JSON.stringify(r)), rowsOf(s, k));
        await page.reload({ waitUntil: 'load' }); await page.waitForFunction(() => !!window.endfall);
        await openBoard(page);
        const r = await page.evaluate(() => {
          const c = document.querySelector('#start .card.menu');
          return { over: c.scrollHeight - c.clientHeight, overW: c.scrollWidth - c.clientWidth, cut: cutWords(), spots: document.querySelectorAll('#soloBoard > *').length, players: document.querySelectorAll('#soloBoard .tok').length };
        });
        if (r.over > 1 || r.overW > 1 || r.cut.length || r.spots !== 8 || r.players !== s.reduce((a, b) => a + b)) bad.push(`${s.join('v')}: ${JSON.stringify(r)}`);
      }
      assert.deepEqual(bad, [], `${width}x${height}`);
    } finally { await ctx.close(); }
  }
});

test('two against two: out while the ally fights on (orders refused, told once), then the end card speaks for the team', async () => {
  const ctx = await browserContext(DESKTOP);
  // The board it starts from, set here (not the default's): you, the Kingdom, against the Expedition (seed 3's timing
  // below is this board's; seed 4's since Nov 27).
  await ctx.addInitScript(() => { try { if (localStorage.getItem('endfall.seats') === null) localStorage.setItem('endfall.seats', JSON.stringify([{ race: 'humans', team: 0 }, { race: 'vael', team: 1, diff: 0 }])); } catch { /* no storage */ } });
  const page = await ctx.newPage();
  try {
    await page.goto(`${baseUrl()}?seed=4`, { waitUntil: 'networkidle' }); // (seed 4 since Nov 27: this seat out at about 5:05, the game on to about 9:50; seed 3's ended with this seat in since then; in seed 7 its ally fell first since Nov 13's economy)
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await openBoard(page);
    const seats = board(page); await seats.diff(1, 2); await seats.add(); await seats.side(2, 0); await seats.add(); await seats.side(3, 1); // (you and an AI against two, all Hard)
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.deepEqual(await page.evaluate(() => endfall.G.teams), [0, 0, 1, 1]);
    // An ally's trooper by our Core, clicked: an ally's, not an enemy's.
    const ally = await page.evaluate(() => { const b = endfall.G.bldgs.find(x => x.team === 0 && x.d.hq); const id = endfall.engine.debugSpawn(1, 'trooper', b.x + 100, b.y); const u = endfall.G.units.find(x => x.id === id); endfall.centerOn(u.x, u.y); return [u.x, u.y]; });
    const canvas = await page.locator('#game').boundingBox(), cam = await page.evaluate(() => ({ x: endfall.cam.x, y: endfall.cam.y, z: endfall.cam.zoom }));
    await page.mouse.click(canvas.x + (ally[0] - cam.x) * cam.z, canvas.y + (ally[1] - cam.y) * cam.z);
    await page.waitForFunction(() => endfall.ui.sel.length === 1 && endfall.ui.sel[0].team === 1);
    assert.equal(await page.locator('#selSub').textContent(), 'Ally', 'an ally, not an enemy');
    // This player gives no order: the enemies (Hard) take its base while its ally (Hard too) fights on.
    const toasts = new Set();
    await page.exposeFunction('sawToast', (t) => toasts.add(t));
    await page.evaluate(() => new MutationObserver(() => { for (const t of document.querySelectorAll('#msg .toast')) window.sawToast(t.textContent); }).observe(document.getElementById('msg'), { childList: true }));
    // (fast-forward in the page until this seat is out or the game is over, checked every half second of game time:
    // 30-second skips between checks could jump past the moment it was out with the game still on)
    const until = (cond) => page.evaluate(`((f) => { // (the condition spliced into the source, not eval'd in the page: the site's CSP)
      for (let t = 0; t < 3000 && !f(); t += 0.5) endfall.skip(0.5);
      return f();
    })(${cond.toString()})`);
    await until(() => endfall.G.out[0] || endfall.G.over);
    const out = await page.evaluate(() => endfall.G.out[0] && !endfall.G.over);
    if (out) {
      await page.waitForTimeout(300); // (a frame or two: the toast shows)
      // Out: an order from this seat changes nothing.
      const task = await page.evaluate(() => { const u = endfall.G.units.find(x => x.team === 0); if (!u) return 'idle'; endfall.engine.moveTo(u, 100, 100); endfall.skip(1); return u.dead ? 'idle' : u.task.t; });
      assert.equal(task, 'idle', 'a seat that is out gives no orders: its units stay idle');
      await page.waitForTimeout(300);
    }
    await until(() => endfall.G.over);
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(() => endfall.G.over), 'the game ended');
    await page.locator('#end').waitFor({ state: 'visible' });
    const won = await page.evaluate(() => endfall.G.winner === endfall.G.teams[0]);
    assert.equal(await page.locator('#result').textContent(), won ? 'VICTORY' : 'DEFEAT');
    assert.match(await page.locator('#endSub').textContent(), won ? /^Your team wins after \d\d:\d\d\.$/ : /^Your team lost after \d\d:\d\d\.$/);
    assert.ok(out, "this seat was out before the end (seed 4: deterministic)");
    assert.ok([...toasts].some(t => /You are out: your team fights on/.test(t)), `told once out: ${[...toasts]}`);
  } finally { await ctx.close(); }
});

test('two against two: allies share vision: the AI ally\'s base and army are in our sight, on the field and on the minimap (framed)', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    await page.goto(`${baseUrl()}?seed=7`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await openBoard(page);
    const seats = board(page); await seats.add(); await seats.side(2, 0); await seats.add(); await seats.side(3, 1); // (you and an AI against two)
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.deepEqual(await page.evaluate(() => endfall.G.teams), [0, 0, 1, 1]);
    // (the ally builds and trains, this player giving no order: until it has a fighter, by 2:30 before Nov 13's scarcer gold)
    await page.evaluate(() => { for (let t = 0; t < 600 && (endfall.G.time < 150 || !endfall.G.units.some(u => u.team === 1 && !u.d.worker)); t += 1) endfall.skip(1); });
    await page.waitForTimeout(400); // (a frame or two: the minimap redrawn)
    const seen = await page.evaluate(() => {
      const { G, engine: E } = endfall, I = (x, y) => E.idx(Math.floor(x / E.TILE), Math.floor(y / E.TILE));
      const hq = G.bldgs.find(b => b.team === 1 && b.d.hq), mine = G.bldgs.find(b => b.team === 0 && b.d.hq);
      const army = G.units.filter(u => u.team === 1 && !u.d.worker), all = G.units.filter(u => u.team === 1);
      const mm = document.getElementById('minimap'), c = mm.getContext('2d'), k = mm.width / E.WW;
      const px = (x, y) => Array.from(c.getImageData(Math.floor(x * k), Math.floor(y * k), 1, 1).data.slice(0, 3));
      return {
        far: Math.hypot(hq.x - mine.x, hq.y - mine.y) / E.TILE,
        hqVis: G.vis[I(hq.x, hq.y)], hqSeen: E.visibleEnt(hq), army: army.length,
        allSeen: all.every(u => G.vis[I(u.x, u.y)] && E.visibleEnt(u)),
        hqPixel: px(hq.x, hq.y), frame: [hq.ty, hq.ty + 1, hq.ty + 2, hq.ty + 3].flatMap(ty => [1, 2].map(d => Array.from(c.getImageData(Math.floor(hq.tx * E.TILE * k) - d, Math.floor((ty + 0.5) * E.TILE * k), 1, 1).data.slice(0, 3)))), // (down its left side: a unit may stand on part of it)
        enemyHq: G.bldgs.filter(b => b.team >= 2 && b.d.hq).map(b => G.vis[I(b.x, b.y)]),
      };
    });
    assert.ok(seen.far > 20, `the ally's base is beyond our own sight (${seen.far} tiles)`);
    assert.ok(seen.hqVis && seen.hqSeen, 'the ally\'s base is in our fog-free area');
    assert.ok(seen.army > 0 && seen.allSeen, `the ally's units (${seen.army} fighters) are all in our sight`);
    const near = (p, q) => p.every((v, i) => Math.abs(v - q[i]) <= 24);
    assert.ok(near(seen.hqPixel, [16, 8, 0].map(b => SEAT_COLORS[2] >> b & 255)), `the ally's Core on the minimap in its spot's color (COMPUTER 2's teal, though it plays seat 1), clear of fog: ${seen.hqPixel}`);
    assert.ok(seen.frame.some(p => p.every(v => v >= 200)), `framed in white, an ally's: ${seen.frame.join(' ')}`);
    assert.deepEqual(seen.enemyHq, [0, 0], 'the enemies\' bases still in the fog');
  } finally { await ctx.close(); }
});

test('phone: picking a building shows no ghost until the finger is down; lifted on red it keeps placing, on green it builds', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(500, 0);
    const s = await d.state(), core = coreOf(s), h = mine(s, 'harvester')[0];
    await d.clickEntity(h.id);
    await d.pressCard('Build'); await d.pressCard('Cottage');
    assert.equal(await d.eval(() => endfall.ui.place.tx), -99, 'no ghost proposed');
    assert.match(await d.page.locator('#hint').textContent(), /Pick a location/);
    // On the Core: red. The order stays armed, with the reason.
    let [x, y] = await d.screen(core.x, core.y, false);
    await d.tapAt(x, y);
    assert.ok(await d.eval(() => !!endfall.ui.place), 'still placing after a red spot');
    assert.ok(!(await d.state()).bldgs.some(b => b.team === 0 && b.type === 'depot'), 'nothing built there');
    // A good spot: built there, and the order is done.
    const spot = await d.findSpot('depot', { tx: core.tx + 1, ty: core.ty + 1 });
    [x, y] = await d.screen((spot.tx + 1) * 32, (spot.ty + 1) * 32, false);
    await d.tapAt(x, y);
    await until(d, async () => (await d.state()).bldgs.some(b => b.team === 0 && b.type === 'depot' && b.tx === spot.tx && b.ty === spot.ty), { seconds: 5, step: 0.5, what: 'the Cottage where the finger lifted' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('an enemy Android is seen and picked however long it stands still (nothing hides since the re-theme)', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    // (set-up: an enemy Android out on the field, held, and our Balloon watching it from out of its reach)
    const at = await d.eval(() => { const b = endfall.G.bldgs.find(b => b.team === 0 && b.d.hq); const dx = b.x < 1000 ? 1 : -1; return { x: b.x + dx * 640, y: b.y, dx }; });
    const android = await d.eval(([x, y]) => endfall.engine.debugSpawn(1, 'umbra', x, y), [at.x, at.y]);
    const spy = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'observer', x, y), [at.x - at.dx * 300, at.y]);
    await d.eval((ids) => ids.forEach(id => endfall.engine.holdUnit(endfall.G.units.find(u => u.id === id))), [spy, android]);
    const seen = () => d.eval((id) => endfall.engine.visibleEnt(endfall.G.units.find(u => u.id === id)), android);
    await d.skip(5);
    assert.equal(await seen(), true, 'still seen after standing still for 5 s');
    const u = await d.eval((id) => { const u = endfall.G.units.find(u => u.id === id); return { x: u.x, y: u.y }; }, android);
    await d.centerOn(u.x, u.y);
    await d.clickEntity(android);
    assert.ok((await d.selection()).some(e => e.id === android), 'a click picks it');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: a unit it cannot pay for shakes its button, with no toast over the game', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.page.waitForTimeout(3600); // (the opening hint fades)
    await d.eval(() => endfall.setResources(0, 0, 0));
    const core = coreOf(await d.state());
    await d.clickEntity(core.id);
    // (the shake lasts 0.35 s: watch for it rather than look afterwards)
    await d.page.evaluate(() => { window.__refused = false; new MutationObserver(() => { if (document.querySelector('#cmd .cb.refused')) window.__refused = true; }).observe(document.getElementById('cmd'), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }); });
    await d.pressCard('Villager');
    assert.ok(await d.page.evaluate(() => window.__refused), 'the button shakes');
    assert.deepEqual(await d.toasts(), [], 'no toast');
    assert.equal((await d.state()).bldgs.find(b => b.id === core.id).queue.length, 0, 'nothing queued');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the end card keeps to the result on a phone: DEFEAT, its line, the map\'s, NEW GAME and REMATCH; no stats, no chart', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.skip(20);
    await d.eval(() => endfall.engine.concede()); // (set-up: the game ends; the end card is what is tested)
    await d.page.locator('#end').waitFor({ state: 'visible' });
    assert.equal(await d.page.locator('#result').textContent(), 'DEFEAT');
    assert.match(await d.page.locator('#endSub').textContent(), /^You conceded after \d\d:\d\d\.$/);
    assert.ok((await d.page.locator('#endMap').textContent()).length > 10, 'the map\'s line');
    const text = await d.page.locator('#end .card').innerText();
    assert.doesNotMatch(text, /trained|lost|killed|razed|losses|army/i, text);
    assert.equal(await d.page.locator('#end svg').count(), 0, 'no chart');
    assert.deepEqual(await d.page.locator('#end button:visible').allTextContents(), ['NEW GAME', 'REMATCH']);
    const box = await d.page.locator('#end .card').boundingBox(), v = d.page.viewportSize();
    assert.ok(box.y >= 0 && box.y + box.height <= v.height, `the card fits the screen: ${JSON.stringify(box)} in ${JSON.stringify(v)}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop: Shift+click on a unit queues five', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(2000, 0);
    const core = coreOf(await d.state());
    await d.clickEntity(core.id);
    await d.page.locator('#cmd button', { hasText: 'Villager' }).click({ modifiers: ['Shift'] });
    assert.equal((await d.state()).bldgs.find(b => b.id === core.id).queue.length, 5, 'five Villagers queued');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the menu is a page of its own; a corner button beside the sound\'s goes full screen and leaves it', { engines: true }, async () => {
  for (const device of [DESKTOP, PHONE]) {
    const ctx = await browserContext(device), page = await ctx.newPage();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      const r = await page.locator('#start .card.menu').boundingBox(), v = page.viewportSize();
      assert.ok(r.width >= v.width - 1 && r.height >= v.height - 1, `the whole screen: ${JSON.stringify(r)}`);
      if (!await page.evaluate(() => endfall.status().pageFullscreen)) {
        // No full screen for the page: on iPad and iPhone the button says how to get it (the Home Screen card); a
        // browser with no full-screen API and no Home Screen to add to (WebKit's phone profile here) has no button.
        if (!await page.locator('#cornerFull').isVisible()) { assert.equal(await page.evaluate(() => endfall.status().fullscreenEnabled), false, 'no button only where there is no full screen at all'); continue; }
        await (device.hasTouch ? page.locator('#cornerFull').tap() : page.locator('#cornerFull').click());
        assert.ok(await page.locator('#homeTip').isVisible(), 'the Add to Home Screen card where the page cannot go full screen');
        continue;
      }
      // Full screen is stood in for (a headless browser's real one resizes the page under the test).
      await page.evaluate(() => {
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => (window.fs ? document.documentElement : null) });
        document.documentElement.requestFullscreen = async () => { window.fs = true; window.went = true; document.dispatchEvent(new Event('fullscreenchange')); };
        document.exitFullscreen = async () => { window.fs = false; window.left = true; document.dispatchEvent(new Event('fullscreenchange')); };
      });
      const btn = page.locator('#cornerFull'), tap = () => (device.hasTouch ? btn.tap() : btn.click());
      assert.ok(await btn.isVisible(), 'out of full screen: the button to go in');
      assert.equal(await btn.getAttribute('aria-label'), 'Full screen');
      const b = await btn.boundingBox();
      assert.ok(b && b.x + b.width > v.width - 140 && b.y < 70, `top right, by the sound: ${JSON.stringify(b)}`);
      await tap();
      assert.ok(await page.evaluate(() => window.went), 'went full screen');
      assert.equal(await btn.getAttribute('aria-label'), 'Leave full screen', 'now it leaves');
      await tap();
      assert.ok(await page.evaluate(() => window.left), 'left full screen');
      assert.equal(await btn.getAttribute('aria-label'), 'Full screen', 'and offers it again');
      const sc = await page.locator('#start .card.menu').evaluate(e => [e.scrollHeight, e.clientHeight]);
      assert.ok(sc[0] <= sc[1] + 1, `fits without scrolling: ${sc}`);
    } finally { await ctx.close(); }
  }
});

test('a game\'s sound and full-screen buttons, for real: sound is on after START, goes off and on; START goes full screen on a touch screen, not with a mouse; the button goes out and back in where the browser has it', { engines: true }, async () => {
  for (const device of [DESKTOP, PHONE]) {
    // (the asks for full screen counted, the browser's own still answering them)
    const count = () => { for (const k of ['requestFullscreen', 'webkitRequestFullscreen']) { const f = Element.prototype[k]; if (f) Element.prototype[k] = function (...a) { window.fsAsked = (window.fsAsked || 0) + 1; return f.apply(this, a); }; } };
    const d = await newGame(device, 1, 4242, { ai: false, init: count });
    try {
      const status = () => d.eval(() => endfall.status());
      const press = (sel) => (d.touch ? d.page.locator(sel).tap() : d.page.locator(sel).click());
      const full = (want) => d.page.waitForFunction((w) => endfall.status().fullscreen === w, want, { timeout: 10000 });
      // START was a tap, so the sound engine is up. Chromium's headless audio runs; WebKit and Firefox find no audio
      // device on a server, so there the context stays suspended (a phone or a desktop plays it: tools/devices checks).
      await d.page.waitForFunction((running) => (running ? endfall.status().audio === 'running' : endfall.status().audio !== 'none'), ENGINE === 'chromium', { timeout: 10000 });
      assert.equal((await status()).muted, false, 'sound on by default');
      await press('#btnSound');
      assert.equal(await d.page.locator('#btnSound').getAttribute('aria-pressed'), 'false');
      assert.equal((await status()).muted, true, 'the sound button mutes');
      await press('#btnSound');
      assert.equal((await status()).muted, false, 'and unmutes');
      if ((await status()).pageFullscreen) { // (the game's word on whether the page goes full screen: not iPhone or iPad)
        if (device.hasTouch) await full(true); // (START asked for it; the change can land a few frames later)
        else { // (a mouse: room enough, START asks for none; the button goes in)
          assert.equal(await d.eval(() => window.fsAsked || 0), 0, 'START asks for no full screen with a mouse');
          assert.equal((await status()).fullscreen, false);
          await press('#btnFull'); await full(true);
        }
        await press('#btnFull'); await full(false);
        await press('#btnFull'); await full(true);
      } else {
        assert.equal((await status()).fullscreen, false, 'never full screen where the page does not go there (iPhone, iPad)');
        if (await d.page.locator('#btnFull').isVisible()) { // (iPad, iPhone: the Home Screen card; no full-screen API at all and no Home Screen to add to: no button)
          await press('#btnFull');
          assert.ok(await d.page.locator('#homeTip').isVisible(), 'the button: the Add to Home Screen card');
          await press('#btnHomeTipOk');
        } else assert.equal((await status()).fullscreenEnabled, false, 'no button only where there is no full screen at all');
      }
      assert.deepEqual((await status()).errors, [], 'no page errors');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  }
});

/** An installed app that runs full screen (manifest.webmanifest, display fullscreen), stood in for: the display mode
 *  the page reads, and the orientation lock and the page's full screen recorded (window.orient). `refuse`: the lock
 *  refused, as an older Chrome refuses it without the page's full screen. */
const APP = ({ app, refuse }) => {
  const calls = window.orient = [];
  if (app) { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => (/display-mode:\s*fullscreen/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); }
  const o = screen.orientation;
  Object.defineProperty(o, 'lock', { configurable: true, value: (t) => { calls.push('lock ' + t); return refuse ? Promise.reject(new DOMException('fullscreen required', 'SecurityError')) : Promise.resolve(); } });
  Object.defineProperty(o, 'unlock', { configurable: true, value: () => { calls.push('unlock'); } });
  Element.prototype.requestFullscreen = function () { calls.push('requestFullscreen'); return Promise.reject(new Error('(headless)')); };
};

test('the installed app turns to landscape for a game by itself: START and a challenge\'s START lock it with no page full screen, the menu frees it; an older Chrome, the page\'s full screen; a browser tab as before', async () => {
  const orient = (page) => page.evaluate(() => window.orient.slice());
  const clear = (page) => page.evaluate(() => { window.orient.length = 0; });
  // The app (manifest orientation any: the menu and the docs turn with the phone): START locks landscape, no full screen.
  let d = await newGame(PHONE, 1, 4242, { ai: false, init: [APP, { app: true, refuse: false }] });
  try {
    await d.page.waitForFunction(() => window.orient.length > 0);
    assert.deepEqual(await orient(d.page), ['lock landscape'], 'START: landscape, without the page\'s full screen');
    await clear(d.page);
    await d.page.locator('#btnPause').tap(); await d.page.locator('#btnResume').tap();
    assert.deepEqual(await orient(d.page), [], 'a pause leaves the lock alone');
    await d.page.locator('#btnPause').tap(); await d.page.locator('#btnQuit').tap();
    await d.page.locator('#start').waitFor({ state: 'visible' });
    assert.deepEqual(await orient(d.page), ['unlock'], 'the menu again: the phone\'s orientation');
    // A challenge link (?vs=: the app opens on it), then START: the same lock.
    const code = encode({ map: 0, side: 1, secs: 200, spots: [{ race: 'humans', team: 0 }, { race: 'vael', team: 1, diff: 1 }] });
    await d.page.goto(`${baseUrl()}?vs=${code}`, { waitUntil: 'networkidle' }); await d.page.waitForFunction(() => !!window.endfall);
    await clear(d.page);
    await d.page.locator('#btnStart').tap();
    await d.page.waitForFunction(() => window.endfall.G.units.length > 0);
    assert.deepEqual(await orient(d.page), ['lock landscape'], 'a challenge\'s START: landscape');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
  // An older Chrome refuses the lock without the page's full screen: the page's full screen then, as in a tab.
  d = await newGame(PHONE, 1, 4242, { ai: false, init: [APP, { app: true, refuse: true }] });
  try {
    await d.page.waitForFunction(() => window.orient.includes('requestFullscreen'));
    assert.deepEqual(await orient(d.page), ['lock landscape', 'requestFullscreen'], 'refused: the page\'s full screen (and its lock)');
  } finally { await d.close(); }
  // A browser tab: START asks for the page's full screen (its lock follows it), and the menu unlocks nothing.
  d = await newGame(PHONE, 1, 4242, { ai: false, init: [APP, { app: false, refuse: false }] });
  try {
    await d.page.waitForFunction(() => window.orient.length > 0);
    assert.deepEqual(await orient(d.page), ['requestFullscreen'], 'a tab: the page\'s full screen first (refused here: no lock)');
    await clear(d.page);
    await d.page.locator('#btnPause').tap(); await d.page.locator('#btnQuit').tap();
    await d.page.locator('#start').waitFor({ state: 'visible' });
    assert.deepEqual(await orient(d.page), [], 'a tab: the menu leaves the orientation alone');
  } finally { await d.close(); }
});

test('phone: while placing, the ghost appears under the finger and follows it; lifted over the HUD it builds nothing', { chromium: CDP_TOUCH }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    await d.grant(500, 0);
    const s = await d.state(), core = coreOf(s), h = mine(s, 'harvester')[0];
    await d.clickEntity(h.id);
    await d.pressCard('Build'); await d.pressCard('Cottage');
    const spot = await d.findSpot('depot', { tx: core.tx + 1, ty: core.ty + 1 });
    const [x, y] = await d.screen((spot.tx + 1) * 32, (spot.ty + 1) * 32, false);
    await d.touchDown(x + 60, y);
    assert.notEqual(await d.eval(() => endfall.ui.place.tx), -99, 'a ghost under the finger');
    // Slid onto the Cancel button and lifted there: nothing built, still placing.
    const c = await d.page.locator('#cmd button', { hasText: 'Cancel' }).boundingBox();
    await d.touchMove(c.x + c.width / 2, c.y + c.height / 2);
    assert.equal(await d.eval(() => endfall.ui.place.tx), -99, 'no ghost while over the HUD');
    await d.touchUp();
    assert.ok(await d.eval(() => !!endfall.ui.place), 'still placing');
    assert.ok(!(await d.state()).bldgs.some(b => b.team === 0 && b.type === 'depot'), 'nothing built under the button');
    // Down elsewhere, slid onto the spot, lifted: built where it lifted.
    await d.touchDown(x + 60, y); await d.touchMove(x + 30, y); await d.touchMove(x, y); await d.touchUp();
    await until(d, async () => (await d.state()).bldgs.some(b => b.team === 0 && b.type === 'depot' && b.tx === spot.tx && b.ty === spot.ty), { seconds: 5, step: 0.5, what: 'the Cottage where the finger lifted' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('the menu fits a small phone on every page (the first with its stamp and PLAY OFFLINE\'s answer), each heading in view', async () => {
  const ctx = await browserContext({ ...PHONE, viewport: { width: 667, height: 375 } }), page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall);
    await page.evaluate(() => { document.getElementById('homeOfflineMsg').textContent = 'Ready to play offline: everything is saved on this device ✓'; });
    const fits = async (card, heading, what) => {
      const sc = await page.locator(card).evaluate(e => [e.scrollHeight, e.clientHeight]), top = (await page.locator(heading).boundingBox()).y;
      assert.ok(top >= 0, `${what}: the heading in view: ${top}`);
      assert.ok(sc[0] <= sc[1] + 1, `${what}: fits without scrolling: ${sc}`);
    };
    assert.ok(await page.locator('#btnTutorial').isVisible(), 'with TUTORIAL');
    await fits('#start .card.menu', '#menuHome h1', 'the first page');
    const b = await page.locator('#menuLinks').boundingBox();
    assert.ok(b.y + b.height <= 375, `the footer line (Learn more) in view: ${JSON.stringify(b)}`);
    await openBoard(page);
    await fits('#start .card.menu', '#menuSolo h2', 'single player');
    await page.locator('#btnSoloBack').tap(); await page.locator('#btnOnline').tap();
    await fits('#online .card.menu', '#onlineJoin h2', 'multiplayer');
  } finally { await ctx.close(); }
});

test('the first page: the name in title case over a plain backdrop (no tide line, nothing drifting) that takes no pointer and goes with the page', async () => {
  for (const [w, h, reducedMotion, tip] of [[844, 390, 'no-preference', false], [667, 375, 'no-preference', false], [412, 915, 'reduce', false], [932, 430, 'no-preference', true], [568, 320, 'no-preference', true]]) {
    const ctx = await browserContext({ ...PHONE, viewport: { width: w, height: h }, reducedMotion }), page = await ctx.newPage();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      if (tip) await page.evaluate(() => { document.getElementById('homeOfflineMsg').textContent = 'Ready to play offline: everything is saved on this device ✓'; });
      assert.equal(await page.locator('#menuHome h1').textContent(), 'Ebbfall', 'the title');
      const backdrop = page.locator('#menuHome .backdrop');
      assert.ok(await backdrop.isVisible(), `${w}x${h}: the backdrop under the first page`);
      assert.deepEqual(await page.evaluate(() => [document.querySelectorAll('#start .backdrop svg, #online .backdrop svg').length, document.getAnimations().filter(a => a.animationName === 'ebb').length]), [0, 0], `${w}x${h}: no tide line, nothing drifting`);
      assert.equal(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight - 4).closest('.backdrop')), null, 'the backdrop takes no pointer');
      await page.locator('#btnSolo').tap();
      assert.ok(await backdrop.isHidden() && await page.locator('#menuBasic').isVisible(), 'Single player: the first page\'s backdrop goes with it');
      assert.equal(await page.locator('.backdrop:visible').count(), 0, 'the basic view has a plain background');
    } finally { await ctx.close(); }
  }
  // In a game (the menu hidden), none of it shows.
  const d = await newGame(PHONE, 0, 4242, { ai: false });
  try {
    assert.ok(await d.page.locator('#start').isHidden() && await d.page.locator('#menuHome .backdrop').isHidden());
  } finally { await d.close(); }
});


test('desktop: the HUD floats over the map: no band across the bottom, the console between the minimap and the card', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const h = (await d.state()).units.find(u => u.team === 0 && u.type === 'harvester');
    await d.clickEntity(h.id);
    await d.hudText('#selName', /^Villager$/);
    const vp = d.page.viewportSize();
    const [stage, mm, info, cmd] = await Promise.all(['#stage', '#minimap', '#info', '#cmd'].map(q => d.page.locator(q).boundingBox()));
    assert.ok(stage.y + stage.height >= vp.height - 12, `the map reaches the bottom of the window: ${JSON.stringify(stage)}`);
    for (const [n, b] of [['minimap', mm], ['console', info], ['card', cmd]]) assert.ok(b.y >= stage.y && b.y + b.height <= stage.y + stage.height, `the ${n} sits over the map`);
    assert.ok(mm.x < info.x && info.x + info.width < cmd.x, 'minimap left, console in the middle, card right');
    const mid = (mm.x + mm.width + cmd.x) / 2;
    assert.ok(Math.abs(info.x + info.width / 2 - mid) < 4, 'the console is centered between the minimap and the card');
    // The hint and the toasts stay clear of the minimap.
    await d.grant(500, 0);
    await d.pressCard('Build'); await d.pressCard('Cottage');
    const hint = await d.page.locator('#hint').boundingBox();
    assert.ok(hint, 'placing a building shows the hint');
    assert.ok(hint.y + hint.height <= mm.y + 1, 'the hint is above the minimap');
    await d.key('Escape');
    await d.pressCard('Build'); await d.pressCard('Cottage'); // (a Cottage on the Core: a refused spot is a toast)
    const core = coreOf(await d.state());
    await d.clickWorld(core.x, core.y);
    await d.page.locator('#msg .toast', { hasText: /Blocked by a building/ }).waitFor({ timeout: 5000 });
    await d.key('Escape');
    const toast = await d.page.locator('#msg .toast', { hasText: /Blocked by a building/ }).boundingBox();
    assert.ok(toast.y + toast.height <= mm.y + 1, 'toasts are above the minimap');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a 3x screen: the minimap drawn at three backing pixels per CSS px, and a click on it still jumps to its spot', async () => {
  const d = await newGame({ ...DESKTOP, deviceScaleFactor: 3 }, 1, 4242, { ai: false });
  try {
    const frame = () => d.page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    await frame();
    const size = await d.eval(() => { const m = document.getElementById('minimap'); return { w: m.width, h: m.height, cw: m.clientWidth, ch: m.clientHeight, dpr: devicePixelRatio }; });
    assert.equal(size.dpr, 3);
    assert.ok(Math.abs(size.w - size.cw * 3) <= 1 && Math.abs(size.h - size.ch * 3) <= 1, `the backing 3x its box: ${JSON.stringify(size)}`);
    // A click jumps the view's center to the world point under it (away from the map's edges, where the view stops).
    const mm = await d.page.locator('#minimap').boundingBox(), [WW, WH] = await d.eval(() => [endfall.engine.WW, endfall.engine.WH]);
    const fx = 0.55, fy = 0.45;
    await d.page.mouse.click(mm.x + mm.width * fx, mm.y + mm.height * fy);
    await frame();
    const c = await d.eval(() => ({ x: endfall.cam.x + endfall.view.w / endfall.cam.zoom / 2, y: endfall.cam.y + endfall.view.h / endfall.cam.zoom / 2, top: endfall.cam.y, vw: endfall.view.w / endfall.cam.zoom }));
    const tol = 2 * WW / mm.width; // (two CSS px of the minimap)
    assert.ok(Math.abs(c.x - WW * fx) < tol && Math.abs(c.y - WH * fy) < tol, `the view centered on the clicked spot: ${c.x.toFixed(0)},${c.y.toFixed(0)} for ${(WW * fx).toFixed(0)},${(WH * fy).toFixed(0)}`);
    // The view box drawn where the camera now is, in backing pixels: its bright top edge over the view's center.
    const px = await d.eval(([x, y]) => { const m = document.getElementById('minimap'), k = m.width / endfall.engine.WW; return [...m.getContext('2d').getImageData(Math.floor(x * k), Math.floor(y * k), 1, 1).data]; }, [c.x, c.top]);
    assert.ok(px[0] > 200 && px[1] > 190 && px[2] > 130, `the view box's line at the camera's top edge: ${px}`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('every unit and building is drawn twice: its art, then its team mask in its seat\'s color', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state());
    const ids = await d.eval(([x, y]) => [endfall.engine.debugSpawn(0, 'knight', x, y), endfall.engine.debugSpawn(1, 'scythe', x + 40, y)], [core.x - 60, core.y + 90]);
    await d.centerOn(core.x - 40, core.y + 60);
    const read = () => d.eval(() => ({ layers: endfall.teamLayers().filter(l => l.shown), tints: [0, 1].map(endfall.seatTint),
      teams: Object.fromEntries([...endfall.G.units, ...endfall.G.bldgs].map(e => [e.id, e.team])) }));
    await d.page.waitForFunction((ids) => ids.every(id => endfall.teamLayers().some(l => l.id === id && l.shown)), ids, { timeout: 15000 }); // (real time: no fight yet)
    const { layers, teams, tints } = await read();
    assert.notEqual(tints[0], tints[1]);
    assert.ok(layers.some(l => teams[l.id] === 1) && layers.some(l => l.base.startsWith('bldg_')), 'units of both seats and a building');
    for (const l of layers) {
      assert.equal(l.mask, `${l.base}_m`, `${l.base}: its mask`);
      assert.ok(l.maskOver, `${l.base}: the mask above the art`);
      assert.equal(l.seat, tints[teams[l.id]], `${l.base}: its seat's color`);
      assert.equal(l.tint, l.seat, `${l.base}: the mask tinted with it (no effect on)`);
    }
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('melee units in a fight show their strike poses, and each blow glints on its target, a heavy one with dust', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), x = core.x - 60, y = core.y + 110;
    // (a Knight against a Bruiser: both melee, both heavy hitters, and long-lived enough for a dozen blows each; they
    // close on each other by themselves, nothing ordered)
    const [kn, br] = await d.eval(([x, y]) => [endfall.engine.debugSpawn(0, 'knight', x, y), endfall.engine.debugSpawn(1, 'bruiser', x + 40, y)], [x, y]);
    await d.centerOn(x + 20, y);
    const pose = (id) => endfall.teamLayers().find(l => l.id === id && l.shown)?.base ?? '';
    // Fast-forward to a tick just after the Knight's blow lands, then read the very next frame drawn: its strike pose,
    // the glint on the Bruiser and the dust at its feet (the strike holds 0.15 s, so a slow frame can miss it: a few tries).
    let seen = null;
    for (let k = 0; k < 8 && !seen?.pose.endsWith('_strike'); k++) {
      await d.skip(0.3); // (past this blow's window)
      seen = await d.page.evaluate(`(${(([kn, br, pose]) => {
        const unit = (id) => endfall.G.units.find(u => u.id === id);
        for (let t = 0; t < 150; t++) { const u = unit(kn); if (!u || u.cd > u.d.weapon.cd - 1 / 30 - 1e-6) break; endfall.skip(1 / 30); } // (to the tick of its next blow)
        return new Promise(r => requestAnimationFrame(() => {
          const b = unit(br);
          r({ pose: pose(kn), near: endfall.effects().filter(e => b && Math.hypot(e.x - b.x, e.y - b.y) < 40 && Math.hypot(e.sx - e.x, e.sy - e.y) < 8).map(e => e.anim + (e.tint === 0xffffff ? '' : ':' + e.tint)) }); // (each drawn where it was spawned, give or take its drift; with its tint)
        }));
      })})([${kn}, ${br}, ${pose}])`); // (the pose reader spliced into the source, not eval'd in the page: the site's CSP)
    }
    assert.match(seen.pose, /^knight_\d+_strike$/, `the Knight's strike pose on the frame after its blow (${seen.pose})`);
    assert.ok(seen.near.includes('glint'), `a glint of steel on the Bruiser (${seen.near.join(' ')})`);
    assert.ok(seen.near.includes(`${HIT_DUST.anim}:${DUST}`), `dust at its feet (${seen.near.join(' ')})`);
    assert.ok(!seen.near.some(a => a.startsWith('puff')), `the dust no gray puff (${seen.near.join(' ')})`);
    // Between blows, standing in the fight: the wind-up (on guard), never a walk frame frozen mid-stride.
    await d.skip(0.4);
    const between = await d.page.evaluate(`new Promise(r => requestAnimationFrame(() => r([${kn}, ${br}].map(${pose}))))`);
    assert.match(between[0], /^knight_\d+_wind$/, `the Knight on guard between blows (${between[0]})`);
    assert.match(between[1], /^bruiser_\d+_(wind|strike)$/, `the Bruiser in its strike poses too (${between[1]})`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a hit\'s look follows how hard it hits: a Cannon\'s cannonball (siege) lands as a big blast with a flash, and the camera stays still', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), x = core.x - 120, y = core.y + 150;
    // (three Cannons, and a row of foe workers standing idle in their reach; the camera between them)
    await d.eval(([x, y]) => { for (let i = 0; i < 3; i++) endfall.engine.debugSpawn(0, 'siegeTank', x, y - 40 + i * 40); for (let i = 0; i < 6; i++) endfall.engine.debugSpawn(1, 'harvester', x + 220, y - 75 + i * 30); }, [x, y]);
    await d.centerOn(x + 110, y);
    await d.eval(() => { window.__peak = 0; const look = () => { window.__peak = Math.max(window.__peak, endfall.shake()); requestAnimationFrame(look); }; requestAnimationFrame(look); });
    // (tick by tick to a cannonball landing, then the frame that draws it)
    const seen = await d.eval(() => {
      const hit = () => endfall.G.events.find(e => e.t === 'hit' && e.by === 'siegeTank');
      for (let t = 0; t < 30 * 15 && !hit(); t++) endfall.skip(1 / 30);
      const h = hit(); if (!h) return null;
      return new Promise(r => requestAnimationFrame(() => r(endfall.effects().filter(e => Math.hypot(e.x - h.x, e.y - h.y) < 8))));
    });
    assert.ok(seen, 'a cannonball lands');
    const boom = seen.find(e => e.anim === 'boom_small');
    assert.ok(boom, `a blast where it lands (${JSON.stringify(seen.map(e => e.anim))})`);
    assert.ok(Math.abs(boom.scale - 1.1 * HIT_LOOK.siege.size * FIRE_SCALE) < 1e-6, `the siege blast, bigger than the plain shell's 0.7 (${boom.scale})`);
    assert.ok(seen.some(e => e.anim === 'flash'), 'with a flash');
    await d.skip(1);
    assert.equal(await d.eval(() => window.__peak), 0, 'no shake on any frame');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a building destroyed collapses: its ghost sinks and fades (its flag with it), dust rises, no fireball and no shake', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await d.grant(500, 0);
    const depot = await buildAndFinish(d, 'w', 'depot');
    await d.centerOn(depot.x, depot.y);
    // A ghost is only for a building the player saw (render.js `collapse`: the pool's object, drawn live), and its flag
    // only for one drawn finished, so a frame must draw the Cottage finished (its whole art, flag on: not a site's stage,
    // nor the done moment's) on screen before it falls: the fast-forward to its finish ran no frames, and on a slow
    // machine none may have come since it was placed. (The drawn texture, not `sites().look`, which reads the sim's state.)
    await d.page.waitForFunction((id) => endfall.teamLayers().some(l => l.id === id && l.shown && l.base === 'bldg_depot'), depot.id, { timeout: 15000, polling: 'raf' });
    // (what each frame draws, read in the page from the moment the Cottage falls: the ghosts and the effects)
    await d.eval(() => {
      window.__fall = [];
      const look = () => { const g = endfall.dying(); if (g.length || window.__fall.length) window.__fall.push({ g, fx: endfall.effects(), shake: endfall.shake() }); if (window.__fall.length < 40) requestAnimationFrame(look); };
      requestAnimationFrame(look);
    });
    // Set-up: the Cottage nearly down and foe Archers beside it, which take it on their own.
    await d.eval(([id, x, y]) => { endfall.engine.debugSetHp(id, 1); for (let i = 0; i < 3; i++) endfall.engine.debugSpawn(1, 'lancer', x - 30 + i * 30, y + 80); }, [depot.id, depot.x, depot.y]);
    assert.ok(await d.skipUntil((id) => !endfall.G.bldgs.some(b => b.id === id), depot.id, { seconds: 20, step: 1 / 30 }), 'the Cottage falls');
    await until(d, () => d.eval(() => window.__fall.length >= 12 || (window.__fall.length > 0 && !window.__fall.at(-1).g.length)), { seconds: 10, step: 0.2, what: 'frames of the fall' });
    const fall = await d.eval(() => window.__fall), ghosts = fall.map(f => f.g.find(g => g.type === 'depot')).filter(Boolean);
    assert.ok(ghosts.length, 'its ghost drawn a moment after the sim dropped it');
    assert.ok(ghosts.every(g => g.t <= BLDG_DEATH.ghost.life && !g.portal), 'for 0.45 s at most');
    const last = ghosts.at(-1);
    assert.ok(last.y >= last.y0 && last.y - last.y0 <= BLDG_DEATH.ghost.sink + 0.01, `sinking (${JSON.stringify(last)})`);
    assert.ok(last.scaleY <= 1 && last.scaleY >= BLDG_DEATH.ghost.squash - 0.01, 'squashed, at most to 0.8');
    if (ghosts.length > 1) assert.ok(last.y > ghosts[0].y || last.t === ghosts[0].t, 'down as the frames go');
    assert.ok(ghosts.every(g => g.paint !== null && Math.abs(g.paint - g.alpha) < 1e-9), `its flag fades with its walls (${JSON.stringify(ghosts.map(g => [g.paint, g.alpha]))})`);
    if (last.t > 0.1) assert.ok(last.tint < 0xffffff, 'dimmed as it goes down');
    const near = (e) => Math.abs(e.x - depot.x) < depot.w * 16 + 4 && Math.abs(e.y - depot.y) < depot.h * 16 + 80;
    const fx = fall.flatMap(f => f.fx).filter(near);
    assert.ok(fx.some(e => e.anim === 'trail' && e.tint === DUST), `dust over its footprint (${[...new Set(fx.map(e => e.anim))]})`);
    assert.ok(fx.some(e => e.anim === 'trail' && e.tint === GRAY_SMOKE.tint), 'gray smoke off its roof');
    assert.ok(!fx.some(e => e.anim === 'boom_big' || e.anim === 'boom_small' || e.anim === 'spark'), 'no fireball, no fire sparks');
    assert.ok(fall.every(f => f.shake < 0.3), 'no shake for a Cottage');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a Balloon shot down puffs as canvas up where it flew, sinking: no fireball, no dust off the ground', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), x = core.x - 60, y = core.y + 120;
    const ob = await d.eval(([x, y]) => { const ob = endfall.engine.debugSpawn(1, 'observer', x, y); for (let i = 0; i < 3; i++) endfall.engine.debugSpawn(0, 'lancer', x - 30 + i * 30, y + 70); endfall.engine.debugSetHp(ob, 1); return ob; }, [x, y]);
    await d.centerOn(x, y);
    const at = await d.eval((id) => { const u = endfall.G.units.find(u => u.id === id); return [u.x, u.y, endfall.unitTop('observer')]; }, ob);
    // (tick by tick to its fall, then the frame that draws it, in one call: the puff lives a second, and a slow runner's
    // frames between two calls could miss it)
    const fx = await d.eval(([id, x, y]) => {
      for (let t = 0; t < 30 * 10 && endfall.G.units.some(u => u.id === id); t++) endfall.skip(1 / 30);
      if (endfall.G.units.some(u => u.id === id)) return null;
      return new Promise(r => requestAnimationFrame(() => r(endfall.effects().filter(e => Math.abs(e.x - x) < 40 && Math.abs(e.y - y) < 120))));
    }, [ob, at[0], at[1]]);
    assert.ok(fx, 'the Balloon falls');
    const up = at[1] - at[2] * AIR_PUFF.lift, puffs = fx.filter(e => ['puff', AIR_PUFF.anim].includes(e.anim));
    const puff = puffs.find(e => Math.abs(e.x - at[0]) < 2 && Math.abs(e.y - up) < 2);
    assert.ok(puff, `a puff at its altitude (${JSON.stringify(fx)})`);
    assert.ok(Math.abs(puff.sx - puff.x) < 2 && puff.sy >= puff.y && puff.sy < puff.y + 20, `drawn there, sinking (${JSON.stringify(puff)})`);
    assert.equal(puff.anim, AIR_PUFF.anim);
    assert.equal(puff.tint, 0xe8dcc0, 'pale canvas');
    assert.equal(puff.scale, AIR_PUFF.scale);
    assert.ok(!puffs.some(e => e.y > at[1] - 10), 'no dust off the ground');
    assert.ok(!fx.some(e => e.anim.startsWith('boom')), 'no fireball');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('an arrow that lands on a flyer glints up on its body, not on the ground under it', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), x = core.x - 60, y = core.y + 120;
    await d.eval(([x, y]) => { endfall.engine.debugSpawn(1, 'shrike', x + 40, y); endfall.engine.debugSpawn(0, 'lancer', x - 70, y + 10); }, [x, y]);
    await d.centerOn(x, y);
    // (tick by tick to an Archer's arrow landing on the Drone, then the frame that draws it)
    const seen = await d.eval(() => {
      const hit = () => endfall.G.events.find(e => e.t === 'hit' && e.by === 'lancer');
      for (let t = 0; t < 30 * 15 && !hit(); t++) endfall.skip(1 / 30);
      const h = hit(); if (!h) return null;
      return new Promise(r => requestAnimationFrame(() => r({ hit: { x: h.x, y: h.y, air: h.air }, top: endfall.unitTop('shrike'), glints: endfall.effects().filter(e => e.anim === 'glint' && Math.abs(e.x - h.x) < 1) })));
    });
    assert.ok(seen, 'an arrow lands on the Drone');
    assert.equal(seen.hit.air, 'shrike', 'the hit names the flyer');
    const up = seen.hit.y - seen.top * hitLift('shrike');
    assert.ok(seen.glints.some(e => Math.abs(e.y - up) < 1), `a glint up on its body at ${up} (${JSON.stringify(seen.glints)})`);
    assert.ok(!seen.glints.some(e => Math.abs(e.y - seen.hit.y) < 1), 'none on the ground under it');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a shot hits as hard as its damage to what it struck, and lands on its body: a Ballista bolt is a heavy blow on a Drone (a heavy muzzle flash too) and a medium hit on a Guard; a Drone\'s shot glints in steel\'s cool half way up an Archer, not at its feet', async () => {
  const { WALKER_HIT_LIFT, HIT_STEEL } = await import('../../src/client/look.js');
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const core = coreOf(await d.state()), x = core.x - 220, y = core.y + 100;
    // Two Ballistas of ours held far apart and an Archer of ours held; each one's foe is set out, held, inside the watch
    // below (a bolt kills a Drone outright, so it is watched from its first shot: the game runs on between evals), in
    // the shooter's reach (7 tiles for a Ballista) and, a Drone or a Guard, out of its own.
    const ids = await d.eval(([x, y]) => {
      const hold = (team, k, px, py) => { const id = endfall.engine.debugSpawn(team, k, px, py); endfall.engine.holdUnit(endfall.G.units.find(u => u.id === id)); return id; };
      return { b1: hold(0, 'bastion', x, y), b2: hold(0, 'bastion', x, y - 220), archer: hold(0, 'lancer', x + 320, y - 110) };
    }, [x, y]);
    await d.centerOn(x + 190, y - 110);
    // The foe (`target`: its kind, where from the unit `id`) set out and held, then tick by tick to the shooter's next
    // shot (the `fire` event at its spot: the unit's, or the foe's when `foeShoots`) and the frame that draws it (its
    // muzzle's effects), then on to the landing (`hit`, by the shooter's kind, on a flyer or not) and the frame that
    // draws that.
    const watch = (by, air, id, target, foeShoots = false) => d.eval(([by, air, id, [k, dx, dy], foeShoots]) => {
      const ours = endfall.G.units.find(o => o.id === id), tid = endfall.engine.debugSpawn(1, k, ours.x + dx, ours.y + dy);
      endfall.engine.holdUnit(endfall.G.units.find(o => o.id === tid));
      const u = () => endfall.G.units.find(o => o.id === (foeShoots ? tid : id));
      const fire = () => { const s = u(); return s && endfall.G.events.find(e => e.t === 'fire' && Math.abs(e.x - s.x) < 1 && Math.abs(e.y - s.y) < 1); };
      const hit = () => endfall.G.events.find(e => e.t === 'hit' && e.by === by && !!e.air === air);
      for (let t = 0; t < 30 * 15 && !fire(); t++) endfall.skip(1 / 30);
      const f = fire(); if (!f) return null;
      return new Promise(r => requestAnimationFrame(() => {
        const muzzle = endfall.effects().filter(e => Math.hypot(e.x - f.x, e.y - f.y) < 40).map(e => ({ anim: e.anim, scale: e.scale }));
        for (let t = 0; t < 30 * 5 && !hit(); t++) endfall.skip(1 / 30);
        const h = hit(); if (!h) return r({ muzzle, hit: null });
        requestAnimationFrame(() => r({ muzzle, hit: { x: h.x, y: h.y, air: h.air }, alive: !!endfall.G.units.find(o => o.id === tid), tops: { trooper: endfall.unitTop('trooper'), lancer: endfall.unitTop('lancer') }, near: endfall.effects().filter(e => Math.abs(e.x - h.x) < 8 && Math.abs(e.y - h.y) < 80).map(e => ({ anim: e.anim, y: e.y, scale: e.scale, tint: e.tint })) }));
      }));
    }, [by, air, id, target, foeShoots]);
    const near = (seen, anim) => seen.near.filter(e => e.anim === anim), close = (a, b) => Math.abs(a - b) < 1e-6;
    // The bolt into the Drone: a heavy blow (HIT_LOOK.heavy: its big flash, chips of steel, no fire), and the heavy
    // gun's round muzzle flash as it fired.
    const onDrone = await watch('bastion', true, ids.b1, ['shrike', 170, 0]);
    assert.ok(onDrone?.hit, 'a bolt lands on the Drone');
    assert.equal(onDrone.hit.air, 'shrike');
    assert.ok(onDrone.muzzle.some(e => e.anim === 'flash' && close(e.scale, HIT_LOOK.heavy.muzzle)), `the heavy muzzle flash at the Ballista (${JSON.stringify(onDrone.muzzle)})`);
    const blow = near(onDrone, 'flash').find(e => close(e.scale, 0.9 * HIT_LOOK.heavy.size * HIT_LOOK.heavy.flashK));
    assert.ok(blow, `the heavy blow's flash (${JSON.stringify(onDrone.near)})`);
    assert.equal(blow.tint, HIT_STEEL, 'in steel\'s cool');
    assert.ok(near(onDrone, 'glint').length >= 3 && near(onDrone, 'glint').every(e => e.tint === HIT_STEEL), `chips of steel (${JSON.stringify(onDrone.near)})`);
    // (a heavy bolt kills a Drone outright: the machine's own death, a small boom with sparks, is then the only fire there)
    if (onDrone.alive) assert.ok(!near(onDrone, 'spark').length && !near(onDrone, 'boom_small').length, 'no fire');
    else assert.ok(near(onDrone, 'boom_small').length, `the Drone fell: its own small boom, no other fire (${JSON.stringify(onDrone.near)})`);
    // The bolt into the Guard: a medium hit (its modest flash, no blow) on the Guard's body, nothing at its feet; and no
    // heavy muzzle flash for that shot.
    const onGuard = await watch('bastion', false, ids.b2, ['trooper', 160, 0]);
    assert.ok(onGuard?.hit, 'a bolt lands on the Guard');
    assert.equal(onGuard.hit.air, null);
    assert.ok(!onGuard.muzzle.some(e => e.anim === 'flash' && close(e.scale, HIT_LOOK.heavy.muzzle)), `no heavy muzzle flash for a medium hit (${JSON.stringify(onGuard.muzzle)})`);
    const up = onGuard.hit.y - onGuard.tops.trooper * WALKER_HIT_LIFT;
    assert.ok(near(onGuard, 'flash').some(e => close(e.scale, HIT_LOOK.medium.flash) && Math.abs(e.y - (up - 2)) < 1), `the medium flash half way up the Guard, at ${up} (${JSON.stringify(onGuard.near)})`);
    assert.ok(!near(onGuard, 'flash').some(e => e.scale > HIT_LOOK.medium.flash + 1e-6), 'no blow');
    assert.ok(near(onGuard, 'glint').some(e => Math.abs(e.y - up) < 1), 'its glint there too');
    assert.ok(!onGuard.near.some(e => Math.abs(e.y - onGuard.hit.y) < 1), 'nothing at its feet');
    // The Drone's shot on the Archer: a light hit, steel's glint half way up the Archer.
    const onArcher = await watch('shrike', false, ids.archer, ['shrike', 60, 0], true);
    assert.ok(onArcher?.hit, 'the Drone\'s shot lands on the Archer');
    const upA = onArcher.hit.y - onArcher.tops.lancer * WALKER_HIT_LIFT;
    const glint = near(onArcher, 'glint').find(e => Math.abs(e.y - upA) < 1);
    assert.ok(glint, `a glint half way up the Archer, at ${upA} (${JSON.stringify(onArcher.near)})`);
    assert.equal(glint.tint, HIT_STEEL, 'cool, not a muzzle flash\'s warmth');
    assert.ok(!onArcher.near.some(e => Math.abs(e.y - onArcher.hit.y) < 1), 'nothing at its feet');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

// ---- Controls (src/client/controls.js, the OPTIONS card: options.js): CLASSIC or WASD, the middle button's pan ----

/** Hold `key` for `ms`, and on until a frame has moved the camera (a software-rendered page draws few frames a second;
 *  3 s at most), and return how far the camera went (world px). */
async function holdKey(d, key, ms = 300) {
  const at = () => d.eval(() => ({ x: endfall.cam.x, y: endfall.cam.y }));
  const a = await at();
  await d.page.keyboard.down(key); await d.page.waitForTimeout(ms);
  await d.page.waitForFunction((a) => endfall.cam.x !== a.x || endfall.cam.y !== a.y, a, { timeout: 3000 }).catch(() => {});
  await d.page.keyboard.up(key);
  const b = await at();
  return { dx: b.x - a.x, dy: b.y - a.y };
}
/** The command card's buttons as [slot, key shown, label] (gaps keep their slots). */
const cardKeys = (d) => d.page.$$eval('#cmd > *', cs => cs.map((c, i) => c.matches('button') && [i, c.querySelector('.k')?.textContent ?? '', c.querySelector('.l').textContent]).filter(Boolean));
/** Open OPTIONS from the pause card (P), choose `scheme` ('classic' or 'wasd'), BACK to the pause card, BACK TO GAME. */
async function pickControls(d, scheme) {
  await d.key('p');
  await d.page.locator('#btnPauseOptions').click();
  await d.page.locator(`#options [data-k="controls:${scheme}"]`).click();
  await d.page.locator('#btnOptionsClose').click();
  await d.page.locator('#btnResume').click();
}
/** A Guard of ours beside the Core, selected with a click. Returns its id. */
async function selectedTrooper(d) {
  const core = coreOf(await d.state());
  const id = await d.eval(([x, y]) => endfall.engine.debugSpawn(0, 'trooper', x, y), [core.x + 120, core.y + 70]);
  await d.eval(() => endfall.engine.debugResearch(0, 'entrenching')); // (Shield Wall: its Brace on the card)
  await d.skip(0.1);
  await d.clickEntity(id);
  assert.deepEqual((await d.selection()).map(e => e.id), [id], 'the Guard is selected');
  return id;
}
/** Center the camera on the map's middle (room to move every way). */
const toMiddle = (d) => d.eval(() => endfall.centerOn(endfall.engine.WW / 2, endfall.engine.WH / 2));

test('desktop, CLASSIC controls (the default): with a unit selected A arms attack-move, the arrow keys move the map and W does not', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    await selectedTrooper(d);
    assert.deepEqual((await cardKeys(d)).map(([, k, l]) => `${l} ${k}`), ['Attack A', 'Hold H', 'Brace D', 'Deselect Esc'], 'each button its own letter');
    await d.key('a');
    assert.equal(await d.eval(() => endfall.ui.mode), 'attack', 'A arms attack-move');
    await d.key('Escape');
    await toMiddle(d);
    const right = await holdKey(d, 'ArrowRight'), up = await holdKey(d, 'ArrowUp');
    assert.ok(right.dx > 5 && Math.abs(right.dy) < 1 && up.dy < -5, `the arrows move the map: ${JSON.stringify([right, up])}`);
    assert.deepEqual(await holdKey(d, 'w'), { dx: 0, dy: 0 }, 'W leaves the map be while a unit is selected');
    assert.equal(await d.eval(() => localStorage.getItem('endfall.controls')), null, 'nothing chosen, nothing stored');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop, WASD controls: chosen in OPTIONS from the pause card (still paused), W A S D move the map whatever is selected and give no order; the buttons show their grid keys, which train and build', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  const { GRID } = await import('../../src/client/controls.js');
  try {
    const { page } = d;
    await d.grant(2000, 0);
    await buildAndFinish(d, 'c', 'barracks', 1); // (the Build list's Advanced page opens with a Barracks; built while CLASSIC)
    await d.key('p');
    assert.ok(await page.locator('#btnPauseOptions').isVisible(), 'OPTIONS on the pause card');
    assert.ok(await page.$eval('#pause .card', c => c.scrollHeight <= c.clientHeight + 1), 'the pause card fits with OPTIONS');
    await page.locator('#btnPauseOptions').click();
    const opts = page.locator('#options');
    assert.ok(await opts.isVisible(), 'OPTIONS opens');
    assert.ok(await page.locator('#pause').isVisible(), 'over the pause card');
    assert.ok(await page.locator('#cornerFull').isVisible() && await page.locator('#cornerSound').isHidden(), 'the corner keeps the pause card\'s rule: full screen, no sound button');
    assert.equal(await opts.locator('[data-k^="controls:"][aria-checked="true"]').textContent(), 'CLASSIC', 'CLASSIC by default');
    assert.match(await opts.locator('.setting:has([data-k^="controls:"]) .line').textContent(), /^Arrows/);
    await opts.locator('[data-k="controls:wasd"]').click();
    assert.equal(await opts.locator('[data-k^="controls:"][aria-checked="true"]').textContent(), 'WASD');
    assert.match(await opts.locator('.setting:has([data-k^="controls:"]) .line').textContent(), /^WASD moves the map/);
    assert.ok(await page.$eval('#options .card', c => c.scrollHeight <= c.clientHeight + 1), 'the OPTIONS card fits');
    const t0 = await d.eval(() => endfall.G.time);
    await page.locator('#btnOptionsClose').click();
    assert.ok(await opts.isHidden() && await page.locator('#pause').isVisible(), 'BACK: the pause card again');
    assert.equal(await d.eval(() => endfall.G.time), t0, 'still paused');
    await page.locator('#btnResume').click();
    assert.equal(await d.eval(() => localStorage.getItem('endfall.controls')), 'wasd', 'remembered on the device');

    // A unit selected and on the move: W A S D move the map, nothing else (A arms no attack, S stops nothing).
    const id = await selectedTrooper(d);
    const shown = await cardKeys(d);
    assert.deepEqual(shown.map(([, k, l]) => `${l} ${k}`), ['Attack E', 'Hold R', 'Brace T', 'Deselect H'], 'each button its slot\'s key');
    for (const [slot, k] of shown) assert.equal(k, GRID[slot]);
    const W = await d.eval(() => [endfall.engine.WW, endfall.engine.WH]);
    await d.rightClickWorld(W[0] / 2, W[1] / 2); // (the camera is centered there too)
    assert.equal((await d.state()).units.find(u => u.id === id).task, 'move');
    const moves = {};
    for (const k of ['w', 'a', 's', 'd']) moves[k] = await holdKey(d, k);
    assert.ok(moves.w.dy < -5 && moves.s.dy > 5 && moves.a.dx < -5 && moves.d.dx > 5, `W A S D move the map: ${JSON.stringify(moves)}`);
    assert.equal(await d.eval(() => endfall.ui.mode), null, 'no order armed');
    assert.deepEqual((await d.selection()).map(e => e.id), [id], 'the Guard still selected');
    assert.equal((await d.state()).units.find(u => u.id === id).task, 'move', 'S did not stop it');
    await d.key('e');
    assert.equal(await d.eval(() => endfall.ui.mode), 'attack', 'E (Attack\'s slot) arms attack-move');
    assert.equal(await page.locator('#cmd [data-id="esc"] .k').textContent(), 'E', 'its Cancel keeps the key');
    await d.key('e');
    assert.equal(await d.eval(() => endfall.ui.mode), null, 'and E again cancels it');

    // A grid key trains: the Core's first button (Villager) is E.
    await d.grant(2000, 0);
    const core = coreOf(await d.state());
    await d.clickEntity(core.id);
    assert.deepEqual((await cardKeys(d))[0].slice(1), ['E', 'Villager']);
    await d.key('e');
    assert.equal((await d.state()).bldgs.find(b => b.id === core.id).queue[0], 'harvester', 'E trains a Villager');

    // The Build menu: E (Build), then the page's keys by slot; T builds a Cottage (the Castle first, on E, then the
    // Barracks on R).
    const h = mine(await d.state(), 'harvester')[0], spot = await d.findSpot('depot', { tx: core.tx + 1, ty: core.ty + 1 });
    for (let i = 0; i < 16 && !(await d.selection()).some(e => e.id === h.id); i++) { if (i) await page.waitForTimeout(150 + 50 * i); await d.clickEntity(h.id); } // (a miner moves: again until it is picked)
    await d.key('e');
    await page.locator('#cmd [data-id="b_depot"]').waitFor({ timeout: 5000 }); // (drawn on the next HUD tick)
    const page1 = await cardKeys(d);
    assert.deepEqual(page1.map(([, k, l]) => `${l} ${k}`).slice(0, 3), ['Castle E', 'Barracks R', 'Cottage T'], 'the Build page\'s keys');
    for (const [slot, k] of page1) assert.equal(k, GRID[slot]);
    await d.key('g'); // Advanced (slot 4: after the three open from the start and the Watchtower)
    await page.locator('#cmd [data-id="build1"]').waitFor({ timeout: 5000 });
    for (const [slot, k] of await cardKeys(d)) assert.equal(k, GRID[slot], 'the Advanced page\'s keys');
    await d.key('Escape'); await d.key('Escape');
    await d.buildWithUI(['e', 't'], 'depot', spot.tx, spot.ty, h.id);
    assert.ok((await d.state()).bldgs.some(b => b.team === 0 && b.type === 'depot' && b.tx === spot.tx && b.ty === spot.ty), `E then T placed a Cottage (toasts: ${(await d.toasts()).join(' | ')})`);
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop, as the Expedition: the Recruiting post trains a Bruiser once a Lab stands (B, or its slot\'s key in WASD), the cards pack their units and no button moves when one unlocks (Rally fixed), the Lab opens the Factory\'s Buggy and the Portal, which trains Androids and Rovers with no Uplink', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false, race: 'vael' });
  const { GRID } = await import('../../src/client/controls.js');
  const V = { hq: 'conflux', worker: 'lumen' };
  try {
    await d.grant(4000, 3000);
    await buildAndFinish(d, 'w', 'substation', 0, V);
    const post = await buildAndFinish(d, 'i', 'siphon', 1, V);
    await d.clickEntity(post.id);
    await d.readyCard('Sellsword');
    const postBefore = (await cardKeys(d)).map(([at, , l]) => `${l} ${at}`);
    assert.deepEqual(postBefore, ['Sellsword 0', 'Rally 4', 'Cancel 5'], 'the Recruiting post before a Lab: no gap for the Bruiser; Rally in the middle of the second row, Cancel in the corner');
    const kiln = await buildAndFinish(d, 'c', 'kiln', 2, V);
    await d.clickEntity(kiln.id);
    await d.readyCard('Drone');
    const kilnBefore = (await cardKeys(d)).map(([at, , l]) => `${l} ${at}`);
    assert.deepEqual(kilnBefore, ['Drone 0', 'Rally 4', 'Cancel 5'], 'the Factory before a Lab: the Drone, packed, no gap for the Buggy; Rally in its place');
    await buildAndFinish(d, 'g', 'loom', 3, V);
    await d.clickEntity(post.id);
    await d.readyCard('Bruiser');
    const postAfter = (await cardKeys(d)).map(([at, , l]) => `${l} ${at}`);
    assert.deepEqual(postAfter, ['Sellsword 0', 'Bruiser 1', 'Rally 4', 'Cancel 5'], 'with a Lab: the Bruiser appended after the Sellsword');
    for (const it of postBefore) assert.ok(postAfter.includes(it), `the Bruiser unlocked moved no button: ${it} (${postAfter})`);
    await d.clickEntity(kiln.id);
    await d.readyCard('Buggy');
    const kilnAfter = (await cardKeys(d)).map(([at, , l]) => `${l} ${at}`);
    assert.deepEqual(kilnAfter, ['Drone 0', 'Buggy 1', 'Rally 4', 'Cancel 5'], 'the Factory with a Lab: the Buggy appended');
    for (const it of kilnBefore) assert.ok(kilnAfter.includes(it), `the Buggy unlocked moved no button: ${it} (${kilnAfter})`);
    await d.clickEntity(post.id);
    await d.readyCard('Bruiser');
    const queue = async (b) => (await d.state()).bldgs.find(x => x.id === b.id).queue;
    await d.key('b');
    assert.deepEqual(await queue(post), ['bruiser'], `B trains a Bruiser (toasts: ${(await d.toasts()).join(' | ')})`);
    // In WASD its key is its slot's.
    await pickControls(d, 'wasd');
    await d.clickEntity(post.id);
    const [at, key] = (await cardKeys(d)).find(([, , l]) => l === 'Bruiser');
    assert.equal(key, GRID[at], 'its grid key shown');
    await d.key(key.toLowerCase());
    assert.deepEqual(await queue(post), ['bruiser', 'bruiser'], `${key} trains another`);
    await pickControls(d, 'classic');
    // The Lab standing: the Portal, with no Uplink.
    const portal = await buildAndFinish(d, 'd', 'eclipse', 0, V); // (B then D: the Advanced page's key)
    assert.ok(!myBldg(await d.state(), 'uplink').length, 'no Uplink');
    await d.clickEntity(portal.id);
    await d.readyCard('Android');
    assert.deepEqual((await cardKeys(d)).map(([at, , l]) => `${l} ${at}`), ['Android 0', 'Rover 1', 'Rally 4', 'Cancel 5'], 'the Portal: Androids and Rovers');
    await d.key('u');
    assert.deepEqual(await queue(portal), ['umbra'], `U trains an Android (toasts: ${(await d.toasts()).join(' | ')})`);
    // One Portal a side: a second is refused from the Build card (B, D), in plain words, before any ghost.
    const bot = mine(await d.state(), 'lumen')[0];
    await d.clickEntity(bot.id);
    await d.key('b'); await d.key('d');
    await d.page.waitForFunction(() => [...document.querySelectorAll('#msg .toast')].some(t => t.textContent === 'Only one Portal.'), null, { timeout: 5000 });
    assert.equal(await d.eval(() => endfall.ui.place), null, 'no ghost for a second Portal');
    await d.key('Escape');
    await until(d, async () => mine(await d.state(), 'bruiser').length > 0, { seconds: 60, step: 0.5, what: 'the Bruiser' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop: the Blacksmith trains a Ballista once a Forge stands (B, or its slot\'s key in WASD); it shoots flyers down and hits the ground too', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  const { GRID } = await import('../../src/client/controls.js');
  try {
    await d.grant(3000, 2000);
    await buildAndFinish(d, 'w', 'depot', 0);
    await buildAndFinish(d, 'c', 'barracks', 1);
    const factory = await buildAndFinish(d, 's', 'factory', 2);
    await d.clickEntity(factory.id);
    await d.readyCard('Balloon');
    assert.deepEqual((await cardKeys(d)).map(([at, , l]) => `${l} ${at}`), ['Balloon 0', 'Rally 4', 'Cancel 5'], 'before a Forge stands: the Balloon only, packed from the first slot; Rally and the queue\'s Cancel in their places');
    await buildAndFinish(d, 'k', 'forge', 3);
    await d.clickEntity(factory.id);
    await d.readyCard('Ballista');
    assert.deepEqual((await cardKeys(d)).map(([at, , l]) => `${l} ${at}`), ['Balloon 0', 'Ballista 1', 'Cannon 2', 'Rally 4', 'Cancel 5'], 'the Balloon where it was, the Ballista and the Cannon after it as they unlocked; Rally and the queue\'s Cancel where they were');
    const queue = async () => (await d.state()).bldgs.find(b => b.id === factory.id).queue;
    await d.key('b');
    assert.deepEqual(await queue(), ['bastion'], `B trains a Ballista (toasts: ${(await d.toasts()).join(' | ')})`);
    await pickControls(d, 'wasd');
    await d.clickEntity(factory.id);
    const [at, key] = (await cardKeys(d)).find(([, , l]) => l === 'Ballista');
    assert.equal(key, GRID[at], 'its grid key shown');
    await d.key(key.toLowerCase());
    assert.deepEqual(await queue(), ['bastion', 'bastion'], `${key} trains another`);
    await until(d, async () => mine(await d.state(), 'bastion').length > 0, { seconds: 60, step: 0.5, what: 'the Ballista' });
    // An enemy Drone held in its reach and out of the Drone's own: it comes down. Then an enemy Guard, held in its
    // reach: it is hit too (its ground attack). (Each put where the Ballista stands then, held as well.)
    const near = (k, dx, dy) => d.eval(([k, dx, dy]) => {
      const b = endfall.G.units.find(o => o.team === 0 && o.type === 'bastion'); endfall.engine.holdUnit(b);
      const id = endfall.engine.debugSpawn(1, k, b.x + dx, b.y + dy); endfall.engine.holdUnit(endfall.G.units.find(u => u.id === id)); return id;
    }, [k, dx, dy]);
    const drone = await near('shrike', 190, 0);
    await until(d, async () => !(await d.state()).units.some(o => o.id === drone), { seconds: 20, step: 0.5, what: 'the Drone shot down' });
    const trooper = await near('trooper', 0, 160);
    await until(d, () => d.eval((id) => { const o = endfall.G.units.find(u => u.id === id); return !o || o.hp < o.maxhp; }, trooper), { seconds: 20, step: 0.5, what: 'the Guard hit' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop, WASD controls: a held key is let go when the page loses the keyboard or its keyup has another letter; Esc closes OPTIONS, then the pause card; Shift+key trains five; Ctrl+number keeps a group; a middle drag let go off the map, or under a card, ends; Tab skips what is under OPTIONS', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false, init: () => localStorage.setItem('endfall.controls', 'wasd') });
  try {
    const { page } = d;
    const camX = () => d.eval(() => endfall.cam.x);
    const still = async (what) => { const a = await camX(); await page.waitForTimeout(600); assert.equal(await camX(), a, what); };
    // A held D, then the window loses the keyboard (no keyup comes): the camera stops.
    await toMiddle(d);
    await page.keyboard.down('d');
    await page.waitForFunction((x) => endfall.cam.x > x, await camX(), { timeout: 5000 });
    await d.eval(() => window.dispatchEvent(new Event('blur')));
    await still('the camera stops when the window loses the keyboard');
    await page.keyboard.up('d');
    // Held D let go as another letter (Option+D on a Mac is '∂'): the same key (KeyD), so the camera stops.
    await page.keyboard.down('d');
    await page.waitForFunction((x) => endfall.cam.x > x, await camX(), { timeout: 5000 });
    await d.eval(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: '∂', code: 'KeyD', altKey: true })));
    await still('a keyup of another letter, the same key, lets it go');
    await page.keyboard.up('d');

    // OPTIONS over the pause card: Tab never reaches what is under it (inert); Esc closes it, then the card.
    await d.key('p'); await page.locator('#btnPauseOptions').click();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      const at = await page.evaluate(() => { const e = document.activeElement; return e?.closest('#app, #pause, #help, #end') ? e.id || e.tagName : ''; });
      assert.equal(at, '', `Tab ${i + 1}: nothing under OPTIONS takes the focus`);
    }
    await d.key('Escape');
    assert.ok(await page.locator('#options').isHidden() && await page.locator('#pause').isVisible(), 'Esc: OPTIONS goes, the pause card stays');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'btnPauseOptions', 'the focus back on OPTIONS');
    await d.key('Escape');
    assert.ok(await page.locator('#pause').isHidden(), 'Esc again: back to the game');

    // Shift with a grid key trains five; Ctrl+1 keeps a group, 1 brings it back.
    await d.grant(5000, 0);
    const core = coreOf(await d.state());
    await d.clickEntity(core.id);
    await page.keyboard.press('Shift+E');
    assert.equal((await d.state()).bldgs.find(b => b.id === core.id).queue.length, 5, 'Shift+E: five Villagers');
    const id = await selectedTrooper(d);
    await page.keyboard.press('Control+1'); await d.key('Escape');
    assert.deepEqual(await d.selection(), [], 'let go');
    await d.key('1');
    assert.deepEqual((await d.selection()).map(e => e.id), [id], '1: the group again');

    // A middle drag let go over the minimap: it ends there (moving the mouse over the map after moves nothing).
    await toMiddle(d);
    const box = await page.locator('#game').boundingBox(), mm = await page.locator('#minimap').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3); await page.mouse.down({ button: 'middle' });
    await page.mouse.move(mm.x + mm.width / 2, mm.y + mm.height / 2, { steps: 5 }); await page.mouse.up({ button: 'middle' });
    const after = await d.eval(() => [endfall.cam.x, endfall.cam.y]);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 }); await page.waitForTimeout(200);
    assert.deepEqual(await d.eval(() => [endfall.cam.x, endfall.cam.y]), after, 'the drag is over');
    assert.deepEqual((await d.selection()).map(e => e.id), [id], 'and selected nothing');
    // A middle drag when a card comes up (P) ends there too: nothing moves under the pause card.
    await page.mouse.down({ button: 'middle' }); await d.key('p');
    const under = await d.eval(() => [endfall.cam.x, endfall.cam.y]);
    await page.mouse.move(box.x + 100, box.y + 100, { steps: 5 });
    assert.deepEqual(await d.eval(() => [endfall.cam.x, endfall.cam.y]), under, 'no pan under the pause card');
    await page.mouse.up({ button: 'middle' });
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop, WASD stored: the lobby\'s name field and OPTIONS\' take W A S D as letters', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    await ctx.addInitScript(() => localStorage.setItem('endfall.controls', 'wasd'));
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.locator('#btnOnline').click();
    await page.locator('#onlineName').fill('');
    await page.locator('#onlineName').pressSequentially('Wasd sad');
    assert.equal(await page.locator('#onlineName').inputValue(), 'Wasd sad');
    await page.locator('#btnOnlineBack').click();
    await page.locator('#btnOptions').click();
    const f = page.locator('#options input');
    assert.equal(await f.inputValue(), 'Wasd sad', 'the lobby\'s name, kept on the way out');
    await f.fill(''); await f.pressSequentially('Dew saw');
    assert.equal(await f.inputValue(), 'Dew saw');
  } finally { await ctx.close(); }
});

test('desktop, WASD stored, a game paused under OPTIONS: W A S D and the grid keys typed in its NAME are letters, never a pan or an order', async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false, init: () => localStorage.setItem('endfall.controls', 'wasd') });
  try {
    const { page } = d;
    await toMiddle(d);
    const id = await selectedTrooper(d);
    const cam = () => d.eval(() => [endfall.cam.x, endfall.cam.y]), c0 = await cam(), task = (await d.state()).units.find(u => u.id === id).task;
    await d.key('p'); await page.locator('#btnPauseOptions').click();
    const f = page.locator('#options input');
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'opening the card focuses no field');
    await f.click(); await f.fill('');
    await f.pressSequentially('Dew saw'); // (E: Attack's key in WASD)
    for (const k of ['d', 'w']) { await page.keyboard.down(k); await page.waitForTimeout(400); await page.keyboard.up(k); } // (held, as a pan would be)
    assert.equal(await f.inputValue(), 'Dew sawdw', 'typed as letters');
    assert.deepEqual(await cam(), c0, 'the camera stayed');
    assert.equal(await d.eval(() => endfall.ui.mode), null, 'no order armed');
    await page.locator('#btnOptionsClose').click(); await page.locator('#btnResume').click();
    await page.waitForTimeout(500);
    assert.deepEqual(await cam(), c0, 'nor did it move once the game went on (no key left held)');
    assert.deepEqual((await d.selection()).map(e => e.id), [id], 'the Guard still selected');
    assert.equal((await d.state()).units.find(u => u.id === id).task, task, 'and given no order');
    assert.equal(await d.eval(() => localStorage.getItem('endfall.name')), 'Dew sawdw', 'the name kept');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('desktop: OPTIONS on the menu\'s first page; the choice is remembered across a reload and shown there; How to play tells of both schemes', { engines: true }, async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.locator('#btnOptions').click();
    assert.ok(await page.locator('#options').isVisible() && await page.locator('#cornerSound').isVisible(), 'OPTIONS over the menu, the corner whole');
    await page.locator('#options [data-k="controls:wasd"]').click();
    await page.locator('#btnOptionsClose').click();
    assert.ok(await page.locator('#options').isHidden() && await page.locator('#menuHome').isVisible(), 'BACK: the menu again');
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#btnOptions').click();
    assert.equal(await page.locator('#options [data-k^="controls:"][aria-checked="true"]').textContent(), 'WASD', 'remembered');
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#options').isHidden(), 'Esc closes it');
    // (How to play tells of both schemes: the help sheet's line, and the docs' table: test/docs.test.js, docs.e2e.mjs)
    const help = await page.locator('#helpSheet .lines.desk').textContent();
    assert.match(help, /Classic.*WASD/s);
    assert.match(help, /middle button/);
    // A small desktop window: the first page's row of buttons and the card still fit.
    await page.setViewportSize({ width: 844, height: 390 });
    const row = await page.$eval('#btnOptions', b => { const r = b.getBoundingClientRect(); return [r.right <= innerWidth, r.bottom <= innerHeight]; });
    assert.deepEqual(row, [true, true], 'OPTIONS in view at 844x390');
    await page.locator('#btnOptions').click();
    assert.ok(await page.$eval('#options .card', c => c.scrollHeight <= c.clientHeight + 1 && c.getBoundingClientRect().bottom <= innerHeight), 'the OPTIONS card fits 844x390');
  } finally { await ctx.close(); }
});

test('desktop: the middle button dragged moves the map in both schemes, selecting nothing and ordering nothing', { engines: true }, async () => {
  const d = await newGame(DESKTOP, 1, 4242, { ai: false });
  try {
    const { page } = d;
    let sx = -1, sy = -1; // (the mouse's way: the map's middle comes into view, no edge stops the camera)
    const drag = async () => {
      const box = await page.locator('#game').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      const c0 = await d.eval(() => ({ x: endfall.cam.x, y: endfall.cam.y }));
      await page.mouse.move(x, y); await page.mouse.down({ button: 'middle' });
      await page.mouse.move(x + 120 * sx, y + 80 * sy, { steps: 6 }); await page.mouse.up({ button: 'middle' });
      await page.waitForTimeout(80);
      const c1 = await d.eval(() => ({ x: endfall.cam.x, y: endfall.cam.y }));
      return { dx: c1.x - c0.x, dy: c1.y - c0.y };
    };
    for (const scheme of ['classic', 'wasd']) {
      if (scheme === 'wasd') await pickControls(d, 'wasd');
      const id = await selectedTrooper(d);
      const task = (await d.state()).units.find(u => u.id === id).task;
      const u = (await d.state()).units.find(u => u.id === id), W = await d.eval(() => [endfall.engine.WW, endfall.engine.WH]);
      sx = u.x < W[0] / 2 ? -1 : 1; sy = u.y < W[1] / 2 ? -1 : 1;
      await d.centerOn(u.x, u.y); // (the drag starts over the Guard and its base)
      const z = await d.eval(() => endfall.cam.zoom), moved = await drag();
      assert.ok(Math.abs(moved.dx + 120 * sx / z) < 2 && Math.abs(moved.dy + 80 * sy / z) < 2, `${scheme}: the map follows the drag: ${JSON.stringify(moved)}`);
      assert.deepEqual((await d.selection()).map(e => e.id), [id], `${scheme}: the selection stays`);
      assert.equal(await d.eval(() => endfall.ui.mode), null, `${scheme}: no order armed`);
      assert.equal((await d.state()).units.find(u => u.id === id).task, task, `${scheme}: no order given`);
      await d.key('Escape'); // nothing selected: a drag selects nothing either
      await d.centerOn(u.x, u.y); await drag();
      assert.deepEqual(await d.selection(), [], `${scheme}: a drag over the base selects nothing`);
    }
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('phone: OPTIONS on the menu and the pause card, NAME only (no CONTROLS); the keyboard comes only with a tap on the field, whose type is 16 px; the page held still meanwhile does not fight it', async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false });
  try {
    const { page } = d;
    assert.equal(await d.eval(() => matchMedia('(pointer: fine)').matches), false);
    assert.equal(await d.eval(() => document.getElementById('btnOptions').hidden), false, 'OPTIONS on the menu');
    await page.locator('#btnPause').tap();
    assert.ok(await page.locator('#pause').isVisible() && await page.locator('#btnPauseOptions').isVisible(), 'OPTIONS on the pause card');
    assert.ok(await page.$eval('#pause .card', c => c.scrollHeight <= c.clientHeight + 1 && c.getBoundingClientRect().bottom <= innerHeight), 'the pause card fits with it');
    await page.locator('#btnPauseOptions').tap();
    assert.deepEqual(await page.$$eval('#options .setting .lbl', ls => ls.map(l => l.textContent)), ['NAME'], 'NAME, no CONTROLS on a touch screen');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'btnOptionsClose', 'opened: BACK has the focus, not the field (no keyboard)');
    const f = page.locator('#options input');
    assert.equal(await f.evaluate(e => getComputedStyle(e).fontSize), '16px', 'no zoom on iOS');
    assert.equal(await f.getAttribute('maxlength'), '16');
    assert.ok(await page.$eval('#options .card', c => c.scrollHeight <= c.clientHeight + 1 && c.getBoundingClientRect().bottom <= innerHeight), 'the card fits');
    await f.tap();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'a tap: the field');
    // The keyboard scrolls the page to the field: the page's hold (screen.js `settle`) lets it be while the field has the
    // focus, and puts the page back once it goes.
    await page.evaluate(() => { const s = document.createElement('div'); s.id = 'tall'; s.style.cssText = 'position:absolute;top:0;left:0;height:3000px;width:1px'; document.documentElement.appendChild(s); scrollTo(0, 120); visualViewport.dispatchEvent(new Event('resize')); dispatchEvent(new Event('resize')); });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), 120, 'left where the keyboard put it');
    await f.fill('Pip');
    await f.press('Enter');
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'Enter: the keyboard away');
    await page.waitForFunction(() => scrollY === 0, null, { timeout: 2000 });
    await page.evaluate(() => document.getElementById('tall').remove());
    assert.equal(await d.eval(() => localStorage.getItem('endfall.name')), 'Pip', 'kept');
    await page.locator('#btnOptionsClose').tap();
    assert.ok(await page.locator('#options').isHidden() && await page.locator('#pause').isVisible(), 'BACK: the pause card');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

for (const [label, device] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  test(`${label}: the name typed in OPTIONS (from the menu) is the lobby's, and the lobby's is OPTIONS': one name`, async () => {
    const ctx = await browserContext(device), page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const press = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      await press('#btnOptions');
      const f = page.locator('#options input');
      assert.equal(await f.inputValue(), '', 'no name yet');
      assert.equal(await page.locator('#options .note, #options [role="alert"]').count(), 0, 'and no nagging for one here');
      await press('#options input'); await f.fill('  Rook  ');
      await press('#btnOptionsClose');
      assert.equal(await page.evaluate(() => localStorage.getItem('endfall.name')), 'Rook', 'kept, trimmed');
      await press('#btnOnline');
      assert.equal(await page.locator('#onlineName').inputValue(), 'Rook', 'the lobby shows it');
      assert.equal(await page.locator('#btnNewRoom').getAttribute('aria-disabled'), null, 'and NEW ROOM is ready');
      await press('#onlineName'); await page.locator('#onlineName').fill('Bishop');
      await press('#btnOnlineBack');
      await press('#btnOptions');
      assert.equal(await f.inputValue(), 'Bishop', 'OPTIONS shows the lobby\'s');
      // Emptied in OPTIONS: allowed there; the lobby has no name either and asks for one before NEW ROOM.
      await press('#options input'); await f.fill('');
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('#options').isHidden(), 'Esc closes it');
      await press('#btnOnline');
      assert.equal(await page.locator('#onlineName').inputValue(), '');
      assert.equal(await page.locator('#btnNewRoom').getAttribute('aria-disabled'), 'true', 'NEW ROOM wants a name');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
}

test('phones: the first page\'s row (TUTORIAL, OPTIONS, PLAY OFFLINE) and its footer line (Learn more, Send feedback, the stamp) fit at 667x375, 844x390, 412x915 and 568x320, on a first visit and after a game: one line each, every word whole, the row centered upright and under the two modes on a phone on its side (beside the clip); no scrolling', async () => {
  for (const [w, h] of [[667, 375], [844, 390], [412, 915], [568, 320]]) for (const first of [true, false]) {
    const ctx = await browserContext({ ...PHONE, viewport: { width: w, height: h } }), page = await ctx.newPage(), what = `${w}x${h}, ${first ? 'a first visit' : 'games played'}`;
    try {
      if (!first) await ctx.addInitScript(() => { localStorage.setItem('endfall.games', '3'); localStorage.setItem('endfall.record', '{"humans:0":[1,1]}'); }); // (set-up: games were played on this device)
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      const got = await page.evaluate(() => {
        const box = (b) => { const r = b.getBoundingClientRect(); return { t: b.innerText, l: r.left, r: r.right, top: Math.round(r.top), b: r.bottom, whole: b.scrollWidth <= b.clientWidth + 1 }; };
        const bs = [...document.querySelectorAll('#menuHome .row .ib')].filter(b => !b.hidden).map(box), as = [...document.querySelectorAll('#menuLinks a')].map(box);
        const c = document.querySelector('#start .card.menu'), links = document.getElementById('menuLinks').getBoundingClientRect(), stamp = document.getElementById('buildStamp').getBoundingClientRect(), solo = document.getElementById('btnSolo').getBoundingClientRect();
        return { bs, as, sc: [c.scrollHeight, c.clientHeight], links: [links.left, links.right, links.bottom], stamp: [stamp.left, stamp.right, stamp.bottom], solo: [solo.left, solo.right] };
      });
      assert.deepEqual(got.bs.map(b => b.t), ['TUTORIAL', 'OPTIONS', 'PLAY OFFLINE'], what);
      assert.deepEqual(got.as.map(b => b.t), ['Learn more', 'Send feedback'], what);
      assert.ok(got.links[0] >= 0 && got.links[1] <= w && got.links[2] <= h && got.stamp[0] >= 0 && got.stamp[1] <= w && got.stamp[2] <= h, `${what}: the footer line and the stamp in view: ${got.links} | ${got.stamp}`);
      assert.ok([...got.bs, ...got.as].every(b => b.l >= 0 && b.r <= w && b.b <= h && b.whole), `${what}: every button and link in view, its words whole: ${JSON.stringify([...got.bs, ...got.as])}`);
      assert.equal(new Set(got.as.map(a => a.top)).size, 1, `${what}: the links on one line: ${JSON.stringify(got.as)}`);
      assert.ok(got.sc[0] <= got.sc[1] + 1, `${what}: no scrolling: ${got.sc}`);
      const lines = [...new Set(got.bs.map(b => b.top))];
      assert.equal(lines.length, 1, `${what}: one line: ${lines}`);
      for (const top of lines) {
        const row = got.bs.filter(b => b.top === top), l = Math.min(...row.map(b => b.l)), r = Math.max(...row.map(b => b.r));
        if (w > h) assert.ok(Math.abs(l - got.solo[0]) <= 1 && Math.abs(r - got.solo[1]) <= 1, `${what}: the line at ${top} under the two modes, as wide as they are: ${l}-${r} | ${got.solo}`);
        else assert.ok(Math.abs(l - (w - r)) <= 2, `${what}: the line at ${top} centered: ${l} | ${w - r}`);
      }
    } finally { await ctx.close(); }
  }
});

test('the menu pages: every button a finger high, BACK the same size in the same place, titles in one place', async () => {
  for (const device of [PHONE, DESKTOP]) {
    const ctx = await browserContext(device), page = await ctx.newPage();
    try {
      await page.goto(baseUrl() + '?seed=4242', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      const click = (sel) => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
      // Every visible button of the menu's pages and cards (not the game's top bar or card), measured.
      const buttons = () => page.evaluate(() => [...document.querySelectorAll('.screen:not([hidden]) button')].filter(b => {
        const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.closest('.board, dialog, .chips');
      }).map(b => { const r = b.getBoundingClientRect(); return { id: b.id, text: b.textContent.trim(), x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) }; }));
      const title = (sel) => page.evaluate((sel) => Math.round(document.querySelector(sel).getBoundingClientRect().y), sel);
      const pages = [];
      for (const [open, close, h2] of [['#btnSolo', '#btnSoloBack', '#menuSolo h2'], ['#btnOnline', '#btnOnlineBack', '#onlineJoin h2']]) {
        if (open === '#btnSolo') await openBoard(page); else await click(open);
        await page.locator(close).waitFor();
        pages.push({ open, back: (await buttons()).find(b => b.id === close.slice(1)), title: await title(h2), all: await buttons() });
        await click(close);
        await page.locator('#menuHome').waitFor();
      }
      const home = await buttons();
      for (const b of [...home, ...pages.flatMap(p => p.all)]) assert.ok(b.h >= 44, `${device.hasTouch ? 'phone' : 'desktop'}: ${b.id || b.text} is ${b.h} px high`);
      const backs = pages.map(p => p.back);
      assert.ok(backs.every(b => b.w === backs[0].w && b.h === backs[0].h && b.x === backs[0].x), `BACK the same size, at the same place: ${JSON.stringify(backs)}`);
      assert.ok(pages.every(p => p.title === pages[0].title), `the titles at one height: ${pages.map(p => p.title)}`);
      assert.equal(await page.locator('#btnFirst').count(), 0, 'no TUTORIAL in single player');
    } finally { await ctx.close(); }
  }
});

test('the first page\'s build stamp: the last game update and its date, small at the foot, one line on a phone; the Version in its tooltip', async () => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 667, height: 375 }, { width: 412, height: 915 }]) {
    const ctx = await browserContext({ ...(viewport.width > 900 ? DESKTOP : PHONE), viewport }), page = await ctx.newPage();
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall);
      const stamp = page.locator('#buildStamp');
      assert.ok(await stamp.isVisible(), `${viewport.width}x${viewport.height}: the stamp on the first page`);
      const text = await stamp.textContent();
      assert.match(text, /^(Updated .+ · [0-9a-f]{7,}|dev)$/, `the stamp: ${text}`);
      const [h, line] = await stamp.evaluate(e => [e.getBoundingClientRect().height, parseFloat(getComputedStyle(e).lineHeight) || parseFloat(getComputedStyle(e).fontSize) * 1.3]);
      assert.ok(h <= line * 1.5, `one line: ${h} px for a ${line} px line`);
      await fitsPage(page, `${viewport.width}x${viewport.height}: the first page with its stamp`);
      if (text !== 'dev') assert.match(await stamp.getAttribute('title'), /^The last game update: .+, commit [0-9a-f]{7,}\. Version [0-9a-f]{12}$/, 'its tooltip says what it is, and the Version');
    } finally { await ctx.close(); }
  }
});
