import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

import { loadDispatch } from '../web/js/data.js';
import { loadLive, nextPoll, summariseDashboard } from '../web/js/live.js';
import { HOUR, MINUTE } from '../web/js/time.js';
import { NOW, dashboard, respond } from './fake-proxy.mjs';

const AT_1710 = Date.UTC(2026, 11, 22, 17, 10);
let summary;
let calls;

beforeEach(() => {
  mock.reset();
  mock.method(console, 'warn', () => {});
  mock.timers.enable({ apis: ['Date'], now: NOW });
  calls = [];
  summary = () => Response.json(dashboard());
  mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    if (url.includes('elecSummary')) return summary(options);
    const { status, type, body } = respond(url);
    return new Response(body, { status, headers: { 'Content-Type': type } });
  });
});

test('the dashboard and NEMWeb describe dispatch identically', async () => {
  assert.deepEqual(summariseDashboard(dashboard()), await loadDispatch());
});

test('uses the dashboard alone when it is up to date', async () => {
  const live = await loadLive();
  assert.equal(live.time, AT_1710);
  assert.ok(!calls.some((url) => url.includes('/Reports/')));
});

test('fetches a new key once if the old one is refused', async () => {
  let refusals = 1;
  summary = () => (refusals-- > 0 ? new Response('', { status: 401 }) : Response.json(dashboard()));
  assert.equal((await loadLive()).time, AT_1710);
  assert.equal(calls.filter((url) => url.includes('/dashboard/config')).length, 1);
  assert.ok(!calls.some((url) => url.includes('/Reports/')));
});

test('falls back to NEMWeb when the dashboard fails or stalls', async () => {
  summary = () => new Response('', { status: 500 });
  assert.equal((await loadLive()).time, AT_1710);
  summary = () => Response.json(dashboard(900));
  assert.equal((await loadLive()).time, AT_1710);
});

test('claims only the oldest interval while regions disagree', () => {
  const mixed = dashboard(1035);
  mixed.data.summary[0] = dashboard(1030).data.summary[0];
  assert.equal(summariseDashboard(mixed).time, AT_1710);
});

test('polls quickly only while a price is due', () => {
  assert.equal(nextPoll(AT_1710, AT_1710 - 4 * MINUTE), 4 * MINUTE + 15_000);
  assert.equal(nextPoll(AT_1710, AT_1710 + 20_000), 2000);
  assert.equal(nextPoll(AT_1710, AT_1710 + 5 * MINUTE), 10_000);
  assert.equal(nextPoll(AT_1710, AT_1710 + HOUR), 30_000);
});
