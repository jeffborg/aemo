import {
  FUELS,
  REGIONS,
  loadDemandActual,
  loadDemandDayAhead,
  loadDemandLead,
  loadHourAhead,
  loadPeakDemand,
  loadPredispatch,
  loadPriceHistory,
  loadSupply,
  regionName,
} from './data.js';
import { drawChart, isGesturing } from './chart.js';
import { loadLive, nextPoll } from './live.js';
import { MAP_VIEWBOX, STATE_PATHS } from './map.js';
import { attachMenu } from './menu.js';
import { DAY, MINUTE, formatDate, formatDateTime, formatTime, isoDate, nemNow, startOfDay } from './time.js';
import { attachMapZoom } from './zoom.js';

// Everything except the live dispatch, which has its own faster schedule
const REFRESH = 120_000;
const TABS = ['NEM', ...REGIONS];
const TITLES = { home: 'Market overview', demand: 'Demand overview', supply: 'Supply overview', prices: 'Price overview' };
// How many days back each report folder goes
const HISTORY_DAYS = { demand: 58, prices: 13 };

const $ = (selector, root = document) => root.querySelector(selector);
const main = $('main');
const status = $('#status');

const state = { view: 'home', region: 'NEM', day: null, shown: new Set(), clipSpikes: false, zoom: null };
let run = 0; // increments per render, so slow loads can't draw over a newer view

const mw = (value) => `${Math.round(value).toLocaleString('en-AU')} MW`;
const mwParts = (value) => `${Math.round(value).toLocaleString('en-AU')}<small>MW</small>`;
const dollars = (value) =>
  `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const axisDollars = (value) =>
  Number.isInteger(value) ? `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-AU')}` : dollars(value);
