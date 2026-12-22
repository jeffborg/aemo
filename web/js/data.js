// Turns NEMWeb reports into the shapes the views draw.
import { listFiles, readLatest, readReport } from './nemweb.js';
import { DAY, HOUR, MINUTE, dayStamp, nemNow, parseTime, stamp } from './time.js';

export const REGIONS = ['QLD1', 'NSW1', 'VIC1', 'SA1', 'TAS1'];
export const regionName = (id) => id.replace(/1$/, '');

const DEMAND_ACTUAL = 'Operational_Demand/ACTUAL_HH';
const DEMAND_FORECAST = 'Operational_Demand/FORECAST_HH';

const byRegion = (rows) => Object.fromEntries(rows.map((row) => [row.REGIONID, row]));

/**
 * During an AEMO intervention a report carries two runs: 0 sets the price and
 * 1 is what was physically dispatched.
 */
export const pricingRun = (rows) => rows.filter((row) => row.INTERVENTION === '0');
export function physicalRun(rows) {
  const intervened = rows.filter((row) => row.INTERVENTION === '1');
  return intervened.length ? intervened : rows;
}

/** Import limits are signed the same way as flow. */
export const isAtLimit = (flow, exportLimit, importLimit) =>
  Math.abs(flow) >= 1 && (flow >= exportLimit - 0.5 || flow <= importLimit + 0.5);

export function summariseDispatch(tables) {
  const prices = byRegion(pricingRun(tables['DISPATCH.PRICE']));
  const sums = byRegion(physicalRun(tables['DISPATCH.REGIONSUM']));
  const regions = {};
  for (const id of REGIONS) {
    const sum = sums[id];
    const semiScheduled = +sum.SEMISCHEDULE_CLEAREDMW;
    regions[id] = {
      price: +prices[id].RRP,
      demand: +sum.TOTALDEMAND,
      scheduled: +sum.DISPATCHABLEGENERATION - semiScheduled,
      semiScheduled,
    };
  }
  const links = {};
  for (const row of physicalRun(tables['DISPATCH.INTERCONNECTORRES'])) {
    const flow = +row.MWFLOW;
    links[row.INTERCONNECTORID] = { flow, atLimit: isAtLimit(flow, +row.EXPORTLIMIT, +row.IMPORTLIMIT) };
  }
  return { time: parseTime(tables['DISPATCH.PRICE'][0].SETTLEMENTDATE), regions, links };
}

export async function loadDispatch() {
  return summariseDispatch(
    await readLatest('DispatchIS_Reports', [
      'DISPATCH.PRICE',
      'DISPATCH.REGIONSUM',
      'DISPATCH.INTERCONNECTORRES',
    ]),
  );
}

/** {region: [[time, price]]} for the next hour in 5 minute steps. */
export async function loadHourAhead() {
  const tables = await readLatest('P5_Reports', ['P5MIN.REGIONSOLUTION']);
  return pointsByRegion(pricingRun(tables['P5MIN.REGIONSOLUTION']), 'INTERVAL_DATETIME', 'RRP');
}

/** {region: [[time, price]]} in 30 minute steps to the end of the next trading day. */
export async function loadPredispatch() {
  const tables = await readLatest('PredispatchIS_Reports', ['PREDISPATCH.REGION_PRICES']);
  return pointsByRegion(pricingRun(tables['PREDISPATCH.REGION_PRICES']), 'DATETIME', 'RRP');
}

function pointsByRegion(rows, timeColumn, valueColumn) {
  const points = Object.fromEntries(REGIONS.map((id) => [id, []]));
  for (const row of rows) {
    points[row.REGIONID]?.push([parseTime(row[timeColumn]), +row[valueColumn]]);
  }
  for (const list of Object.values(points)) list.sort((a, b) => a[0] - b[0]);
  return points;
}

