import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareForecasts } from '../web/js/forecasts.js';
import { MINUTE } from '../web/js/time.js';

const run = (...points) => points.map(([minutes, value]) => [minutes * MINUTE, value]);

test('each half hour has the range of the forecasts made for it, and the average actual price', () => {
  const runs = [run([30, 50], [60, 90], [90, 70]), run([60, 40], [90, 75]), run([90, 60])];
  const actual = new Map(run([5, 10], [10, 10], [15, 10], [20, 10], [25, 10], [30, 70], [35, 1], [40, 1]));
  assert.deepEqual(compareForecasts(runs, actual, 0, 'price'), [
    { time: 30 * MINUTE, count: 1, low: 50, high: 50, first: 50, latest: 50, actual: 20 },
    { time: 60 * MINUTE, count: 2, low: 40, high: 90, first: 90, latest: 40, actual: undefined },
    { time: 90 * MINUTE, count: 3, low: 60, high: 75, first: 70, latest: 60, actual: undefined },
  ]);
});

test('demand is compared at the end of the half hour, and zero is a real price', () => {
  assert.equal(compareForecasts([run([30, 7000])], new Map(run([25, 1], [30, 6800])), 0, 'demand')[0].actual, 6800);
  const free = new Map(run([5, 0], [10, 0], [15, 0], [20, 0], [25, 0], [30, 0]));
  assert.equal(compareForecasts([run([30, 5])], free, 0, 'price')[0].actual, 0);
});
