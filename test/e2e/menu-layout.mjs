// Measure the controls the player sees. The final action before Back to game can have a row of its own.
import assert from 'node:assert/strict';
import { MAPS } from '../../src/client/maps.js';
import { PHONE, DESKTOP } from './harness.mjs';

// Exercise both setup pages at the four-column board breakpoint and with both preview sizes.
export const setupDevices = [
  PHONE,
  ...[[667, 375], [568, 320], [540, 320], [480, 320], [390, 844], [412, 915]]
    .map(([width, height]) => ({ ...PHONE, viewport: { width, height } })),
  { ...DESKTOP, viewport: { width: 1024, height: 512 } },
  DESKTOP,
];

export async function pauseLayout(page, expected) {
  const grid = page.locator('#pause .pausegrid');
  const buttons = grid.locator('button:visible');
  assert.deepEqual(await buttons.evaluateAll(bs => bs.map(b => b.id)), expected);
  const bounds = await grid.boundingBox();
  const gap = await grid.evaluate(el => parseFloat(getComputedStyle(el).gap));
  const boxes = await buttons.evaluateAll(bs => bs.map(b => b.getBoundingClientRect().toJSON()));
  const near = (actual, want, what) => assert.ok(Math.abs(actual - want) <= 1, `${what}: ${actual}, expected ${want}`);
  const actions = boxes.slice(0, -1);
  let top = bounds.y;
  for (let i = 0; i < actions.length; i += 2) {
    const left = actions[i], right = actions[i + 1];
    near(left.x, bounds.x, 'left edge');
    near(left.y, top, 'next row');
    if (right) {
      near(right.y, top, 'paired actions on one line');
      near(right.x, left.right + gap, 'only the gutter between actions');
      near(right.width, left.width, 'equal columns');
    }
    near((right || left).right, bounds.x + bounds.width, 'filled row');
    top = left.bottom + gap;
  }
  const resume = grid.locator('#btnResume');
  // A mouse may already be over the button when the card opens. Both menu golds are intentional.
  assert.ok(await resume.evaluate(b => ['rgb(245, 165, 36)', 'rgb(255, 210, 122)'].includes(getComputedStyle(b).backgroundColor)));
  const back = boxes.at(-1);
  near(back.x, bounds.x, 'Back at the left edge');
  near(back.y, top, 'Back below the actions');
  near(back.width, bounds.width, 'Back across the card');
  near(back.bottom, bounds.y + bounds.height, 'Back at the bottom');
  assert.ok(boxes.every(b => b.height >= 44 && Math.abs(b.height - back.height) <= 1), 'equal finger-high rows');
}

export async function landingRow(page) {
  const row = page.locator('#menuHome .row');
  const buttons = row.locator('button:visible');
  const ids = ['btnTutorial', 'btnOptions', 'btnInstall'];
  assert.deepEqual(await buttons.evaluateAll(bs => bs.map(b => b.id)), ids);
  const gap = await row.evaluate(el => parseFloat(getComputedStyle(el).columnGap));
  const boxes = await buttons.evaluateAll(bs => bs.map(b => b.getBoundingClientRect().toJSON()));
  for (let i = 1; i < boxes.length; i++) {
    assert.equal(boxes[i].y, boxes[0].y, 'one line');
    assert.ok(Math.abs(boxes[i].left - boxes[i - 1].right - gap) <= 1, 'only the gutter between buttons');
  }
}

/** Pick every offered map in a real setup. Read the rendered pixels at the sim's
 * terrain tiles, so changing just the title or showing an empty canvas fails. */
export async function checkMapPreviews(page, online, desktop) {
  const picker = page.locator(online ? '#onlineMapSel' : '#mapSel');
  const canvas = page.locator(online ? '#onlinePreview' : '#mapPreview');
  const play = page.locator(online ? '#btnOnlineReady' : '#btnStart');
  const back = page.locator(online ? '#btnOnlineBack' : '#btnSoloBack');
  const setup = page.locator(online ? '.onlinePages' : '#menuSolo');
  const card = page.locator(online ? '#online .card.menu' : '#start .card.menu');
  const pictures = new Set();
  for (const m of MAPS) {
    await picker.selectOption(String(m.id));
    const title = m.random ? 'A new map every time' : m.name;
    await page.waitForFunction(([id, title, size]) => {
      const c = document.getElementById(id);
      return c.title === title && c.width === size;
    }, [await canvas.getAttribute('id'), title, m.size]);
    const colors = await canvas.evaluate((c, m) => {
      const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const rgb = i => (pixels[4*i] << 16) | (pixels[4*i+1] << 8) | pixels[4*i+2];
      if (m.random) return [...new Set(Array.from({ length: c.width * c.height }, (_, i) => rgb(i)))];
      const tiles = endfall.engine.mapPreview(m.seed, m.kind, m.size);
      // Interior pixels of each footprint/terrain type avoid anti-aliasing at the rims of starts.
      const interiors = new Map();
      for (let i = c.width; i < tiles.length; i++) {
        const t = tiles[i];
        if (t === 2 || (tiles[i-1] === t && tiles[i-c.width] === t && tiles[i+1] === t && tiles[i+c.width] === t))
          interiors.set(t, rgb(i));
      }
      return Object.fromEntries(interiors);
    }, m);
    if (m.random) {
      assert.ok(colors.length > 1 && !colors.includes(0xffe181), 'generic illustration without mines');
    } else {
      for (const t of [0, 1, 2, 4]) assert.ok(t in colors, m.name + ' has ground, rock, mines and starts');
      assert.equal(new Set(Object.values(colors)).size, Object.keys(colors).length, m.name + ' terrain types and landmarks are distinguishable');
      const picture = await canvas.evaluate(c => c.toDataURL());
      assert.ok(!pictures.has(picture), m.name + ' has its own layout'); pictures.add(picture);
    }
    const bounds = await canvas.boundingBox();
    assert.ok(Math.round(bounds.width) >= (desktop ? 256 : 160), 'full-size preview');
    assert.equal(Math.round(bounds.height), Math.round(bounds.width), 'square preview');
    assert.equal(Math.round((await back.boundingBox()).x), Math.round((await setup.boundingBox()).x), 'Back at the page’s left edge');
    for (const loc of [canvas, picker, back, play]) {
      assert.ok(await loc.evaluate(el => {
        const r = el.getBoundingClientRect();
        const corner = document.getElementById('corner').getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
          (r.right <= corner.left || r.left >= corner.right || r.top >= corner.bottom || r.bottom <= corner.top) &&
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), m.name + ' preview, picker, Back and start action on screen');
    }
    assert.ok(await card.evaluate(c => c.scrollWidth <= c.clientWidth + 1 && c.scrollHeight <= c.clientHeight + 1),
      `${m.name} at ${page.viewportSize().width}×${page.viewportSize().height}: no setup overflow`);
  }
}
