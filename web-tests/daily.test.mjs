import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addUp, groupNames, intervalTime, summariseBids, summariseDemand, summariseErrors } from '../web/js/daily.js';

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

test('price groups are named from the steps between them', () => {
  assert.deepEqual(groupNames([0, 300, 5000]), ['Below $0', '$0 to $300', '$300 to $5,000', 'Over $5,000']);
});

test('demand and output add up across regions, leaving out gaps', () => {
  const data = { demand: { NSW1: [10, null], VIC1: [5, 6] }, output: { NSW1: [8, 9], VIC1: [7, 7] } };
  assert.deepEqual(summariseDemand(data, DAY, 'NEM'), { demand: [[intervalTime(DAY, 0), 15]], output: [[intervalTime(DAY, 0), 15], [intervalTime(DAY, 1), 16]] });
  assert.deepEqual(summariseDemand(data, DAY, 'VIC1').demand.map(([, value]) => value), [5, 6]);
});

test('bids add up across regions, with what was on offer at the highest price', () => {
  const bids = { steps: [0], bands: { NSW1: [[100, 200], [50, 10]], VIC1: [[1, 2], [3, 4]] }, price: { NSW1: [90, 80], VIC1: [null, 500] } };
  const { groups, prices, peak } = summariseBids(bids, DAY, 'NEM');
  assert.deepEqual(peak, { time: intervalTime(DAY, 1), region: 'VIC1', price: 500 });
  assert.deepEqual(groups.map(({ name, average, atPeak }) => [name, average, atPeak]), [['Below $0', 151.5, 202], ['Over $0', 33.5, 14]]);
  assert.equal(prices.VIC1.length, 1);
  assert.equal(summariseBids(bids, DAY, 'NSW1').peak.price, 90);
});
