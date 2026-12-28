// Turns NEMWeb reports into the shapes the views draw.
import { listFiles, readLatest, readReport } from './nemweb.js';
import { DAY, HOUR, MINUTE, dayStamp, formatTime, nemNow, parseTime, stamp, startOfDay } from './time.js';

export const REGIONS = ['QLD1', 'NSW1', 'VIC1', 'SA1', 'TAS1'];
export const regionName = (id) => id.replace(/1$/, '');

// Energy, then the frequency control (FCAS) markets
export const MARKETS = [
  ['ENERGY', 'Energy'],
  ['RAISEREG', 'Raise regulation'],
  ['RAISE1SEC', 'Raise 1 second'],
  ['RAISE6SEC', 'Raise 6 seconds'],
  ['RAISE60SEC', 'Raise 60 seconds'],
  ['RAISE5MIN', 'Raise 5 minutes'],
  ['LOWERREG', 'Lower regulation'],
  ['LOWER1SEC', 'Lower 1 second'],
  ['LOWER6SEC', 'Lower 6 seconds'],
  ['LOWER60SEC', 'Lower 60 seconds'],
  ['LOWER5MIN', 'Lower 5 minutes'],
];
const priceColumn = (market) => (market === 'ENERGY' ? 'RRP' : `${market}RRP`);
const cumulativeColumn = (market) => `CUMUL_PRE_AP_${market.replace('SEC', '')}_PRICE`;
const perMarket = (value) => Object.fromEntries(MARKETS.map(([market]) => [market, value(market)]));

const DEMAND_ACTUAL = 'Operational_Demand/ACTUAL_HH';
export const DEMAND_FORECAST = 'Operational_Demand/FORECAST_HH';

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

/** Within about 1 MW of either limit. Import limits are signed the same way as flow. */
export const isAtLimit = (flow, exportLimit, importLimit) =>
  Math.abs(flow) >= 1 && (flow >= exportLimit - 1 || flow <= importLimit + 1);

export const summariseLink = (flow, high, low) => ({ flow, high, low, atLimit: isAtLimit(flow, high, low) });

export function summariseDispatch(tables) {
  const prices = byRegion(pricingRun(tables['DISPATCH.PRICE']));
  const sums = byRegion(physicalRun(tables['DISPATCH.REGIONSUM']));
  const regions = {};
  for (const id of REGIONS) {
    const sum = sums[id];
    const semiScheduled = +sum.SEMISCHEDULE_CLEAREDMW;
    regions[id] = {
      prices: perMarket((market) => +prices[id][priceColumn(market)]),
      scheduled: +sum.DISPATCHABLEGENERATION - semiScheduled,
      demand: +sum.DEMAND_AND_NONSCHEDGEN,
      wind: +sum.SS_WIND_CLEAREDMW,
      solar: +sum.SS_SOLAR_CLEAREDMW,
      cumulative: perMarket((market) => +prices[id][cumulativeColumn(market)]),
    };
  }
  const links = {};
  for (const row of physicalRun(tables['DISPATCH.INTERCONNECTORRES'])) {
    links[row.INTERCONNECTORID] = summariseLink(+row.MWFLOW, +row.EXPORTLIMIT, +row.IMPORTLIMIT);
  }
  const time = parseTime(tables['DISPATCH.PRICE'][0].SETTLEMENTDATE);
  return { time, detailTime: time, regions, links };
}

const DISPATCH = ['DISPATCH.PRICE', 'DISPATCH.REGIONSUM', 'DISPATCH.INTERCONNECTORRES'];

export const loadDispatch = () => readLatest('DispatchIS_Reports', DISPATCH, summariseDispatch);

/** The report for one 5 minute interval, which is kept for about two days. */
export async function readInterval(folder, prefix, time, wanted, reduce) {
  const name = (await listFiles(folder, { match: [`${prefix}${stamp(time)}`] })).at(-1); // a later reissue wins
  if (!name) throw new Error(`AEMO has no report for ${formatTime(time)}`);
  return readReport(folder, name, wanted, reduce);
}

export const loadDispatchAt = (time) => readInterval('DispatchIS_Reports', 'DISPATCHIS_', time, DISPATCH, summariseDispatch);

/** {region: [[time, price]]} for the next hour in 5 minute steps. */
export async function loadHourAhead(market = 'ENERGY') {
  const tables = await readLatest('P5_Reports', ['P5MIN.REGIONSOLUTION']);
  return pointsByRegion(pricingRun(tables['P5MIN.REGIONSOLUTION']), 'INTERVAL_DATETIME', priceColumn(market));
}

