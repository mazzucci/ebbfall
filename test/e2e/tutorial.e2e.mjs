// Both devices play from the landing page with the normal camera, starting bank and Easy opponent.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, PHONE, newGame, start, stop, test } from './harness.mjs';

before(start);
after(stop);

for (const [name, device] of [['desktop', DESKTOP], ['landscape phone', PHONE]]) {
  test(`${name}: play all six Expedition tutorial steps through the UI`, async () => {
    const d = await newGame(device, 0, 999, { tutorial: true, nativeView: true });
    try {
      const { page } = d;
      const press = (button) => button[d.touch ? 'tap' : 'click']();
      const point = (x, y) => d.touch ? d.tapAt(x, y) : page.mouse.click(x, y);
      const step = (n, words) => page.locator('#tut').filter({ hasText: words })
        .filter({ hasText: `${n}/6` }).waitFor();
      const pulse = (id) => page.locator(`#cmd button.pulse[data-id="${id}"]`);
      const clickMap = async (x, y) => point(...await d.screen(x, y, false));
      const clickMinimap = async (x, y) => {
        const mm = await page.locator('#minimap').boundingBox();
        await point(mm.x + x / (96 * 32) * mm.width, mm.y + y / (96 * 32) * mm.height);
      };
      const selectBot = async () => {
        let last = [];
        for (let i = 0; i < 8; i++) {
          await d.skipUntil(() => endfall.G.units.some(u => u.team === 0 && u.d.worker && !u.inside &&
            (u.task.t === 'idle' || u.task.phase === 'return')), null, { seconds: 20, step: 0.25 });
          // (a Bot standing clear of the others first; picked, centered and tapped in one round trip by `clickEntity`,
          // since a returning Bot walks on between separate reads of its position and the tap on a slow runner)
          const id = await d.eval(() => {
            const all = endfall.G.units.filter(u => !u.inside);
            const bots = all.filter(u => u.team === 0 && u.d.worker);
            const clear = (u) => all.every(o => o === u || Math.hypot(o.x - u.x, o.y - u.y) > 22);
            const rank = (u) => (u.task.t === 'idle' ? 0 : u.task.phase === 'return' ? 1 : 2) + (clear(u) ? 0 : 3);
            return bots.sort((a, b) => rank(a) - rank(b) || a.id - b.id)[0]?.id;
          });
          if (id != null) await d.clickEntity(id);
          last = await d.selection();
          if (last.some(u => u.type === 'lumen')) return;
          await d.skip(0.3);
        }
        assert.fail('Could not select a Bot by the home mine; the last tap selected ' + JSON.stringify(last));
      };
      const building = async (kind) => {
        await clickMinimap((hq.x + node.x) / 2, (hq.y + node.y) / 2);
        await selectBot();
        await press(pulse('build'));
        await press(pulse('b_' + kind));
        const spot = await d.findSpot(kind, { tx: hq.tx - 2, ty: hq.ty + 1 });
        assert.ok(spot, `space for ${kind}`);
        const { w, h } = await d.eval(k => endfall.engine.BUILDINGS[k], kind);
        const x = (spot.tx + w / 2) * 32, y = (spot.ty + h / 2) * 32;
        await clickMinimap(x, y);
        await clickMap(x, y);
        assert.ok(await d.skipUntil(k => endfall.G.bldgs.some(b => b.team === 0 && b.type === k && b.done), kind), `${kind} completed`);
        return { x, y };
      };

      await step(1, 'train a Bot');
      assert.deepEqual(await d.eval(() => [endfall.G.factions, endfall.engine.diffOf(1), endfall.G.seed, endfall.G.mapKind, endfall.engine.MW]), [['vael', 'humans'], 0, 1291, 0, 96]);
      const s = await d.state(), hq = s.bldgs.find(b => b.type === 'conflux');
      const node = s.nodes.sort((a, b) => Math.hypot(a.x - hq.x, a.y - hq.y) - Math.hypot(b.x - hq.x, b.y - hq.y))[0];
      await clickMap(hq.x, hq.y - 24);
      await press(pulse('t_lumen'));
      await d.skip(22);
      await step(2, 'collect energy');

      // The rally and the starting miners earn energy on their own. This step needs a player's order.
      const before = Number(await page.locator('#rShard').innerText());
      await d.skip(20);
      await page.waitForFunction(n => Number(document.getElementById('rShard').textContent) > n, before);
      await step(2, 'collect energy');
      await clickMinimap((hq.x + node.x) / 2, (hq.y + node.y) / 2);
      await selectBot();
      await pulse('gather').waitFor();
      if (d.touch) await press(pulse('gather'));
      await page.locator('#resShard.pulse').waitFor();
      const bank = Number(await page.locator('#rShard').innerText());
      const minePoint = await d.screen(node.x - 18, node.y - 25, false);
      if (d.touch) await point(...minePoint);
      else await page.mouse.click(...minePoint, { button: 'right' });
      await d.skip(15);
      await step(3, 'build a Recruiting post');
      assert.ok(Number(await page.locator('#rShard').innerText()) > bank);
      assert.ok(await d.skipUntil(() => endfall.G.res[0][0] >= 150));

      const post = await building('siphon');
      await step(4, 'Train a Sellsword');
      assert.ok(await d.skipUntil(() => endfall.G.res[0][0] >= 100));
      await clickMinimap(post.x, post.y); // (the camera onto the post first: a phone's view may have left it)
      // (a point of it clear of every unit, again until the post is picked: a Bot may stand on its middle, the opponent's
      // scout walk by since its hands' reaction delay (Dec 1), and a phone's finger picks the unit)
      for (let i = 0; i < 6; i++) {
        const clear = await d.eval(([x, y]) => {
          const spots = [[26, 4], [-26, 4], [26, -20], [-26, -20], [0, 20], [0, -24]].map(([dx, dy]) => [x + dx, y + dy]);
          const room = ([sx, sy]) => Math.min(...endfall.G.units.map(u => Math.hypot(u.x - sx, u.y - sy)), 1e9);
          return spots.reduce((a, b) => room(b) > room(a) ? b : a);
        }, [post.x, post.y]);
        await clickMap(...clear);
        if ((await d.selection()).some(e => e.type === 'siphon')) break;
        await d.skip(0.5);
      }
      await press(pulse('t_prism'));
      await d.skip(28);
      await step(5, 'Build a Substation');
      await page.locator('#resSup.pulse').waitFor();
      const [used, cap] = (await page.locator('#rSupply').innerText()).split('/').map(Number);
      assert.ok(used < cap, 'the lesson starts with grid places still free');
      assert.ok(await d.skipUntil(() => endfall.G.res[0][0] >= 100));
      await building('substation');
      await step(6, 'Attack the Kingdom');
      assert.equal(await page.locator('#rSupply').innerText(), `${used}/${cap + 15}`);

      const castle = s.bldgs.find(b => b.team === 1 && b.type === 'core');
      await press(page.locator('#btnArmy.pulse'));
      await press(pulse('attack'));
      const orderedAt = await d.eval(() => endfall.G.tick);
      await clickMinimap(castle.x, castle.y);
      assert.ok(await d.eval(() => endfall.G.units.some(u =>
        u.team === 0 && u.type === 'prism' && u.task.t === 'amove')), 'the Sellsword received the attack-move');
      await d.skip(3);
      await step(6, 'Attack the Kingdom');

      // On this walk the Sellsword is our only attacker. Stop on the first tick an enemy takes damage.
      assert.ok(await d.skipUntil(() => {
        const { units, bldgs, stats } = endfall.G;
        return stats[0].killed + stats[0].razed > 0 ||
          [...units, ...bldgs].some(e => e.team === 1 && e.flash > 0 && e.hp < e.maxhp);
      }, null, { seconds: 45, step: 1 / 30 }), 'the Sellsword landed a hit on the way into the Kingdom base');
      const walk = (await d.eval(() => endfall.G.tick) - orderedAt) / 30;
      console.log(`Tutorial attack-move to first hit: ${walk.toFixed(1)} game seconds`);
      await page.locator('#tut').waitFor({ state: 'hidden' });
      assert.ok(await page.locator('#end').isHidden(), 'play continues after the skirmish');
      assert.equal(await page.locator('.pulse').count(), 0);
      const replayMatches = await d.eval(() => {
        const { engine, G } = endfall;
        const tick = G.tick, hash = engine.stateHash();
        if (!engine.startReplay() || engine.replayEnd() !== tick) return false;
        for (let i = 0; i < tick; i++) engine.advance();
        return engine.stateHash() === hash;
      });
      assert.ok(replayMatches, 'the tutorial replay reproduces the full game through the fight');
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); }
  });
}
