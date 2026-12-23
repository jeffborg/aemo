import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadNotices, parseNotice } from '../web/js/notices.js';
import { respond } from './fake-proxy.mjs';

globalThis.fetch = async (url) => {
  const { status, body } = respond(url);
  return new Response(body, { status });
};

test('reads a notice', () => {
  const { body } = respond('https://proxy/Reports/CURRENT/Market_Notice/NEMITWEB1_MKTNOTICE_20261222.R147001');
  assert.deepEqual(parseNotice(body), {
    id: '147001',
    type: 'PRICES SUBJECT TO REVIEW',
    heading: 'Prices for interval 0 are subject to review',
    time: Date.UTC(2026, 11, 22, 16, 31),
    body: 'AEMO ELECTRICITY MARKET NOTICE\n\nText of notice 147001 with <i>odd</i> characters & all.\n\nManager NEM Real Time Operations',
  });
});

test('a notice without a reference is headed by its type', () => {
  const text = 'Creation Date :     23/12/2026     19:44:16\nNotice Type Description :         General notice\nExternal Reference      :         \n\nReason :\n\nCut short';
  const notice = parseNotice(text);
  assert.equal(notice.heading, 'General notice');
  assert.equal(notice.body, 'Cut short');
});

test('newest notices come first, whatever order AEMO lists them in', async () => {
  const { notices, total } = await loadNotices(30);
  assert.equal(total, 35);
  assert.deepEqual(notices.map((notice) => Number(notice.id)), Array.from({ length: 30 }, (_, i) => 147035 - i));
});
