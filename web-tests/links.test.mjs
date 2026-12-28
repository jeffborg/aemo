import assert from 'node:assert/strict';
import { test } from 'node:test';

import { summariseLink } from '../web/js/data.js';
import { describeLink, describeLinks, isAgainstPrice, linkHistory } from '../web/js/links.js';
import { MINUTE } from '../web/js/time.js';

/** A dispatch with the given [flow, export limit, import limit] and prices. */
const dispatch = (links, prices, time = 0) => ({
  time,
  links: Object.fromEntries(Object.entries(links).map(([id, link]) => [id, summariseLink(...link)])),
  regions: Object.fromEntries(['QLD1', 'NSW1', 'VIC1', 'SA1', 'TAS1'].map((id) => [id, { prices: { ENERGY: prices[id] ?? 50 } }])),
});

test('NSW to VIC at 17:55 on 10/10/2025 was at its limit and against price', () => {
  const link = describeLink('VIC1-NSW1', dispatch({ 'VIC1-NSW1': [-1125, -1125, -1500] }, { NSW1: 20300, VIC1: -19.99 }));
  assert.deepEqual([link.source, link.sink], ['NSW1', 'VIC1']);
  assert.equal(link.atLimit, true);
  assert.equal(link.against, true);
});

test('against price needs a flow, and a gap of at least $5', () => {
  assert.equal(isAgainstPrice(100, 50, 45), true);
  assert.equal(isAgainstPrice(100, 50, 45.1), false);
  assert.equal(isAgainstPrice(-100, 50, 45), false);
  assert.equal(isAgainstPrice(-100, 45, 50), true);
  assert.equal(isAgainstPrice(0, 500, 0), false);
});

test('the notable interconnectors come first, then the biggest flows', () => {
  const links = { 'V-S-MNSP1': [0, 0, 0], 'NSW1-QLD1': [-700, 900, -1000], 'N-Q-MNSP1': [20, 50, -100], 'V-SA': [600, 600, -600], 'VIC1-NSW1': [80, 500, -900] };
  const found = describeLinks(dispatch(links, { VIC1: 90, NSW1: 20, QLD1: 20, SA1: 120 }));
  assert.deepEqual(found.map(({ id }) => id), ['VIC1-NSW1', 'V-SA', 'NSW1-QLD1', 'N-Q-MNSP1', 'V-S-MNSP1']);
  assert.equal(found.at(-1).closed, true);
  assert.equal(found.at(-1).atLimit, false);
});

test('history joins neighbouring intervals against price, and leaves gaps for missing ones', () => {
  const at = (minutes, vic) => dispatch({ 'VIC1-NSW1': [100, 200, -300] }, { VIC1: vic, NSW1: 50 }, minutes * MINUTE);
  const { points, limits, prices, against } = linkHistory('VIC1-NSW1', [at(5, 0), at(10, 60), at(15, 60), at(20, 0), at(25, 60), dispatch({}, {}, 30 * MINUTE)]);
  assert.deepEqual(against.map((range) => range.map((time) => time / MINUTE)), [[5, 15], [20, 25]]);
  assert.equal(points.length, 5);
  assert.deepEqual(limits[0], [5 * MINUTE, -300, 200]);
  assert.deepEqual(prices.VIC1[1], [10 * MINUTE, 60]);
});
