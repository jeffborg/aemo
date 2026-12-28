import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findSpike } from '../web/js/data.js';
import { clampPast, dayOf, pastDays } from '../web/js/past.js';
import { DAY, HOUR, MINUTE } from '../web/js/time.js';

const MONDAY = Date.UTC(2026, 11, 28);

test('midnight belongs to the day it closes', () => {
  assert.equal(dayOf(MONDAY), MONDAY - DAY);
  assert.equal(dayOf(MONDAY + 5 * MINUTE), MONDAY);
});

test('times stay on a 5 minute step, within what AEMO keeps', () => {
  const newest = MONDAY + 7 * HOUR;
  assert.equal(clampPast(MONDAY + 3 * MINUTE, newest), MONDAY + 5 * MINUTE);
  assert.equal(clampPast(newest + HOUR, newest), newest);
  assert.equal(clampPast(0, newest), newest - 2 * DAY + 15 * MINUTE);
  assert.deepEqual(pastDays(newest), [MONDAY - 2 * DAY, MONDAY - DAY, MONDAY]);
});

test('the next spike is where a price first jumps, not the rest of the same one', () => {
  const prices = { NSW1: [[1, 50], [2, 50], [3, 50], [4, 50], [5, 400], [6, 50]], VIC1: [[1, 301], [2, 900], [3, 300], [4, 599], [5, 700], [6, 50]] };
  assert.deepEqual(findSpike(prices, 0), { time: 1, region: 'VIC1', price: 301 });
  assert.deepEqual(findSpike(prices, 1), { time: 4, region: 'VIC1', price: 599 });
  assert.equal(findSpike(prices, 4), undefined);
});
