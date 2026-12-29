import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAP_SIZE, TOWNS, frame, onScreen, placeNames, project } from '../web/js/network.js';

const NETWORK = [[132, -33000, 149000, -33200, 149200], [330, -20000, 140000, -20100, 140100]];
const within = ({ x, y }, lat, lon) => x(lon) > 0 && x(lon) < MAP_SIZE[0] && y(lat) > 0 && y(lat) < MAP_SIZE[1];
const LIMIT = { full: { places: [], lines: [0] } };

test('the map is centred on the lines, with north at the top', () => {
  const { x, y } = onScreen(frame(LIMIT, NETWORK));
  assert.equal(Math.round(x(149100)), MAP_SIZE[0] / 2);
  assert.equal(Math.round(y(-33100)), MAP_SIZE[1] / 2);
  assert.ok(y(-33000) < y(-33200));
});

test('generators that matter most are kept in view, unless they are too far away', () => {
  const inView = (view, lat, lon) => within(onScreen(view), lat, lon);
  assert.ok(inView(frame({ ...LIMIT, gens: [['A', 'solar', 100, -31500, 148000]] }, NETWORK), -31500, 148000));
  assert.ok(!inView(frame({ ...LIMIT, gens: [['A', 'solar', 10, -31500, 148000]] }, NETWORK), -31500, 148000));
  assert.ok(!inView(frame({ ...LIMIT, gens: [['A', 'solar', 100, -20000, 140000]] }, NETWORK), -20000, 140000));
});

test('there is no map without lines or a few generators', () => {
  assert.equal(frame({ gens: [['A', 'solar', 100, -31500, 148000], ['B', 'solar', 90]] }, NETWORK), null);
  assert.ok(frame({ gens: [['A', 'solar', 100, -31500, 148000], ['B', 'wind', 90, -32000, 148000]] }, NETWORK));
});

test('zoomed right out, every town is on the map', () => {
  assert.deepEqual(TOWNS.filter(([, lat, lon]) => !within(project, lat, lon)), []);
});

test('names move aside for each other', () => {
  const same = { x: (lon) => lon, y: (lat) => lat };
  const [first, second] = placeNames([['Molong', 200, 200], ['Orange', 215, 200]], same);
  assert.equal(first.left, 209);
  assert.ok(second.name && second.left < 200);
});
