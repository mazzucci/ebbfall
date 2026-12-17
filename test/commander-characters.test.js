// The commander's characters (src/client/commander/characters.js, cursor-art.js): the manifest the final art drops into
// (a head per side, its size, its glow point inside it), the first game's greeting in the player's language, the
// head's state (a warning over speaking over listening), and the cursors drawn in code at the device's pixel ratio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CHARACTERS, characterFor, glowBox, srcsetFor, srcFor, GREETING, greetingFor, headState, speakMs, WARN_FLASH_MS } from '../src/client/commander/characters.js';
import { CURSOR_PX, CLICK_MS, fit, paintCursor } from '../src/client/commander/cursor-art.js';

test('the manifest: a head per side, its files at each size shown and at 2x (all in public/), its glow point, its light', () => {
  assert.deepEqual(Object.keys(CHARACTERS).sort(), ['expedition', 'kingdom']);
  assert.equal(CHARACTERS.kingdom.id, 'k2-strategist'); assert.equal(CHARACTERS.expedition.id, 'e3-cube');
  for (const [side, c] of Object.entries(CHARACTERS)) {
    const h = c.head;
    assert.match(h.file, /^commander\/[\w-]+$/, `${side}: under the site's commander/`);
    assert.deepEqual(h.sizes, [56, 84], `${side}: the sizes it is shown at`);
    for (const px of h.sizes) for (const f of [`${h.file}-${px}.webp`, `${h.file}-${px}@2x.webp`]) {
      assert.ok(existsSync(new URL(`../public/${f}`, import.meta.url)), `${side}: public/${f}`);
    }
    const g = h.glow, [l, t, r, b] = g.box;
    assert.ok(g.x > 0 && g.x < 1 && g.y > 0 && g.y < 1 && g.r > 0 && g.r < 0.5, `${side}: the glow point as shares of the side`);
    assert.ok(l < g.x && g.x < r && t < g.y && g.y < b, `${side}: its centre inside its box`);
    for (const k of ['core', 'body']) assert.match(c.light[k], /^#[0-9a-f]{6}$/i, `${side}: light ${k}`);
    assert.match(c.light.glow, /^rgba\(/);
    assert.equal(Object.keys(c).includes('cursor'), false, `${side}: no cursor art (the cursors are drawn in code)`);
  }
  // (measured on the final art: glow-points.json)
  assert.deepEqual([CHARACTERS.kingdom.head.glow.x, CHARACTERS.kingdom.head.glow.y], [0.8814, 0.5461], 'the crystal');
  assert.deepEqual([CHARACTERS.expedition.head.glow.x, CHARACTERS.expedition.head.glow.y], [0.4355, 0.6282], 'the lens');
  assert.equal(characterFor('expedition'), CHARACTERS.expedition);
  assert.equal(characterFor('nobody'), CHARACTERS.kingdom, 'anything else: the Kingdom\'s');
  assert.equal(srcsetFor(CHARACTERS.expedition.head, '/'), '/commander/cube-head-56.webp 56w, /commander/cube-head-56@2x.webp 112w, /commander/cube-head-84.webp 84w, /commander/cube-head-84@2x.webp 168w');
  assert.equal(srcFor(CHARACTERS.kingdom.head, '/x/'), '/x/commander/strategist-head-56.webp');
  const near = (a, b) => Object.keys(b).every(k => Math.abs(a[k] - b[k]) < 1e-9);
  assert.ok(near(glowBox({ glow: { x: 0.5, y: 0.25, r: 0.1, box: [0.4, 0.1, 0.6, 0.4] } }), { left: 50, top: 25, width: 20, height: 30 }), 'the lit shape\'s box, centred on the light');
  assert.ok(near(glowBox({ glow: { x: 0.5, y: 0.5, r: 0.1 } }), { left: 50, top: 50, width: 20, height: 20 }), 'no box: the circle');
});

test("the greeting in the player's language: Romanian where the browser's first language is, else English", () => {
  assert.equal(greetingFor(['ro-RO', 'en']), GREETING.ro);
  assert.equal(greetingFor(['ro']), GREETING.ro);
  assert.equal(greetingFor(['en-US', 'ro']), GREETING.en, 'the first language decides');
  assert.equal(greetingFor(['roh']), GREETING.en, 'Romansh is not Romanian');
  assert.equal(greetingFor([]), GREETING.en);
  assert.equal(GREETING.en, 'Tap the mic and give me your orders');
});

test("the head's state: a warning's flash, then speaking, then listening, else idle; speaking as long as the line", () => {
  const now = 1000;
  assert.equal(headState({}, now), 'idle');
  assert.equal(headState({ listening: true }, now), 'listening');
  assert.equal(headState({ listening: true, speakUntil: now + 1 }, now), 'speaking');
  assert.equal(headState({ listening: true, speakUntil: now + 1, warnUntil: now + 1 }, now), 'warning');
  assert.equal(headState({ speakUntil: now, warnUntil: now }, now), 'idle', 'past both');
  assert.ok(speakMs('On it.') >= 900 && speakMs('x'.repeat(500)) === 4000);
  assert.ok(WARN_FLASH_MS > 0 && WARN_FLASH_MS < 1500);
});

/** A 2D context that records what is drawn. */
function fakeCanvas() {
  const calls = [];
  const ctx = new Proxy({ calls }, {
    get: (o, k) => (k in o ? o[k] : (...a) => { calls.push([k, ...a]); }),
    set: (o, k, v) => { calls.push([`=${String(k)}`, v]); return true; },
  });
  return { width: 0, height: 0, getContext: () => ctx, ctx, calls };
}

test('the cursors: drawn at the pixel ratio (crisp at 1x and 2x), the hot spot at the centre, each in its light', () => {
  for (const dpr of [1, 2, 3]) {
    const cv = fakeCanvas(), ctx = fit(cv, dpr);
    assert.equal(cv.width, CURSOR_PX * dpr); assert.equal(cv.height, CURSOR_PX * dpr);
    assert.deepEqual(cv.calls.find(c => c[0] === 'setTransform'), ['setTransform', dpr, 0, 0, dpr, 0, 0]);
    for (const side of ['kingdom', 'expedition']) {
      for (const o of [{ t: 0 }, { t: 400, moving: true }, { t: 900, press: CLICK_MS / 2 }]) paintCursor(ctx, side, o);
    }
  }
  const k = fakeCanvas(), e = fakeCanvas();
  paintCursor(fit(k, 1), 'kingdom', { t: 100 }); paintCursor(fit(e, 1), 'expedition', { t: 100 });
  const fills = (c) => c.calls.filter(x => x[0] === '=fillStyle' || x[0] === '=strokeStyle').map(x => x[1]);
  assert.ok(fills(k).includes('#ffd866') && fills(k).includes('#fffbe6') && !fills(k).includes('#45f8fc'), 'the Kingdom: gold');
  assert.ok(fills(e).includes('#45f8fc') && fills(e).includes('#d6ffff') && !fills(e).includes('#ffd866'), 'the Expedition: cyan');
  assert.ok(fills(k).some(s => /rgba\(8, 11, 16/.test(s)) && fills(e).some(s => /rgba\(8, 11, 16/.test(s)), 'a dark outline under each: readable on grass and sand');
  // (the Expedition's core at the hot spot, the canvas's centre)
  assert.ok(e.calls.some(c => c[0] === 'arc' && c[1] === CURSOR_PX / 2 && c[2] === CURSOR_PX / 2 && c[3] === 2), 'the core dot at the centre');
  // (the ring 18 to 24 px across while it moves)
  const radii = [];
  for (let t = 0; t < 2000; t += 37) { const c = fakeCanvas(); paintCursor(fit(c, 1), 'expedition', { t, moving: true }); radii.push(...c.calls.filter(x => x[0] === 'arc' && x[3] > 4).map(x => x[3])); }
  assert.ok(Math.min(...radii) >= 9 && Math.max(...radii) <= 12 && Math.max(...radii) - Math.min(...radii) > 2.5, `pulsing: ${Math.min(...radii)} to ${Math.max(...radii)}`);
  // (a click: the ripple's ring wider than the resting one)
  const rings = (o) => { const c = fakeCanvas(); paintCursor(fit(c, 1), 'expedition', o); return c.calls.filter(x => x[0] === 'arc').map(x => x[3]); };
  assert.ok(Math.max(...rings({ t: 0, press: CLICK_MS * 0.8 })) > Math.max(...rings({ t: 0 })) + 5, 'the ripple outward');
});
