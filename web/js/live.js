// The current 5 minute dispatch, as soon as AEMO publishes it.
//
// Two sources publish each interval within seconds of each other, and either can be
// first or be throttling, so both are asked and the newest answer wins.
import { PROXY } from '../config.js';
import { REGIONS, isAtLimit, loadDispatch } from './data.js';
import { MINUTE, parseTime } from './time.js';

const TIMEOUT = 5000;

async function loadDashboard() {
  const response = await fetch(`${PROXY}/live`, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) throw new Error(`AEMO dashboard returned ${response.status}`);
  return summariseDashboard(await response.json());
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

/** Resolves with the first answer newer than `since`, or else the newest there is. */
export async function loadLive(since = 0) {
  const sources = [loadDashboard(), loadDispatch()];
  const fresh = sources.map(async (source) => {
    const live = await source;
    if (live.time <= since) throw new Error('Nothing new');
    return live;
  });
  try {
    return await Promise.any(fresh);
  } catch {
    const results = await Promise.allSettled(sources);
    const found = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (!found.length) throw results[1].reason;
    return found.reduce((a, b) => (b.time > a.time ? b : a));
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
  if (late < 2 * MINUTE) return 3000;
  return late < 10 * MINUTE ? 10_000 : 30_000;
}
