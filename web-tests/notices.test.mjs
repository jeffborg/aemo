import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadNotices, parseNotice, priceEvents } from '../web/js/notices.js';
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
    heading: 'Prices for interval 22-Dec-2026 10:00 are subject to review',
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

const DAY_START = Date.UTC(2026, 11, 22);
const at = (time) => DAY_START + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * 60_000;
const notice = (time, heading, body = '', type = 'RESERVE NOTICE') => ({ time: at(time), heading, body, type });
const events = (notices, region = 'NEM', now = at('23:59')) => priceEvents(notices, DAY_START, region, now).map(({ title, from, to, lines, pending }) => ({ title, from, to, lines, pending: Boolean(pending) }));

test('price reviews join up, and take the latest word on each interval', () => {
  const review = (time, outcome) => notice('16:00', `Prices for interval 22-Dec-2026 ${time} are ${outcome}`);
  const found = events([review('12:00', 'subject to review'), review('12:05', 'subject to review'), review('15:00', 'subject to review'), review('12:05', 'now confirmed'), review('12:00', 'now confirmed')]);
  assert.deepEqual(found, [
    { title: 'Prices reviewed, no change', from: at('11:55'), to: at('12:05'), lines: ['11:55 to 12:05, 2 intervals'], pending: false },
    { title: 'Prices under review, and may change', from: at('14:55'), to: at('15:00'), lines: ['14:55 to 15:00, 1 interval'], pending: true },
  ]);
});

test('flow limits run until they stop, for the regions at either end', () => {
  const limit = (link, change, time) => notice(time, `NEGRES CONSTRAINT NRM_${link} ${change} operating from 22 December 2026 ${time}`);
  const notices = [limit('NSW1_SA1', 'ceased', '01:00'), limit('VIC1_NSW1', 'started', '15:00'), limit('VIC1_NSW1', 'ceased', '16:00'), limit('SA1_VIC1', 'started', '17:00')];
  const spans = (region) => events(notices, region, at('18:00')).map(({ title, from, to }) => [title.replace('AEMO limited flow from ', ''), from, to]);
  assert.deepEqual(spans('NSW1'), [['NSW to SA', DAY_START, at('01:00')], ['VIC to NSW', at('15:00'), at('16:00')]]);
  assert.deepEqual(spans('SA1').at(-1), ['SA to VIC', at('17:00'), at('18:00')]);
  assert.deepEqual(spans('TAS1'), []);
});

test('reserve notices within an hour are read together, and find their region in the text', () => {
  const notices = [
    notice('11:16', 'PDPASA - Forecast Lack Of Reserve Level 1 (LOR1) in the Vic Region on 22/12/2026'),
    notice('11:40', 'INTENTION TO COMMENCE RERT CONTRACT NEGOTIATIONS', 'additional reserve - VIC1 Region- 22/12/2026', 'MARKET INTERVENTION'),
    notice('15:00', 'RESERVE NOTICE MT PASA 22 December 2026'),
    notice('16:00', 'Actual Lack Of Reserve Level 2 (LOR2) in the NSW region - 22/12/2026'),
  ];
  assert.deepEqual(events(notices, 'VIC1').map(({ lines }) => lines), [['11:16 Forecast Lack Of Reserve Level 1 (LOR1) in the Vic Region', '11:40 Intention to commence RERT contract negotiations']]);
  assert.equal(events(notices).length, 2);
  assert.deepEqual(events(notices, 'QLD1'), []);
});