const icon = (name) => `<svg class="icon ${name}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const CLIP = [-200, 600];
const viewDay = () => state.day ?? startOfDay(nemNow());

// Positive flow runs from the first region to the second. Arrows show where
// positive and negative flows point on the map.
const LINKS = {
  'NSW1-QLD1': { x: 63, y: 32.5, arrows: ['up', 'down'] },
  'N-Q-MNSP1': { x: 86, y: 32.5, arrows: ['up', 'down'] },
  'NSW1-SA1': { x: 48, y: 47, arrows: ['left', 'right'] },
  'VIC1-NSW1': { x: 71, y: 62.5, arrows: ['up', 'down'] },
  'V-S-MNSP1': { x: 41, y: 63.5, arrows: ['left', 'right'] },
  'V-SA': { x: 41, y: 71.5, arrows: ['left', 'right'] },
  'T-V-MNSP1': { x: 65, y: 81.5, arrows: ['up', 'down'] },
};
const CARDS = {
  QLD1: { x: 74, y: 16.5 },
  NSW1: { x: 78, y: 47.5 },
  VIC1: { x: 87, y: 73 },
  SA1: { x: 17, y: 47 },
  TAS1: { x: 40, y: 88.5 },
};
const ROTATION = { up: 0, right: 90, down: 180, left: 270 };

const at = ({ x, y }) => `left:${x}%;top:${y}%`;

let live = null; // the latest dispatch, once loaded

function drawTabs() {
  for (const button of document.querySelectorAll('#tabs button')) {
    const price = live?.regions[button.value]?.price;
    $('small', button).textContent = live ? (price === undefined ? formatTime(live.time) : dollars(price)) : '';
  }
}

function regionCard(id, data) {
  return `<section class="card region" style="${at(CARDS[id])}">
    <h2>${regionName(id)}</h2>
    <p>${icon('price')}<span class="sr">Price</span>${dollars(data.price)}</p>
    <p>${icon('demand')}<span class="sr">Demand</span>${mwParts(data.demand)}</p>
    <p>${icon('bolt')}<span class="sr">Scheduled generation</span>${mwParts(data.scheduled)}</p>
    <p>${icon('renew')}<span class="sr">Wind and solar</span>${mwParts(data.semiScheduled)}</p>
  </section>`;
}

function linkCard(id, { flow, atLimit }) {
  const place = LINKS[id];
  if (!place) return '';
  const arrow = place.arrows[flow < 0 ? 1 : 0];
  return `<div class="card link${atLimit ? ' limit' : ''}" style="${at(place)}" title="${id}${atLimit ? ' (at limit)' : ''}">
    <p>${mwParts(flow)}<svg class="icon" style="transform:rotate(${ROTATION[arrow]}deg)" role="img" aria-label="flowing ${arrow} the map${atLimit ? ', at limit' : ''}"><use href="#i-arrow"/></svg></p>
    <h3>${id}</h3>
  </div>`;
}

const tiles = (content) =>
  `<div class="tiles">${REGIONS.map((id) => `<div class="card"><h3>${regionName(id)}</h3>${content(id)}</div>`).join('')}</div>`;

async function renderHome(isCurrent) {
  if (!$('.map')) {
    main.innerHTML = `<div class="map">
        <div class="stage">
          <svg viewBox="${MAP_VIEWBOX}" aria-hidden="true">${Object.values(STATE_PATHS).map((d) => `<path d="${d}"/>`).join('')}</svg>
          <div class="overlay"></div>
        </div>
        <div class="zoom">
          <button type="button" aria-label="Zoom out">−</button>
          <button type="button" aria-label="Zoom in">+</button>
        </div>
      </div>
      <div class="outlook"></div>`;
    const [zoomOut, zoomIn] = document.querySelectorAll('.map .zoom button');
    attachMapZoom($('.map'), $('.stage'), zoomIn, zoomOut);
    drawMap();
  }
  const [ahead, peak] = await Promise.allSettled([loadHourAhead(), loadPeakDemand()]);
  if (!isCurrent()) return;
  const missing = '<p>Unavailable</p>';
  $('.outlook').innerHTML = `<h2>Outlook</h2>
    <h3>${icon('price')} Hour-ahead prices</h3>
    ${tiles((id) => {
      const point = ahead.value?.[id].at(-1);
      return point ? `<p>${dollars(point[1])}</p><small>${when(point[0])}</small>` : missing;
    })}
    <h3>${icon('demand')} Forecast peak demand, next 24 hours</h3>
    ${tiles((id) => {
      const point = peak.value?.[id];
      return point ? `<p>${mwParts(point[1])}</p><small>${when(point[0])}</small>` : missing;
    })}`;
}

function drawMap() {
  if (!live || !$('.overlay')) return;
  const { time, regions, links } = live;
  const stale = nemNow() - time > 15 * MINUTE;
  $('.overlay').innerHTML = `<section class="key-card">
      <h2>Dispatch overview</h2>
      <p>Dispatch interval:<br><b>${formatDateTime(time)}</b>${stale ? '<br><b>Data is running late</b>' : ''}</p>
      <ul>
        <li>${icon('price')} Price ($/MWh)</li>
        <li>${icon('demand')} Demand</li>
        <li>${icon('bolt')} Sched generation</li>
        <li>${icon('renew')} SS wind &amp; solar</li>
        <li class="limit"><svg class="icon"><use href="#i-arrow"/></svg> Flow at limit</li>
      </ul>
    </section>
    ${REGIONS.map((id) => regionCard(id, regions[id])).join('')}
    ${Object.entries(links).map(([id, link]) => linkCard(id, link)).join('')}`;
}

/** Tabs, heading and chart holder shared by the chart views. Kept across refreshes. */
function chartPage(title, controls = '') {
  const key = `${state.view}/${state.region}/${viewDay()}`;
  if (main.dataset.key !== key) {
    main.dataset.key = key;
    main.innerHTML = `<h2 class="chart-title"></h2><p class="updated">Loading…</p>
      <div class="chart"></div>${controls}<div class="extra"></div>`;
    $('#clip')?.addEventListener('change', (event) => {
      state.clipSpikes = event.target.checked;
      render();
    });
    const date = $('input[type=date]');
    date?.addEventListener('change', () => {
      const day = date.value ? Date.parse(date.value) : null;
      state.day = day === startOfDay(nemNow()) ? null : day;
      state.zoom = null;
      render();
    });
  }
  $('.chart-title').textContent = title;
}

function dayPicker(extra = '') {
  const today = startOfDay(nemNow());
  const oldest = today - HISTORY_DAYS[state.view] * DAY;
  return `<div class="controls"><label>Viewing <input type="date" value="${isoDate(viewDay())}" min="${isoDate(oldest)}" max="${isoDate(today)}"></label>${extra}</div>`;
}

/** Time alone for today, with the date otherwise. */
const when = (time) => (time > startOfDay(nemNow()) + DAY ? `${formatTime(time)}, ${formatDate(time)}` : formatTime(time));

const updated = (text) => ($('.updated').textContent = text);
const scope = () => (state.region === 'NEM' ? 'NEM' : regionName(state.region));

const onZoom = (zoom) => (state.zoom = zoom);

function toggle(id) {
  if (!state.shown.delete(id)) state.shown.add(id);
  render();
}

async function renderDemand(isCurrent) {
  const { region, shown } = state;
  const day = viewDay();
  chartPage(`${scope()} operational demand forecast tracking`, dayPicker());
  const [actual, ahead, four, one] = await Promise.all([
    loadDemandActual(day, region),
    loadDemandDayAhead(day, region),
    shown.has('four') ? loadDemandLead(day, region, 4) : [],
    shown.has('one') ? loadDemandLead(day, region, 1) : [],
  ]);
  if (!isCurrent()) return;
  updated(actual.length ? `Actual demand to ${formatDateTime(actual.at(-1)[0])}` : 'No actual demand published yet');
  const off = (id) => shown.has(`-${id}`);
  drawChart($('.chart'), {
    label: `${scope()} operational demand, actual against forecast`,
    start: day,
    end: day + DAY,
    now: nemNow(),
    zoom: state.zoom,
    onZoom,
    format: mw,
    band: off('ahead') ? null : { name: 'DA 80% confidence interval', short: '80% range', color: 'var(--band)', points: ahead.map(([t, , low, high]) => [t, low, high]) },
    series: [
      { id: '-ahead', name: 'Day ahead forecast', color: 'var(--blue)', points: ahead.map(([t, v]) => [t, v]), hidden: off('ahead') },
      { id: 'four', name: '4Hr ahead forecast', color: 'var(--aqua)', points: four, hidden: !shown.has('four') },
      { id: 'one', name: '1Hr ahead forecast', color: 'var(--violet)', points: one, hidden: !shown.has('one') },
      { id: '-actual', name: 'Actual', color: 'var(--red)', points: actual, hidden: off('actual') },
    ],
    onToggle: toggle,
  });
  $('.extra').innerHTML = `<p class="note">Day ahead is AEMO's forecast issued around midday the day before.${
    region === 'NEM' ? ' The NEM band adds up the regional 10% and 90% levels, so it is slightly wider than a true NEM-wide interval.' : ''
  }</p>`;
}

const noForecast = Object.fromEntries(REGIONS.map((id) => [id, []]));
const REGION_COLORS = { QLD1: 'var(--blue)', NSW1: 'var(--orange)', VIC1: 'var(--aqua)', SA1: 'var(--yellow)', TAS1: 'var(--magenta)' };

async function renderPrices(isCurrent) {
  const { region, shown } = state;
  const day = viewDay();
  const today = !state.day;
  chartPage(
    `${scope()} spot price${region === 'NEM' ? 's by region' : ''} ($/MWh)`,
    dayPicker(`<label><input type="checkbox" id="clip"${state.clipSpikes ? ' checked' : ''}> Trim to ${axisDollars(CLIP[0])} – ${axisDollars(CLIP[1])}</label>`),
  );
  const [history, ahead, predispatch] = await Promise.all([
    loadPriceHistory(day, (count, total) => {
      if (isCurrent() && !$('.plot') && count % 12 === 0) updated(`Loading ${count} of ${total} intervals…`);
    }),
    // Forecasts are extra: show the actual prices even if these can't be had
    today ? loadHourAhead().catch(() => noForecast) : null,
    today ? loadPredispatch().catch(() => noForecast) : null,
  ]);
  if (!isCurrent()) return;
  // The live price arrives minutes before the trading report
  if (today && live && startOfDay(live.time - 1) === day) {
    for (const id of REGIONS) {
      if (live.time > (history[id].at(-1)?.[0] ?? 0)) history[id].push([live.time, live.regions[id].price]);
    }
  }

  const last = history[REGIONS[0]].at(-1)?.[0] ?? day;
  updated(last > day ? `Actual prices to ${formatDateTime(last)}` : 'No prices published yet');
  const after = (points, time) => points.filter(([t]) => t > time);
  // The hour ahead run is newer and finer than predispatch, so it takes the first hour
  const forecast = (id) => {
    const near = after(ahead[id], last);
    return [near, after(predispatch[id], near.at(-1)?.[0] ?? last)];
  };
  const hidden = (id) => shown.has(`-${id}`);
  let series;
  if (region === 'NEM') {
    series = REGIONS.map((id) => ({
      id: `-${id}`,
      name: regionName(id),
      color: REGION_COLORS[id],
      points: today ? [...history[id], ...forecast(id).flat()] : history[id],
      hidden: hidden(id),
    }));
  } else {
    series = [{ id: '-actual', name: 'Actual', color: 'var(--red)', points: history[region], hidden: hidden('actual') }];
    if (today) {
      const [near, far] = forecast(region);
      const joined = (from, points) => (from && points.length ? [from, ...points] : points);
      series.push(
        { id: '-near', name: '5 minute forecast', color: 'var(--aqua)', points: joined(history[region].at(-1), near), hidden: hidden('near') },
        { id: '-far', name: '30 minute forecast', color: 'var(--blue)', points: joined(near.at(-1), far), hidden: hidden('far') },
      );
    }
  }
  const end = Math.max(day + DAY, ...(today ? predispatch[REGIONS[0]].map((p) => p[0]) : []));
  drawChart($('.chart'), {
    label: `${scope()} spot price`,
    start: day,
    end,
    now: nemNow(),
    zoom: state.zoom,
    onZoom,
    format: axisDollars,
    clip: state.clipSpikes ? CLIP : undefined,
    series,
    onToggle: toggle,
  });

  const stats = (id) => {
    const prices = history[id].map((p) => p[1]);
    if (!prices.length) return '<td>–</td><td>–</td><td>–</td><td>–</td>';
    const average = prices.reduce((a, b) => a + b, 0) / prices.length;
    return [prices.at(-1), average, Math.min(...prices), Math.max(...prices)].map((v) => `<td>${dollars(v)}</td>`).join('');
  };
  $('.extra').innerHTML = `<div class="scroller"><table>
      <thead><tr><th>Region</th><th>${today ? 'Latest' : 'Last'}</th><th>Average</th><th>Low</th><th>High</th></tr></thead>
      <tbody>${REGIONS.map((id) => `<tr><th>${regionName(id)}</th>${stats(id)}</tr>`).join('')}</tbody>
    </table></div>
    ${today ? '<p class="note">Prices to the right of the dashed line are AEMO forecasts.</p>' : ''}`;
}

async function renderSupply(isCurrent) {
  const { region } = state;
  const day = startOfDay(nemNow());
  chartPage(`${scope()} generation by fuel`);
  const { snapshots, rooftopTime } = await loadSupply(day, region, (count, total) => {
    if (isCurrent() && !$('.plot')) updated(`Loading ${count} of ${total} readings…`);
  });
  if (!isCurrent()) return;
  const latest = snapshots.at(-1);
  if (!latest) return updated('No generation data published yet');
  updated(`Last reading ${formatDateTime(latest.time)}`);
  drawChart($('.chart'), {
    label: `${scope()} generation by fuel today`,
    stacked: true,
    start: day,
    end: day + DAY,
    now: nemNow(),
    zoom: state.zoom,
    onZoom,
    format: mw,
    series: FUELS.map(([fuel, name]) => ({
      id: `-${fuel}`,
      name,
      color: `var(--${fuel})`,
      points: snapshots.filter((s) => s.time >= day).map((s) => [s.time, s.fuels[fuel]]),
      hidden: state.shown.has(`-${fuel}`),
    })),
    onToggle: toggle,
  });
  const total = FUELS.reduce((sum, [fuel]) => sum + latest.fuels[fuel], 0);
  const rows = FUELS.map(([fuel, name]) => [fuel, name, latest.fuels[fuel]]).sort((a, b) => b[2] - a[2]);
  $('.extra').innerHTML = `<table>
      <thead><tr><th>Now</th><th>Output</th><th>Share</th></tr></thead>
      <tbody>${rows
        .map(([fuel, name, value]) => `<tr><th><i style="background:var(--${fuel})"></i>${name}</th><td>${mw(value)}</td><td>${total ? ((value / total) * 100).toFixed(1) : 0}%</td></tr>`)
        .join('')}
      <tr class="total"><th>Total</th><td>${mw(total)}</td><td></td></tr>
      <tr><th>Batteries charging</th><td>${mw(latest.fuels.charging)}</td><td></td></tr></tbody>
    </table>
    <p class="note">Metered output of registered units, plus AEMO's rooftop solar estimate${
      rooftopTime ? ` (latest ${formatTime(rooftopTime)})` : ''
    }.</p>`;
}

const VIEWS = { home: renderHome, demand: renderDemand, supply: renderSupply, prices: renderPrices };

const problems = {};

function showProblem(source, error) {
  problems[source] = error;
  const problem = problems.live ?? problems.view;
  status.hidden = !problem;
  if (problem) status.textContent = `Couldn't load the latest data from AEMO. Still trying. (${problem.message})`;
}

