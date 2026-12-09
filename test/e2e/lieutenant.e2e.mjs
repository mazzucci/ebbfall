// All standing orders come from HUD controls. Capture both sizes in the same runs that exercise them.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, start, stop, newGame, DESKTOP, PHONE } from './harness.mjs';

before(start);
after(stop);
const shots = new URL('../../target/codex/shots/', import.meta.url);

for (const [size, device, race, supply] of [
  ['phone', PHONE, 'vael', 'substation'],
  ['desktop', DESKTOP, 'humans', 'depot'],
]) {
  test(`Lieutenant assigns, updates, pauses and clears standing orders on ${size}`, async () => {
    const d = await newGame(device, 0, 17, { ai: false, race, nativeView: true, init: () => { Element.prototype.requestFullscreen = async function () {}; } });
    const page = d.page;
    const press = loc => d.touch ? loc.tap() : loc.click();
    const button = (name, root = page) => root.getByRole('button', { name, exact: true });
    const panel = page.locator('#dutyPanel');
    const chip = kind => page.locator(`#dutyChips [data-duty="${kind}"]`);
    const card = kind => panel.locator(`[data-card="${kind}"]`);
    const capture = async name => {
      await mkdir(shots, { recursive: true });
      await page.screenshot({ path: fileURLToPath(new URL(`${size}-${name}.png`, shots)) });
    };
    const toggle = async value => {
      await press(page.locator('#btnPause'));
      await press(page.locator('#btnPauseOptions'));
      await press(page.locator(`[data-k="lieutenant:${value}"]`));
      await press(page.locator('#btnOptionsClose'));
      await press(page.locator('#btnResume'));
    };
    try {
      assert.equal(await page.locator('#btnLieutenant').isVisible(), false);
      assert.equal(await page.locator('#dutyChips').isVisible(), false);
      await press(page.locator('#btnHelp'));
      assert.equal(await page.locator('#helpLieutenant').isVisible(), false);
      await press(page.locator('#btnHelpClose'));
      await toggle('on');
      await press(page.locator('#btnHelp'));
      assert.ok(await page.locator('#helpLieutenant').isVisible());
      await press(page.locator('#btnHelpClose'));
      assert.equal(await chip('economy').isVisible(), false);
      await d.grant(3000, 0);
      const workers = await d.eval(() => endfall.G.units.filter(u => u.team === endfall.G.me && u.d.worker).length);
      await press(button('Lieutenant'));
      await press(button('Steady', panel));
      assert.equal(await card('economy').getByRole('spinbutton', { name: 'Workers', exact: true }).inputValue(), '14');
      assert.ok(await button('Assign', card('production')).isVisible());
      await press(button('Assign', card('economy')));
      assert.ok(await button('Assign', card('production')).isVisible());
      await press(button('Assign', card('production')));
      await capture('panel');
      await press(button('Close lieutenant'));
      await chip('economy').waitFor();
      assert.match(await chip('production').innerText(), /^Production: .+/);
      if (d.touch) {
        const worker = await d.eval(() => {
          const home = endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq);
          return endfall.engine.debugSpawn(endfall.G.me, 'lumen', home.x + 164, home.y + 128);
        });
        for (let i = 0; i < 8 && !await page.locator('#cmd [data-id=build]').isVisible(); i++) await d.clickEntity(worker);
        await d.pressCard('Build');
        const tile = page.locator('#cmd [data-id="b_conflux"]');
        await tile.dispatchEvent('pointerdown', { pointerType: 'touch' });
        const detail = page.locator('#cmdInfo');
        await detail.waitFor();
        const r = await detail.boundingBox(), chips = await page.locator('#dutyChips').boundingBox();
        assert.ok(r.y >= chips.y + chips.height || r.x + r.width <= chips.x || r.x >= chips.x + chips.width,
          `building detail ${JSON.stringify(r)} clears duties ${JSON.stringify(chips)}`);
        await tile.dispatchEvent('pointerup', { pointerType: 'touch' });
      }

      assert.ok(await d.skipUntil(([initial, supply]) =>
        endfall.G.units.filter(u => u.team === endfall.G.me && u.d.worker).length > initial &&
        endfall.G.bldgs.some(b => b.team === endfall.G.me && b.type === supply && b.done),
      [workers, supply], { seconds: 240, step: 3 }), 'a new worker and completed supply building');
      const base = await d.eval(() => endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq).id);
      await d.clickEntity(base);
      await page.locator('#cmd button').first().waitFor();
      for (const kind of ['economy', 'production']) {
        const box = await chip(kind).boundingBox();
        assert.ok(box && box.width && box.height);
        if (d.touch) assert.ok(box.width >= 44 && box.height >= 44);
        for (const id of ['minimap', 'cmd']) {
          const hud = await page.locator('#' + id).boundingBox();
          assert.ok(!hud || box.y + box.height <= hud.y || box.x + box.width <= hud.x || hud.x + hud.width <= box.x,
            `${kind} status clears the ${id}`);
        }
      }
      await capture('status');
      await toggle('off');
      assert.equal(await page.locator('#btnLieutenant').isVisible(), false);
      assert.equal(await page.locator('#dutyChips').isVisible(), false);
      await toggle('on');

      await press(chip('economy'));
      await press(button('Increase Workers', card('economy')));
      await press(button('Update', card('economy')));
      await press(button('Pause', card('economy')));
      await press(button('Close lieutenant'));
      assert.equal(await chip('economy').innerText(), 'Economy: paused');
      await press(chip('economy'));
      assert.equal(await card('economy').getByLabel('Workers', { exact: true }).inputValue(), '15');
      await press(button('Greedy', panel));
      assert.equal(await card('economy').getByLabel('Workers', { exact: true }).inputValue(), '28');
      await press(button('Close lieutenant'));
      assert.equal(await chip('economy').innerText(), 'Economy: paused');
      await press(chip('economy'));
      assert.equal(await card('economy').getByLabel('Workers', { exact: true }).inputValue(), '15');
      await press(button('Greedy', panel));
      await press(button('Update', card('economy')));
      assert.ok(await button('Resume', card('economy')).isVisible());
      await press(button('Resume', card('economy')));
      await press(button('Clear', card('economy')));
      await press(button('Clear', card('production')));
      await press(button('Assign', card('production')));
      assert.ok(await button('Update', card('production')).isVisible());
      await press(button('Greedy', panel));
      assert.equal(await card('economy').getByLabel('Workers', { exact: true }).inputValue(), '28');
      assert.ok(await card('economy').getByRole('switch').isChecked());
      assert.ok(await button('Assign', card('economy')).isVisible());
      await press(button('Assign', card('economy')));
      await press(button('Clear', card('economy')));
      await press(button('Clear', card('production')));
      await press(button('Close lieutenant'));
      assert.equal(await page.locator('#dutyChips').isVisible(), false);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}
