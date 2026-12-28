import assert from 'node:assert/strict';
import { test } from 'node:test';

import { niceTicks, splitDashed } from '../web/js/chart.js';
import { REGIONS, averagePrice, generationByFuel, sumRegions, summariseDispatch, totalPrices } from '../web/js/data.js';
import { formatDateTime, parseTime, stamp } from '../web/js/time.js';

const SETTLEMENTDATE = '2026/12/22 17:00:00';

function dispatch(runs) {
  const rows = (make) => runs.flatMap((run) => REGIONS.map((REGIONID) => ({ REGIONID, INTERVENTION: run.id, ...make(run) })));
  return {
    'DISPATCH.PRICE': rows((run) => ({ SETTLEMENTDATE, RRP: run.price, RAISE6SECRRP: '3', CUMUL_PRE_AP_RAISE6_PRICE: '4000' })),
    'DISPATCH.REGIONSUM': rows((run) => ({
      DEMAND_AND_NONSCHEDGEN: run.demand,
      DISPATCHABLEGENERATION: '900',
      SEMISCHEDULE_CLEAREDMW: '200',
      SS_WIND_CLEAREDMW: '150',
      SS_SOLAR_CLEAREDMW: '50',
    })),
    'DISPATCH.INTERCONNECTORRES': [
      { INTERCONNECTORID: 'V-SA', INTERVENTION: '0', MWFLOW: '109.5', EXPORTLIMIT: '109.5', IMPORTLIMIT: '-600' },
      { INTERCONNECTORID: 'NSW1-QLD1', INTERVENTION: '0', MWFLOW: '-442', EXPORTLIMIT: '600', IMPORTLIMIT: '-1150' },
      { INTERCONNECTORID: 'V-S-MNSP1', INTERVENTION: '0', MWFLOW: '0', EXPORTLIMIT: '0', IMPORTLIMIT: '0' },
    ],
  };
}

test('summarises dispatch, separating wind and solar from scheduled generation', () => {
  const { time, regions, links } = summariseDispatch(dispatch([{ id: '0', price: '50', demand: '1000' }]));
  assert.equal(formatDateTime(time), '22/12/2026 17:00');
  const { prices, cumulative, ...amounts } = regions.SA1;
  assert.deepEqual(amounts, { demand: 1000, scheduled: 700, wind: 150, solar: 50 });
  assert.deepEqual([prices.ENERGY, prices.RAISE6SEC, cumulative.RAISE6SEC], [50, 3, 4000]);
  assert.equal(links['V-SA'].atLimit, true);
  assert.equal(links['NSW1-QLD1'].atLimit, false);
  assert.equal(links['V-S-MNSP1'].atLimit, false);
});

test('a line breaks into runs where it is dashed, without gaps', () => {
  const points = [1, 2, 3, 4, 5].map((time) => [time, 0]);
  const runs = splitDashed({ points, dashed: [[2, 4]] }).map(({ dashed, points }) => [dashed, points.map(([time]) => time)]);
  assert.deepEqual(runs, [[false, [1, 2]], [true, [2, 3, 4]], [false, [4, 5]]]);
  assert.equal(splitDashed({ points }).length, 1);
});

test('an intervention takes price from run 0 and quantities from run 1', () => {
  const { regions } = summariseDispatch(
    dispatch([
      { id: '0', price: '50', demand: '1000' },
      { id: '1', price: '999', demand: '1100' },
    ]),
  );
  assert.equal(regions.NSW1.prices.ENERGY, 50);
  assert.equal(regions.NSW1.demand, 1100);
});

test('NEM totals skip intervals where a region is missing', () => {
  const row = (REGIONID, T, V) => ({ REGIONID, T, V });
  const rows = [...REGIONS.map((id) => row(id, '2026/12/22 00:30:00', '10')), row('SA1', '2026/12/22 01:00:00', '10')];
  assert.deepEqual(sumRegions(rows, 'NEM', 'T', ['V']), [[parseTime('2026/12/22 00:30:00'), 50]]);
  assert.equal(sumRegions(rows, 'SA1', 'T', ['V']).length, 2);
});

test('groups generation by fuel and keeps battery charging separate', () => {
  const units = { COAL: ['black_coal', 'NSW1'], BATT: ['battery', 'SA1'], BATT2: ['battery', 'VIC1'] };
  const rows = [['COAL', '600'], ['BATT', '-50'], ['BATT2', '30'], ['PUMP', '99']].map(([DUID, SCADAVALUE]) => ({ DUID, SCADAVALUE }));
  const nem = generationByFuel(rows, units, 'NEM');
  assert.deepEqual([nem.black_coal, nem.battery, nem.charging, nem.other], [600, 30, 50, 0]);
  assert.equal(generationByFuel(rows, units, 'SA1').battery, 0);
});

test('energy averages are weighted by demand, FCAS averages are not', () => {
  const row = (RRP, TOTALDEMAND, RAISEREGRRP, INTERVENTION = '0') => ({ REGIONID: 'SA1', RRP, TOTALDEMAND, RAISEREGRRP, INTERVENTION });
  const day = (...rows) => ({ totals: totalPrices({ 'DREGION.': rows }) });
  const first = day(row('100', '1000', '1'), row('200', '3000', '3'), row('9999', '3000', '9999', '1'));
  assert.equal(averagePrice([first], 'SA1', 'ENERGY'), 175);
  assert.equal(averagePrice([first], 'SA1', 'RAISEREG'), 2);
  assert.equal(averagePrice([first, day(row('0', '4000', '5'))], 'SA1', 'ENERGY'), 87.5);
});

test('time stamps match NEMWeb file names', () => {
  assert.equal(stamp(parseTime(SETTLEMENTDATE)), '202612221700');
});

test('axis ticks cover the data', () => {
  assert.deepEqual(niceTicks(-20, 95), [-20, 0, 20, 40, 60, 80, 100]);
  const ticks = niceTicks(16321, 26843);
  assert.ok(ticks[0] <= 16321 && ticks.at(-1) >= 26843);
  assert.ok(niceTicks(0, 0).length >= 2);
});
