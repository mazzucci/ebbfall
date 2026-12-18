// The commander's characters through the real UI (src/client/commander/characters.js, bubble.js, cursor-art.js,
// play.js), on a landscape phone (the Expedition's Cube) and a desktop (the Kingdom's Strategist), against the relay's
// local server with the voice faked in the page (commander-fakes.mjs): the side's frameless head at the bottom right,
// its file for the size and pixel ratio it is shown at, never over the command card, the minimap or the order box, and
// in the same spot whatever is selected (over the tallest the panels get; inside the map's frame in a narrow band); the
// first game's greeting (in the browser's language), the mic's one pulse, and never again on the device; the head's
// states (idle, listening with its lean, speaking, a warning's flash); each side's cursor, drawn at the pixel ratio,
// with a ground ring at its click, shot on grass and on sand at 1x and 2x. Screenshots go to target/commander-shots/.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, start, stop, anyHere, site, openBoard, DESKTOP, PHONE } from './harness.mjs';
import { startCommanderServer } from '../../tools/commander-server.mjs';
import { commanderGame, live } from './commander-fakes.mjs';
import { GREETING } from '../../src/client/commander/characters.js';

let relay;
before(async () => {
  await start();
  if (!(await anyHere())) return; // (none of its tests in this shard: no relay)
  relay = startCommanderServer({ port: 0, fakeGoogle: true, env: { COMMANDER_DAILY_GAMES: '50' } });
  site.commander = `http://127.0.0.1:${await relay.ready}`;
});
after(async () => { site.commander = null; await relay?.close(); await stop(); });
const shots = new URL('../../target/commander-shots/', import.meta.url);
const shoot = async (page, name, clip) => { await mkdir(shots, { recursive: true }); await page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, shots)), ...(clip ? { clip } : {}) }); };
/** Whether two boxes overlap (a pixel of slack). */
const overlap = (a, b) => !!a && !!b && a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
const head = (page) => page.evaluate(() => endfall.commander().head);
/** The head and its bubble's corner, for a shot of the head's state. */
async function headClip(page) {
  const p = await page.locator('#cmdPortrait').boundingBox(), vw = await page.evaluate(() => innerWidth);
  const x = Math.max(0, p.x - 260), y = Math.max(0, p.y - 30);
  return { x, y, width: Math.min(vw - x, p.x + p.width + 20 - x), height: p.height + 60 };
}

