import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, newGame, start, stop, test } from './harness.mjs';

before(start);
after(stop);

test('commands appear at unlock, offer the next research, and leave earned levels on the unit', { engines: true }, async () => {
  // The opponent's plan leaves time to finish all four researches before its first wave.
  const d = await newGame(DESKTOP, 0, 4242, { nativeView: true, query: '&map=4&plan=1.f12m.s16.r0&res=0.5' });
  try {
    await d.grant(5000, 0);
    const { page } = d;
    const hq = (await d.state()).bldgs.find(b => b.team === 0);
    const button = id => page.locator(`#cmd button[data-id="${id}"]`);
    const finish = async type => assert.ok(await d.skipUntil(
      type => endfall.G.bldgs.some(b => b.team === 0 && b.type === type && b.done), type), type);

    // Navigate with the minimap. The handle only reads coordinates and placement legality.
    const [width, height] = await d.eval(() => [endfall.engine.WW, endfall.engine.WH]);
    async function panTo(x, y) {
      const mm = page.locator('#minimap'), box = await mm.boundingBox();
      await mm.click({ position: { x: x / width * box.width, y: y / height * box.height } });
    }
    async function clickMap(x, y) {
      await panTo(x, y);
      await page.mouse.click(...await d.screen(x, y, false));
    }
    // Box a miner on the way home. Save the selection so later builds can recall it.
    await panTo(hq.x, hq.y);
    for (let attempt = 0; attempt < 5 && !await button('build').count(); attempt++) {
      const returning = () => endfall.G.units.find(u => u.team === 0 && !u.inside && u.task.phase === 'return');
      assert.ok(await d.skipUntil(returning, null, { seconds: 25, step: 0.1 }), 'a worker emerges from the mine');
      const worker = await d.eval(() => {
        const u = endfall.G.units.find(u => u.team === 0 && u.d.worker && !u.inside);
        return u && { x: u.x, y: u.y };
      });
      if (!worker) continue;
      const [x, y] = await d.screen(worker.x, worker.y, false);
      await page.mouse.move(x - 48, y - 48);
      await page.mouse.down();
      await page.mouse.move(x + 48, y + 48, { steps: 4 });
      await page.mouse.up();
    }
    assert.ok(await button('build').isVisible(), 'workers selected');
    await d.key('Control+1');

    async function build(type, advanced = false) {
      await d.key('1');
      await button('build').click();
      if (advanced) await button('build2').click();
      await button('b_' + type).click();
      const spot = await d.findSpot(type, hq);
      assert.ok(spot, `room for ${type}`);
      const def = await d.eval(type => endfall.engine.BUILDINGS[type], type);
      await clickMap((spot.tx + def.w / 2) * 32, (spot.ty + def.h / 2) * 32);
      const site = (await d.state()).bldgs.find(b => b.team === 0 && b.type === type);
      assert.ok(site, `${type} placed`);
      return site;
    }
    async function selectBuilding(b) {
      // Builders can stand over the center. Try the inside corners as well.
      for (const [dx, dy] of [[0, 0], [-.3, -.3], [.3, -.3], [-.3, .3], [.3, .3]]) {
        await clickMap(b.x + dx * b.w * 32, b.y + dy * b.h * 32);
        if ((await d.selection()).some(e => e.id === b.id)) return;
      }
      assert.fail(`could not select ${b.type}`);
    }
    await build('barracks');
    await finish('barracks');
    const workshop = await build('factory', true);
    await finish('factory');
    await selectBuilding(workshop);
    await button('t_observer').waitFor();
    assert.equal(await button('t_bastion').count(), 0, 'Ballista hidden before the Blacksmith');

    const forge = await build('forge', true);
    await selectBuilding(workshop);
    assert.equal(await button('t_bastion').count(), 0, 'a Blacksmith site does not unlock the Ballista');
    await finish('forge');
    await button('t_bastion').click();
    await selectBuilding(forge);

    async function research(key, label, level) {
      assert.equal(await button('r_' + key).locator('.l').innerText(), label);
      await button('r_' + key).click();
      await button('cancelr').waitFor();
      const finished = await d.skipUntil(([key, lv]) => endfall.G.upgrades[0][key] === lv, [key, level]);
      assert.ok(finished, `${label} at ${await page.locator('#rClock').innerText()} (${await page.locator('#selSub').innerText()})`);
      await button('cancelr').waitFor({ state: 'detached' });
    }
    await research('entrenching', 'Shield Wall', 1);
    assert.equal(await button('r_entrenching').count(), 0);
    await research('weapons', 'Weapons I', 1);
    await research('weapons', 'Weapons II', 2);
    await research('weapons', 'Weapons III', 3);
    assert.equal(await button('r_weapons').count(), 0);
    await button('r_armor').waitFor();
    await d.key('q');
    assert.equal(await d.hudText('#selName', /Ballista/), 'Ballista');
    assert.equal(await d.hudText('#info .unit-levels', /Weapons III/), 'Weapons III');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});
