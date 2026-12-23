// Fetching and parsing NEMWeb reports through nemweb-proxy.
import { PROXY } from '../config.js';

const MAX_PARALLEL = 12;
const RETRIES = 3;

const THROTTLE_PAUSE = 5000;

let active = 0;
let pausedUntil = 0;
const waiting = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withSlot(task) {
  if (active >= MAX_PARALLEL) await new Promise((resolve) => waiting.push(resolve));
  else active++;
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

async function request(path) {
  for (let attempt = 1; ; attempt++) {
    let failure;
    const pause = pausedUntil - Date.now();
    if (pause > 0) await sleep(pause);
    try {
      const response = await fetch(`${PROXY}/Reports/CURRENT/${path}`);
      if (response.ok) return response;
      failure = new Error(`NEMWeb returned ${response.status} for ${path}`);
      // 403 is how nemweb throttles bursts: hold every request back, then try again
      if (response.status === 403 || response.status === 429) pausedUntil = Date.now() + THROTTLE_PAUSE;
      else if (response.status < 500) failure.permanent = true;
    } catch (error) {
      failure = error;
    }
    if (failure.permanent || attempt === RETRIES) throw failure;
    await sleep(400 * 2 ** attempt);
  }
}

/** File names in a folder, oldest first. Reports are zips, notices plain files. Filters here too, as older proxies ignore the query. */
export async function listFiles(folder, { match = [], limit, type = 'zip' } = {}) {
  const query = new URLSearchParams();
  if (match.length) query.set('match', match.join(','));
  if (limit) query.set('limit', limit);
  const { items } = await withSlot(async () => (await request(`${folder}/?${query}`)).json());
  const names = items
    .filter((item) => item.type === type)
    .map((item) => item.name)
    .filter((name) => !match.length || match.some((text) => name.includes(text)))
    .sort();
  return limit ? names.slice(-limit) : names;
}

/** Inflate the first entry of a zip as it arrives. */
export function unzipStream(body) {
  let header = new Uint8Array(0);
  let remaining = -1; // compressed bytes left, or -1 until the local header is read
  const entry = new TransformStream({
    transform(chunk, controller) {
      if (remaining < 0) {
        const joined = new Uint8Array(header.length + chunk.length);
        joined.set(header);
        joined.set(chunk, header.length);
        header = joined;
        if (header.length < 30) return;
        const view = new DataView(header.buffer);
        if (view.getUint32(0, true) !== 0x04034b50) throw new Error('Not a zip file');
        if (view.getUint16(8, true) !== 8) throw new Error('Unsupported zip compression');
        const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
        if (header.length < start) return;
        remaining = view.getUint32(18, true);
        if (!remaining) throw new Error('Unsupported zip: entry size missing');
        chunk = header.subarray(start);
      }
      // Drop the central directory, which DecompressionStream rejects as junk
      const data = chunk.subarray(0, remaining);
      remaining -= data.length;
      if (data.length) controller.enqueue(data);
    },
    flush() {
      if (remaining) throw new Error('Truncated zip file');
    },
  });
  return body.pipeThrough(entry).pipeThrough(new DecompressionStream('deflate-raw'));
}

/**
 * Read the wanted tables ("DISPATCH.PRICE") from an AEMO CSV stream as arrays of
 * row objects. Stops as soon as they have all gone past: the bulk of the dispatch
 * and predispatch reports is constraint data that comes last. Some reports repeat a
 * table in a newer version, where the first is enough.
 */
export async function parseReport(stream, wanted) {
  const tables = Object.fromEntries(wanted.map((name) => [name, []]));
  const seen = new Set();
  let columns = null;
  let current = null;
  let version = null;
  let done = false;

  const readLine = (line) => {
    const kind = line[0];
    if (kind === 'D' && !current) return;
    if (kind !== 'D' && kind !== 'I') return;
    const cells = line.trimEnd().split(',');
    if (kind === 'I') {
      const name = `${cells[1]}.${cells[2]}`;
      if (seen.has(name) && cells[3] !== version && seen.size === wanted.length) {
        done = true;
        return;
      }
      current = tables[name] ?? null;
      columns = cells;
      if (current) {
        seen.add(name);
        version = cells[3];
      } else if (seen.size === wanted.length) done = true;
      return;
    }
    const row = {};
    for (let i = 4; i < columns.length; i++) row[columns[i]] = cells[i]?.replaceAll('"', '');
    current.push(row);
  };

  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  while (!done) {
    const { value, done: ended } = await reader.read();
    if (ended) {
      if (rest) readLine(rest);
      return tables;
    }
    const lines = (rest + value).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      readLine(line);
      if (done) break;
    }
  }
  reader.cancel().catch(() => {});
  return tables;
}

const reports = new Map();

function keep(key, load) {
  if (!reports.has(key)) {
    const report = withSlot(load);
    report.catch(() => reports.delete(key));
    reports.set(key, report);
  }
  return reports.get(key);
}

/**
 * Fetch and parse one published file. Files never change, so results are kept, after
 * boiling them down with `reduce` if given. Name the function if a file has more than one.
 */
export function readReport(folder, name, wanted, reduce = (tables) => tables) {
  const path = `${folder}/${name}`;
  return keep(`${path} ${wanted} ${reduce.name}`, async () => {
    const response = await request(path);
    return reduce(await parseReport(unzipStream(response.body), wanted));
  });
}

/** Fetch one plain text file, keeping what `parse` makes of it. */
export function readText(folder, name, parse) {
  const path = `${folder}/${name}`;
  return keep(path, async () => parse(await (await request(path)).text()));
}

export async function readLatest(folder, wanted, reduce) {
  const [name] = await listFiles(folder, { limit: 1 });
  if (!name) throw new Error(`No files in ${folder}`);
  return readReport(folder, name, wanted, reduce);
}