/** {region: [[time, price]]} in 30 minute steps to the end of the next trading day. */
export async function loadPredispatch(market = 'ENERGY') {
  const tables = await readLatest('PredispatchIS_Reports', ['PREDISPATCH.REGION_PRICES']);
  return pointsByRegion(pricingRun(tables['PREDISPATCH.REGION_PRICES']), 'DATETIME', priceColumn(market));
}

export function pointsByRegion(rows, timeColumn, valueColumn) {
  const points = Object.fromEntries(REGIONS.map((id) => [id, []]));
  for (const row of rows) {
    points[row.REGIONID]?.push([parseTime(row[timeColumn]), +row[valueColumn]]);
  }
  for (const list of Object.values(points)) list.sort((a, b) => a[0] - b[0]);
  return points;
}

/** Names of a day's files. Intervals are named by their end, so midnight belongs to the day before. */
const listDay = (folder, prefix, day, step) => listSpan(folder, prefix, day, day + DAY, step);

/** Names of the files for each `step` after `from`, up to and including `to`. */
export async function listSpan(folder, prefix, from, to, step) {
  const days = [];
  for (let day = startOfDay(from); day < to; day += DAY) days.push(`${prefix}${dayStamp(day)}`);
  const names = await listFiles(folder, { match: [...days, `${prefix}${stamp(to)}`] });
  const files = new Map();
  for (const name of names) {
    const at = name.indexOf(prefix) + prefix.length;
    files.set(name.slice(at, at + 12), name); // a later reissue wins
  }
  const found = [];
  for (let time = from + step; time <= to; time += step) {
    const name = files.get(stamp(time));
    if (name) found.push(name);
  }
  return found;
}

/** Read many files, tolerating gaps; only fails if nothing could be read. */
export async function readAll(folder, names, wanted, onProgress, reduce) {
  let count = 0;
  const results = await Promise.allSettled(
    names.map(async (name) => {
      const tables = await readReport(folder, name, wanted, reduce);
      onProgress?.(++count, names.length);
      return tables;
    }),
  );
  const read = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (names.length && !read.length) throw results[0].reason;
  return read;
}

/** Actual 5 minute prices for one day. */
export async function loadPriceHistory(day, market = 'ENERGY', onProgress) {
  const names = await listDay('TradingIS_Reports', 'TRADINGIS_', day, 5 * MINUTE);
  const reports = await readAll('TradingIS_Reports', names, ['TRADING.PRICE'], onProgress);
  return pointsByRegion(reports.flatMap((r) => r['TRADING.PRICE']), 'SETTLEMENTDATE', priceColumn(market));
}

/** The five minute interval under way, named by its end. */
const currentInterval = () => Math.ceil(nemNow() / (5 * MINUTE)) * 5 * MINUTE;

const energyPrices = (tables) => pointsByRegion(pricingRun(tables['DREGION.']), 'SETTLEMENTDATE', 'RRP');

/** {region: [[time, price]]} energy prices after `from`, up to `to`, taking what it can from the daily files. */
export async function loadPriceSpan(from, to, onProgress) {
  // Each covers the trading day from 04:00
  const days = [];
  for (let day = startOfDay(from) - DAY; day + 28 * HOUR <= to; day += DAY) if (day + 28 * HOUR > from) days.push(`PRICES_${dayStamp(day)}`);
  const files = days.length ? await listFiles('Public_Prices', { match: days }).catch(() => []) : [];
  const found = await readAll('Public_Prices', files, ['DREGION.'], undefined, energyPrices).catch(() => []);
  const daily = Object.fromEntries(REGIONS.map((id) => [id, [...new Map(found.flatMap((each) => each[id]))].sort((a, b) => a[0] - b[0])]));
  const covered = Math.min(Math.max(daily[REGIONS[0]].at(-1)?.[0] ?? from, from), to);
  const names = await listSpan('TradingIS_Reports', 'TRADINGIS_', covered, to, 5 * MINUTE);
  const reports = await readAll('TradingIS_Reports', names, ['TRADING.PRICE'], onProgress);
  const recent = pointsByRegion(reports.flatMap((r) => r['TRADING.PRICE']), 'SETTLEMENTDATE', 'RRP');
  return Object.fromEntries(
    REGIONS.map((id) => [id, [...daily[id].filter(([time]) => time > from && time <= covered), ...recent[id]]]),
  );
}

/** The last 24 hours of energy prices. */
export const loadRecentPrices = (onProgress) => loadPriceSpan(currentInterval() - DAY, currentInterval(), onProgress);

/** What counts as a price spike, in $/MWh: the level most price insurance pays out above. */
export const SPIKE = 300;

