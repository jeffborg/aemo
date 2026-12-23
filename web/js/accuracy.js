// How far AEMO's demand forecasts were from what happened.
import { DEMAND_FORECAST, FORECAST, REGIONS, sumRegions } from './data.js';
import { listFiles, readReport } from './nemweb.js';
import { DAY, HOUR, MINUTE, dayStamp, stamp } from './time.js';

const ACTUAL = 'OPERATIONAL_DEMAND.ACTUAL';
const DAILY = 'Operational_Demand/ACTUAL_DAILY';
const SAVED = 'forecastErrors';
const AREAS = ['NEM', ...REGIONS];
export const TREND_DAYS = 28;
// The shorter forecasts need 24 files for every day, so they only go back a week
export const LEAD_DAYS = 7;
export const LEADS = [
  ['one', '1Hr ahead'],
  ['four', '4Hr ahead'],
  ['day', 'Day ahead'],
];

/** Totals that averages over any number of days can be worked out from. */
export function measure(actual, forecast) {
  const totals = { count: 0, demand: 0, off: 0, squared: 0 };
  for (const [time, value] of actual) {
    const guess = forecast.get(time);
    if (guess === undefined) continue;
    totals.count++;
    totals.demand += value;
    totals.off += Math.abs(guess - value);
    totals.squared += (guess - value) ** 2;
  }
  return totals;
}

/** { mae, rmse, percent } over some days' totals, or null if there are none. */
export function errors(days) {
  const sum = (field) => days.reduce((total, day) => total + day[field], 0);
  const count = sum('count');
  if (!count) return null;
  return { mae: sum('off') / count, rmse: Math.sqrt(sum('squared') / count), percent: (sum('off') / sum('demand')) * 100 };
}

function saved() {
  try {
    return JSON.parse(localStorage.getItem(SAVED)) ?? {};
  } catch {
    return {};
  }
}

const perArea = (rows, column) => Object.fromEntries(AREAS.map((area) => [area, sumRegions(rows, area, 'INTERVAL_DATETIME', [column])]));
const actuals = (tables) => perArea(tables[ACTUAL], 'OPERATIONAL_DEMAND');

/** A run's middle forecast. */
const forecasts = (tables) => perArea(tables[FORECAST], 'OPERATIONAL_DEMAND_POE50');

/** Errors for one trading day, as {area: {one, four, day}}. Only on the hour, to halve the downloads. */
async function measureDay(start, name, withLeads) {
  const actual = await readReport(DAILY, name, [ACTUAL], actuals);
  const days = [start - DAY, start, start + DAY].map((day) => `DEMAND_HH_${dayStamp(day)}`);
  const available = await listFiles(DEMAND_FORECAST, { match: days });
  const run = async (time) => {
    const file = available.find((each) => each.includes(`DEMAND_HH_${stamp(time)}`));
    return file && readReport(DEMAND_FORECAST, file, [FORECAST], forecasts).catch(() => null);
  };
  const hours = Array.from({ length: 24 }, (_, i) => start + (5 + i) * HOUR);
  // Runs are named for their first interval and come out about 30 minutes before it ends
  const lead = async (length) => {
    const picks = await Promise.all(hours.map(async (time) => [time, await run(time - length * HOUR + 30 * MINUTE)]));
    return (area) => new Map(picks.flatMap(([time, result]) => result?.[area].filter((point) => point[0] === time) ?? []));
  };
  const noon = await run(start - 12 * HOUR); // the same day ahead run as the demand chart
  const sources = { day: (area) => new Map(noon?.[area] ?? []) };
  if (withLeads) [sources.one, sources.four] = await Promise.all([lead(1), lead(4)]);
  return Object.fromEntries(
    AREAS.map((area) => {
      const hourly = actual[area].filter(([time]) => time % HOUR === 0);
      return [area, Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, measure(hourly, source(area))]))];
    }),
  );
}

/**
 * The latest trading days as [{ time, areas }], oldest first, where time is the day's end
 * at 04:00. Past days never change, so their totals are saved on the device.
 */
export async function loadAccuracy(onProgress) {
  const files = new Map();
  for (const name of await listFiles(DAILY, { limit: TREND_DAYS })) files.set(name.match(/DAILY_(\d{8})/)[1], name);
  const known = saved();
  let count = 0;
  const results = await Promise.allSettled(
    [...files].map(async ([date, name], i) => {
      const start = Date.UTC(date.slice(0, 4), date.slice(4, 6) - 1, date.slice(6));
      const withLeads = i >= files.size - LEAD_DAYS;
      let areas = known[name];
      if (!areas || (withLeads && !areas.NEM.one)) areas = await measureDay(start, name, withLeads);
      onProgress?.(++count, files.size);
      return { name, time: start + DAY + 4 * HOUR, areas };
    }),
  );
  const days = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  if (!days.length) throw results[0]?.reason ?? new Error('No daily demand published');
  try {
    // A day with missing forecasts is tried again next time
    const complete = days.filter(({ areas }) => Object.values(areas.NEM).every((totals) => totals.count === 24));
    localStorage.setItem(SAVED, JSON.stringify(Object.fromEntries(complete.map((day) => [day.name, day.areas]))));
  } catch {
    // Without storage they are fetched again next time
  }
  return days;
}
