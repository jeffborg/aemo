import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

import { loadDispatch } from '../web/js/data.js';
import { loadLive, nextPoll, summariseDashboard } from '../web/js/live.js';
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

test('the dashboard and NEMWeb describe dispatch identically', async () => {
  assert.deepEqual(summariseDashboard(dashboard()), await loadDispatch());
});

test('takes the dashboard when it has the newer interval', async () => {
  summary = () => Response.json(dashboard(1035));
  assert.equal((await loadLive(AT_1710)).time, AT_1710 + 5 * MINUTE);
});

test('takes NEMWeb when the dashboard is behind or throttling', async () => {
  summary = () => Response.json(dashboard(1025));
  assert.equal((await loadLive(AT_1710 - 5 * MINUTE)).time, AT_1710);
  summary = () => new Response('', { status: 429 });
  assert.equal((await loadLive()).time, AT_1710);
});

test('returns the newest there is when nothing is new', async () => {
  assert.equal((await loadLive(AT_1710)).time, AT_1710);
});

test('fails only when both sources do', async () => {
  summary = () => new Response('', { status: 429 });
  down = true;
  await assert.rejects(loadLive(), /NEMWeb returned 404/);
});

test('claims only the oldest interval while regions disagree', () => {
  const mixed = dashboard(1035);
  mixed.data.summary[0] = dashboard(1030).data.summary[0];
  assert.equal(summariseDashboard(mixed).time, AT_1710);
});

test('polls quickly only while a price is due', () => {
  assert.equal(nextPoll(AT_1710, AT_1710 - 4 * MINUTE), 4 * MINUTE + 15_000);
  assert.equal(nextPoll(AT_1710, AT_1710 + 20_000), 3000);
  assert.equal(nextPoll(AT_1710, AT_1710 + 5 * MINUTE), 10_000);
  assert.equal(nextPoll(AT_1710, AT_1710 + HOUR), 30_000);
});
