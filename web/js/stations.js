// Output of individual power stations.
import { loadUnits, outputs, loadOutputs, loadRecentPrices } from './data.js';
import { readLatest } from './nemweb.js';
import { MINUTE } from './time.js';

/** Group reporting units into [{ name, region, fuels, maximum, output, units }], biggest output first. */
export function groupStations(unitMap, reading) {
  const stations = new Map();
  for (const [duid, [fuel, region, name, maximum]] of Object.entries(unitMap)) {
    const output = reading.get(duid);
    if (output === undefined) continue;
    const station = stations.get(name) ?? { name, region, maximum: 0, output: 0, units: [] };
    station.maximum += maximum;
    station.output += output;
    station.units.push({ duid, fuel, maximum, output });
    stations.set(name, station);
  }
  for (const station of stations.values()) {
    station.units.sort((a, b) => b.maximum - a.maximum);
    station.fuels = [...new Set(station.units.map((unit) => unit.fuel))]; // main fuel first
  }
  return [...stations.values()].sort((a, b) => b.output - a.output || a.name.localeCompare(b.name));
}

export async function loadStations() {
  const [unitMap, latest] = await Promise.all([loadUnits(), readLatest('Dispatch_SCADA', ['DISPATCH.UNIT_SCADA'], outputs)]);
  return { time: latest.time, stations: groupStations(unitMap, latest.output) };
}

/** What output earned at the regional price, in dollars. Each point stands for five minutes. */
export function energyValue(points, prices) {
  const priceAt = new Map(prices);
  return points.reduce((sum, [time, mw]) => sum + (mw * (priceAt.get(time) ?? 0) * 5 * MINUTE) / (60 * MINUTE), 0);
}

/** The last 24 hours of a station: { points: [[time, MW]], value }. */
export async function loadStationHistory({ units, region }, onProgress) {
  const [readings, prices] = await Promise.all([loadOutputs(onProgress), loadRecentPrices()]);
  const points = [];
  for (const { time, output } of readings) {
    const values = units.map(({ duid }) => output.get(duid)).filter((value) => value !== undefined);
    if (values.length) points.push([time, values.reduce((a, b) => a + b, 0)]);
  }
  return { points, value: energyValue(points, prices[region]) };
}
