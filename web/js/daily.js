// Yesterday's detail, boiled down once a day by tools/build_daily.py and served with the site.
import { FUELS, REGIONS } from './data.js';
import { DAY, HOUR, MINUTE } from './time.js';

const loaded = new Map();

async function load(path) {
  const response = await fetch(`data/${path}.json`);
  if (!response.ok) throw new Error(`No daily data at ${path}`);
  return response.json();
}

/** The trading days there is data for, oldest first, as the midnight each begins on. */
export async function loadDays(kind) {
  const days = (await load('days'))[kind];
  return days.map((day) => Date.UTC(day.slice(0, 4), day.slice(4, 6) - 1, day.slice(6)));
}

/** A finished day never changes, so it is only fetched once. */
export function loadDaily(kind, day) {
  const path = `${kind}/${new Date(day).toISOString().slice(0, 10).replaceAll('-', '')}`;
  if (!loaded.has(path)) {
    const file = load(path);
    file.catch(() => loaded.delete(path));
    loaded.set(path, file);
  }
  return loaded.get(path);
}

/** When a trading day starts and ends. */
export const tradingDay = (day) => [day + 4 * HOUR, day + DAY + 4 * HOUR];
/** The end of a day's nth interval. The first is 04:05. */
export const intervalTime = (day, index) => day + 4 * HOUR + (index + 1) * 5 * MINUTE;

/** Add up lists of the same length. A gap in any of them is a gap in the total. */
export const addUp = (lists) => lists[0]?.map((_, i) => (lists.some((list) => list[i] === null) ? null : lists.reduce((sum, list) => sum + list[i], 0))) ?? [];

/**
 * How far output was from target in a region, or 'NEM': { fuels, misses }.
 * fuels: [{ fuel, points: [[time, MW]], typical, under: [time, MW], over }], in the usual order.
 * misses: [{ duid, time, target, actual }], each unit's worst interval, biggest first.
 */
export function summariseErrors({ series, misses }, day, region) {
  const regions = region === 'NEM' ? REGIONS : [region];
  const fuels = FUELS.flatMap(([fuel]) => {
    const values = addUp(regions.map((id) => series[`${id}|${fuel}`]).filter(Boolean));
    const points = values.map((value, i) => [intervalTime(day, i), value]).filter(([, value]) => value !== null);
    if (!points.length) return [];
    return {
      fuel,
      points,
      typical: points.reduce((sum, [, value]) => sum + Math.abs(value), 0) / points.length,
      under: points.reduce((a, b) => (b[1] > a[1] ? b : a)),
      over: points.reduce((a, b) => (b[1] < a[1] ? b : a)),
    };
  });
  return {
    fuels,
    misses: regions
      .flatMap((id) => misses[id] ?? [])
      .map(([duid, index, target, actual]) => ({ duid, time: intervalTime(day, index), target, actual }))
      .sort((a, b) => Math.abs(b.target - b.actual) - Math.abs(a.target - a.actual))
      .slice(0, 10),
  };
}

const amount = (value) => `$${value.toLocaleString('en-AU')}`;

/** Names for the price groups between steps: "Below $0", "$0 to $50", "Over $5,000". */
export const groupNames = (steps) => [`Below ${amount(steps[0])}`, ...steps.slice(1).map((step, i) => `${amount(steps[i])} to ${amount(step)}`), `Over ${amount(steps.at(-1))}`];

/** Demand and what local generators supplied, in a region or 'NEM': { demand: [[time, MW]], output }. */
export function summariseDemand(data, day, region) {
  const sum = (kind) =>
    addUp((region === 'NEM' ? REGIONS : [region]).map((id) => data[kind][id]).filter(Boolean))
      .map((value, i) => [intervalTime(day, i), value])
      .filter(([, value]) => value !== null);
  return { demand: sum('demand'), output: sum('output') };
}

/**
 * What was on offer in a region, or 'NEM': { groups, prices, peak }.
 * groups: [{ name, points: [[time, MW]], average, atPeak }], cheapest first.
 * prices: {region: [[time, price]]}. peak: { time, region, price }, the highest of those.
 */
export function summariseBids({ steps, bands, price }, day, region) {
  const regions = (region === 'NEM' ? REGIONS : [region]).filter((id) => bands[id]);
  const prices = Object.fromEntries(
    regions.map((id) => [id, (price[id] ?? []).map((value, i) => [intervalTime(day, i), value]).filter(([, value]) => value !== null)]),
  );
  const peak = Object.entries(prices)
    .flatMap(([id, points]) => points.map(([time, value]) => ({ time, region: id, price: value })))
    .reduce((a, b) => (!a || b.price > a.price ? b : a), undefined);
  const groups = groupNames(steps).map((name, group) => {
    const points = addUp(regions.map((id) => bands[id][group])).map((value, i) => [intervalTime(day, i), value]);
    return {
      name,
      points,
      average: points.reduce((sum, [, value]) => sum + value, 0) / points.length,
      atPeak: points.find(([time]) => time === peak?.time)?.[1],
    };
  });
  return { groups, prices, peak };
}
