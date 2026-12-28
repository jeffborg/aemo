// AEMO's market notices: one small text file each.
import { listFiles, readText } from './nemweb.js';
import { DAY, HOUR, MINUTE, dayStamp, formatTime } from './time.js';

const FOLDER = 'Market_Notice';

/** Pull a notice apart. The heading drops AEMO's "[EventId:…]" reference. */
export function parseNotice(text) {
  const field = (name) => text.match(new RegExp(`^${name}[ \\t]*:[ \\t]*(.*?)[ \\t]*\\r?$`, 'm'))?.[1] ?? '';
  const [day, month, year, hour = 0, minute = 0] = (field('Creation Date').match(/\d+/g) ?? []).map(Number);
  const body = text.match(/^Reason[ \t]*:[ \t]*\r?\n([\s\S]*?)(?:^-{20,}[ \t]*\r?\n?END OF REPORT|(?![\s\S]))/m)?.[1] ?? '';
  return {
    id: field('Notice ID'),
    type: field('Notice Type ID'),
    heading: field('External Reference').replace(/^\[EventId:[^\]]*\]\s*/, '') || field('Notice Type Description'),
    time: Date.UTC(year, month - 1, day, hour, minute),
    body: body.replaceAll('\r', '').replace(/\n{3,}/g, '\n\n').trim(),
  };
}

const number = (name) => Number(name.split('.R')[1]);

/**
 * The latest notices, newest first, and how many there are in all. AEMO touches old
 * files again, so the order comes from the notice number that ends each name.
 */
export async function loadNotices(count) {
  const names = (await listFiles(FOLDER, { type: 'file' })).filter(number).sort((a, b) => number(b) - number(a));
  const loaded = await Promise.allSettled(names.slice(0, count).map((name) => readText(FOLDER, name, parseNotice)));
  const notices = loaded.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  if (loaded.length && !notices.length) throw loaded[0].reason;
  return { notices, total: names.length };
}

/** One day's notices, oldest first. */
export async function loadDayNotices(day) {
  const names = (await listFiles(FOLDER, { type: 'file', match: [`_${dayStamp(day)}.`] })).filter(number).sort((a, b) => number(a) - number(b));
  const loaded = await Promise.allSettled(names.map((name) => readText(FOLDER, name, parseNotice)));
  return loaded.filter((result) => result.status === 'fulfilled').map((result) => result.value);
}

const REVIEW = /^Prices for interval (\d+-\w+-\d+ \d+:\d+) (.*)/i;
const RESIDUE = /NRM_(\w+?1)_(\w+?1) (started|ceased) operating from (\d+ \w+ \d+ \d+:\d+)/;
const RESERVE = /\bLOR ?\d?\b|\bRERT\b|lack of reserve/i;
const REGION = /\b(QLD|NSW|VIC|SA|TAS)1?\s+region/i;

/** "28-Dec-2026 16:35" or "28 December 2026 16:35" */
const parseWords = (text) => Date.parse(`${text.replaceAll('-', ' ')} UTC`);

/** AEMO's heading in ordinary case, without the forecast's name or the date it's for. */
export const tidyHeading = (heading) =>
  heading
    .replace(/^\[?\s*(PD|ST)PASA\s*-\s*/, '')
    .replace(/\s*(-|on)\s*\d+\/\d+\/\d+\.?$/, '')
    .replace(/\b[A-Z][A-Z-]+\b/g, (word) => (/^(AEMO|RERT|LOR|QLD|NSW|VIC|SA|TAS)$/.test(word) ? word : word.toLowerCase()))
    .replace(/^an? /, '')
    .replace(/^./, (letter) => letter.toUpperCase());

/** Join events that nearly touch, if `same` says they belong together. */
function join(events, gap, same) {
  const joined = [];
  for (const event of events) {
    const last = joined.findLast((each) => same(each, event));
    if (last && event.from - last.to <= gap) {
      last.to = Math.max(last.to, event.to);
      last.count += event.count;
      last.lines.push(...event.lines);
    } else joined.push({ ...event, lines: [...event.lines] });
  }
  return joined;
}

/**
 * The notices that explain a day's prices, oldest first, from notices in the order issued:
 * [{ kind, from, to, count, title, lines, pending }]. `region` is 'NEM' for all of them.
 */
export function priceEvents(notices, day, region, now) {
  const reviews = new Map(); // interval -> latest word on it
  const limits = [];
  const reserve = [];
  const wanted = (...regions) => region === 'NEM' || regions.includes(region);
  for (const { heading, body, time, type } of notices) {
    const [, interval, outcome] = heading.match(REVIEW) ?? [];
    const [, source, sink, change, at] = heading.match(RESIDUE) ?? [];
    if (interval) {
      reviews.set(parseWords(interval), /subject to review/i.test(outcome) ? 'pending' : /confirmed|unchanged/i.test(outcome) ? 'confirmed' : 'revised');
    } else if (source) {
      const open = limits.findLast((each) => each.source === source && each.sink === sink && each.to === null);
      if (change === 'started') limits.push({ source, sink, from: parseWords(at), to: null });
      else if (open) open.to = parseWords(at);
      else limits.push({ source, sink, from: day, to: parseWords(at) });
    } else if (type !== 'RECLASSIFY CONTINGENCY' && RESERVE.test(heading)) {
      const place = (heading.match(REGION) ?? body.match(REGION))?.[1].toUpperCase();
      if (!place || wanted(`${place}1`)) reserve.push({ kind: 'reserve', from: time, to: time, count: 1, title: 'Low reserve', lines: [`${formatTime(time)} ${tidyHeading(heading)}`] });
    }
  }
  const end = Math.min(day + DAY, now);
  const titles = { pending: 'Prices under review, and may change', confirmed: 'Prices reviewed, no change', revised: 'Prices changed after a review' };
  const span = ({ from, to }) => `${formatTime(from)} to ${formatTime(to)}`;
  const events = [
    ...join(
      [...reviews].sort(([a], [b]) => a - b).map(([time, status]) => ({ kind: 'review', status, pending: status === 'pending', from: time - 5 * MINUTE, to: time, count: 1, title: titles[status], lines: [] })),
      30 * MINUTE,
      (a, b) => a.status === b.status,
    ).map((event) => ({ ...event, lines: [`${span(event)}, ${event.count} ${event.count === 1 ? 'interval' : 'intervals'}`] })),
    ...join(
      limits
        .filter(({ source, sink }) => wanted(source, sink))
        .map(({ source, sink, from, to }) => ({ kind: 'limit', from, to: to ?? end, count: 1, title: `AEMO limited flow from ${source.replace('1', '')} to ${sink.replace('1', '')}`, lines: [] })),
      30 * MINUTE,
      (a, b) => a.title === b.title,
    ).map((event) => ({ ...event, lines: [`${span(event)}, so the market lost less money on power moving against price`] })),
    ...join(reserve.sort((a, b) => a.from - b.from), HOUR, () => true),
  ];
  return events.filter(({ from, to }) => to > day && from <= day + DAY).sort((a, b) => a.from - b.from);
}