for (const [size, device, side] of [['phone', PHONE, 'expedition'], ['desktop', DESKTOP, 'kingdom']]) {
  test(`Commander character on ${size}: the ${side}'s head at the bottom right, clear of the card, the minimap and the order box; the greeting once; each state`, async () => {
    const { d, page, press } = await commanderGame(device);
    try {
      // the head: the side's, shown, its file for its size at this pixel ratio
      await page.waitForFunction(() => endfall.commander().head?.shown);
      const h = await head(page);
      assert.deepEqual([h.side, h.shown], [side, true]);
      const img = await page.locator('#cmdPortrait img').evaluate(async (i) => { await i.decode().catch(() => {}); return { src: i.currentSrc, w: i.naturalWidth, failed: i.closest('.cmd-head').classList.contains('failed') }; });
      const px = size === 'phone' ? '56@2x' : '84';
      assert.match(img.src, new RegExp(`/commander/${side === 'kingdom' ? 'strategist' : 'cube'}-head-${px}\\.webp$`), JSON.stringify(img));
      assert.ok(img.w > 0 && !img.failed, 'the image loaded');
      const por = await page.locator('#cmdPortrait').boundingBox(), vw = await page.evaluate(() => innerWidth), vh = await page.evaluate(() => innerHeight);
      assert.equal(Math.round(por.width), size === 'phone' ? 56 : 84, 'its size');
      assert.ok(por.x + por.width > vw - 40 && por.y > vh / 3, `at the bottom right: ${JSON.stringify(por)} in ${vw} x ${vh}`);
      // the first game's greeting, in the browser's language (English here), the mic's one pulse; never in the history
      await page.locator('#cmdBubble.show').getByText(GREETING.en, { exact: true }).waitFor();
      await page.waitForFunction(() => window.__voice.micPulses === 1);
      assert.equal(await page.evaluate(() => localStorage.getItem('endfall.commanderGreeted')), '1', 'remembered on the device');
      await shoot(page, `${size}-character-greeting`);
      await press(page.locator('#cmdPortrait'));
      await page.locator('#cmdHistory').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#cmdHistory li').count(), 0, 'the greeting is not a line to look back at');
      await press(page.locator('#cmdPortrait'));
      // never over the command card, the minimap or the order box (open), on this screen
      await press(page.locator('#btnOrder')); await page.locator('#cmdText').waitFor();
      const boxes = await page.evaluate(() => Object.fromEntries(['cmdPortrait', 'cmdBubble', 'cmd', 'minimap', 'cmdForm'].map(id => {
        const r = document.getElementById(id)?.getBoundingClientRect();
        return [id, r && r.width ? { x: r.x, y: r.y, width: r.width, height: r.height } : null];
      })));
      for (const mine of ['cmdPortrait', 'cmdBubble']) for (const other of ['cmd', 'minimap', 'cmdForm']) {
        assert.ok(boxes[other], `${other} on screen`);
        assert.ok(!overlap(boxes[mine], boxes[other]), `${mine} ${JSON.stringify(boxes[mine])} over ${other} ${JSON.stringify(boxes[other])}`);
      }
      await shoot(page, `${size}-character-layout`);
      await page.locator('#cmdText').press('Escape');
      // the states: idle (the greeting's line over), listening (the mic open: brighter, leaning), speaking, a warning
      await page.waitForFunction(() => endfall.commander().head.state === 'idle', null, { timeout: 8000 });
      await shoot(page, `${size}-character-idle`, await headClip(page));
      await press(page.locator('#btnMic')); await live(page);
      await page.waitForFunction(() => endfall.commander().head.state === 'listening');
      assert.notEqual(await page.locator('#cmdPortrait .cmd-head').evaluate(e => getComputedStyle(e).transform), 'none', 'leaning toward the bubble');
      await page.waitForTimeout(500); // (the lean eased in)
      await shoot(page, `${size}-character-listening`, await headClip(page));
      await page.evaluate(() => {
        const V = window.__voice;
        V.server({ type: 'input_audio_buffer.speech_started' }); V.server({ type: 'input_audio_buffer.speech_stopped' });
        V.server({ type: 'response.created', response: { id: 'q1' } });
        V.server({ type: 'response.output_item.added', item: { type: 'message', id: 'm1' } });
        V.server({ type: 'response.output_text.delta', delta: 'Five per finished Data center.' });
        V.server({ type: 'response.done', response: { id: 'q1', status: 'completed' } });
      });
      await page.waitForFunction(() => endfall.commander().head.state === 'speaking');
      await shoot(page, `${size}-character-speaking`, await headClip(page));
      await page.waitForFunction(() => endfall.commander().head.state === 'listening', null, { timeout: 8000 });
      // a real attack on our base: the bubble's warning, the head's flash
      const core = await d.eval(() => { const c = endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq); return { x: c.x, y: c.y }; });
      await d.eval(([x, y]) => { for (let i = 0; i < 5; i++) endfall.engine.debugSpawn(1, 'knight', x + 70 + i * 22, y + 60); }, [core.x, core.y]);
      await page.waitForFunction(() => endfall.commander().head.state === 'warning', null, { timeout: 45000, polling: 'raf' });
      await shoot(page, `${size}-character-warning`, await headClip(page));
      assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
    } finally { await d.close(); }
  });
}

test('Commander character on a short landscape phone (568 x 320): the head steps aside while the order box is up, never under the chip or the box', async () => {
  const { page, press, d } = await commanderGame({ ...PHONE, viewport: { width: 568, height: 320 } });
  try {
    await page.waitForFunction(() => endfall.commander().head?.shown);
    await press(page.locator('#btnOrder')); await page.locator('#cmdText').waitFor();
    const r = await page.evaluate(() => {
      const box = (id) => { const e = document.getElementById(id), b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, seen: getComputedStyle(e).visibility !== 'hidden' && !!b.width }; };
      return { head: box('cmdPortrait'), chip: box('cmdChip'), form: box('cmdForm'), cmd: box('cmd'), minimap: box('minimap') };
    });
    for (const other of ['chip', 'form']) assert.ok(!r.head.seen || !overlap(r.head, r[other]), `the head ${JSON.stringify(r.head)} over the ${other} ${JSON.stringify(r[other])}`);
    for (const other of ['cmd', 'minimap']) assert.ok(!overlap(r.head, r[other]) || !r[other].seen, `the head over the ${other}`);
    await shoot(page, 'phone-se-character-order-box');
    await page.locator('#cmdText').press('Escape');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('cmdPortrait')).visibility === 'visible');
    await shoot(page, 'phone-se-character');
    assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
  } finally { await d.close(); }
});