/** The next time any region's price jumps above that: { time, region, price }, or nothing. */
export function findSpike(prices, after) {
  const lookups = Object.entries(prices).map(([region, points]) => [region, new Map(points)]);
  const times = [...new Set(Object.values(prices).flatMap((points) => points.map(([time]) => time)))].sort((a, b) => a - b);
  let above = false;
  for (const time of times) {
    const [region, price] = lookups.map(([id, points]) => [id, points.get(time) ?? -Infinity]).reduce((a, b) => (b[1] > a[1] ? b : a));
    if (price > SPIKE && !above && time > after) return { time, region, price };
    above = price > SPIKE;
  }
}

/** Supply and demand in each region at one dispatch: {time, regions: {region: { available, … }}}, all in MW. */
export function summariseBalance(tables) {
  const rows = physicalRun(tables['DISPATCH.REGIONSUM']);
  const regions = {};
  for (const row of rows) {
    // Negative interchange is flow into the region
    const available = +row.AVAILABLEGENERATION - +row.NETINTERCHANGE;
    regions[row.REGIONID] = {
      available,
      demand: +row.DEMAND_AND_NONSCHEDGEN,
      // Non-scheduled output isn't in `available`, so compare with the demand that excludes it
      reserve: available - +row.TOTALDEMAND,
      wind: +row.SS_WIND_CLEAREDMW,
      solar: +row.SS_SOLAR_CLEAREDMW,
    };
  }
  return { time: parseTime(rows[0].SETTLEMENTDATE), regions };
}

/** Every 15 minutes of the last 24 hours, ending with the latest dispatch. */
export async function loadBalance(onProgress) {
  const folder = 'DispatchIS_Reports';
  const to = Math.floor(currentInterval() / (15 * MINUTE)) * 15 * MINUTE;
  const [names, [latest]] = await Promise.all([
    listSpan(folder, 'DISPATCHIS_', to - DAY, to, 15 * MINUTE),
    listFiles(folder, { limit: 1 }),
  ]);
  if (latest && !names.includes(latest)) names.push(latest);
  const reports = await readAll(folder, names, ['DISPATCH.REGIONSUM'], onProgress);
  return reports.map(summariseBalance).sort((a, b) => a.time - b.time);
}

/** Every dispatch after `from`, up to and including `to`, oldest first. */
export async function loadDispatchSpan(from, to, onProgress) {
  const names = await listSpan('DispatchIS_Reports', 'DISPATCHIS_', from, to, 5 * MINUTE);
  const history = await readAll('DispatchIS_Reports', names, DISPATCH, onProgress, summariseDispatch);
  return history.sort((a, b) => a.time - b.time);
}

/** {region: [[time, $]]} running seven day totals, each half hour since yesterday began. */
export async function loadCumulative(day, market) {
  const folder = 'DispatchIS_Reports';
  const names = await Promise.all([day - DAY, day].map((d) => listDay(folder, 'DISPATCHIS_', d, 30 * MINUTE)));
  const reports = await readAll(folder, names.flat(), ['DISPATCH.PRICE']);
  return pointsByRegion(pricingRun(reports.flatMap((r) => r['DISPATCH.PRICE'])), 'SETTLEMENTDATE', cumulativeColumn(market));
}

const threshold = (tables) => +tables['TRADING.CUMULATIVE_PRICE'][0].CUMULATIVE_PRICE_THRESHOLD;

/** The seven day energy total, in dollars, at which AEMO caps prices. It changes each July. */
export const loadThreshold = () => readLatest('Trading_Cumulative_Price', ['TRADING.CUMULATIVE_PRICE'], threshold);

/** What a day's averages are worked out from: {region: { intervals, demand, sums }}. */
export function totalPrices(tables) {
  const totals = {};
  for (const row of pricingRun(tables['DREGION.'])) {
    const total = (totals[row.REGIONID] ??= { intervals: 0, demand: 0, sums: perMarket(() => 0) });
    total.intervals++;
    total.demand += +row.TOTALDEMAND;
    for (const [market] of MARKETS) {
      total.sums[market] += +row[priceColumn(market)] * (market === 'ENERGY' ? +row.TOTALDEMAND : 1);
    }
  }
  return totals;
}

/** Average over some days: energy is weighted by demand, FCAS counts each interval equally. */
export function averagePrice(days, region, market) {
  const sum = (value) => days.reduce((total, day) => total + value(day.totals[region]), 0);
  return sum((t) => t.sums[market]) / sum((t) => (market === 'ENERGY' ? t.demand : t.intervals));
}

export const AVERAGE_DAYS = 28;
const SAVED_DAYS = 'dailyPrices';

