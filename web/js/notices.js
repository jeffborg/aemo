// AEMO's market notices: one small text file each.
import { listFiles, readText } from './nemweb.js';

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

/**
 * The latest notices, newest first, and how many there are in all. AEMO touches old
 * files again, so the order comes from the notice number that ends each name.
 */
export async function loadNotices(count) {
  const number = (name) => Number(name.split('.R')[1]);
  const names = (await listFiles(FOLDER, { type: 'file' })).filter(number).sort((a, b) => number(b) - number(a));
  const loaded = await Promise.allSettled(names.slice(0, count).map((name) => readText(FOLDER, name, parseNotice)));
  const notices = loaded.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  if (loaded.length && !notices.length) throw loaded[0].reason;
  return { notices, total: names.length };
}
