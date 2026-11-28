import { test } from 'node:test';
import assert from 'node:assert/strict';
import { takeBasicLink } from '../src/client/basic-link.js';

test('basic links read each choice independently and consume only side and level', () => {
  for (const [query, race, diff] of [
    ['side=KiNgDoM&level=2', 'humans', 1], ['side=EXPEDITION', 'vael', null],
    ['level=1', null, 0], ['side=unknown&level=3', null, 2],
    ['side=kingdom&level=hard', 'humans', null], ['side=&level=', null, null],
    ...['0', '4', '02', '1.0', '-1'].map(level => [`level=${level}`, null, null]),
  ]) {
    const url = new URL(`https://ebbfall.com/?map=4&${query}#setup`);
    assert.deepEqual(takeBasicLink(url), { race, diff }, query);
    assert.equal(url.href, 'https://ebbfall.com/?map=4#setup');
  }
});

test('a plain visit and other menu destinations have no basic setup to apply', () => {
  assert.equal(takeBasicLink(new URL('https://ebbfall.com/?map=4')), null);
  for (const path of ['/?vs=', '/?plan=bad&watch=1', '/?room=BCDFGH', '/?join=BCDFGH',
    '/?online=1', '/r/BCDFGH', '/vs/code', '/?tutorial=', '/?bench=']) {
    const url = new URL(path, 'https://ebbfall.com');
    url.searchParams.set('side', 'kingdom');
    url.searchParams.set('level', '2');
    assert.equal(takeBasicLink(url), null, path);
    assert.equal(url.pathname + url.search, path);
  }
});
