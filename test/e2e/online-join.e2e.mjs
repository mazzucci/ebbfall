// Enter PLAY A FRIEND's live rooms through the menu, check its setup frame, and edit the name the relay will use.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { test, start, stop, browserContext, baseUrl, DESKTOP, PHONE, benign } from './harness.mjs';

before(start);
after(stop);

for (const [label, device] of [
  ['desktop', DESKTOP], ['landscape phone', PHONE], ['portrait phone', { ...PHONE, viewport: { width: 390, height: 844 } }],
]) {
  test(`${label}: Play with friends shares the Simple frame and remembers the name`, async () => {
    const ctx = await browserContext(device), page = await ctx.newPage();
    const press = sel => device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click();
    const errors = [];
    page.on('pageerror', error => benign(error.message) || errors.push(error.message));
    try {
      await page.goto(baseUrl(), { waitUntil: 'networkidle' });
      await press('#btnSolo');
      const back = await page.locator('#btnBasicBack').boundingBox();
      const title = await page.locator('#basicTitle').boundingBox();
      await press('#btnBasicBack');
      await press('#btnOnline'); await press('#btnLive');
      const online = await page.locator('#btnOnlineBack').boundingBox();
      // (plain flow, nothing sized to the screen: the same left edge and size; its height on screen follows the page)
      assert.deepEqual([online.x, online.width, online.height].map(Math.round), [back.x, back.width, back.height].map(Math.round), 'Back the same button at the same left edge');
      const heading = await page.getByRole('heading', { name: 'Play with friends' }).boundingBox();
      assert.deepEqual([heading.x, heading.y, heading.width], [title.x, title.y, title.width]);
      assert.equal(await page.locator('#onlineJoin .brand').innerText(), 'Ebbfall');
      const sections = page.locator('#onlineJoin section');
      assert.deepEqual(await sections.locator('h3').allTextContents(), ['Start a room', 'Got a code?']);
      assert.deepEqual(await sections.locator('p').allTextContents(), [
        'Get a link to send to friends. You choose the map and teams.', "Type the six letters from your friend's link.",
      ]);
      const [create, join] = await sections.evaluateAll(nodes => nodes.map(e => e.getBoundingClientRect().toJSON()));
      if (device.viewport.width < device.viewport.height) assert.ok(join.top >= create.bottom && join.left === create.left);
      else assert.ok(join.left >= create.right && join.top === create.top);

      const name = page.getByLabel('Your name (others see it)', { exact: true });
      assert.equal(await name.inputValue(), '');
      assert.equal(await name.getAttribute('maxlength'), '16');
      assert.equal(await name.evaluate(e => getComputedStyle(e).fontSize), '16px');
      assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
      await press('#onlineName');
      await name.fill('  Rook  ');
      await press('#btnOnlineBack');
      assert.equal(await page.evaluate(() => localStorage.getItem('endfall.name')), 'Rook');
      assert.ok(await page.locator('#menuFriend').isVisible(), 'BACK: PLAY A FRIEND\'s page, the lobby came from');
      assert.equal(await page.locator('#friendName').inputValue(), 'Rook', 'one name: the page shows the lobby\'s');
      await press('#btnLive');
      assert.equal(await name.inputValue(), 'Rook');
      assert.equal(await page.locator('#btnNewRoom').getAttribute('aria-disabled'), null);
      const createButton = page.getByRole('button', { name: 'Create room' });
      assert.equal((await createButton.boundingBox()).width, 150);
      assert.equal(await createButton.evaluate(b => getComputedStyle(b).backgroundColor), 'rgb(245, 165, 36)');
      for (const id of ['btnNewRoom', 'btnJoinRoom', 'btnOnlineBack']) {
        assert.equal(await page.locator('#' + id).evaluate(e => getComputedStyle(e).fontSize), '14px');
      }
      await name.fill('');
      await press('#btnOnlineBack');
      await press('#btnLive');
      assert.equal(await name.inputValue(), '');
      assert.equal(await page.locator('#btnNewRoom').getAttribute('aria-disabled'), 'true');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
}

test('phone: the page lets the keyboard scroll to the name until focus leaves it', async () => {
  const ctx = await browserContext(PHONE), page = await ctx.newPage();
  try {
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.locator('#btnOnline').tap(); await page.locator('#btnLive').tap();
    const name = page.locator('#onlineName');
    await name.tap();
    assert.ok(await name.evaluate(e => e === document.activeElement));
    // Stand in for a keyboard that scrolled the document to the focused field.
    await page.evaluate(() => {
      const tall = document.createElement('div');
      tall.style.cssText = 'position:absolute;top:0;left:0;height:3000px;width:1px';
      document.documentElement.appendChild(tall);
      scrollTo(0, 120); visualViewport.dispatchEvent(new Event('resize')); dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), 120);
    await name.fill('Pip');
    await name.press('Tab');
    await page.waitForFunction(() => scrollY === 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('endfall.name')), 'Pip');
  } finally { await ctx.close(); }
});
