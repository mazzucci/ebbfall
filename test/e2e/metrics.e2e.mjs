import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { test, start, stop, PHONE, baseUrl, browserContext, winGame } from './harness.mjs';

before(start);
after(stop);

test('anonymous counts: webdriver stays quiet; OPTIONS and a test-only override control real beacons', async () => {
  const ctx = await browserContext({ ...PHONE, serviceWorkers: 'block' });
  const events = [];
  await ctx.route('**/m', async route => {
    const req = route.request();
    events.push({ method: req.method(), url: req.url(), referrer: req.headers().referer, body: JSON.parse(req.postData()) });
    await route.fulfill({ status: 204 });
  });
  try {
    const page = await ctx.newPage();
    const open = async () => {
      await page.goto(baseUrl() + '?from=ci&__ebbfallTestCounters=true', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    };
    const play = async () => {
      await page.locator('#btnTutorial').tap();
      await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
      await winGame(page);
      await page.waitForLoadState('networkidle');
    };
    await open();
    assert.ok(await page.evaluate(() => navigator.webdriver));
    await play();
    assert.deepEqual(events, [], 'a URL cannot enable webdriver beacons');

    await ctx.addInitScript(() => { window.__ebbfallTestCounters = true; });
    await open();
    await page.locator('#btnOptions').tap();
    const choice = mode => page.locator(`[data-k="counts:${mode}"]`);
    assert.equal(await choice('on').getAttribute('aria-checked'), 'true');
    await choice('off').tap();
    await open();
    await page.locator('#btnOptions').tap();
    assert.equal(await choice('off').getAttribute('aria-checked'), 'true');
    await page.locator('#btnOptionsClose').tap();
    await play();
    assert.deepEqual(events, [], 'OFF survives a reload and silences both beacons');

    await open();
    await page.locator('#btnOptions').tap();
    await choice('on').tap(); await page.locator('#btnOptionsClose').tap();
    const received = kind => page.waitForResponse(r => r.url() === baseUrl() + 'm' && r.request().postDataJSON().event === kind);
    await Promise.all([received('start'), received('end'), play()]);
    assert.deepEqual(events.map(e => [e.method, e.url, e.body.event]), ['start', 'end'].map(k => ['POST', baseUrl() + 'm', k]));
    assert.ok(events.every(e => !e.referrer || e.referrer === baseUrl()), 'no game URL parameters in beacon headers');
    assert.deepEqual([events[0].body.mode, events[0].body.source, events[1].body.result], ['tutorial', 'ci', 'won']);
  } finally { await ctx.close(); }
});
