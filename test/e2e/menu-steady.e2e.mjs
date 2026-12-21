// The menu pages hold still. On upright Android phones near the edge of fitting (360 and 384 px wide), single player's
// side cards kept flipping the menu's `tall` class (corner.js) a hundred times a second: the room it makes for the
// corner narrowed the cards, their pictures got shorter, the page fit, `tall` went, and round again (Nov 28).
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { test, start, stop, browserContext, baseUrl, PHONE } from './harness.mjs';

before(start);
after(stop);

/** How often the page's `tall` changes over `ms`, sampled every frame. */
const flips = (page, ms, at = '#start') => page.evaluate(([ms, at]) => new Promise((done) => {
  const card = document.querySelector(`${at} .card.menu`);
  let last = card.classList.contains('tall'), n = 0;
  const t0 = performance.now();
  const tick = () => {
    const now = card.classList.contains('tall');
    if (now !== last) { n++; last = now; }
    if (performance.now() - t0 < ms) requestAnimationFrame(tick); else done(n);
  };
  requestAnimationFrame(tick);
}), [ms, at]);

test('the menu pages hold still on upright phones near the edge of fitting: no flipping of the room for the corner', { timeout: 240000 }, async () => {
  for (const [w, h] of [[360, 724], [360, 760], [384, 760], [384, 800], [384, 832]]) {
    const ctx = await browserContext({ ...PHONE, viewport: { width: w, height: h }, deviceScaleFactor: 2.625, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    try {
      await page.goto(baseUrl(), { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !!window.endfall);
      for (const [taps, at, card] of [[['#btnSolo'], 'Simple', '#start'], [['#btnCustomize'], 'Advanced', '#start'], [['#btnSoloBack', '#btnBasicBack', '#btnOnline', '#btnLive'], 'Play with friends', '#online']]) {
        for (const sel of taps) await page.locator(sel).tap();
        if (card === '#start') {
          const row = page.locator(at === 'Simple' ? '#menuBasic .basicFooter' : '#menuSolo > .row');
          const boxes = await row.locator('button').evaluateAll(bs => bs.filter(b => !b.hidden).map(b => b.getBoundingClientRect().toJSON())); // (SEND NOW: Send a challenge's only)
          const center = b => b.y + b.height / 2;
          assert.ok(boxes.every(b => Math.abs(center(b) - center(boxes[0])) <= 1 && b.left >= 0 && b.right <= w), `${w}x${h}, ${at}: one row on screen`);
        }
        await page.waitForTimeout(300);
        assert.ok(await flips(page, 1000, card) <= 1, `${w}x${h}, ${at}: the page holds still`);
      }
    } finally { await ctx.close(); }
  }
});