let liveTimer;

/** Fetch the latest dispatch, then book the next look for when a new one is due. */
async function pollLive() {
  clearTimeout(liveTimer);
  let delay = 5000;
  try {
    const latest = await loadLive(live?.time);
    showProblem('live', null);
    if (latest.time > (live?.time ?? 0)) {
      live = latest;
      drawTabs();
      if (state.view === 'prices' && !busy()) render();
    }
    delay = nextPoll(live.time, nemNow());
  } catch (error) {
    console.error(error);
    showProblem('live', error);
  }
  drawMap(); // also brings up the late notice
  clearTimeout(liveTimer);
  if (!document.hidden) liveTimer = setTimeout(pollLive, delay);
}

async function render() {
  const id = ++run;
  const isCurrent = () => id === run;
  $('h1').textContent = TITLES[state.view];
  $('#tabs').hidden = state.view === 'home';
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${state.view}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const button of document.querySelectorAll('#tabs button')) {
    button.setAttribute('aria-pressed', String(button.value === state.region));
  }
  try {
    await VIEWS[state.view](isCurrent);
    if (isCurrent()) showProblem('view', null);
  } catch (error) {
    console.error(error);
    if (!isCurrent()) return;
    showProblem('view', error);
  }
}

function navigate() {
  const [view, region] = location.hash.slice(1).split('/');
  const next = VIEWS[view] ? view : 'home';
  if (next !== state.view || !main.childElementCount) {
    state.day = null;
    state.zoom = null;
    state.shown.clear();
    problems.view = null;
    delete main.dataset.key;
    main.innerHTML = '<p class="loading">Loading…</p>';
  }
  state.view = next;
  if (TABS.includes(region)) state.region = region;
  render();
}

$('#tabs').innerHTML = TABS.map((id) => `<button type="button" value="${id}">${id === 'NEM' ? id : regionName(id)}<small></small></button>`).join('');
$('#tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button'); // the tap may land on the price inside it
  if (button) location.hash = `${state.view}/${button.value}`;
});

// Don't redraw underneath someone reading a tooltip or table
const busy = () => $('.tip:not([hidden])') || $('.data-table[open]') || isGesturing($('.chart'));
const refresh = () => {
  if (!document.hidden && !busy()) render();
};
setInterval(refresh, REFRESH);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  pollLive();
  refresh();
});
window.addEventListener('hashchange', navigate);
let width = innerWidth;
window.addEventListener('resize', () => {
  if (innerWidth === width) return; // mobile browsers fire this when the address bar hides
  width = innerWidth;
  render();
});
attachMenu($('#menu-button'), $('#menu'));
navigate();
pollLive();
