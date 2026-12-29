import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAP_SIZE, TOWNS, frame, groupSpots, onScreen, placeNames, project, spotFor, spotsOnLine } from '../web/js/network.js';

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

const FLAT = { x: (lon) => lon, y: (lat) => lat };

test('a constraint is marked on its own line, or at the generator it holds back most', () => {
  const bent = [[132, 0, 0, 0, 100, 100, 100]];
  assert.deepEqual(spotFor('A', LIMIT, bent), { id: 'A', role: 'full', lines: [0], lat: 50, lon: 100 });
  assert.equal(spotFor('A', { trip: { places: [], lines: [0] } }, bent).role, 'trip');
  assert.deepEqual(spotFor('B', { gens: [['Unplaced', 'solar', 100], ['Placed', 'wind', 90, 5, 6]] }, bent), { id: 'B', gen: 'Placed', lines: [], lat: 5, lon: 6 });
  assert.equal(spotFor('C', { gens: [['Unplaced', 'solar', 100]] }, bent), null);
  assert.equal(spotFor('D', undefined, bent), null);
});

test('marks close together share one until there is room', () => {
  const spots = [{ id: 'A', lat: 0, lon: 0 }, { id: 'B', lat: 0, lon: 10 }, { id: 'C', lat: 0, lon: 50 }];
  const ids = (at) => groupSpots(spots, at).map((group) => group.spots.map(({ id }) => id).join(''));
  assert.deepEqual(ids(FLAT), ['AB', 'C']);
  assert.deepEqual(ids({ ...FLAT, x: (lon) => lon * 3 }), ['A', 'B', 'C']);
});

test('tapping a line finds every constraint on it', () => {
  const network = [[132, 0, 0, 0, 100], [132, 80, 0, 80, 100], [132, 5, 5, 5, 5]];
  const spots = [{ id: 'A', lines: [0] }, { id: 'B', lines: [1, 0] }, { id: 'C', lines: [1] }, { id: 'D', lines: [] }];
  const at = (point) => spotsOnLine(spots, network, FLAT, point).map(({ id }) => id);
  assert.deepEqual(at([50, 6]), ['A', 'B']);
  assert.deepEqual(at([50, 40]), []);
  assert.deepEqual(at([130, 0]), []);
  assert.deepEqual(spotsOnLine([{ id: 'P', lines: [2] }], network, FLAT, [6, 6]).length, 1);
});
