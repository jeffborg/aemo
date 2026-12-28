import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addUp, intervalTime, summariseErrors } from '../web/js/daily.js';

const DAY = Date.UTC(2026, 11, 28);
const DATA = {
  series: { 'NSW1|solar': [10, -40, null], 'VIC1|solar': [5, 5, 5], 'VIC1|wind': [0, 0, 0] },
  misses: { NSW1: [['A', 1, 100, 140]], VIC1: [['B', 0, 60, 10], ['C', 0, 5, 0]] },
};

test('the first interval of a trading day ends at 04:05', () => {
  assert.equal(new Date(intervalTime(DAY, 0)).toISOString(), '2026-12-28T04:05:00.000Z');
  assert.equal(new Date(intervalTime(DAY, 287)).toISOString(), '2026-12-29T04:00:00.000Z');
});

test('a gap in one region is a gap in the total', () => {
  assert.deepEqual(addUp([[1, 2, null], [3, 0, 5]]), [4, 2, null]);
  assert.deepEqual(addUp([]), []);
});

test('errors add up across regions, with the worst of each direction', () => {
  const { fuels, misses } = summariseErrors(DATA, DAY, 'NEM');
  assert.deepEqual(fuels.map(({ fuel }) => fuel), ['wind', 'solar']);
  assert.deepEqual(fuels[1], {
    fuel: 'solar',
    points: [[intervalTime(DAY, 0), 15], [intervalTime(DAY, 1), -35]],
    typical: 25,
    under: [intervalTime(DAY, 0), 15],
    over: [intervalTime(DAY, 1), -35],
  });
  assert.deepEqual(misses.map(({ duid }) => duid), ['B', 'A', 'C']);
  assert.deepEqual(summariseErrors(DATA, DAY, 'NSW1').misses.map(({ duid }) => duid), ['A']);
  assert.deepEqual(summariseErrors(DATA, DAY, 'TAS1'), { fuels: [], misses: [] });
});
