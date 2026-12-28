// The loaders end to end: listing, download, unzip, parse and shape.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test, mock } from 'node:test';

import * as data from '../web/js/data.js';
import { DAY, HOUR, MINUTE } from '../web/js/time.js';
import { NOW, respond } from './fake-proxy.mjs';

const TODAY = Date.UTC(2026, 11, 22);

before(() => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  mock.method(globalThis, 'fetch', async (url) => {
    if (url === 'units.json') return new Response(readFileSync(new URL('../web/units.json', import.meta.url)));
    const { status, type, body } = respond(url);
    return new Response(body, { status, headers: { 'Content-Type': type } });
  });
});

test('dispatch is the latest interval', async () => {
  const { time, regions } = await data.loadDispatch();
  assert.equal(time, TODAY + 17 * HOUR + 10 * MINUTE);
  assert.equal(regions.SA1.prices.ENERGY, -7.01);
});

test('a past dispatch can be asked for by its time', async () => {
  assert.equal((await data.loadDispatchAt(TODAY + 9 * HOUR)).time, TODAY + 9 * HOUR);
  await assert.rejects(data.loadDispatchAt(TODAY - 3 * DAY), /no report for 00:00/);
});

test('prices over a span join the daily files to the 5 minute ones', async () => {
  const { VIC1 } = await data.loadPriceSpan(TODAY - 9 * HOUR, TODAY + 17 * HOUR);
  assert.deepEqual(VIC1.slice(0, 3), [[TODAY - 8 * HOUR, 200], [TODAY + 4 * HOUR, 300], [TODAY + 4 * HOUR + 5 * MINUTE, 297.57]]);
  assert.equal(VIC1.at(-1)[0], TODAY + 17 * HOUR);
});

test('hour ahead prices reach 55 minutes past the first interval', async () => {
  const points = (await data.loadHourAhead()).QLD1;
  assert.equal(points.length, 12);
  assert.equal(points.at(-1)[0], TODAY + 18 * HOUR + 5 * MINUTE);
});

test('price history covers one day, with midnight closing it', async () => {
  const yesterday = (await data.loadPriceHistory(TODAY - DAY)).NSW1;
  assert.equal(yesterday.length, 288);
  assert.equal(yesterday[0][0], TODAY - DAY + 5 * MINUTE);
  assert.equal(yesterday.at(-1)[0], TODAY);
  assert.equal((await data.loadPriceHistory(TODAY)).NSW1.at(-1)[0], TODAY + 17 * HOUR + 5 * MINUTE);
});

test('other markets are read from the same reports', async () => {
  const last = (points) => points.SA1.at(-1)[1];
  assert.equal(last(await data.loadPriceHistory(TODAY, 'RAISEREG')), 12.5);
  assert.equal(last(await data.loadHourAhead('RAISE1SEC')), 2);
  assert.equal(last(await data.loadPredispatch('LOWER5MIN')), 2);
});

test('cumulative prices cover yesterday and today', async () => {
  const points = (await data.loadCumulative(TODAY, 'ENERGY')).SA1;
  assert.deepEqual(points.at(-1), [TODAY + 17 * HOUR, 1070000]);
});

test('daily prices are the latest trading days, ending at 04:00', async () => {
  const days = await data.loadDailyPrices();
  assert.equal(days.length, 28);
  assert.equal(days.at(-1).time, TODAY + 4 * HOUR);
  assert.equal(data.averagePrice(days.slice(0, -1), 'SA1', 'ENERGY'), 175);
  assert.equal(data.averagePrice(await data.loadDailyPrices(1), 'SA1', 'ENERGY'), 275);
});

test('actual demand adds up the regions', async () => {
  const points = await data.loadDemandActual(TODAY, 'NEM');
  assert.equal(points.length, 34);
  assert.equal(points[0][1], 25000);
  assert.equal((await data.loadDemandActual(TODAY, 'SA1'))[0][1], 5000);
});

test('day ahead demand comes from the previous midday and covers the whole day', async () => {
  const points = await data.loadDemandDayAhead(TODAY, 'SA1');
  assert.equal(points.length, 48);
  // 00:30 is 25 half hours after midday
  assert.deepEqual(points[0], [TODAY + 30 * MINUTE, 4825, 4000, 6000]);
});

test('lead forecasts use the run issued that long before each interval', async () => {
  const one = await data.loadDemandLead(TODAY, 'SA1', 1);
  const four = await data.loadDemandLead(TODAY, 'SA1', 4);
  assert.ok(one.every(([, value]) => value === 4801));
  assert.ok(four.every(([, value]) => value === 4807));
  assert.equal(four[0][0], TODAY + 30 * MINUTE);
});

test('peak demand only looks 24 hours ahead', async () => {
  const [time] = (await data.loadPeakDemand()).VIC1;
  assert.ok(time <= NOW + 10 * HOUR + DAY && time > NOW + 10 * HOUR + DAY - HOUR);
});

test('supply has half hourly snapshots plus the latest reading', async () => {
  const { snapshots, rooftopTime } = await data.loadSupply(TODAY, 'NEM');
  assert.equal(snapshots.length, 35);
  const { time, fuels } = snapshots.at(-1);
  assert.equal(time, TODAY + 17 * HOUR + 5 * MINUTE);
  assert.deepEqual([fuels.black_coal, fuels.charging, fuels.rooftop, fuels.other], [600, 50, 500, 0]);
  assert.equal(rooftopTime, TODAY + 16 * HOUR);
});

test('a missing file leaves a gap rather than failing the day', async (t) => {
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url) => (url.includes('202612201200_') ? new Response('', { status: 404 }) : real(url)));
  assert.deepEqual(await data.loadDemandActual(TODAY - 5 * DAY, 'NEM'), []);
});

test('reserve runs for a week without gaps or repeats', async () => {
  const points = (await data.loadReserve()).SA1;
  assert.equal(points[0].time, TODAY + 17.5 * HOUR);
  assert.equal(points.at(-1).time, TODAY + 7 * DAY + 4 * HOUR);
  assert.ok(points.every((point, i) => !i || point.time - points[i - 1].time === 30 * MINUTE));
  assert.equal(points[0].available, 10_500);
  assert.equal(points[0].reserve, 3500);
  assert.equal(points.find((point) => point.condition === 1).time, TODAY + 3 * DAY + 18.5 * HOUR);
});

test('recent prices join the daily file to the trading reports', async () => {
  const points = (await data.loadRecentPrices()).NSW1;
  assert.deepEqual(points.slice(0, 2), [
    [TODAY + 4 * HOUR, 300], // the 16:00 price is more than 24 hours ago
    [TODAY + 4 * HOUR + 5 * MINUTE, 97],
  ]);
  assert.equal(points.at(-1)[0], TODAY + 17 * HOUR + 5 * MINUTE);
  // The same file still gives its totals
  assert.equal(data.averagePrice(await data.loadDailyPrices(1), 'SA1', 'ENERGY'), 275);
});

test('supply and demand are read every 15 minutes, then at the latest dispatch', async () => {
  const balance = await data.loadBalance();
  assert.equal(balance.length, 97);
  assert.equal(balance[0].time, TODAY - DAY + 17.25 * HOUR);
  assert.equal(balance.at(-1).time, TODAY + 17 * HOUR + 10 * MINUTE);
  assert.deepEqual(balance[0].regions.QLD1, { available: 9500, demand: 7000, reserve: 2700, wind: 900, solar: 600 });
});
