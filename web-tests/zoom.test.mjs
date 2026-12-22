import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HOUR } from '../web/js/time.js';
import { WHOLE_MAP, fitRange, zoomMap, zoomRange } from '../web/js/zoom.js';

const DAY = [0, 24 * HOUR];

test('zooming keeps the chosen time in place', () => {
  assert.deepEqual(zoomRange(DAY, DAY, 0.5, 12 * HOUR), [6 * HOUR, 18 * HOUR]);
  assert.deepEqual(zoomRange(DAY, DAY, 0.5, 6 * HOUR), [3 * HOUR, 15 * HOUR]);
});

test('zooming out to everything clears the zoom', () => {
  assert.equal(zoomRange([6 * HOUR, 18 * HOUR], DAY, 2), null);
});

test('zoom stops at one hour', () => {
  const [from, to] = zoomRange([6 * HOUR, 7.5 * HOUR], DAY, 0.1);
  assert.equal(to - from, HOUR);
});

test('a range is kept inside the day', () => {
  assert.deepEqual(fitRange([-3 * HOUR, 3 * HOUR], DAY), [0, 6 * HOUR]);
  assert.deepEqual(fitRange([20 * HOUR, 26 * HOUR], DAY), [18 * HOUR, 24 * HOUR]);
});

test('the map zooms around a point, and never leaves a gap at the edges', () => {
  assert.deepEqual(zoomMap(WHOLE_MAP, 2), { scale: 2, x: -0.5, y: -0.5 });
  assert.deepEqual(zoomMap(WHOLE_MAP, 2, [0, 1]), { scale: 2, x: 0, y: -1 });
  assert.deepEqual(zoomMap({ scale: 2, x: -0.5, y: -0.5 }, 1, [0, 0], [1, -1]), { scale: 2, x: 0, y: -1 });
});

test('map zoom stays between the whole map and four times', () => {
  assert.equal(zoomMap(WHOLE_MAP, 10).scale, 4);
  const { scale, x, y } = zoomMap({ scale: 2, x: -0.7, y: -0.2 }, 0.1);
  assert.deepEqual([scale, x + 0, y + 0], [1, 0, 0]);
});