/** Names of a day's files. Intervals are named by their end, so midnight belongs to the day before. */
async function listDay(folder, prefix, day, step) {
  const names = await listFiles(folder, {
    match: [`${prefix}${dayStamp(day)}`, `${prefix}${stamp(day + DAY)}`],
  });
  const files = new Map();
  for (const name of names) {
    const at = name.indexOf(prefix) + prefix.length;
    files.set(name.slice(at, at + 12), name); // a later reissue wins
  }
  const found = [];
  for (let time = day + step; time <= day + DAY; time += step) {
    const name = files.get(stamp(time));
    if (name) found.push(name);
  }
  return found;
}

/** Read many files, tolerating gaps; only fails if nothing could be read. */
async function readAll(folder, names, wanted, onProgress) {
  let count = 0;
  const results = await Promise.allSettled(
    names.map(async (name) => {
      const tables = await readReport(folder, name, wanted);
      onProgress?.(++count, names.length);
      return tables;
    }),
  );
  const read = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (names.length && !read.length) throw results[0].reason;
  return read;
}

/** Actual 5 minute prices for one day. */
export async function loadPriceHistory(day, onProgress) {
  const names = await listDay('TradingIS_Reports', 'TRADINGIS_', day, 5 * MINUTE);
  const reports = await readAll('TradingIS_Reports', names, ['TRADING.PRICE'], onProgress);
  return pointsByRegion(reports.flatMap((r) => r['TRADING.PRICE']), 'SETTLEMENTDATE', 'RRP');
}

/** Points summed over the selected regions, keeping only times every region reported. */
export function sumRegions(rows, region, timeColumn, columns) {
  const wanted = region === 'NEM' ? REGIONS : [region];
  const totals = new Map();
  for (const row of rows) {
    if (!wanted.includes(row.REGIONID)) continue;
    const time = parseTime(row[timeColumn]);
    const total = totals.get(time) ?? { regions: 0, values: columns.map(() => 0) };
    total.regions++;
    columns.forEach((column, i) => (total.values[i] += +row[column]));
    totals.set(time, total);
  }
  return [...totals]
    .filter(([, total]) => total.regions === wanted.length)
    .map(([time, total]) => [time, ...total.values])
    .sort((a, b) => a[0] - b[0]);
}

const inDay = (day) => ([time]) => time > day && time <= day + DAY;
const FORECAST = 'OPERATIONAL_DEMAND.FORECAST';
const POE = ['OPERATIONAL_DEMAND_POE50', 'OPERATIONAL_DEMAND_POE90', 'OPERATIONAL_DEMAND_POE10'];

export async function loadDemandActual(day, region) {
  const names = await listDay(DEMAND_ACTUAL, 'DEMAND_HH_', day, 30 * MINUTE);
  const reports = await readAll(DEMAND_ACTUAL, names, ['OPERATIONAL_DEMAND.ACTUAL']);
  const rows = reports.flatMap((r) => r['OPERATIONAL_DEMAND.ACTUAL']);
  return sumRegions(rows, region, 'INTERVAL_DATETIME', ['OPERATIONAL_DEMAND']);
}

/** The run issued about midday the day before: [[time, poe50, poe90, poe10]]. */
export async function loadDemandDayAhead(day, region) {
  const noon = day - 12 * HOUR;
  const [name] = await listFiles(DEMAND_FORECAST, { match: [`DEMAND_HH_${stamp(noon)}`] });
  if (!name) return [];
  const tables = await readReport(DEMAND_FORECAST, name, [FORECAST]);
  return sumRegions(tables[FORECAST], region, 'INTERVAL_DATETIME', POE).filter(inDay(day));
}

/**
 * What was forecast for each half hour a fixed time beforehand. A run is named for
 * its first interval and published about 30 minutes before that interval ends.
 */