test("Commander character in a narrow window's HUD band (a portrait phone, a narrow desktop window): the band where it was, the head over the map above it", async () => {
  for (const [name, device] of [['portrait', { ...PHONE, viewport: { width: 390, height: 844 } }], ['narrow', { ...DESKTOP, viewport: { width: 600, height: 800 } }]]) {
    const { page, d } = await commanderGame(device);
    try {
      await page.waitForFunction(() => endfall.commander().head?.shown);
      const r = await page.evaluate(() => {
        const box = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom }; };
        return { vw: innerWidth, vh: innerHeight, hud: box('hud'), cmd: box('cmd'), head: box('cmdPortrait'), minimap: box('minimap'), stage: box('stage'), pos: getComputedStyle(document.getElementById('hud')).position };
      });
      await shoot(page, `${name}-character`);
      assert.equal(r.pos, 'relative', `${name}: the band the head hangs from`);
      assert.ok(r.hud.right <= r.vw + 0.5 && r.cmd.right <= r.vw + 0.5, `${name}: the band and its card on screen: ${JSON.stringify({ hud: r.hud, cmd: r.cmd, vw: r.vw })}`);
      assert.ok(r.hud.y >= r.stage.bottom - 0.5, `${name}: the band under the map, not over it: ${JSON.stringify({ hud: r.hud, stage: r.stage })}`);
      for (const other of ['cmd', 'minimap']) assert.ok(!overlap(r.head, r[other]), `${name}: the head ${JSON.stringify(r.head)} over the ${other} ${JSON.stringify(r[other])}`);
      assert.ok(r.head.bottom <= r.stage.bottom - 4 && r.head.right <= r.stage.right - 4, `${name}: the head over the map, inside its frame and clear of its corner: ${JSON.stringify({ head: r.head, stage: r.stage, hud: r.hud })}`);
      assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
    } finally { await d.close(); }
  }
});

test("Commander character stays put whatever is selected: over the tallest the panels get, never on the minimap, the card, the console or the map's corner", async () => {
  for (const [name, device, band] of [['portrait', { ...PHONE, viewport: { width: 390, height: 844 } }, true], ['landscape', PHONE, false], ['desktop', { ...DESKTOP, viewport: { width: 1440, height: 900 } }, false]]) {
    const { d, page } = await commanderGame(device);
    try {
      await page.waitForFunction(() => endfall.commander().head?.shown);
      const look = () => page.evaluate(() => {
        const box = (id) => { const e = document.getElementById(id), b = e.getBoundingClientRect(); return b.width ? { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom } : null; };
        // (the top of the command card with three rows, from its own rows, gaps, padding and border: render.js cardTop)
        const cmd = document.getElementById('cmd'), cs = getComputedStyle(cmd), px = (v) => parseFloat(v) || 0, r = cmd.getBoundingClientRect();
        const card3 = r.bottom - (3 * px(cs.gridAutoRows) + 2 * px(cs.rowGap) + px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth));
        return { head: box('cmdPortrait'), minimap: box('minimap'), cmd: box('cmd'), info: box('info'), select: box('btnBox'), stage: box('stage'), hud: box('hud'), card3 };
      });
      const seen = [];
      const check = async (what) => {
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); // (the HUD drawn for it)
        const r = await look();
        seen.push([what, r]);
        for (const other of ['minimap', 'cmd', 'info', 'select']) assert.ok(!overlap(r.head, r[other]), `${name}, ${what}: the head ${JSON.stringify(r.head)} over the ${other} ${JSON.stringify(r[other])}`);
        if (band) assert.ok(r.head.right <= r.stage.right - 4 && r.head.bottom <= r.stage.bottom - 4, `${name}, ${what}: over the map, inside its frame and clear of its corner: ${JSON.stringify({ head: r.head, stage: r.stage })}`);
        else if (r.cmd) assert.ok(r.head.bottom <= r.card3 - 4, `${name}, ${what}: over a three-row card's top: ${JSON.stringify({ head: r.head, card3: r.card3 })}`);
      };
      await check('nothing selected');
      const hq = await d.eval(() => endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq).id);
      await d.clickEntity(hq); await page.locator('#cmd button').first().waitFor();
      await check('the headquarters');
      const worker = await d.eval(() => endfall.G.units.find(u => u.team === endfall.G.me && u.d.worker).id);
      for (let i = 0; i < 10 && !(await d.selection()).some(e => e.id === worker); i++) { await d.clickEntity(worker); await d.skip(0.5); }
      await check('a worker');
      await d.pressCard('Build');
      await check('its Build page');
      if (band) assert.ok(seen.some(([, r]) => r.info) && seen.some(([, r]) => !r.info), `${name}: the band with its console's row and without`);
      const [[, first], ...rest] = seen;
      for (const [what, r] of rest) for (const k of ['x', 'y']) assert.ok(Math.abs(r.head[k] - first.head[k]) < 0.5, `${name}: the head where it was with nothing selected, with ${what}: ${JSON.stringify({ before: first.head, now: r.head, hud: [first.hud, r.hud] })}`);
      await shoot(page, `${name}-character-stays`);
      assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
    } finally { await d.close(); }
  }
});

