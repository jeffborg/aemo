// NEM time is AEST (UTC+10) all year. Times are held as epoch milliseconds of the
// NEM wall clock read as if it were UTC, so nothing depends on the viewer's timezone.
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const pad = (n) => String(n).padStart(2, '0');

export const nemNow = () => Date.now() + 10 * HOUR;
export const startOfDay = (time) => Math.floor(time / DAY) * DAY;

/** "2026/12/22 17:00:00" */
export function parseTime(text) {
  const [y, mo, d, h, mi, s] = text.match(/\d+/g).map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/** "202612221700", as used in file names */
export function stamp(time) {
  const d = new Date(time);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

export const dayStamp = (time) => stamp(time).slice(0, 8);

export function formatTime(time) {
  const d = new Date(time);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function formatDate(time) {
  const d = new Date(time);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`;
}

export const formatDateTime = (time) =>
  `${formatDate(time)}/${new Date(time).getUTCFullYear()} ${formatTime(time)}`;

export const isoDate = (time) => new Date(time).toISOString().slice(0, 10);
