// The bar for looking back: pick a time, step through it, or jump to the next price spike.
import { SPIKE, findSpike, loadPriceSpan, regionName } from './data.js';
import { DAY, MINUTE, formatDate, formatTime, startOfDay } from './time.js';

const STEP = 5 * MINUTE;
/** AEMO keeps 5 minute dispatch reports for two days. This stops short, as the oldest are about to go. */
const KEPT = 2 * DAY - 15 * MINUTE;

const WEEKDAY = new Intl.DateTimeFormat('en-AU', { weekday: 'short', timeZone: 'UTC' });
const dayName = (day) => `${WEEKDAY.format(day)} ${formatDate(day)}`;

/** The day a time belongs to. Midnight closes the day before. */
export const dayOf = (time) => startOfDay(time - 1);

/** The earliest and latest times that can be picked, given the newest dispatch. */
export const pastRange = (newest) => [newest - KEPT, newest];

export const clampPast = (time, newest) => {
  const [from, to] = pastRange(newest);
  return Math.min(Math.max(Math.round(time / STEP) * STEP, from), to);
};

/** Days that can be picked, oldest first. */
export function pastDays(newest) {
  const [from, to] = pastRange(newest);
  const days = [];
  for (let day = dayOf(from); day <= dayOf(to); day += DAY) days.push(day);
  return days;
}

/**
 * Wire up the bar. `getNewest()` is the time of the newest dispatch, and `onPick(time)` hears each choice, or null
 * for live. Returns `show(time, follows)`, which hides the bar for null. `follows` is whether the view can go back.
 */
export function attachPast(root, getNewest, onPick) {
  root.innerHTML = `<div class="row"><b></b><button type="button" class="live">Back to live</button></div>
    <div class="row steps"><button type="button" aria-label="Back 5 minutes">‹</button><input type="range" step="1" aria-label="Time of day"><button type="button" aria-label="Forward 5 minutes">›</button></div>
    <div class="row steps"><select aria-label="Day"></select><button type="button" class="spike">Next price spike</button></div>
    <p role="status"></p>`;
  const $ = (selector) => root.querySelector(selector);
  const [back, forward] = root.querySelectorAll('.steps button');
  const [label, slider, days, message] = [$('b'), $('input'), $('select'), $('p')];
  let at = null;

  const name = (time) => `${dayName(dayOf(time))}, ${formatTime(time)} NEM time`;
  const pick = (time) => {
    message.textContent = '';
    onPick(time === null ? null : clampPast(time, getNewest()));
  };
  // The slider counts intervals since midnight
  const slid = () => +days.value + slider.value * STEP;

  $('.live').addEventListener('click', () => pick(null));
  back.addEventListener('click', () => pick(at - STEP));
  forward.addEventListener('click', () => pick(at + STEP));
  slider.addEventListener('input', () => (label.textContent = name(slid())));
  slider.addEventListener('change', () => pick(slid()));
  days.addEventListener('change', () => pick(+days.value + (at - dayOf(at))));
  $('.spike').addEventListener('click', async (event) => {
    const button = event.target;
    const from = at;
    button.disabled = true;
    message.textContent = 'Looking for the next spike…';
    try {
      const spike = findSpike(await loadPriceSpan(...pastRange(getNewest())), from);
      if (at !== from) return;
      if (spike) pick(spike.time);
      message.textContent = spike
        ? `${regionName(spike.region)} jumped to $${Math.round(spike.price).toLocaleString('en-AU')}/MWh at ${formatTime(spike.time)}`
        : `No region went over $${SPIKE}/MWh after this`;
    } catch (error) {
      console.error(error);
      message.textContent = "Couldn't look through the prices just now";
    } finally {
      button.disabled = false;
    }
  });

  return function show(time, follows, problem) {
    at = time;
    root.hidden = time === null;
    if (time === null) return;
    const [from, to] = pastRange(getNewest());
    const day = dayOf(time);
    label.textContent = follows ? name(time) : 'This screen always shows the latest';
    for (const row of root.querySelectorAll('.steps')) row.hidden = !follows;
    days.innerHTML = pastDays(getNewest())
      .map((each) => `<option value="${each}"${each === day ? ' selected' : ''}>${dayName(each)}</option>`)
      .join('');
    slider.min = Math.max((from - day) / STEP, 1);
    slider.max = Math.min((to - day) / STEP, DAY / STEP);
    slider.value = (time - day) / STEP;
    back.disabled = time <= from;
    forward.disabled = time >= to;
    if (problem) message.textContent = problem;
  };
}
