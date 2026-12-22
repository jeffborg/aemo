// The current 5 minute dispatch, as soon as AEMO publishes it.
//
// AEMO's dashboard API is called straight from the browser. It needs the key from the
// dashboard's own public config, which nemweb-proxy passes on. NEMWeb is the fallback.
import { PROXY } from '../config.js';
import { REGIONS, isAtLimit, loadDispatch } from './data.js';
import { MINUTE, nemNow, parseTime } from './time.js';

const SUMMARY = 'https://dashboards.public.aemo.com.au/NEM/v1/PWS/NEMDashboard/elecSummary';
const TIMEOUT = 5000;

let key;

async function getKey() {
  const response = await fetch(`${PROXY}/dashboard/config`, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) throw new Error(`Dashboard key unavailable (${response.status})`);
  return (await response.json()).xApiKey;
}

async function fetchSummary() {
  const request = async () => {
    key ??= await getKey();
    return fetch(SUMMARY, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(TIMEOUT) });
  };
  let response = await request();
  if (response.status === 401 || response.status === 403) {
    key = undefined; // AEMO may have changed it
    response = await request();
  }
  if (!response.ok) throw new Error(`AEMO dashboard returned ${response.status}`);
  return response.json();
}

/** The same shape as data.js's summariseDispatch. */
export function summariseDashboard({ data }) {
  const rows = Object.fromEntries(data.summary.map((row) => [row.regionId, row]));
  const regions = {};
  const links = {};
  for (const id of REGIONS) {
    const row = rows[id];
    regions[id] = {
      price: row.price,
      demand: row.totalDemand,
      scheduled: row.scheduledGeneration,
      semiScheduled: row.semischeduledGeneration,
    };
    for (const { name, value, exportlimit, importlimit } of JSON.parse(row.interconnectorFlows)) {
      links[name] = { flow: value, atLimit: isAtLimit(value, exportlimit, importlimit) };
    }
  }
  // Regions could briefly disagree while AEMO updates, so claim only the oldest
  const time = Math.min(...REGIONS.map((id) => parseTime(rows[id].settlementDate)));
  return { time, regions, links };
}

export async function loadLive() {
  let live;
  try {
    live = summariseDashboard(await fetchSummary());
    if (nemNow() - live.time < 3 * MINUTE) return live;
  } catch (error) {
    console.warn('AEMO dashboard unavailable, using NEMWeb', error);
  }
  try {
    const dispatch = await loadDispatch();
    return live && live.time >= dispatch.time ? live : dispatch;
  } catch (error) {
    if (live) return live;
    throw error;
  }
}

/**
 * How long to wait before asking again. An interval is named by its end and published
 * from about 20 seconds after it starts, so there is nothing to ask for until then.
 */
export function nextPoll(time, now) {
  const due = time + 15_000;
  if (now < due) return due - now;
  const late = now - due;
  if (late < 2 * MINUTE) return 2000;
  return late < 10 * MINUTE ? 10_000 : 30_000;
}