export async function loadDemandLead(day, region, hours) {
  const offset = hours * HOUR - 30 * MINUTE;
  const days = [day - DAY, day].map((d) => `DEMAND_HH_${dayStamp(d)}`);
  const available = await listFiles(DEMAND_FORECAST, { match: days });
  const picks = [];
  for (let time = day + 30 * MINUTE; time <= day + DAY; time += 30 * MINUTE) {
    const name = available.find((n) => n.includes(`DEMAND_HH_${stamp(time - offset)}`));
    if (name) picks.push({ time, name });
  }
  const points = await Promise.all(
    picks.map(async ({ time, name }) => {
      const tables = await readReport(DEMAND_FORECAST, name, [FORECAST]).catch(() => null);
      const rows = tables ? sumRegions(tables[FORECAST], region, 'INTERVAL_DATETIME', POE) : [];
      return rows.find((point) => point[0] === time);
    }),
  );
  return points.filter(Boolean).map(([time, poe50]) => [time, poe50]);
}

/** {region: [time, MW]} highest forecast half hour over the next 24 hours. */
export async function loadPeakDemand() {
  const tables = await readLatest(DEMAND_FORECAST, [FORECAST]);
  const end = nemNow() + DAY;
  return Object.fromEntries(
    REGIONS.map((id) => {
      const points = sumRegions(tables[FORECAST], id, 'INTERVAL_DATETIME', POE);
      const upcoming = points.filter(([time]) => time <= end);
      return [id, upcoming.reduce((best, point) => (point[1] > best[1] ? point : best))];
    }),
  );
}

export const FUELS = [
  ['brown_coal', 'Brown coal'],
  ['black_coal', 'Black coal'],
  ['wind', 'Wind'],
  ['rooftop', 'Rooftop solar'],
  ['solar', 'Large solar'],
  ['battery', 'Battery'],
  ['gas', 'Gas'],
  ['hydro', 'Hydro'],
  ['other', 'Other'],
];

let units;
const loadUnits = () => (units ??= fetch('units.json').then((r) => r.json()));

export function generationByFuel(rows, unitMap, region) {
  const totals = Object.fromEntries(FUELS.map(([fuel]) => [fuel, 0]));
  totals.charging = 0;
  for (const { DUID, SCADAVALUE } of rows) {
    const [fuel, unitRegion] = unitMap[DUID] ?? [];
    if (!fuel || (region !== 'NEM' && unitRegion !== region)) continue;
    const value = +SCADAVALUE;
    if (value > 0) totals[fuel] += value;
    else if (fuel === 'battery') totals.charging -= value;
  }
  return totals;
}

/** Half hourly snapshots of generation by fuel, ending with the latest 5 minute reading. */
export async function loadSupply(day, region, onProgress) {
  const [unitMap, scadaNames, [latest], rooftopNames] = await Promise.all([
    loadUnits(),
    listDay('Dispatch_SCADA', 'DISPATCHSCADA_', day, 30 * MINUTE),
    listFiles('Dispatch_SCADA', { limit: 1 }),
    listFiles('ROOFTOP_PV/ACTUAL', { match: [`SATELLITE_${dayStamp(day)}`] }),
  ]);
  if (latest && !scadaNames.includes(latest)) scadaNames.push(latest);
  const [scada, rooftop] = await Promise.all([
    readAll('Dispatch_SCADA', scadaNames, ['DISPATCH.UNIT_SCADA'], onProgress),
    readAll('ROOFTOP_PV/ACTUAL', rooftopNames, ['ROOFTOP.ACTUAL']),
  ]);
  const solar = sumRegions(
    rooftop.flatMap((r) => r['ROOFTOP.ACTUAL']),
    region,
    'INTERVAL_DATETIME',
    ['POWER'],
  );
  const snapshots = scada.map((tables) => {
    const rows = tables['DISPATCH.UNIT_SCADA'];
    const time = parseTime(rows[0].SETTLEMENTDATE);
    const fuels = generationByFuel(rows, unitMap, region);
    // Rooftop estimates run up to an hour behind, so carry the last one forward
    const estimate = solar.findLast(([t]) => t <= time && time - t <= 90 * MINUTE);
    fuels.rooftop = estimate?.[1] ?? 0;
    return { time, fuels };
  });
  return {
    snapshots: snapshots.sort((a, b) => a.time - b.time),
    rooftopTime: solar.at(-1)?.[0],
  };
}
