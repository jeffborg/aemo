// The current 5 minute dispatch, as soon as AEMO publishes it.
//
// Two sources publish each interval within seconds of each other, and either can be
// first or be throttling, so both are asked. Only NEMWeb has the detail: demand, wind,
// solar and cumulative prices.
import { PROXY } from '../config.js';
import { MARKETS, REGIONS, isAtLimit, loadDispatch } from './data.js';
import { MINUTE, nemNow, parseTime } from './time.js';

const TIMEOUT = 5000;
const PUBLISHED_AFTER = 15_000;

async function loadDashboard() {
  const response = await fetch(`${PROXY}/live`, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) throw new Error(`AEMO dashboard returned ${response.status}`);
  return summariseDashboard(await response.json());
}

// "RAISE1SEC" is raise1SecRrp there
const dashboardColumn = (market) =>
  market === 'ENERGY' ? 'rrp' : `${market.toLowerCase().replace(/(sec|min|reg)$/, (unit) => unit[0].toUpperCase() + unit.slice(1))}Rrp`;

/** The same shape as data.js's summariseDispatch, without the detail. */
export function summariseDashboard({ data }) {
  const byRegion = (rows) => Object.fromEntries(rows.map((row) => [row.regionId, row]));
  const rows = byRegion(data.summary);
  const prices = byRegion(data.prices);
  const regions = {};
  const links = {};
  for (const id of REGIONS) {
    const row = rows[id];
    regions[id] = {
      prices: {
        ...Object.fromEntries(MARKETS.map(([market]) => [market, prices[id][dashboardColumn(market)]])),
        ENERGY: row.price,
      },
      scheduled: row.scheduledGeneration,
    };
    for (const { name, value, exportlimit, importlimit } of JSON.parse(row.interconnectorFlows)) {
      links[name] = { flow: value, atLimit: isAtLimit(value, exportlimit, importlimit) };
    }
  }
  // Regions could briefly disagree while AEMO updates, so claim only the oldest
  const time = Math.min(...REGIONS.map((id) => parseTime(rows[id].settlementDate)));
  return { time, regions, links };
}

/**
 * Add an answer to what is already known. The newest prices win, keeping the previous
 * interval's detail until its own arrives. Returns `known` itself if nothing is new.
 */
export function combine(known, found) {
  if (!known) return found;
  if (found.time === known.time && known.detailTime === known.time) return known;
  const newest = found.time > known.time || (found.time === known.time && found.detailTime) ? found : known;
  const detailed = (found.detailTime ?? 0) > (known.detailTime ?? 0) ? found : known;
  if (newest === detailed) return newest;
  const regions = {};
  for (const id of REGIONS) {
    const { demand, wind, solar, cumulative } = detailed.regions[id];
    regions[id] = { ...newest.regions[id], demand, wind, solar, cumulative };
  }
  return { ...newest, detailTime: detailed.detailTime, regions };
}

/** Ask for the latest dispatch, passing on each answer as it arrives. Fails only if all do. */
export async function askLive(known, onFound) {
  // Between prices there is only the detail left to ask for
  const due = !known || nemNow() >= known.time + PUBLISHED_AFTER;
  const sources = due ? [loadDashboard(), loadDispatch()] : [loadDispatch()];
  const results = await Promise.allSettled(sources.map(async (source) => onFound(await source)));
  if (results.every((r) => r.status === 'rejected')) throw results.at(-1).reason;
}

/**
 * How long to wait before asking again. An interval is named by its end and published
 * from about 20 seconds after it starts, so there is no price to ask for until then.
 */
export function nextPoll({ time, detailTime }, now) {
  const due = time + PUBLISHED_AFTER;
  if (now < due) {
    if (detailTime === time) return due - now;
    const age = now - (time - 5 * MINUTE);
    return Math.min(due - now, age < 3 * MINUTE ? 3000 : 15_000);
  }
  const late = now - due;
  if (late < 2 * MINUTE) return 3000;
  return late < 10 * MINUTE ? 10_000 : 30_000;
}
