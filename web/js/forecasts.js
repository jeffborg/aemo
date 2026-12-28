// How AEMO's price and demand forecasts moved through a day, against what happened.
import { listSpan, physicalRun, pointsByRegion, pricingRun, readAll } from './data.js';
import { listFiles } from './nemweb.js';
import { DAY, MINUTE, dayStamp, nemNow } from './time.js';

const HALF_HOUR = 30 * MINUTE;
const PRICES = 'PREDISPATCH.REGION_PRICES';
const DEMAND = 'PREDISPATCH.REGION_SOLUTION';

/** One half hourly forecast run, as { price, demand }: {region: [[time, value]]}. */
function forecastRun(tables) {
  return {
    price: pointsByRegion(pricingRun(tables[PRICES]), 'DATETIME', 'RRP'),
    demand: pointsByRegion(physicalRun(tables[DEMAND]), 'DATETIME', 'TOTALDEMAND'),
  };
}

function actualDay(tables) {
  const rows = pricingRun(tables['DREGION.']);
  return { price: pointsByRegion(rows, 'SETTLEMENTDATE', 'RRP'), demand: pointsByRegion(rows, 'SETTLEMENTDATE', 'TOTALDEMAND') };
}

function actualPrice(tables) {
  return pointsByRegion(tables['TRADING.PRICE'], 'SETTLEMENTDATE', 'RRP');
}

function actualDemand(tables) {
  return pointsByRegion(physicalRun(tables['DISPATCH.REGIONSUM']), 'SETTLEMENTDATE', 'TOTALDEMAND');
}

/** A day's actual [[time, value]] for a region: from the daily files as far as they go, then the 5 minute ones. */
async function loadActual(day, region, kind) {
  const names = await listFiles('Public_Prices', { match: [day - DAY, day].map((date) => `PRICES_${dayStamp(date)}`) });
  const daily = await readAll('Public_Prices', names, ['DREGION.'], undefined, actualDay);
  const points = new Map(daily.flatMap((each) => each[kind][region]).filter(([time]) => time > day && time <= day + DAY));
  const from = Math.max(day, ...points.keys());
  const to = Math.min(day + DAY, nemNow());
  if (from < to) {
    const recent =
      kind === 'price'
        ? await readAll('TradingIS_Reports', await listSpan('TradingIS_Reports', 'TRADINGIS_', from, to, 5 * MINUTE), ['TRADING.PRICE'], undefined, actualPrice)
        : await readAll('DispatchIS_Reports', await listSpan('DispatchIS_Reports', 'DISPATCHIS_', from, to, HALF_HOUR), ['DISPATCH.REGIONSUM'], undefined, actualDemand);
    for (const [time, value] of recent.flatMap((each) => each[region])) points.set(time, value);
  }
  return points;
}

/** A half hour's price is the average of its six intervals. Its demand is the level at the end. */
function halfHour(points, time, kind) {
  if (kind === 'demand') return points.get(time);
  const values = Array.from({ length: 6 }, (_, i) => points.get(time - i * 5 * MINUTE));
  return values.includes(undefined) ? undefined : values.reduce((a, b) => a + b, 0) / 6;
}

/**
 * Each half hour of a day that has a forecast, as { time, count, low, high, first, latest, actual }.
 * `runs` are [[time, value]] lists, oldest first. `actual` is missing until the half hour is over.
 */
export function compareForecasts(runs, points, day, kind) {
  const lookups = runs.map((run) => new Map(run));
  const compared = [];
  for (let time = day + HALF_HOUR; time <= day + DAY; time += HALF_HOUR) {
    const values = lookups.map((run) => run.get(time)).filter((value) => value !== undefined);
    if (!values.length) continue;
    compared.push({
      time,
      count: values.length,
      low: Math.min(...values),
      high: Math.max(...values),
      first: values[0],
      latest: values.at(-1),
      actual: halfHour(points, time, kind),
    });
  }
  return compared;
}

/** Every forecast issued since the day began, for one region. `kind` is 'price' or 'demand'. */
export async function loadForecastRange(day, region, kind, onProgress) {
  const folder = 'PredispatchIS_Reports';
  // A run is named for its first half hour, so the one named midnight is the first of the day
  const names = await listSpan(folder, 'PREDISPATCHIS_', day - HALF_HOUR, day + DAY, HALF_HOUR);
  const [runs, points] = await Promise.all([readAll(folder, names, [PRICES, DEMAND], onProgress, forecastRun), loadActual(day, region, kind)]);
  return compareForecasts(runs.map((run) => run[kind][region]), points, day, kind);
}
