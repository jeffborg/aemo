import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import timer from '../worker/timer.mjs';

const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

test('the timer starts the daily job on main', async () => {
  const calls = [];
  globalThis.fetch = async (...call) => (calls.push(call), new Response(null, { status: 204 }));
  await timer.scheduled({}, { GITHUB_TOKEN: 'secret' });
  const [[url, { method, headers, body }]] = calls;
  assert.equal(calls.length, 1);
  assert.match(url, /\/jeffborg\/aemo\/actions\/workflows\/daily\.yml\/dispatches$/);
  assert.equal(method, 'POST');
  assert.equal(headers.Authorization, 'Bearer secret');
  assert.deepEqual(JSON.parse(body), { ref: 'main' });
});

test('the timer fails loudly without a token, or when GitHub refuses', async () => {
  globalThis.fetch = async () => new Response('Bad credentials', { status: 401 });
  await assert.rejects(timer.scheduled({}, {}), /GITHUB_TOKEN is not set/);
  await assert.rejects(timer.scheduled({}, { GITHUB_TOKEN: 'old' }), /401: Bad credentials/);
});
