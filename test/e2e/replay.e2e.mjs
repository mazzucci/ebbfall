// A local trace through the same static /replay address served on ebbfall.com.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, start, stop, browserContext, baseUrl, PHONE, benign } from './harness.mjs';

const fixture = fileURLToPath(new URL('../fixtures/sparring-hard.jsonl', import.meta.url));
const [match, ...decisions] = readFileSync(fixture, 'utf8').trim().split('\n').map(JSON.parse);
before(start);
after(stop);

test('a local sparring log plays to its recorded result at 8×', { timeout: 300000 }, async () => {
  const ctx = await browserContext(), page = await ctx.newPage();
  const errors = [], sends = [];
  page.on('pageerror', e => benign(e.message) || errors.push(e.message));
  page.on('request', r => { if (r.postData() !== null) sends.push(r.url()); });
  try {
    await page.goto(baseUrl() + 'replay');
    await page.getByLabel('Open a sparring log', { exact: false }).setInputFiles(fixture);
    const rows = page.locator('#timeline button');
    await rows.first().waitFor({ timeout: 60000 });
    assert.equal(await rows.count(), decisions.length);
    assert.match(await rows.first().textContent(), /00:00/);
    assert.ok((await rows.first().textContent()).includes(decisions[0].order.fields));
    assert.ok((await rows.first().textContent()).includes(decisions[0].reason));
    assert.equal(await rows.first().getAttribute('aria-current'), 'step');
    assert.equal(await page.locator('#fog').isChecked(), false);
    await page.getByLabel('Agent’s view').check();
    await page.getByLabel('Speed').selectOption('8');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#timeline button')[1].hasAttribute('aria-current'));
    await page.getByRole('button', { name: 'Pause' }).click();
    const paused = await page.locator('#clock').textContent();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('#clock').textContent(), paused);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    // (the fixture's game runs to 8:44 since Dec 5, Hard's Vanguard and Archer company taking their natural at 9:00 on 96
    // (8:32 from Dec 2, the honest income bonus; 18:32 from step 3b): about 65 s at 8× on a headless desktop)
    await page.getByText('Recorded result', { exact: false }).waitFor({ timeout: 220000 });
    assert.match(await page.locator('#result').textContent(), /Defeat at 08:44\. Final state hash matches/);
    assert.equal(await rows.last().getAttribute('aria-current'), 'step');
    await rows.nth(1).click();
    await page.waitForFunction(() => document.querySelector('#clock').textContent.startsWith('00:30'));
    assert.equal(await rows.nth(1).getAttribute('aria-current'), 'step');
    assert.ok(await page.locator('#result').isHidden());
    assert.deepEqual(errors, []);
    assert.deepEqual(sends, []);
  } finally { await ctx.close(); }
});

test('a dropped version-mismatched trace can seek and finish with a hash warning', { engines: true, timeout: 300000 }, async () => {
  const ctx = await browserContext(PHONE), page = await ctx.newPage();
  try {
    await page.goto(baseUrl() + 'replay');
    const text = [{ ...match, build_id: 'another-build', state_hash: match.state_hash + 1 }, ...decisions].map(x => JSON.stringify(x)).join('\n');
    await page.locator('#drop').evaluate((drop, contents) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([contents], 'older.jsonl', { type: 'application/x-ndjson' }));
      drop.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
    }, text);
    await page.getByText('This game was recorded on another version; the replay may differ').waitFor({ timeout: 60000 });
    const stage = await page.locator('#stage').boundingBox(), list = await page.locator('#timeline').boundingBox();
    assert.ok(list.y >= stage.y + stage.height, 'timeline below the battlefield on a phone');
    assert.ok(await page.locator('#result').isHidden());
    await page.locator('#timeline button').last().click();
    // (a jump replays from the start: to 8:30, its last decision since Dec 2, the honest income bonus, takes about 25 s on a
    // headless phone)
    await page.waitForFunction(() => document.querySelector('#clock').textContent.startsWith('08:30'), null, { timeout: 90000 });
    await page.getByLabel('Speed').selectOption('8');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    // (from 8:30 to the game's end at 8:44, since Dec 5)
    await page.getByText(/Final state hash differs/).waitFor({ timeout: 180000 });
    assert.match(await page.locator('#result').textContent(), /Defeat at 08:44/);
  } finally { await ctx.close(); }
});