test("Commander character: the greeting in Romanian for a Romanian browser, and never on the device's next game", async () => {
  const { d, page } = await commanderGame(DESKTOP, { locale: 'ro-RO' });
  try {
    await page.locator('#cmdBubble.show').getByText(GREETING.ro, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__voice.micPulses), 1);
    // the next game on this device: the page again, a new game, the commander on and voice offered, no greeting
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    if (!(await page.locator('#menuSolo').isVisible())) await openBoard(page);
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    await page.evaluate(() => endfall.engine.disableAi());
    await page.waitForFunction(() => endfall.commander().ready && endfall.commander().voice?.offered, null, { timeout: 20000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('#cmdBubble.show').count(), 0, 'no greeting');
    assert.equal(await page.evaluate(() => window.__voice.micPulses), 0, 'no pulse');
    assert.equal(await page.evaluate(() => endfall.commander().head.shown), true, 'the head is there all the same');
  } finally { await d.close(); }
});

test("Commander character: each side's cursor drawn at the pixel ratio, a ground ring at its click; shot on grass and on sand at 1x and 2x", async () => {
  for (const [side, race] of [['kingdom', 'humans'], ['expedition', 'vael']]) {
    for (const dpr of [1, 2]) {
      const { d, page, press } = await commanderGame({ ...DESKTOP, deviceScaleFactor: dpr }, { race });
      try {
        // at work: the side's cursor, its canvas at the pixel ratio, a ground ring where it clicks
        await page.waitForFunction((s) => { const p = endfall.commander().play; return p?.cursor && p.side === s; }, side, { timeout: 30000 });
        assert.equal(await page.locator('.cmd-cursor canvas').evaluate(c => c.width), 56 * dpr, 'drawn at the pixel ratio');
        await page.waitForFunction(() => endfall.commander().play?.ring, null, { timeout: 30000, polling: 'raf' });
        const ring = await page.locator('.cmd-ring').evaluate(e => getComputedStyle(e).borderTopColor);
        assert.equal(ring, side === 'kingdom' ? 'rgb(255, 216, 102)' : 'rgb(69, 248, 252)', 'the ring in the side\'s light');
        // a scene for the shots: the player takes control (the commander gives no more orders), the cursor set down
        await press(page.locator('#cmdChip'));
        await page.locator('#cmdChip').getByText('You drive').waitFor();
        await page.waitForTimeout(400); // (the HUD's pace has seen it: the commander's cursor let go, then set down here)
        const hq = await d.eval(() => { const h = endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq); return { x: h.x, y: h.y, h: h.h * 32 }; });
        // (the base's sand just under the headquarters; the grass round it, in sight)
        for (const [ground, at] of [['sand', { x: hq.x + 6, y: hq.y + hq.h / 2 + 18 }], ['grass', { x: hq.x - 44, y: hq.y + hq.h / 2 + 74 }]]) {
          await d.centerOn(at.x, at.y);
          await d.eval(([x, y]) => endfall.commanderPin(x, y), [at.x, at.y]);
          // (drawn there by the game's frames: a slow machine's software rendering gives few)
          await page.waitForFunction(() => !document.querySelector('.cmd-cursor').hidden, null, { timeout: 20000 });
          await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
          const c = await page.locator('.cmd-cursor').boundingBox();
          assert.ok(c, 'the cursor shown');
          await shoot(page, `cursor-${side}-${ground}-${dpr}x`, { x: c.x - 32, y: c.y - 32, width: c.width + 64, height: c.height + 64 });
        }
        assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
      } finally { await d.close(); }
    }
  }
});
