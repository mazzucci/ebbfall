// Measure the controls the player sees. The final action before Back to game can have a row of its own.
import assert from 'node:assert/strict';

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

export async function landingRow(page, touch) {
  const row = page.locator('#menuHome .row');
  const buttons = row.locator('button:visible');
  const ids = touch ? ['btnTutorial', 'btnInstall'] : ['btnTutorial', 'btnOptions', 'btnInstall'];
  assert.deepEqual(await buttons.evaluateAll(bs => bs.map(b => b.id)), ids);
  const gap = await row.evaluate(el => parseFloat(getComputedStyle(el).columnGap));
  const boxes = await buttons.evaluateAll(bs => bs.map(b => b.getBoundingClientRect().toJSON()));
  for (let i = 1; i < boxes.length; i++) {
    assert.equal(boxes[i].y, boxes[0].y, 'one line');
    assert.ok(Math.abs(boxes[i].left - boxes[i - 1].right - gap) <= 1, 'only the gutter between buttons');
  }
}
