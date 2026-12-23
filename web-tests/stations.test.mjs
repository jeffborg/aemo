import assert from 'node:assert/strict';
import { test } from 'node:test';

import { energyValue, groupStations } from '../web/js/stations.js';
import { MINUTE } from '../web/js/time.js';

test('units are grouped into stations, leaving out those that report nothing', () => {
  const units = {
    A1: ['solar', 'SA1', 'Hybrid', 10],
    A2: ['wind', 'SA1', 'Hybrid', 50],
    B1: ['gas', 'VIC1', 'Peaker', 100],
    C1: ['hydro', 'TAS1', 'Silent', 100],
  };
  const stations = groupStations(units, new Map([['A1', 5], ['A2', 20], ['B1', 90], ['UNKNOWN', 1]]));
  assert.deepEqual(stations.map((station) => station.name), ['Peaker', 'Hybrid']);
  const hybrid = stations[1];
  assert.deepEqual([hybrid.maximum, hybrid.output, hybrid.fuels], [60, 25, ['wind', 'solar']]);
});

test('energy value follows the price each five minutes', () => {
  const points = [[0, 120], [5 * MINUTE, 120], [10 * MINUTE, -60]];
  const prices = [[0, 100], [5 * MINUTE, -50], [10 * MINUTE, 40]];
  // 10 MWh at $100, 10 at -$50, then 5 bought at $40
  assert.equal(Math.round(energyValue(points, prices)), 300);
});