function savedDays() {
  try {
    return JSON.parse(localStorage.getItem(SAVED_DAYS)) ?? {};
  } catch {
    return {};
  }
}

/**
 * The latest trading days as [{ time, totals }], where time is the day's end at 04:00.
 * The files are large but reduce to a few numbers, so those are saved on the device.
 */
export async function loadDailyPrices(count = AVERAGE_DAYS) {
  const files = new Map();
  for (const name of await listFiles('Public_Prices', { limit: count })) {
    files.set(name.match(/\d{8}/)[0], name); // a later reissue wins
  }
  const saved = savedDays();
  const read = async ([date, name]) => ({
    name,
    time: Date.UTC(date.slice(0, 4), date.slice(4, 6) - 1, date.slice(6)) + 28 * HOUR,
    totals: saved[name] ?? (await readReport('Public_Prices', name, ['DREGION.'], totalPrices)),
  });
  const results = await Promise.allSettled([...files].map(read));
  const days = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!days.length) throw results[0]?.reason ?? new Error('No daily prices published');
  if (count === AVERAGE_DAYS) {
    try {
      localStorage.setItem(SAVED_DAYS, JSON.stringify(Object.fromEntries(days.map((d) => [d.name, d.totals]))));
    } catch {
      // Without storage they are fetched again next time
    }
  }
  return days;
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
export const FORECAST = 'OPERATIONAL_DEMAND.FORECAST';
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
export const loadUnits = () => (units ??= fetch('units.json').then((r) => r.json()));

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

/** One SCADA report as { time, output: Map of unit to MW }. */
export function outputs(tables) {
  const rows = tables['DISPATCH.UNIT_SCADA'];
  return { time: parseTime(rows[0].SETTLEMENTDATE), output: new Map(rows.map((row) => [row.DUID, +row.SCADAVALUE])) };
}

/** Every unit's output each five minutes for the last 24 hours. */
export async function loadOutputs(onProgress) {
  const to = currentInterval();
  const names = await listSpan('Dispatch_SCADA', 'DISPATCHSCADA_', to - DAY, to, 5 * MINUTE);
  const readings = await readAll('Dispatch_SCADA', names, ['DISPATCH.UNIT_SCADA'], onProgress, outputs);
  return readings.sort((a, b) => a.time - b.time);
}

/** Half hourly snapshots of generation by fuel, plus the 5 minute reading at `at`, or the latest one. */
export async function loadSupply(day, region, onProgress, at) {
  const [unitMap, scadaNames, [latest], rooftopNames] = await Promise.all([
    loadUnits(),
    listDay('Dispatch_SCADA', 'DISPATCHSCADA_', day, 30 * MINUTE),
    listFiles('Dispatch_SCADA', at ? { match: [`DISPATCHSCADA_${stamp(at)}`] } : { limit: 1 }),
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

/** AEMO's lack of reserve (LOR) outlook, as {region: [{ time, available, … }]}, all in MW. */
export function summariseReserve(rows) {
  const points = Object.fromEntries(REGIONS.map((id) => [id, []]));
  for (const row of rows) {
    if (row.RUNTYPE !== 'LOR') continue;
    points[row.REGIONID]?.push({
      time: parseTime(row.INTERVAL_DATETIME),
      // Negative interchange is flow into the region. Reserve is this less demand.
      available: +row.UNCONSTRAINEDCAPACITY + +row.CONSTRAINEDCAPACITY - +row.NETINTERCHANGEUNDERSCARCITY,
      demand: +row.DEMAND50,
      reserve: +row.SURPLUSRESERVE,
      lor1: +row.CALCULATEDLOR1LEVEL,
      lor2: +row.CALCULATEDLOR2LEVEL,
      wind: +row.SS_WIND_UIGF,
      solar: +row.SS_SOLAR_UIGF,
      condition: +row.LORCONDITION,
    });
  }
  for (const list of Object.values(points)) list.sort((a, b) => a.time - b.time);
  return points;
}

/** The next week of reserve: PDPASA to the end of the next trading day, then STPASA. */
export async function loadReserve() {
  const read = (folder, table) => readLatest(folder, [table], (tables) => summariseReserve(tables[table]));
  const [near, far] = await Promise.all([
    read('PDPASA', 'PDPASA.REGIONSOLUTION'),
    read('Short_Term_PASA_Reports', 'STPASA.REGIONSOLUTION'),
  ]);
  return Object.fromEntries(
    REGIONS.map((id) => [id, [...near[id], ...far[id].filter(({ time }) => time > (near[id].at(-1)?.time ?? 0))]]),
  );
}
