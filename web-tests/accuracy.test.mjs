import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { errors, loadAccuracy, measure } from '../web/js/accuracy.js';
import { DAY, HOUR } from '../web/js/time.js';
import { NOW, respond } from './fake-proxy.mjs';

mock.timers.enable({ apis: ['Date'], now: NOW });
const requested = [];
mock.method(globalThis, 'fetch', async (url) => {
  requested.push(url);
  const { status, body } = respond(url);
  return new Response(body, { status });
});
const storage = new Map();
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };

test('errors combine days, whichever way the forecast missed', () => {
  const actual = [[1, 100], [2, 100], [3, 100]];
  const first = measure(actual, new Map([[1, 90], [2, 130]])); // nothing forecast for 3
  assert.equal(first.count, 2);
  const second = measure(actual, new Map([[1, 100], [2, 100]]));
  const found = errors([first, second]);
  assert.equal(found.mae, 10);
  assert.equal(found.rmse, Math.sqrt(1000 / 4));
  assert.equal(found.percent, 10);
  assert.equal(errors([]), null);
});

test('each forecast is compared with the run made that long before', async () => {
  const days = await loadAccuracy();
  assert.equal(days.length, 28);
  assert.equal(days.at(-1).time, Date.UTC(2026, 11, 22) + 4 * HOUR);
  const { SA1, NEM } = days.at(-1).areas;
  // Runs forecast 4,800 MW plus 1 for each half hour ahead, against 5,000
  assert.equal(errors([SA1.one]).mae, 199);
  assert.equal(errors([SA1.four]).mae, 193);
  assert.equal(errors([NEM.one]).mae, 995);
  // Noon the day before to 05:00 is 34 half hours, then 80 by the last at 04:00
  assert.equal(errors([SA1.day]).mae, 200 - (34 + 80) / 2);
  assert.equal(SA1.one.count, 24);
  assert.equal(days[0].areas.SA1.one, undefined);
  assert.equal(days[1].time - days[0].time, DAY);
});

test('days already measured are not fetched again', async () => {
  requested.length = 0;
  const days = await loadAccuracy();
  assert.equal(days.length, 28);
  assert.ok(requested.every((url) => url.includes('/?')), 'only the listing');
});
