import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { test, start, stop, PHONE, baseUrl, browserContext, winGame } from './harness.mjs';

before(start);
after(stop);

test('private setup enrolls by fingerprint, one solo victory uploads, and Turn off forgets the device', async () => {
  const ctx = await browserContext({ ...PHONE, serviceWorkers: 'block' });
  try {
    await ctx.addInitScript(() => { window.__ebbfallTestTraining = true; });
    const hashes = [], uploads = [];
    await ctx.route('**/api/training/enroll', async route => {
      const req = route.request(), body = req.postDataJSON();
      assert.equal(req.method(), 'POST');
      assert.deepEqual(Object.keys(body), ['hash']);
      const headers = await req.allHeaders();
      assert.equal(headers.authorization, undefined);
      assert.equal(headers.origin, new URL(baseUrl()).origin);
      assert.match(body.hash, /^[a-f0-9]{64}$/);
      hashes.push(body.hash);
      await route.fulfill({ status: 204 });
    });
    await ctx.route('**/api/training/games', async route => {
      const req = route.request(), auth = (await req.allHeaders()).authorization || '';
      assert.ok(/^Bearer [0-9a-f]{64}$/.test(auth));
      assert.equal(createHash('sha256').update(Buffer.from(auth.slice(7), 'hex')).digest('hex'), hashes[0]);
      uploads.push(JSON.parse(gunzipSync(req.postDataBuffer())));
      await route.fulfill({ status: 204 });
    });
    const page = await ctx.newPage();
    const setup = async () => {
      await page.goto(baseUrl() + '?training=setup');
      const dialog = page.getByRole('dialog', { name: 'Training recording' });
      await dialog.waitFor();
      assert.equal(await dialog.locator('p').textContent(),
        `Training recording is on for this device. Fingerprint: ${hashes[0].slice(0, 8)}-${hashes[0].slice(8, 16)}`);
      return dialog;
    };
    const dialog = await setup();
    await dialog.getByRole('button', { name: 'Close' }).tap();
    await page.locator('#btnSolo').tap();
    await page.locator('#btnBasicPlay').tap();
    await page.waitForFunction(() => window.endfall?.G.units.length && document.getElementById('start').hidden);
    const received = page.waitForResponse(r => r.url() === baseUrl() + 'api/training/games');
    await winGame(page);
    await received;
    assert.equal(await page.locator('#result').textContent(), 'VICTORY');
    assert.equal(uploads[0].result, 'won');
    assert.equal(uploads[0].input, 'touch');
    assert.ok(uploads[0].ticks > 0);
    await page.waitForFunction(() => !localStorage.getItem('endfall.training.queue'));
    await (await setup()).getByRole('button', { name: 'Turn off' }).tap();
    assert.deepEqual(await page.evaluate(() => ['key', 'queue'].map(k => localStorage.getItem('endfall.training.' + k))), [null, null]);
    assert.deepEqual(hashes, [hashes[0], hashes[0]], 'reopening setup retained the device');
    assert.equal(uploads.length, 1);
  } finally { await ctx.close(); }
});
