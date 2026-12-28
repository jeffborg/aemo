import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

import { loadDispatch } from '../web/js/data.js';
import { askLive, combine, nextPoll, summariseDashboard } from '../web/js/live.js';
import { HOUR, MINUTE } from '../web/js/time.js';
import { NOW, dashboard, respond } from './fake-proxy.mjs';

const AT_1710 = Date.UTC(2026, 11, 22, 17, 10);
let summary;
let down;

beforeEach(() => {
  mock.reset();
  mock.timers.enable({ apis: ['Date'], now: NOW });
  down = false;
  summary = () => Response.json(dashboard());
  mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/live')) return summary();
    if (down) return new Response('', { status: 404 });
    const { status, type, body } = respond(url);
    return new Response(body, { status, headers: { 'Content-Type': type } });
  });
});

/** Everything known after asking once. */
async function ask(known) {
  let live = known;
  await askLive(known, (found) => (live = combine(live, found)));
  return live;
}

test('the dashboard and NEMWeb agree on what both have', async () => {
  const { detailTime, ...dispatch } = structuredClone(await loadDispatch());
  for (const region of Object.values(dispatch.regions)) for (const key of ['demand', 'wind', 'solar', 'cumulative']) delete region[key];
  assert.deepEqual(summariseDashboard(dashboard()), dispatch);
});

test('a newer dashboard price shows at once, over the previous detail', async () => {
  const known = await ask();
  assert.equal(known.detailTime, AT_1710);
  mock.timers.setTime(NOW + 4 * MINUTE);
  summary = () => Response.json(dashboard(1035, { NSW1: 500, QLD1: 1, SA1: 2, TAS1: 3, VIC1: 4 }));
  const live = await ask(known);
  assert.deepEqual([live.time, live.detailTime], [AT_1710 + 5 * MINUTE, AT_1710]);
  assert.equal(live.regions.NSW1.prices.ENERGY, 500);
  assert.equal(live.regions.NSW1.wind, 900);
});

test('detail completes a dashboard answer, and nothing older replaces it', async () => {
  const dispatch = await loadDispatch();
  const complete = combine(summariseDashboard(dashboard()), dispatch);
  assert.equal(complete.detailTime, AT_1710);
  assert.equal(complete.regions.SA1.solar, 600);
  assert.equal(combine(complete, summariseDashboard(dashboard())), complete);
  assert.equal(combine(complete, summariseDashboard(dashboard(1025))), complete);
});

test('NEMWeb is enough when the dashboard is behind or throttling', async () => {
  summary = () => Response.json(dashboard(1025));
  assert.equal((await ask()).time, AT_1710);
  summary = () => new Response('', { status: 429 });
  assert.equal((await ask()).time, AT_1710);
});

test('between prices only NEMWeb is asked', async () => {
  const known = summariseDashboard(dashboard());
  summary = () => assert.fail('asked the dashboard');
  assert.equal((await ask(known)).detailTime, AT_1710);
});

test('fails only when both sources do', async () => {
  summary = () => new Response('', { status: 429 });
  down = true;
  await assert.rejects(ask(), /NEMWeb returned 404/);
});

test('claims only the oldest interval while regions disagree', () => {
  const mixed = dashboard(1035);
  mixed.data.summary[0] = dashboard(1030).data.summary[0];
  assert.equal(summariseDashboard(mixed).time, AT_1710);
});

test('polls quickly only while something is due', () => {
  const complete = { time: AT_1710, detailTime: AT_1710 };
  assert.equal(nextPoll(complete, AT_1710 - 4 * MINUTE), 4 * MINUTE + 15_000);
  assert.equal(nextPoll(complete, AT_1710 + 20_000), 3000);
  assert.equal(nextPoll(complete, AT_1710 + 5 * MINUTE), 10_000);
  assert.equal(nextPoll(complete, AT_1710 + HOUR), 30_000);
  const waiting = { time: AT_1710, detailTime: AT_1710 - 5 * MINUTE };
  assert.equal(nextPoll(waiting, AT_1710 - 4 * MINUTE), 3000);
  assert.equal(nextPoll(waiting, AT_1710 - MINUTE), 15_000);
});
