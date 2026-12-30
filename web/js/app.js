import { LEADS, LEAD_DAYS, errors, loadAccuracy } from './accuracy.js';
import {
  AVERAGE_DAYS,
  FUELS,
  MARKETS,
  REGIONS,
  averagePrice,
  loadBalance,
  loadCumulative,
  loadDailyPrices,
  loadDemandActual,
  loadDemandDayAhead,
  loadDemandLead,
  loadDispatchAt,
  loadHourAhead,
  loadPeakDemand,
  loadPredispatch,
  loadPriceHistory,
  loadRecentPrices,
  loadReserve,
  loadSupply,
  loadThreshold,
  loadUnits,
  regionName,
} from './data.js';
import { drawChart, isGesturing } from './chart.js';
import { PRICE_CAP, describeConstraint, loadConstraints, loadLimitReason } from './constraints.js';
import { loadDaily, loadDays, summariseBids, summariseDemand, summariseErrors, tradingDay } from './daily.js';
import { loadForecastRange } from './forecasts.js';
import { askLive, combine, nextPoll } from './live.js';
import { MAP_VIEWBOX, STATE_PATHS } from './map.js';
import { LINKS, LINK_HOURS, AGAINST_PRICE, describeLink, describeLinks, loadLinkHistory } from './links.js';
import { attachMenu } from './menu.js';
import { MAP_SIZE, MOST_ZOOM, ROLES, STATES_TRANSFORM, frame, groupSpots, linePaths, loadLimit, loadLimits, loadNetwork, onScreen, placeNames, spotFor, spotsOnLine, townsAt } from './network.js';
import { attachPast, dayOf } from './past.js';
import { loadDayNotices, loadNotices, priceEvents } from './notices.js';
import { loadStationHistory, loadStations } from './stations.js';
import { DAY, HOUR, MINUTE, formatDate, formatDateTime, formatTime, isoDate, nemNow, startOfDay } from './time.js';
import { WHOLE_MAP, attachMapZoom, attachTextZoom, blockPageZoom, zoomMap } from './zoom.js';

// Everything except the live dispatch, which has its own faster schedule
const REFRESH = 120_000;
const TABS = ['NEM', ...REGIONS];
const TITLES = { home: 'Market overview', demand: 'Demand overview', supply: 'Supply overview', prices: 'Price overview', notices: 'Market notices', reserve: 'Week-ahead reserve', summary: 'Dispatch region summary', stations: 'Station output', accuracy: 'Forecast accuracy', links: 'Interconnectors', constraints: 'Binding constraints', grid: 'All markets', forecasts: 'Forecasts against actual', errors: 'Output against target', bids: 'Generator bids' };
// Views without their own tab: the tab they sit under, and where their back link goes
const PARENTS = { notices: ['home', 'Home'], reserve: ['home', 'Home'], summary: ['home', 'Home'], links: ['home', 'Home'], constraints: ['links', 'Interconnectors'], grid: ['prices', 'Prices'], forecasts: ['prices', 'Prices'], errors: ['supply', 'Supply'], bids: ['prices', 'Prices'], stations: ['supply', 'Supply'], accuracy: ['demand', 'Demand'] };
// Views that show one region at a time, never the whole NEM
const ONE_REGION = ['reserve', 'summary', 'forecasts'];
// How many days back each report folder goes
const HISTORY_DAYS = { demand: 58, prices: 13, forecasts: 13 };
// How many market notices to show at a time
const NOTICE_PAGE = 30;
// What the prices view can chart, once a region is picked
const CHARTS = { price: renderPriceChart, cumulative: renderCumulative, average: renderAverages };

const $ = (selector, root = document) => root.querySelector(selector);
const main = $('main');
const status = $('#status');

const state = { view: 'home', region: 'NEM', chart: '', market: 'ENERGY', day: null, shown: new Set(), clipSpikes: false, marks: true, at: null, zoom: null, notices: NOTICE_PAGE, station: '', link: '', limit: '', kind: 'price', search: '', fuel: '' };
let run = 0; // increments per render, so slow loads can't draw over a newer view

const mw = (value) => `${Math.round(value).toLocaleString('en-AU')} MW`;
const mwParts = (value) => (value === undefined ? '–' : `${Math.round(value).toLocaleString('en-AU')}<small>MW</small>`);
const dollars = (value) =>
  `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const axisDollars = (value) =>
  Number.isInteger(value) ? `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-AU')}` : dollars(value);
/** "$1.07M" */
const shortDollars = (value) =>
  `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-AU', { notation: 'compact', maximumSignificantDigits: 3 })}`;
const marketName = () => Object.fromEntries(MARKETS)[state.market];
const icon = (name) => `<svg class="icon icon-${name}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const CLIP = [-200, 600];
const activeRegion = () => (state.region === 'NEM' && ONE_REGION.includes(state.view) ? 'NSW1' : state.region);
// The time being looked at: a past one that was picked, or now
const clock = () => state.at ?? nemNow();
const viewDay = () => state.day ?? (state.at ? dayOf(state.at) : startOfDay(nemNow()));
// Views that can go back to a past time. The rest always show the latest.
const LOOKS_BACK = ['home', 'demand', 'supply', 'prices', 'links', 'constraints', 'grid', 'forecasts'];

// Where each interconnector goes on the map, and where its positive and negative flows point
const LINK_PLACES = {
  'NSW1-QLD1': { x: 63, y: 32.5, arrows: ['up', 'down'] },
  'N-Q-MNSP1': { x: 86, y: 32.5, arrows: ['up', 'down'] },
  'NSW1-SA1': { x: 48, y: 47, arrows: ['left', 'right'] },
  'VIC1-NSW1': { x: 66, y: 61.5, arrows: ['up', 'down'] },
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

let newest = null; // the latest dispatch, once loaded
let live = null; // the dispatch on show: the newest, unless looking back

const written = new WeakMap();

/** Replace what's inside an element only if it changed, so taps in progress aren't lost. */
function setHtml(node, html) {
  if (written.get(node) === html) return;
  written.set(node, html);
  node.innerHTML = html;
}

function drawTabs() {
  const shown = LOOKS_BACK.includes(state.view) ? live : newest;
  for (const button of document.querySelectorAll('#tabs button')) {
    const price = shown?.regions[button.value]?.prices.ENERGY;
    $('small', button).textContent = shown ? (price === undefined ? formatTime(shown.time) : dollars(price)) : '';
  }
}

function regionCard(id, data, old) {
  const detail = (name, label, value) => `<p${old ? ' class="old"' : ''}>${icon(name)}<span class="sr">${label}</span>${mwParts(value)}</p>`;
  return `<a class="card region" href="#prices/${id}" style="${at(CARDS[id])}">
    <h2>${regionName(id)}</h2>
    <p>${icon('price')}<span class="sr">Price</span>${dollars(data.prices.ENERGY)}</p>
    ${detail('demand', 'Demand', data.demand)}
    <p>${icon('bolt')}<span class="sr">Scheduled generation</span>${mwParts(data.scheduled)}</p>
    ${detail('wind', 'Wind', data.wind)}
    ${detail('solar', 'Solar', data.solar)}
  </a>`;
}

function linkCard(id, { flow, atLimit }) {
  const place = LINK_PLACES[id];
  if (!place) return '';
  const arrow = place.arrows[flow < 0 ? 1 : 0];
  return `<a class="card link${atLimit ? ' limit' : ''}" href="#links/${id}" style="${at(place)}" title="${id}${atLimit ? ' (at limit)' : ''}">
    <p>${mwParts(flow)}<svg class="icon" style="transform:rotate(${ROTATION[arrow]}deg)" role="img" aria-label="flowing ${arrow} the map${atLimit ? ', at limit' : ''}"><use href="#i-arrow"/></svg></p>
    <h3>${id}</h3>
  </a>`;
}

/** A card for each region, opening the chart at `link`. */
const tiles = (link, content) =>
  `<div class="tiles">${REGIONS.map((id) => `<a class="card" href="#${link(id)}"><h3>${regionName(id)}</h3>${content(id)}</a>`).join('')}</div>`;

const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;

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
      <div class="outlook"></div>
      <p class="more">
        <button type="button" class="button" id="look-back">${icon('clock')} Look back</button>
        <a class="button" href="#notices">${icon('notice')} Market notices</a>
        <a class="button" href="#links">${icon('link')} Interconnectors</a>
        <a class="button" href="#summary">${icon('chart')} Region summary</a>
        <a class="button" href="#reserve">${icon('chart')} Week-ahead reserve</a>
      </p>`;
    const [zoomOut, zoomIn] = document.querySelectorAll('.map .zoom button');
    const stage = $('.stage');
    const move = ({ scale, x, y }) => (stage.style.transform = scale > 1 ? `translate(${x * 100}%, ${y * 100}%) scale(${scale})` : '');
    attachMapZoom($('.map'), move, zoomIn, zoomOut);
    $('#look-back').addEventListener('click', () => newest && goTo(newest.time - 5 * MINUTE));
    drawMap();
  }
  $('#look-back').hidden = Boolean(state.at);
  if (state.at) return drawMoment();
  const [ahead, peak] = await Promise.allSettled([loadHourAhead(), loadPeakDemand()]);
  if (!isCurrent()) return;
  const missing = '<p>Unavailable</p>';
  const minor = (label, value) => `<p class="minor"><span class="sr">${label}</span>${dollars(value)}</p>`;
  setHtml(
    $('.outlook'),
    `<h2>Outlook</h2>
    <h3>${icon('price')} Hour-ahead prices</h3>
    ${tiles(
      (id) => `prices/${id}`,
      (id) => {
        const prices = ahead.value?.[id].map((point) => point[1]);
        if (!prices?.length) return missing;
        return `${minor('High', Math.max(...prices))}<p><span class="sr">Average</span>${dollars(average(prices))}</p>${minor('Low', Math.min(...prices))}`;
      },
    )}
    <p class="as-at">High, average and low of the next hour's 5 minute forecasts</p>
    <h3>${icon('demand')} Forecast peak demand, next 24 hours</h3>
    ${tiles(
      (id) => `demand/${id}`,
      (id) => {
        const point = peak.value?.[id];
        return point ? `<p>${mwParts(point[1])}</p><small>${when(point[0])}</small>` : missing;
      },
    )}`,
  );
}

/** What stood out at a past time, in place of the outlook. */
function drawMoment() {
  if (!live) return;
  const links = describeLinks(live);
  const count = (test) => links.filter(test).length;
  const say = (number, one, many) => `${number || 'No'} ${number === 1 ? one : many}`;
  const dearest = REGIONS.reduce((a, b) => (live.regions[b].prices.ENERGY > live.regions[a].prices.ENERGY ? b : a));
  setHtml(
    $('.outlook'),
    `<h2>At this time</h2>
    <p>${regionName(dearest)} had the highest price, at ${dollars(live.regions[dearest].prices.ENERGY)}.</p>
    <p>${say(count(({ atLimit }) => atLimit), 'interconnector was at its limit', 'interconnectors were at their limits')}, and ${say(count(({ against }) => against), 'was', 'were').toLowerCase()} moving power against price.</p>
    <p class="as-at">Demand, Supply, Prices and Interconnectors show this time too.</p>`,
  );
}

function drawMap() {
  if (!live || !$('.overlay')) return;
  const { time, detailTime, regions, links } = live;
  const stale = clock() - time > 15 * MINUTE;
  setHtml(
    $('.overlay'),
    `<section class="key-card">
      <h2>Dispatch overview</h2>
      <p>Dispatch interval:<br><b>${formatDateTime(time)}</b>${stale ? '<br><b>Data is running late</b>' : ''}</p>
      <ul>
        <li>${icon('price')} Price ($/MWh)</li>
        <li>${icon('demand')} Demand &amp; NS gen</li>
        <li>${icon('bolt')} Sched generation</li>
        <li>${icon('wind')} Semi-sched wind</li>
        <li>${icon('solar')} Semi-sched solar</li>
        <li class="limit"><svg class="icon"><use href="#i-arrow"/></svg> Flow at limit</li>
      </ul>
    </section>
    ${REGIONS.map((id) => regionCard(id, regions[id], detailTime !== time)).join('')}
    ${Object.entries(links).map(([id, link]) => linkCard(id, link)).join('')}`,
  );
}

function backLink() {
  let [view, name] = PARENTS[state.view] ?? [];
  if (state.view === 'prices') [view, name] = ['prices', 'All prices'];
  if (state.station) [view, name] = [`stations/${state.region}`, 'All stations'];
  if (state.link) [view, name] = ['links', 'All interconnectors'];
  if (state.limit) [view, name] = ['constraints', 'All binding constraints'];
  return view ? `<a class="back" href="#${view}">‹ ${name}</a>` : '';
}

/** Tabs, heading and chart holder shared by the chart views. Kept across refreshes. */
function chartPage(title, controls = '', intro = '') {
  const key = [state.view, activeRegion(), state.chart, state.station, state.link, state.kind, state.market, viewDay()].join('/');
  if (main.dataset.key !== key) {
    main.dataset.key = key;
    main.innerHTML = `${backLink()}${intro}<h2 class="chart-title"></h2><p class="updated">Loading…</p>
      <div class="chart"></div>${controls}<div class="extra"></div>`;
    for (const [id, setting] of [['#clip', 'clipSpikes'], ['#marks', 'marks']]) {
      $(id)?.addEventListener('change', (event) => {
        state[setting] = event.target.checked;
        render();
      });
    }
    const date = $('input[type=date]', main);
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
const scope = () => (activeRegion() === 'NEM' ? 'NEM' : regionName(activeRegion()));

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
    now: clock(),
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
  }</p>
  <p class="more"><a class="button" href="#accuracy/${region}">${icon('chart')} Forecast accuracy</a>
    <a class="button" href="#forecasts/${region}/demand">${icon('chart')} Forecasts through the day</a></p>`;
}

const noForecast = Object.fromEntries(REGIONS.map((id) => [id, []]));
const REGION_COLORS = { QLD1: 'var(--blue)', NSW1: 'var(--orange)', VIC1: 'var(--aqua)', SA1: 'var(--yellow)', TAS1: 'var(--magenta)' };

/** A line per region, or just the chosen one. */
function regionSeries(points) {
  return (state.region === 'NEM' ? REGIONS : [state.region]).map((id) => ({
    id: `-${id}`,
    name: regionName(id),
    color: REGION_COLORS[id],
    points: points[id],
    hidden: state.shown.has(`-${id}`),
  }));
}

const PARTS = ['current', 'cumulative', 'day', 'weeks', 'outlook'];
const priceLink = (chart) => (id) => `prices/${id}/${chart}/${state.market}`;

/** One block of the prices overview. `content` makes each region's tile. */
function drawPart(part, { title, basis, chart, content, asAt }) {
  setHtml(
    $(`[data-part=${part}]`),
    `<h3>${title}</h3>${basis ? `<p class="basis">${basis}</p>` : ''}
    ${tiles(priceLink(chart), content)}
    <p class="as-at">${asAt}</p>`,
  );
}

let threshold; // the seven day total that triggers a price cap, once loaded

/** Look up the cap trigger if it isn't known yet, then redraw what uses it. Screens do without it until then. */
async function updateThreshold() {
  if (threshold) return;
  try {
    threshold = await loadThreshold();
    drawLivePrices();
    drawCap();
  } catch (error) {
    console.error(error);
  }
}

/** How close a region's energy prices are to being capped, in percent. */
const capShare = (id) => (threshold && live?.detailTime ? (live.regions[id].cumulative.ENERGY / threshold) * 100 : undefined);

/** Every region's seven day energy total against the cap trigger. */
function drawCap() {
  if (!$('.cap') || capShare(REGIONS[0]) === undefined) return;
  $('.cap').hidden = false;
  const bar = (id) => {
    const share = capShare(id);
    const level = share >= 80 ? 'high' : share >= 50 ? 'raised' : '';
    return `<div class="row"><span>${regionName(id)}</span><span class="meter ${level}"><i style="width:${Math.max(0, Math.min(share, 100))}%"></i></span><b>${share.toFixed(1)}%</b></div>`;
  };
  setHtml(
    $('.cap'),
    `<h3>Seven day energy total, as a share of AEMO's cap trigger</h3>${REGIONS.map(bar).join('')}
    <small>AEMO caps a region's prices when its last seven days of 5 minute prices add up to ${dollars(threshold).replace('.00', '')}. As at ${formatDateTime(live.detailTime)}.</small>`,
  );
}

/** The parts that follow the live dispatch. */
function drawLivePrices() {
  if (!$('[data-part]')) return;
  const { market } = state;
  drawPart('current', {
    title: `Current ${marketName()} price`,
    chart: 'price',
    content: (id) => `<p>${live ? dollars(live.regions[id].prices[market]) : '…'}</p>`,
    asAt: live ? `Dispatch interval: ${formatDateTime(live.time)}` : 'Loading…',
  });
  drawPart('cumulative', {
    title: `Current cumulative price – ${marketName()}`,
    basis: market === 'ENERGY' && threshold ? "Last seven days, and share of AEMO's cap trigger" : 'Last seven days',
    chart: 'cumulative',
    content: (id) => `<p>${live?.detailTime ? shortDollars(live.regions[id].cumulative[market]) : '…'}</p>${
      market === 'ENERGY' && capShare(id) !== undefined ? `<p class="minor">${capShare(id).toFixed(1)}%</p>` : ''
    }`,
    asAt: live?.detailTime ? `Last updated: ${formatDateTime(live.detailTime)}` : 'Loading…',
  });
}

/** A small line with the $0 level marked. */
function sparkline(points, color) {
  const values = points.map((p) => p[1]);
  const [low, high] = [Math.min(0, ...values), Math.max(1, ...values)];
  const [start, end] = [points[0][0], points.at(-1)[0]];
  const y = (value) => (50 - ((value - low) / (high - low)) * 46).toFixed(1);
  const line = points.map(([t, v], i) => `${i ? 'L' : 'M'}${(((t - start) / (end - start || 1)) * 100).toFixed(1)} ${y(v)}`).join('');
  return `<svg class="spark" viewBox="0 0 100 54" preserveAspectRatio="none" role="img" aria-label="Forecast between ${dollars(Math.min(...values))} and ${dollars(Math.max(...values))}">
    <path class="axis" d="M0 ${y(0)}H100"/><path d="${line}" stroke="${color}"/></svg>`;
}

/** Forecast prices for a region: the hour ahead run is finer, so it takes the first hour. */
function joinForecasts(near, far, from) {
  const first = near.filter(([t]) => t > from);
  return [first, far.filter(([t]) => t > (first.at(-1)?.[0] ?? from))];
}

async function renderPriceOverview(isCurrent) {
  const { market } = state;
  if (main.dataset.key !== 'overview') {
    main.dataset.key = 'overview';
    main.innerHTML = `<div class="controls"><label>Market <select>${MARKETS.map(([id, name]) => `<option value="${id}">${name}</option>`).join('')}</select></label><a class="button" href="#grid">${icon('price')} All markets</a></div>
      ${PARTS.map((part) => `<section class="outlook" data-part="${part}"></section>`).join('')}`;
    $('select', main).addEventListener('change', (event) => {
      state.market = event.target.value;
      render();
    });
  }
  $('select', main).value = market;
  drawLivePrices();
  updateThreshold();
  // The rest look back or ahead from now
  for (const part of ['day', 'weeks', 'outlook']) $(`[data-part=${part}]`).hidden = Boolean(state.at);
  if (state.at) return;

  // Each part appears as soon as it can, and one failing leaves the others alone
  const fill = async (part, details, load) => {
    if ($(`[data-part=${part}] h3`)?.textContent !== details.title) {
      drawPart(part, { ...details, content: () => '<p>…</p>', asAt: 'Loading…' });
    }
    try {
      const loaded = await load();
      if (isCurrent()) drawPart(part, { ...details, ...loaded });
    } catch (error) {
      console.error(error);
      if (isCurrent()) drawPart(part, { ...details, content: () => '<p>–</p>', asAt: 'Unavailable just now' });
    }
  };
  const basis = market === 'ENERGY' ? 'Volume weighted average' : 'Average over time';
  const averages = async (count) => {
    const days = await loadDailyPrices(count);
    return {
      content: (id) => `<p>${dollars(averagePrice(days, id, market))}</p>`,
      asAt: `${days.length === 1 ? 'Trading day' : `${days.length} trading days`} to ${formatDateTime(days.at(-1).time)}`,
    };
  };
  await Promise.all([
    fill('day', { title: `24 hours average ${marketName()} price`, basis, chart: 'average' }, () => averages(1)),
    fill('weeks', { title: `4 weeks average ${marketName()} price`, basis, chart: 'average' }, () => averages(AVERAGE_DAYS)),
    fill('outlook', { title: `${marketName()} price outlook`, chart: 'price' }, async () => {
      const [near, far] = await Promise.all([loadHourAhead(market), loadPredispatch(market)]);
      const points = (id) => joinForecasts(near[id], far[id], 0).flat();
      return {
        content: (id) => sparkline(points(id), REGION_COLORS[id]),
        asAt: `Forecast from ${when(points(REGIONS[0])[0][0])} to ${when(points(REGIONS[0]).at(-1)[0])}. The flat line is $0.`,
      };
    }),
  ]);
}

const CAP = '<div class="card cap" hidden></div>';

async function renderCumulative(isCurrent) {
  const today = state.at ? dayOf(state.at) : startOfDay(nemNow());
  chartPage(`${scope()} cumulative ${marketName()} price ($)`, state.market === 'ENERGY' ? CAP : '');
  drawCap();
  updateThreshold();
  const points = await loadCumulative(today, state.market);
  if (!isCurrent()) return;
  if (live?.detailTime) {
    for (const id of REGIONS) {
      if (live.detailTime > (points[id].at(-1)?.[0] ?? 0)) points[id].push([live.detailTime, live.regions[id].cumulative[state.market]]);
    }
  }
  const last = points[REGIONS[0]].at(-1)?.[0];
  updated(last ? `Last updated ${formatDateTime(last)}` : 'Nothing published yet');
  drawChart($('.chart'), {
    label: `${scope()} cumulative price`,
    start: today - DAY,
    end: today + DAY,
    now: clock(),
    zoom: state.zoom,
    onZoom,
    format: axisDollars,
    series: regionSeries(points),
    onToggle: toggle,
  });
  $('.extra').innerHTML = '<p class="note">The sum of the last seven days of 5 minute prices, before any price cap was applied.</p>';
}

async function renderAverages(isCurrent) {
  const { market } = state;
  chartPage(`${scope()} daily average ${marketName()} price ($/MWh)`);
  const days = await loadDailyPrices();
  if (!isCurrent()) return;
  updated(`${days.length} trading days to ${formatDateTime(days.at(-1).time)}`);
  drawChart($('.chart'), {
    label: `${scope()} daily average price`,
    start: days[0].time - DAY / 2,
    end: days.at(-1).time + DAY / 2,
    zoom: state.zoom,
    onZoom,
    format: axisDollars,
    series: regionSeries(Object.fromEntries(REGIONS.map((id) => [id, days.map((day) => [day.time, averagePrice([day], id, market)])]))),
    onToggle: toggle,
  });
  $('.extra').innerHTML = `<p class="note">Each point covers the 24 hours before it, as trading days end at 04:00.${
    market === 'ENERGY' ? ' Prices are weighted by demand.' : ''
  }</p>`;
}

const shortMarket = (name) => name.replace('regulation', 'reg').replace(/ seconds?$/, 's').replace(/ minutes$/, 'm');

function drawGrid() {
  if (!$('.grid-table') || !live) return;
  updated(`Dispatch interval ${formatDateTime(live.time)}, $/MWh`);
  const cell = (market) => (id) => {
    const value = live.regions[id].prices[market];
    const text = value.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `<td${value < 0 ? ' class="negative"' : ''}><a href="#prices/${id}/price/${market}">${text}</a></td>`;
  };
  const row = ([market, name]) => {
    const differs = new Set(REGIONS.map((id) => live.regions[id].prices[market].toFixed(2))).size > 1;
    return `<tr${differs ? ' class="differs"' : ''}><th scope="row"><span class="sr">${name}</span><span aria-hidden="true">${shortMarket(name)}</span></th>${REGIONS.map(cell(market)).join('')}</tr>`;
  };
  setHtml(
    $('.grid-table'),
    `<thead><tr><th>Market</th>${REGIONS.map((id) => `<th>${regionName(id)}</th>`).join('')}</tr></thead><tbody>${MARKETS.map(row).join('')}</tbody>`,
  );
}

async function renderGrid() {
  if (!$('.grid-table')) {
    main.innerHTML = `${backLink()}<p class="updated">Loading…</p><table class="grid-table"></table>${CAP}
      <div class="extra"><p class="note">Tap a price for its chart. Shaded rows are the markets where regions differ. Raise and lower are the frequency control (FCAS) markets.</p></div>`;
  }
  drawGrid();
  drawCap();
  updateThreshold();
}

const renderPrices = (isCurrent) => (CHARTS[state.chart] ?? renderPriceOverview)(isCurrent);

const EVENT_COLORS = { limit: 'var(--against)', review: 'var(--review)', reserve: 'var(--reserve)' };
let dayNotices = { day: null, notices: [] }; // kept so a refresh can draw them straight away

async function renderPriceChart(isCurrent) {
  const { region, shown, market } = state;
  const day = viewDay();
  const today = !state.at && day === startOfDay(nemNow());
  chartPage(
    `${scope()} ${marketName()} price${region === 'NEM' ? 's by region' : ''} ($/MWh)`,
    dayPicker(`<label><input type="checkbox" id="clip"${state.clipSpikes ? ' checked' : ''}> Trim to ${axisDollars(CLIP[0])} – ${axisDollars(CLIP[1])}</label>
      <label><input type="checkbox" id="marks"${state.marks ? ' checked' : ''}> Notices</label>`),
  );
  const [history, ahead, predispatch] = await Promise.all([
    loadPriceHistory(day, market, (count, total) => {
      if (isCurrent() && !$('.plot') && count % 12 === 0) updated(`Loading ${count} of ${total} intervals…`);
    }),
    // Forecasts are extra: show the actual prices even if these can't be had
    today ? loadHourAhead(market).catch(() => noForecast) : null,
    today ? loadPredispatch(market).catch(() => noForecast) : null,
  ]);
  if (!isCurrent()) return;
  // The live price arrives minutes before the trading report
  if (today && live && startOfDay(live.time - 1) === day) {
    for (const id of REGIONS) {
      if (live.time > (history[id].at(-1)?.[0] ?? 0)) history[id].push([live.time, live.regions[id].prices[market]]);
    }
  }

  const last = history[REGIONS[0]].at(-1)?.[0] ?? day;
  updated(last > day ? `Actual prices to ${formatDateTime(last)}` : 'No prices published yet');
  const forecast = (id) => joinForecasts(ahead[id], predispatch[id], last);
  const hidden = (id) => shown.has(`-${id}`);
  let series;
  if (region === 'NEM') {
    series = regionSeries(today ? Object.fromEntries(REGIONS.map((id) => [id, [...history[id], ...forecast(id).flat()]])) : history);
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
  const draw = (events) => {
    const review = events.filter(({ pending }) => pending).map((event) => [event.from, event.to]);
    drawChart($('.chart'), {
      label: `${scope()} ${marketName()} price`,
      start: day,
      end,
      now: clock(),
      zoom: state.zoom,
      onZoom,
      format: axisDollars,
      clip: state.clipSpikes ? CLIP : undefined,
      marks: events.map((event, i) => ({ ...event, color: EVENT_COLORS[event.kind], label: i + 1 })),
      series: series.map((line) => ({ ...line, dashed: review })),
      onToggle: toggle,
    });
  };
  const events = () => (state.marks && dayNotices.day === day ? priceEvents(dayNotices.notices, day, region, nemNow()) : []);
  const drawn = events();
  draw(drawn);

  const stats = (id) => {
    const prices = history[id].map((p) => p[1]);
    if (!prices.length) return '<td>–</td><td>–</td><td>–</td><td>–</td>';
    return [prices.at(-1), average(prices), Math.min(...prices), Math.max(...prices)].map((v) => `<td>${dollars(v)}</td>`).join('');
  };
  $('.extra').innerHTML = `<div class="scroller"><table>
      <thead><tr><th>Region</th><th>${today ? 'Latest' : 'Last'}</th><th>Average</th><th>Low</th><th>High</th></tr></thead>
      <tbody>${REGIONS.map((id) => `<tr><th>${regionName(id)}</th>${stats(id)}</tr>`).join('')}</tbody>
    </table></div>
    ${today ? '<p class="note">Prices to the right of the dashed line are AEMO forecasts.</p>' : ''}
    ${market === 'ENERGY' ? `<p class="more"><a class="button" href="#forecasts/${region}/price">${icon('chart')} Forecasts through the day</a>
      <a class="button" href="#bids/${region}">${icon('stack')} Generator bids</a></p>` : ''}
    <section class="events"></section>`;

  if (!state.marks) return;
  const list = (content) => {
    $('.events').innerHTML = `<h2>Notices behind these prices</h2>${content}
      <p class="more"><a class="button" href="#notices">${icon('notice')} All market notices</a></p>`;
  };
  const describe = (found) =>
    list(
      `${found
        .map(
          ({ kind, title, lines }, i) => `<div class="card"><i style="background:${EVENT_COLORS[kind]}">${i + 1}</i><div>${title}${lines.map((line) => `<small>${escapeHtml(line)}</small>`).join('')}</div></div>`,
        )
        .join('')}
      ${found.some(({ kind }) => kind === 'reserve') ? '' : `<div class="card"><div>Low reserve (LOR) or emergency reserve (RERT)</div><b>None ${today ? 'so far today' : 'that day'}</b></div>`}`,
    );
  if (dayNotices.day === day) describe(drawn);
  else list('<p class="note">Loading…</p>');
  // The prices don't wait for these
  try {
    const notices = await loadDayNotices(day);
    if (!isCurrent()) return;
    dayNotices = { day, notices };
    const found = events();
    describe(found);
    if (JSON.stringify(found) !== JSON.stringify(drawn) && !busy()) draw(found);
  } catch (error) {
    console.error(error);
    if (isCurrent() && dayNotices.day !== day) list("<p class=\"note\">Couldn't load these just now.</p>");
  }
}

async function renderSupply(isCurrent) {
  const { region } = state;
  const { at } = state;
  const day = at ? dayOf(at) : startOfDay(nemNow());
  chartPage(`${scope()} generation by fuel`);
  const { snapshots, rooftopTime } = await loadSupply(day, region, (count, total) => {
    if (isCurrent() && !$('.plot')) updated(`Loading ${count} of ${total} readings…`);
  }, at);
  if (!isCurrent()) return;
  const latest = at ? snapshots.findLast(({ time }) => time <= at) : snapshots.at(-1);
  if (!latest) return updated('No generation data published yet');
  updated(`${at ? 'Reading at' : 'Last reading'} ${formatDateTime(latest.time)}`);
  drawChart($('.chart'), {
    label: `${scope()} generation by fuel`,
    stacked: true,
    start: day,
    end: day + DAY,
    now: clock(),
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
      <thead><tr><th>${at ? formatTime(latest.time) : 'Now'}</th><th>Output</th><th>Share</th></tr></thead>
      <tbody>${rows
        .map(([fuel, name, value]) => `<tr><th><i style="background:var(--${fuel})"></i>${name}</th><td>${mw(value)}</td><td>${total ? ((value / total) * 100).toFixed(1) : 0}%</td></tr>`)
        .join('')}
      <tr class="total"><th>Total</th><td>${mw(total)}</td><td></td></tr>
      <tr><th>Batteries charging</th><td>${mw(latest.fuels.charging)}</td><td></td></tr></tbody>
    </table>
    <p class="note">Metered output of registered units, plus AEMO's rooftop solar estimate${
      rooftopTime ? ` (latest ${formatTime(rooftopTime)})` : ''
    }.</p>
    <p class="more"><a class="button" href="#stations/${region}">${icon('bolt')} Station output</a>
      <a class="button" href="#errors/${region}">${icon('target')} Output against target</a></p>`;
}

async function renderAccuracy(isCurrent) {
  const { region } = state;
  chartPage(`${scope()} average demand forecast error`);
  const days = await loadAccuracy((count, total) => {
    if (isCurrent() && !$('.plot')) updated(`Checking ${count} of ${total} days…`);
  });
  if (!isCurrent()) return;
  updated(`${days.length} trading days to ${formatDateTime(days.at(-1).time)}`);
  const colors = { one: 'violet', four: 'aqua', day: 'blue' };
  drawChart($('.chart'), {
    label: `${scope()} average demand forecast error each day`,
    start: days[0].time - DAY / 2,
    end: days.at(-1).time + DAY / 2,
    zoom: state.zoom,
    onZoom,
    format: mw,
    series: LEADS.map(([id, name]) => ({
      id: `-${id}`,
      name,
      color: `var(--${colors[id]})`,
      points: days.flatMap(({ time, areas }) => (areas[region][id]?.count ? [[time, errors([areas[region][id]]).mae]] : [])),
      hidden: state.shown.has(`-${id}`),
    })),
    onToggle: toggle,
  });
  const week = days.slice(-LEAD_DAYS);
  const row = ([id, name]) => {
    const found = errors(week.flatMap(({ areas }) => areas[region][id] ?? []));
    return `<tr><th>${name}</th>${found ? `<td>${mw(found.mae)}</td><td>${mw(found.rmse)}</td><td>${found.percent.toFixed(1)}%</td>` : '<td>–</td><td>–</td><td>–</td>'}</tr>`;
  };
  $('.extra').innerHTML = `<table>
      <thead><tr><th>Last ${week.length} days</th><th>Average error</th><th>RMSE</th><th>Of demand</th></tr></thead>
      <tbody>${LEADS.map(row).join('')}</tbody>
    </table>
    <p class="note">AEMO's middle forecast against actual operational demand, on the hour. RMSE counts large misses more heavily. Day ahead is the forecast issued around midday the day before. The 1 and 4 hour lines start a week back, and grow as this device saves more days.</p>`;
}

async function renderForecasts(isCurrent) {
  const { kind } = state;
  const region = activeRegion();
  const day = viewDay();
  const kinds = [['price', 'Price'], ['demand', 'Demand']].map(
    ([id, name]) => `<a class="button" href="#forecasts/${region}/${id}"${id === kind ? ' aria-current="true"' : ''}>${name}</a>`,
  );
  chartPage(kind === 'price' ? `${scope()} energy price ($/MWh)` : `${scope()} demand`, dayPicker(), `<div class="more choice">${kinds.join('')}</div><div class="said card" hidden></div>`);
  const points = await loadForecastRange(day, region, kind, (count, total) => {
    if (isCurrent() && !$('.plot')) updated(`Loading ${count} of ${total} forecasts…`);
  });
  if (!isCurrent()) return;
  const done = points.filter(({ actual }) => actual !== undefined);
  updated(done.length ? `Actual ${kind} to ${formatDateTime(done.at(-1).time)}, each half hour` : 'No actual figures yet');
  const format = kind === 'price' ? axisDollars : mw;
  const show = kind === 'price' ? dollars : mw;
  const off = (id) => state.shown.has(`-${id}`);
  const line = (id, name, color, from, value) => ({ id: `-${id}`, name, color: `var(--${color})`, points: from.map((point) => [point.time, value(point)]), hidden: off(id) });
  const ahead = points.filter(({ time }) => time > (done.at(-1)?.time ?? day));
  drawChart($('.chart'), {
    label: `${scope()} ${kind}, actual over the range of earlier forecasts`,
    start: day,
    end: day + DAY,
    now: clock(),
    zoom: state.zoom,
    onZoom,
    format: show,
    axis: format,
    band: { name: 'Range of forecasts', short: 'Range', color: 'var(--allowed)', points: points.map(({ time, low, high }) => [time, low, high]) },
    series: [
      { ...line('first', 'First forecast of the day', 'blue', points, ({ first }) => first), dashed: [[-Infinity, Infinity]] },
      ...(ahead.length ? [line('latest', 'Latest forecast', 'aqua', ahead, ({ latest }) => latest)] : []),
      line('actual', 'Actual', 'red', done, ({ actual }) => actual),
    ],
    onToggle: toggle,
  });

  const last = done.findLast(({ time }) => time <= clock());
  $('.said').hidden = !last;
  if (last) {
    $('.said').innerHTML = `<span class="row"><b>${formatTime(last.time)}</b><b>Actual ${show(last.actual)}</b></span>
      <span class="row"><span>First forecast of the day</span><span>${show(last.first)}</span></span>
      <span class="row"><span>Range across ${last.count} ${last.count === 1 ? 'forecast' : 'forecasts'}</span><span>${show(last.low).replace(' MW', '')} to ${show(last.high)}</span></span>`;
  }
  const count = (test) => done.filter(test).length;
  const row = (name, test) => `<tr><th>${name}</th><td>${count(test)} of ${done.length}</td></tr>`;
  $('.extra').innerHTML = `${
    done.length
      ? `<table><thead><tr><th>Actual ${kind}</th><th>Half hours</th></tr></thead><tbody>
      ${row('Within the forecast range', ({ actual, low, high }) => actual >= low && actual <= high)}
      ${row('Higher than every forecast', ({ actual, high }) => actual > high)}
      ${row('Lower than every forecast', ({ actual, low }) => actual < low)}</tbody></table>`
      : ''
  }
    <p class="note">AEMO updates this forecast every half hour. The range covers every one issued since midnight, so it starts narrow and has more to go on later in the day. ${
      kind === 'price'
        ? 'The actual price is the average of each half hour.'
        : "This is AEMO's total demand: what large generators and imports have to supply. Rooftop solar has already lowered it, and it isn't the same as the operational demand on the Demand tab."
    } All times are NEM time.</p>`;
}

/** A picker for the days there is daily data for, newest first. */
function dataDayPicker(days, day) {
  const options = days.toReversed().map((each) => `<option value="${each}"${each === day ? ' selected' : ''}>${formatDate(each)}/${new Date(each).getUTCFullYear()}</option>`);
  return `<div class="controls"><label>Trading day <select id="data-day">${options.join('')}</select></label></div>`;
}

function watchDataDay() {
  $('#data-day').onchange = (event) => {
    state.day = +event.target.value;
    state.zoom = null;
    render();
  };
}

async function renderErrors(isCurrent) {
  const { region } = state;
  const days = await loadDays('errors');
  if (!isCurrent()) return;
  const day = days.includes(state.day) ? state.day : days.at(-1);
  const [data, units] = await Promise.all([loadDaily('errors', day), loadUnits()]);
  if (!isCurrent()) return;
  chartPage(`${scope()} output against target (MW)`, dataDayPicker(days, day));
  watchDataDay();
  const { fuels, misses } = summariseErrors(data, day, region);
  const [start, end] = tradingDay(day);
  updated(`Trading day from ${formatDateTime(start)} to ${formatDateTime(end)}`);
  // All of them at once is a tangle
  const biggest = fuels.toSorted((a, b) => b.typical - a.typical).slice(0, 3).map(({ fuel }) => fuel);
  const level = (value) => (value < 0 ? `charging at ${mw(-value)}` : mw(value));
  const miss = (value) => (Math.round(value) ? `${mw(Math.abs(value))} ${value > 0 ? 'under' : 'over'}` : '0 MW');
  drawChart($('.chart'), {
    label: `${scope()} output against dispatch target by fuel`,
    start,
    end,
    zoom: state.zoom,
    onZoom,
    format: miss,
    axis: (value) => (value ? `${Math.abs(value).toLocaleString('en-AU')} ${value > 0 ? 'under' : 'over'}` : '0'),
    // Ids with a dash start out showing, and the rest start hidden
    series: fuels.map(({ fuel, points }) => {
      const id = biggest.includes(fuel) ? `-${fuel}` : fuel;
      return { id, name: fuelNames[fuel], color: `var(--${fuel})`, points, hidden: biggest.includes(fuel) === state.shown.has(id) };
    }),
    onToggle: toggle,
  });
  const worst = ([time, value], sign) => (value * sign > 0.5 ? `${mw(Math.abs(value))}<small> ${formatTime(time)}</small>` : '–');
  const row = ({ fuel, typical, under, over }) =>
    `<tr><th><i style="background:var(--${fuel})"></i>${fuelNames[fuel]}</th><td>${mw(typical)}</td><td>${worst(under, 1)}</td><td>${worst(over, -1)}</td></tr>`;
  const card = ({ duid, time, target, actual }) => {
    const [fuel, unitRegion, station] = units[duid] ?? ['other', '', duid];
    return `<div class="card"><i style="background:var(--${fuel})"></i><span>${escapeHtml(station)}<small>${escapeHtml(duid)} · ${regionName(unitRegion)} · ${formatTime(time)}</small><small>Target ${level(target)}, ended ${level(actual)}</small></span><b>${miss(target - actual)}</b></div>`;
  };
  $('.extra').innerHTML = `<div class="scroller"><table>
      <thead><tr><th>Fuel</th><th>Typical</th><th>Most under</th><th>Most over</th></tr></thead>
      <tbody>${fuels.map(row).join('')}</tbody>
    </table></div>
    <section class="misses"><h2>Biggest misses</h2><div class="stations">${misses.map(card).join('')}</div></section>
    <p class="note">Every 5 minutes AEMO gives each large generator a target. This is how far each fuel's total ended up from it: under means it fell short, over means it made too much. Units missing in opposite directions cancel out in a fuel's total. For a battery, under also covers charging more than its target.</p>
    <p class="note">A miss isn't always a fault. Wind and solar targets are often just a forecast of the weather, and units helping to control frequency are meant to move off target. AEMO publishes this the next morning. All times are NEM time.</p>`;
}

async function renderBids(isCurrent) {
  const { region } = state;
  const days = await loadDays('bids');
  if (!isCurrent()) return;
  const day = days.includes(state.day) ? state.day : days.at(-1);
  // The chart is still worth having without the demand lines
  const [data, demand] = await Promise.all([loadDaily('bids', day), loadDaily('demand', day).catch(() => null)]);
  if (!isCurrent()) return;
  chartPage(`${scope()} generation on offer, by bid price`, `<h2 class="chart-title">Energy price ($/MWh)</h2><div class="chart prices"></div>${dataDayPicker(days, day)}`);
  watchDataDay();
  const { groups, prices, peak } = summariseBids(data, day, region);
  const [start, end] = tradingDay(day);
  updated(`Trading day from ${formatDateTime(start)} to ${formatDateTime(end)}`);
  // With a band switched off, the stack no longer shows where demand lands
  const whole = groups.every((_, i) => !state.shown.has(`-bid${i}`));
  const supplied = demand && whole ? summariseDemand(demand, day, region) : null;
  drawTogether(
    [
      {
        root: $('.chart'),
        label: `${scope()} generation on offer by bid price`,
        stacked: true,
        format: mw,
        series: groups.map(({ name, points }, i) => ({ id: `-bid${i}`, name, color: `var(--bid-${i})`, points, hidden: state.shown.has(`-bid${i}`) })),
        lines: supplied
          ? [
              { name: 'Demand', color: 'var(--orange)', points: supplied.demand },
              { name: `${scope()} output`, color: 'var(--orange)', points: supplied.output, dashed: true },
            ]
          : [],
        onToggle: toggle,
      },
      {
        root: $('.chart.prices'),
        label: `${scope()} energy price`,
        format: axisDollars,
        series: Object.entries(prices).map(([id, points]) => ({ id, name: regionName(id), color: REGION_COLORS[id], points })),
      },
    ],
    start,
    end,
  );
  const total = (value) => groups.reduce((sum, group) => sum + value(group), 0);
  $('.extra').innerHTML = `<table>
      <thead><tr><th>Bid price, $/MWh</th><th>Average</th>${peak ? `<th>At ${formatTime(peak.time)}</th>` : ''}</tr></thead>
      <tbody>${groups.map(({ name, average: usual, atPeak }, i) => `<tr><th><i style="background:var(--bid-${i})"></i>${name}</th><td>${mw(usual)}</td>${peak ? `<td>${mw(atPeak)}</td>` : ''}</tr>`).join('')}
      <tr class="total"><th>Total</th><td>${mw(total((group) => group.average))}</td>${peak ? `<td>${mw(total((group) => group.atPeak))}</td>` : ''}</tr></tbody>
    </table>
    ${peak ? `<p class="note">${formatTime(peak.time)} had the day's highest price: ${dollars(peak.price)} in ${regionName(peak.region)}.</p>` : ''}
    ${supplied ? `<p class="note">The dashed line is what ${scope()}'s own generators supplied, and the band it runs through is usually close to the price. Demand can sit apart from it because of ${region === 'NEM' ? 'battery charging and network losses' : 'imports, exports and battery charging'}. The price can still land in another band when lines are full${region === 'NEM' ? '' : ' or a generator in another region sets it'}.</p>` : ''}
    <p class="note">Generators bid how much they'll supply at each price, and AEMO uses the cheapest first. When little is on offer at middling prices, a small change in demand can make the price jump. Below $0 means they'd rather pay than switch off.</p>
    <p class="note">This counts what each large generator and battery had available, using the bid in force at the time. Imports aren't included, and neither is charging. Bids are adjusted for each generator's network losses, so they compare with the regional price. AEMO publishes them the next morning. All times are NEM time.</p>`;
}

let stations = []; // the latest reading of each, once loaded

const fuelNames = Object.fromEntries(FUELS);
const about = ({ region, fuels, maximum }) =>
  `${regionName(region)} · ${fuels.map((fuel) => fuelNames[fuel]).join(', ')}${maximum ? ` · ${mw(maximum)} maximum` : ''}`;

function drawStations() {
  const words = state.search.toLowerCase().split(/\s+/);
  const found = stations.filter(
    ({ name, region, fuels, units }) =>
      (state.region === 'NEM' || region === state.region) &&
      (!state.fuel || fuels.includes(state.fuel)) &&
      words.every((word) => `${name} ${units.map((unit) => unit.duid).join(' ')}`.toLowerCase().includes(word)),
  );
  setHtml(
    $('.stations'),
    found
      .map(
        (station) => `<a class="card" href="#stations/${state.region}/${encodeURIComponent(station.name)}">
          <i style="background:var(--${station.fuels[0]})"></i><span>${escapeHtml(station.name)}<small>${about(station)}</small></span><b>${mw(station.output)}</b></a>`,
      )
      .join('') || '<p class="loading">No stations match</p>',
  );
}

async function renderStations(isCurrent) {
  if (state.station) return renderStation(isCurrent);
  if (!$('.stations')) {
    main.innerHTML = `${backLink()}
      <div class="controls">
        <label><input type="search" placeholder="Search stations" aria-label="Search stations"></label>
        <label>Fuel <select><option value="">All</option>${FUELS.filter(([fuel]) => fuel !== 'rooftop')
          .map(([fuel, name]) => `<option value="${fuel}">${name}</option>`)
          .join('')}</select></label>
      </div>
      <p class="updated">Loading…</p><div class="stations"></div>`;
    const [search, fuel] = [$('[type=search]'), $('select', main)];
    search.value = state.search;
    fuel.value = state.fuel;
    search.addEventListener('input', () => {
      state.search = search.value.trim();
      drawStations();
    });
    fuel.addEventListener('change', () => {
      state.fuel = fuel.value;
      drawStations();
    });
  }
  if (stations.length) drawStations();
  const latest = await loadStations();
  if (!isCurrent()) return;
  stations = latest.stations;
  updated(`Output at ${formatDateTime(latest.time)}, highest first`);
  drawStations();
}

async function renderStation(isCurrent) {
  chartPage(state.station);
  const latest = await loadStations();
  if (!isCurrent()) return;
  stations = latest.stations;
  const station = stations.find(({ name }) => name === state.station);
  if (!station) return updated('No output reported for this station');
  const { points, value } = await loadStationHistory(station, (count, total) => {
    if (isCurrent() && !$('.plot') && count % 12 === 0) updated(`Loading ${count} of ${total} readings…`);
  });
  if (!isCurrent()) return;
  updated(about(station));
  drawChart($('.chart'), {
    label: `${station.name} output`,
    start: latest.time - DAY,
    end: latest.time,
    zoom: state.zoom,
    onZoom,
    format: mw,
    series: [{ id: 'output', name: 'Output', color: `var(--${station.fuels[0]})`, points }],
  });
  $('.extra').innerHTML = `<table>
      <thead><tr><th>Unit</th><th>Output</th><th>Maximum</th></tr></thead>
      <tbody>${station.units
        .map((unit) => `<tr><th><i style="background:var(--${unit.fuel})"></i>${escapeHtml(unit.duid)}</th><td>${mw(unit.output)}</td><td>${unit.maximum ? mw(unit.maximum) : '–'}</td></tr>`)
        .join('')}
      <tr class="total"><th>Total</th><td>${mw(station.output)}</td><td>${mw(station.maximum)}</td></tr>
      <tr><th>Energy value, last 24 hours</th><td>${shortDollars(value)}</td><td></td></tr></tbody>
    </table>
    <p class="note">Output at ${formatDateTime(latest.time)}. Energy value is the output times the regional price every 5 minutes. It leaves out losses, contracts, FCAS and running costs, so it isn't what the station earned.</p>`;
}

/** Draw charts that share a time axis, and zoom together. */
function drawTogether(charts, start, end) {
  const draw = (chart) =>
    drawChart(chart.root, {
      ...chart,
      start,
      end,
      zoom: state.zoom,
      onZoom(zoom) {
        state.zoom = zoom;
        charts.filter((other) => other !== chart).forEach(draw);
      },
    });
  charts.forEach(draw);
}

/** "NSW → VIC", in the direction power is moving. */
const route = ({ source, sink, flow }) => `${regionName(source)} ${flow ? '→' : '–'} ${regionName(sink)}`;
const badges = ({ atLimit, against }) =>
  `<span class="badges">${atLimit ? '<span class="badge at-limit">At limit</span>' : ''}${against ? '<span class="badge against">Against price</span>' : ''}</span>`;

function drawLinks() {
  if (!$('.flows') || !live) return;
  const links = describeLinks(live);
  // One scale for all, so their sizes can be compared
  const most = Math.max(...links.flatMap(({ flow, high, low }) => [flow, high, low].map(Math.abs)), 1);
  const place = (value) => 50 + (value / most) * 48;
  const price = (region) => `${regionName(region)} ${dollars(live.regions[region].prices.ENERGY)}`;
  updated(`Dispatch interval ${formatDateTime(live.time)}, ${links.filter(({ atLimit }) => atLimit).length} at limit`);
  setHtml(
    $('.flows'),
    links
      .map((link) => {
        const [left, right] = [link.low, link.high].map(place).sort((a, b) => a - b);
        const name = [link.name, link.id, link.closed && 'no flow allowed'].filter(Boolean).join(' · ');
        return `<a class="card" href="#links/${link.id}">
          <span class="row"><b>${route(link)}</b><span>${mwParts(Math.abs(link.flow))}</span></span>
          <span class="row"><small>${name}</small>${badges(link)}</span>
          <span class="track" aria-hidden="true"><i style="left:${left}%;width:${right - left}%"></i><i class="flow${link.atLimit ? ' at-limit' : ''}" style="left:${place(link.flow)}%"></i></span>
          <span class="row"><small>${price(link.from)}</small><small>${price(link.to)}</small></span></a>`;
      })
      .join(''),
  );
}

async function renderLinks(isCurrent) {
  if (state.link) return renderLink(isCurrent);
  if (!$('.flows')) {
    main.innerHTML = `${backLink()}<p class="updated">Loading…</p><div class="flows"></div>
      <p class="note">The bar is the flow AEMO allowed, and the dot is the flow. Against price means power is moving to a region at least $${AGAINST_PRICE}/MWh cheaper. All times are NEM time.</p>
      <p class="more"><a class="button" href="#constraints">${icon('limit')} Binding constraints</a></p>`;
  }
  drawLinks();
}

async function renderLink(isCurrent) {
  const { link: id } = state;
  const { from, to } = LINKS[id];
  const names = [from, to].map(regionName);
  chartPage('Flow and limits (MW)', '<h2 class="chart-title">Energy price ($/MWh)</h2><div class="chart prices"></div>', '<div class="said card" hidden></div>');
  drawLinkNow();
  const end = live?.time ?? Math.floor(nemNow() / (5 * MINUTE)) * 5 * MINUTE;
  const [{ points, limits, prices, against }, reason] = await Promise.all([
    loadLinkHistory(id, end, (count, total) => {
      if (isCurrent() && !$('.plot') && count % 12 === 0) updated(`Loading ${count} of ${total} intervals…`);
    }),
    loadLimitReason(id, state.at).catch(() => null),
  ]);
  if (!isCurrent()) return;
  if (!points.length) return updated('No dispatch published yet');
  updated(`Dispatch interval ${formatDateTime(points.at(-1)[0])}, NEM time`);
  const spans = { name: 'Against price', color: 'var(--against)', ranges: against };
  drawTogether(
    [
      {
        root: $('.chart'),
        label: `Flow between ${names.join(' and ')}, against its limits`,
        format: (value) => (value ? `${mw(Math.abs(value))} to ${names[value > 0 ? 1 : 0]}` : '0 MW'),
        axis: (value) => (value ? `${Math.abs(value).toLocaleString('en-AU')} ${value > 0 ? '↑' : '↓'} ${names[value > 0 ? 1 : 0]}` : '0'),
        band: { name: 'Allowed range', short: 'Allowed', color: 'var(--allowed)', points: limits },
        spans,
        series: [{ id: 'flow', name: 'Flow', color: 'var(--text)', points }],
      },
      {
        root: $('.chart.prices'),
        label: `${names.join(' and ')} energy prices`,
        format: axisDollars,
        spans: { ...spans, name: '' },
        series: [from, to].map((region) => ({ id: region, name: regionName(region), color: REGION_COLORS[region], points: prices[region] })),
      },
    ],
    end - LINK_HOURS * HOUR,
    end,
  );
  const why = reason && `<a class="card said" href="${limitLink(reason.id)}"><b>What set the limit at ${formatTime(reason.time)}</b>${explanation(reason)}<small>${escapeHtml(reason.id)}</small></a>`;
  $('.extra').innerHTML = `${why || ''}<p class="more"><a class="button" href="#constraints">${icon('limit')} All binding constraints</a></p>
    <p class="note">The last ${LINK_HOURS} hours, every 5 minutes. The shaded range is what AEMO allowed at the time. Against price means power moved to a region at least $${AGAINST_PRICE}/MWh cheaper.</p>`;
}

/** Why a constraint is there. Ones we can't put simply are shown in AEMO's words. */
const explanation = ({ place, why }) => (why ? `<p>${escapeHtml(place ? `${place}: ${why[0].toLowerCase()}${why.slice(1)}` : `AEMO says: ${why}`)}</p>` : '<p>No description on file for this one.</p>');

const limitLink = (id) => `#constraints/${encodeURIComponent(id)}`;
const roomCost = (value) => (value > PRICE_CAP ? 'Over the cap' : `$${Math.round(value).toLocaleString('en-AU')}<small> per MW</small>`);

const ROLE_NAMES = { full: 'The line it protects', trip: 'The line that might trip', out: 'Out of service' };

const placedGens = ({ gens = [] }) => gens.filter((gen) => gen.length > 3);

/** The network, with `lines` drawn over it. */
function networkMap(network, lines, label) {
  const big = ([kv]) => kv >= 220;
  return `<div class="map network"><svg viewBox="0 0 ${MAP_SIZE.join(' ')}" role="group" aria-label="${label}">
      <g class="world"><g transform="${STATES_TRANSFORM}">${Object.values(STATE_PATHS).map((path) => `<path class="state" d="${path}"/>`).join('')}</g>
      <path class="grid-line" d="${linePaths(network.filter((line) => !big(line)))}"/><path class="grid-line big" d="${linePaths(network.filter(big))}"/>
      ${lines}</g><g class="marks"></g>
    </svg><div class="zoom"><button type="button" class="whole">Whole NEM</button><button type="button" aria-label="Zoom out">−</button><button type="button" aria-label="Zoom in">+</button></div></div>`;
}

const moveWorld = (root, { scale, x, y }) => $('.world', root).setAttribute('transform', `translate(${x * MAP_SIZE[0]} ${y * MAP_SIZE[1]}) scale(${scale})`);

/** Dots and names for a constraint's own places, then for whichever towns there is room for. */
function drawPlaces(near, view) {
  const towns = townsAt(view.scale).filter(([name]) => !near.some((place) => place[0] === name));
  return placeNames([...near, ...towns], onScreen(view))
    .map(({ name, x, y, left, top }, i) => {
      const kind = i < near.length ? 'place' : 'town';
      if (kind === 'town' && !name) return '';
      return `<circle class="${kind}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${kind === 'place' ? 4 : 2.5}"/>${name ? `<text class="${kind}-name" x="${left.toFixed(1)}" y="${(top + 13).toFixed(1)}">${escapeHtml(name)}</text>` : ''}`;
    })
    .join('');
}

/** The lines a constraint is about, over the rest of the network, with the generators it holds back. */
function limitMap(limit, network) {
  if (!frame(limit, network)) return '';
  const same = (role) => role !== 'full' && limit[role]?.lines.every((i) => limit.full?.lines.includes(i));
  const roles = ROLES.filter((role) => limit[role] && !same(role));
  const lines = roles.map((role) => `<path class="limit-line ${role}" d="${linePaths(limit[role].lines.map((i) => network[i]))}"/>`).join('');
  return `${networkMap(network, lines, 'Map of the lines and generators this limit is about')}
    <div class="legend">${roles.toReversed().map((role) => `<span class="key"><i class="limit-key ${role}"></i>${ROLE_NAMES[role]}</span>`).join('')}
      ${placedGens(limit).length ? '<span class="key"><i class="gen-key"></i>Generators it holds back</span>' : ''}</div>
    ${limit.trip && same('trip') ? '<p class="note beside">The line that might trip runs beside the one it protects.</p>' : ''}`;
}

/** Zooming moves the lines, but dots and names are redrawn so they stay the same size. */
function attachLimitMap(limit, network) {
  const root = $('.map.network');
  if (!root) return;
  const start = frame(limit, network);
  const [width, height] = MAP_SIZE;
  const places = Object.values(Object.fromEntries(ROLES.toReversed().flatMap((role) => limit[role]?.places ?? []).map((place) => [place[0], place])));
  const [whole, zoomOut, zoomIn] = root.querySelectorAll('.zoom button');
  const draw = (view) => {
    const { x, y } = onScreen(view);
    const far = view.scale < Math.min(start.scale / 2.5, 5);
    root.classList.toggle('far', far);
    moveWorld(root, view);
    const near = far ? [] : places;
    const middle = [(0.5 - start.x) / start.scale, (0.5 - start.y) / start.scale];
    $('.marks', root).innerHTML = `${placedGens(limit).map(([name, fuel, share, lat, lon]) => `<circle class="gen" cx="${x(lon).toFixed(1)}" cy="${y(lat).toFixed(1)}" r="${(4 + share / 25) * (far ? 0.6 : 1)}" style="fill:var(--${fuel})"><title>${escapeHtml(name)}</title></circle>`).join('')}
      ${drawPlaces(near, view)}
      ${far ? `<circle class="here" cx="${((middle[0] * view.scale + view.x) * width).toFixed(1)}" cy="${((middle[1] * view.scale + view.y) * height).toFixed(1)}" r="${Math.max(14, (Math.min(width, height) / 2) * (view.scale / start.scale)).toFixed(1)}"/>` : ''}`;
    whole.textContent = view.scale > 1 ? 'Whole NEM' : 'Zoom to it';
  };
  const show = attachMapZoom(root, draw, zoomIn, zoomOut, { start, most: MOST_ZOOM });
  whole.addEventListener('click', () => show(whole.textContent === 'Whole NEM' ? WHOLE_MAP : start));
}

function heldBack({ gens = [], count = 0 }) {
  if (!gens.length) return '<p class="note">There are no generators on file for this limit. It may be too new, or hold back the flow between regions instead.</p>';
  return `<h2 class="chart-title">Who it holds back</h2><p class="note">How much each one adds to the limit, compared with the one that adds most.</p>
    <table class="held"><tbody>${gens.map(([name, fuel, share]) => `<tr><th><i style="background:var(--${fuel})"></i>${escapeHtml(name)}<small>${fuelNames[fuel]}</small></th><td><span class="share"><i style="width:${share}%"></i></span></td><td>${share}%</td></tr>`).join('')}</tbody></table>
    ${count > gens.length ? `<p class="note">And ${count - gens.length} more that add less.</p>` : ''}`;
}

async function renderConstraint(isCurrent) {
  const { limit: id } = state;
  if (!$('.said')) {
    // The page works without its map, and the map works without the description
    const [{ place, why, affects, wording }, limit, network] = await Promise.all([describeConstraint(id), loadLimit(id).catch(() => null), loadNetwork().catch(() => null)]);
    if (!isCurrent()) return;
    main.innerHTML = `${backLink()}<h2 class="chart-title">${escapeHtml(place || id)}</h2>
      <div class="said card">${why ? `<p>${escapeHtml(place ? why : `AEMO says: ${why}`)}</p>` : '<p>No description on file for this one.</p>'}<p class="now-cost"></p></div>
      ${limit && network ? limitMap(limit, network) : ''}
      <div class="extra">${limit || wording ? heldBack(limit ?? {}) : ''}
      ${wording ? `<details class="data-table"><summary>AEMO's own description</summary><p class="note">${escapeHtml(wording)}</p><p class="note">${[id, affects].filter(Boolean).map(escapeHtml).join(' · ')}</p></details>` : ''}
      <p class="note">Lines are matched by name to <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>, so a few may be wrong or missing. Parallel lines can look like one.</p></div>`;
    if (limit && network) attachLimitMap(limit, network);
  }
  const { time, main: first, rest } = await loadConstraints(state.at);
  if (!isCurrent()) return;
  const now = [...first, ...rest].find((each) => each.id === id);
  setHtml($('.now-cost'), now ? `At ${formatTime(time)}, more room was worth <b>${roomCost(now.cost)}</b>.` : `It wasn't limiting anything at ${formatTime(time)}.`);
}

// Kept while a constraint is open, so going back returns to the same spot
const limitsMap = { view: WHOLE_MAP, all: false };

/**
 * One map of every constraint with a place, each opening a popup. Returns a function that takes the
 * ones limiting the market, as { id: cost }, dearest first.
 */
function attachLimitsMap(node, limits, network) {
  const known = Object.fromEntries(Object.entries(limits).map(([id, limit]) => [id, spotFor(id, limit, network)]).filter(([, spot]) => spot));
  node.innerHTML = `${networkMap(network, '<path class="limit-line other"/><path class="limit-line full"/><path class="limit-line picked"/>', 'Map of network limits')}
    <div class="legend"><span class="key"><i class="limit-key"></i>Limiting the market</span><span class="key others"><i class="limit-key other"></i>Not limiting it</span></div>
    <div class="more choice"><button type="button" class="button">Limiting the market</button><button type="button" class="button">All ${Object.keys(known).length}</button></div>
    <div class="extra"><p class="note off-map"></p></div>`;
  const root = $('.map', node);
  root.insertAdjacentHTML('beforeend', '<div class="popup card" role="dialog" aria-label="Limits here" hidden></div>');
  const popup = $('.popup', root);
  const [whole, zoomOut, zoomIn] = root.querySelectorAll('.zoom button');
  const choices = node.querySelectorAll('.choice .button');
  let costs = {};
  let spots = [];
  let groups = [];
  let picked = null; // { spots, x, y } for the open popup

  const draw = (view) => {
    limitsMap.view = view;
    root.classList.toggle('far', view.scale < 2);
    moveWorld(root, view);
    const [width, height] = MAP_SIZE;
    groups = groupSpots(spots, onScreen(view)).filter(({ x, y }) => x > -12 && y > -12 && x < width + 12 && y < height + 12);
    $('.marks', root).innerHTML = `${drawPlaces([], view)}${groups
      .map(({ x, y, spots: here }, i) => {
        const many = here.length > 1;
        return `<g class="spot${here.some(({ id }) => id in costs) ? ' limiting' : ''}" data-group="${i}" tabindex="0" role="button" aria-label="${many ? `${here.length} limits` : escapeHtml(here[0].id)}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><circle class="hit" r="20"/><circle r="${many ? 11 : 7}"/>${many ? `<text y="4.5">${here.length}</text>` : ''}</g>`;
      })
      .reverse() // dearest on top
      .join('')}`;
    whole.disabled = view.scale <= 1;
  };

  const drawPopup = async () => {
    const shown = picked;
    $('.picked', root).setAttribute('d', shown ? linePaths(shown.spots.flatMap(({ lines }) => lines).map((i) => network[i])) : '');
    if (!shown) {
      popup.hidden = true;
      return;
    }
    const about = await Promise.all(shown.spots.map(({ id }) => describeConstraint(id)));
    if (picked !== shown) return;
    const where = ({ role, gen }) => (gen ? `Marked at ${gen}, which it holds back most.` : role === 'full' ? '' : `Marked at the line that ${role === 'trip' ? 'might trip' : 'is out of service'}.`);
    const spread = limitsMap.view.scale < MOST_ZOOM && new Set(shown.spots.map(({ lat, lon }) => `${lat} ${lon}`)).size > 1;
    setHtml(
      popup,
      `<div class="row"><b>${shown.spots.length > 1 ? `${shown.spots.length} limits here` : 'Network limit'}</b>${spread ? '<button type="button" class="button closer">Zoom in</button>' : ''}<button type="button" class="close" aria-label="Close">×</button></div>
      ${shown.spots
        .map((spot, i) => {
          const { place, why } = about[i];
          return `<a href="${limitLink(spot.id)}"><span class="row"><b>${escapeHtml(place || spot.id)}</b><span>${spot.id in costs ? roomCost(costs[spot.id]) : '<small>Not limiting</small>'}</span></span>
            <span>${why ? escapeHtml(place ? why : `AEMO says: ${why}`) : 'No description on file for this one.'}</span>
            <small>${escapeHtml([where(spot), place && spot.id].filter(Boolean).join(' '))}</small><span class="open">See details ›</span></a>`;
        })
        .join('')}`,
    );
    const closer = $('.closer', popup);
    if (closer) closer.onclick = () => {
      const [width, height] = MAP_SIZE;
      const { x, y } = groupSpots(shown.spots, onScreen(limitsMap.view))[0];
      pick(null);
      show(zoomMap(limitsMap.view, 4, [x / width, y / height], [0.5, 0.5], MOST_ZOOM));
    };
    // On the half of the map that wasn't tapped
    popup.classList.toggle('above', shown.y > MAP_SIZE[1] / 2);
    if (popup.hidden) popup.scrollTop = 0;
    popup.hidden = false;
  };
  const pick = (next) => {
    picked = next;
    popup.hidden = true;
    return drawPopup();
  };

  const update = () => {
    const now = Object.keys(costs).filter((id) => known[id]);
    const rest = limitsMap.all ? Object.keys(known).filter((id) => !(id in costs)) : [];
    spots = [...now, ...rest].map((id) => known[id]);
    const paths = (ids) => linePaths([...new Set(ids.flatMap((id) => known[id].lines))].map((i) => network[i]));
    $('.full', root).setAttribute('d', paths(now));
    $('.other', root).setAttribute('d', paths(rest));
    $('.others', node).hidden = !limitsMap.all;
    choices.forEach((button, i) => button.setAttribute('aria-pressed', String(limitsMap.all === Boolean(i))));
    const missing = Object.keys(costs).length - now.length;
    $('.off-map', node).textContent = `Tap a mark or a line to see what it is.${missing ? ` ${missing} more ${missing > 1 ? "aren't" : "isn't"} on the map, as most of those apply to a whole region or keep the frequency steady.` : ''}`;
    draw(limitsMap.view);
    if (picked) drawPopup();
  };

  const saved = limitsMap.view;
  const show = attachMapZoom(root, draw, zoomIn, zoomOut, { most: MOST_ZOOM });
  if (saved.scale > 1) show(saved);
  whole.addEventListener('click', () => show(WHOLE_MAP));
  choices.forEach((button, i) =>
    button.addEventListener('click', () => {
      limitsMap.all = Boolean(i);
      pick(null);
      update();
    }),
  );
  root.addEventListener('click', (event) => {
    if (event.target.closest('.close')) return pick(null);
    if (event.defaultPrevented || event.target.closest('.zoom, .popup')) return;
    const box = root.getBoundingClientRect();
    const [x, y] = [((event.clientX - box.left) / box.width) * MAP_SIZE[0], ((event.clientY - box.top) / box.height) * MAP_SIZE[1]];
    // The nearest mark, as the areas around them overlap
    const away = (group) => Math.hypot(group.x - x, group.y - y);
    const [nearest] = groups.filter((group) => away(group) <= 20).sort((a, b) => away(a) - away(b));
    const here = nearest?.spots ?? spotsOnLine(spots, network, onScreen(limitsMap.view), [x, y]);
    pick(here.length ? { spots: here, x, y } : null);
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') pick(null);
    const group = groups[event.target.closest('.spot')?.dataset.group];
    if (!group || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    pick(group).then(() => $('.close', popup)?.focus());
  });
  return (next) => {
    costs = next;
    update();
  };
}

let showLimits = null; // for the map on the page

async function renderConstraints(isCurrent) {
  if (state.limit) return renderConstraint(isCurrent);
  if (!$('.limits')) main.innerHTML = `${backLink()}<p class="updated">Loading…</p><div class="where"></div>
      <div class="extra"><p class="note">These network limits changed which generators ran. The dollar figure isn't a price anyone pays. It's what one more megawatt of room would have saved, each hour. Tap one to see where it is and who it holds back.</p>
      <details class="data-table"><summary>Why are they so high?</summary><p class="note">When a line is full, cheap generators behind it are held back and dearer ones elsewhere run instead. Generators can bid as low as -$1,000/MWh to be sure of running. If the region's price is $80, an extra megawatt from one of them saves $80 plus $1,000, so $1,080. Limits that affect several places at once can cost more.</p></details></div>
      <div class="limits"></div><div class="extra rest"></div>`;
  // The list works without its map
  const [{ time, main: first, rest, frequency }, limits, network] = await Promise.all([loadConstraints(state.at), loadLimits().catch(() => null), loadNetwork().catch(() => null)]);
  if (!isCurrent()) return;
  const where = $('.where');
  if (limits && network) {
    if (!where.childElementCount) showLimits = attachLimitsMap(where, limits, network);
    showLimits(Object.fromEntries([...first, ...rest].map(({ id, cost }) => [id, cost])));
  }
  updated(`Dispatch interval ${formatDateTime(time)}, NEM time`);
  const linkNames = (ids) => ids.map((id) => LINKS[id]).filter(Boolean).map(({ from, to }) => `${regionName(from)} – ${regionName(to)}`);
  const card = ({ id, cost: value, place, why, affects, links }) => {
    const set = linkNames(links);
    const tag = why ? 'a' : 'div';
    return `<${tag} class="card"${why ? ` href="${limitLink(id)}"` : ''}><span class="row"><b>${escapeHtml(place || id)}</b><span>${roomCost(value)}</span></span>
      ${why ? `<span>${escapeHtml(place ? why : `AEMO says: ${why}`)}</span>` : ''}
      ${set.length ? `<span>This set the ${set.join(' and ')} limit${set.length > 1 ? 's' : ''}.</span>` : ''}
      <small>${[!set.length && affects && affects !== 'Other' && affects, place && id, !why && 'No description on file'].filter(Boolean).map(escapeHtml).join(' · ')}</small></${tag}>`;
  };
  setHtml($('.limits'), first.map(card).join('') || '<p class="loading">No network limits were in play</p>');
  setHtml(
    $('.rest'),
    `${rest.length ? `<details class="data-table"><summary>${rest.length} more, ${frequency} of them for frequency control</summary><div class="limits">${rest.map(card).join('')}</div></details>` : ''}
    <p class="note">Over the cap means the room is worth more than the $${PRICE_CAP.toLocaleString('en-AU')}/MWh price cap, so no bid could get around it. Explanations are worked out from AEMO's own descriptions.</p>`,
  );
}

/** What an interconnector is doing now, in words. */
function drawLinkNow() {
  if (!$('.said') || !live?.links[state.link]) return;
  const link = describeLink(state.link, live);
  const { source, sink, flow } = link;
  const [start, end] = [source, sink].map(regionName);
  const price = (region) => dollars(live.regions[region].prices.ENERGY);
  const amount = Math.round(Math.abs(flow)).toLocaleString('en-AU');
  $('.said').hidden = false;
  setHtml(
    $('.said'),
    `<b>${flow ? `${amount} MW from ${start} to ${end}` : `Nothing flowing between ${start} and ${end}`}</b>
      <p>At ${formatTime(live.time)}, ${start} was ${price(source)} and ${end} was ${price(sink)}${link.against ? ', so power was moving to the cheaper region' : ''}.</p>
      ${link.closed ? '<p>Its limits are both zero, so no flow is allowed.</p>' : ''}${badges(link)}`,
  );
}

async function renderSummary(isCurrent) {
  const id = activeRegion();
  chartPage(`${scope()} supply and demand, last 24 hours`, '<h2 class="chart-title">Energy price ($/MWh)</h2><div class="chart prices"></div>');
  const progress = {};
  const report = (part) => (count, total) => {
    progress[part] = [count, total];
    if (!isCurrent() || $('.plot') || count % 12) return;
    const [done, all] = Object.values(progress).reduce((sum, each) => [sum[0] + each[0], sum[1] + each[1]], [0, 0]);
    updated(`Loading ${done} of ${all} reports…`);
  };
  const [balance, prices] = await Promise.all([loadBalance(report('balance')), loadRecentPrices(report('prices'))]);
  if (!isCurrent()) return;
  const latest = balance.at(-1);
  if (!latest) return updated('No dispatch published yet');
  updated(`Last dispatch interval ${formatDateTime(latest.time)}`);
  const line = (field, name, color) => ({
    id: `-${field}`,
    name,
    color: `var(--${color})`,
    points: balance.map(({ time, regions }) => [time, regions[id][field]]),
    hidden: state.shown.has(`-${field}`),
  });
  const points = prices[id];
  if (live && live.time > (points.at(-1)?.[0] ?? 0)) points.push([live.time, live.regions[id].prices.ENERGY]);
  const end = Math.max(latest.time, points.at(-1)?.[0] ?? 0);
  const charts = [
    {
      root: $('.chart'),
      label: `${scope()} supply and demand`,
      format: mw,
      series: [
        line('available', 'Available + net imports', 'violet'),
        line('demand', 'Demand and non-scheduled', 'red'),
        line('reserve', 'Reserve', 'aqua'),
        line('wind', 'Large wind', 'green'),
        line('solar', 'Large solar', 'yellow'),
      ],
      onToggle: toggle,
    },
    {
      root: $('.chart.prices'),
      label: `${scope()} energy price`,
      format: axisDollars,
      series: [{ id: 'price', name: 'Energy price', color: 'var(--orange)', points }],
    },
  ];
  drawTogether(charts, end - DAY, end);
  $('.extra').innerHTML = '<p class="note">Reserve is the generation on offer plus net imports, less demand. It is a guide rather than an AEMO figure. The supply chart has a point every 15 minutes, the price chart every 5.</p>';
}

async function renderReserve(isCurrent) {
  chartPage(`${scope()} forecast reserve, next 7 days`);
  const reserve = await loadReserve();
  if (!isCurrent()) return;
  const points = reserve[activeRegion()];
  if (!points.length) return updated('No forecast published yet');
  updated(`Forecast to ${formatDateTime(points.at(-1).time)}`);
  // Ids with a dash start out showing, and the rest start hidden
  const line = (field, name, color, shown = true) => ({
    id: shown ? `-${field}` : field,
    name,
    color: `var(--${color})`,
    points: points.map((point) => [point.time, point[field]]),
    hidden: state.shown.has(`-${field}`) || (!shown && !state.shown.has(field)),
  });
  drawChart($('.chart'), {
    label: `${scope()} forecast reserve`,
    start: points[0].time,
    end: points.at(-1).time,
    zoom: state.zoom,
    onZoom,
    format: mw,
    series: [
      line('available', 'Capacity + net imports', 'blue'),
      line('demand', 'Demand', 'red'),
      line('reserve', 'Reserve', 'aqua'),
      line('lor1', 'LOR1 level', 'orange', false),
      line('lor2', 'LOR2 level', 'violet'),
      line('wind', 'Wind available', 'green', false),
      line('solar', 'Solar available', 'yellow', false),
    ],
    onToggle: toggle,
  });
  const row = (id) => {
    if (!reserve[id].length) return '<td>–</td><td>–</td><td>–</td>';
    const lowest = reserve[id].reduce((a, b) => (b.reserve < a.reserve ? b : a));
    const worst = Math.max(...reserve[id].map((point) => point.condition));
    return `<td>${mw(lowest.reserve)}</td><td>${formatTime(lowest.time)}, ${formatDate(lowest.time)}</td><td>${worst ? `<b>LOR${worst}</b>` : 'None'}</td>`;
  };
  $('.extra').innerHTML = `<div class="scroller"><table>
      <thead><tr><th>Region</th><th>Lowest reserve</th><th>At</th><th>Shortfall forecast</th></tr></thead>
      <tbody>${REGIONS.map((id) => `<tr><th>${regionName(id)}</th>${row(id)}</tr>`).join('')}</tbody>
    </table></div>
    <p class="note">Reserve is the spare capacity left after meeting demand. AEMO forecasts a lack of reserve when it drops below a set level: LOR1 is the earliest warning, LOR2 means losing the largest unit could cut supply, and LOR3 means supply would be cut.</p>`;
}

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

async function renderNotices(isCurrent) {
  if (!$('.notices')) {
    main.innerHTML = `${backLink()}
      <div class="notices"><p class="loading">Loading…</p></div>
      <p class="more" hidden><button type="button" class="button">Show older notices</button></p>
      <dialog aria-labelledby="notice-heading"></dialog>`;
    $('.more button').addEventListener('click', (event) => {
      event.target.disabled = true;
      state.notices += NOTICE_PAGE;
      render();
    });
    const dialog = $('dialog');
    attachTextZoom($('.notices'), dialog);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close(); // the backdrop
    });
  }
  try {
    const { notices, total } = await loadNotices(state.notices);
    if (!isCurrent()) return;
    const about = ({ id, type, time }) => `<small>${escapeHtml(type)}</small><small>${escapeHtml(id)} · ${formatDateTime(time)}</small>`;
    setHtml(
      $('.notices'),
      notices.map((notice) => `<button type="button" class="card" value="${escapeHtml(notice.id)}">${escapeHtml(notice.heading)}${about(notice)}</button>`).join('') ||
        '<p class="loading">No notices published</p>',
    );
    $('.notices').onclick = (event) => {
      const id = event.target.closest('button')?.value;
      const notice = notices.find((each) => each.id === id);
      if (!notice) return;
      const dialog = $('dialog');
      dialog.innerHTML = `<form method="dialog"><h2 id="notice-heading">${escapeHtml(notice.heading)}</h2>
        <div class="body" tabindex="0" autofocus>${escapeHtml(notice.body)}<p>${about(notice)}</p></div><button>Close</button></form>`;
      dialog.showModal();
    };
    $('.more').hidden = total <= state.notices;
  } finally {
    if (isCurrent()) $('.more button').disabled = false;
  }
}

const VIEWS = { home: renderHome, demand: renderDemand, supply: renderSupply, prices: renderPrices, notices: renderNotices, reserve: renderReserve, summary: renderSummary, stations: renderStations, accuracy: renderAccuracy, links: renderLinks, constraints: renderConstraints, grid: renderGrid, forecasts: renderForecasts, errors: renderErrors, bids: renderBids };

const problems = {};

function showProblem(source, error) {
  problems[source] = error;
  const problem = problems.live ?? problems.view;
  status.hidden = !problem;
  if (problem) status.textContent = `Couldn't load the latest data from AEMO. Still trying. (${problem.message})`;
}

/** Redraw whatever shows the dispatch itself. */
function drawLive() {
  drawTabs();
  drawMap();
  drawLivePrices();
  drawGrid();
  drawCap();
  drawLinks();
  drawLinkNow();
}

const showPast = attachPast($('#past'), () => newest.time, goTo);

/** Look at a past time, or null for live again. */
async function goTo(time) {
  const before = state.at;
  state.at = time;
  showPast(time, LOOKS_BACK.includes(state.view));
  try {
    const found = time === null ? newest : await loadDispatchAt(time);
    if (state.at !== time) return; // moved on again
    live = found;
  } catch (error) {
    console.error(error);
    if (state.at !== time) return;
    state.at = before;
    return showPast(before, true, `${error.message}. Try another time.`);
  }
  state.day = null;
  state.zoom = null;
  drawLive();
  render();
}

let liveTimer;

/** Fetch the latest dispatch, then book the next look for when a new one is due. */
async function pollLive() {
  clearTimeout(liveTimer);
  let delay = 5000;
  try {
    await askLive(newest, (found) => {
      const before = newest;
      newest = combine(newest, found);
      showProblem('live', null);
      if (newest === before || state.at) return;
      live = newest;
      drawLive();
      if (live.time !== before?.time && state.view === 'prices' && state.chart === 'price' && !busy()) render();
    });
    delay = nextPoll(newest, nemNow());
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
  $('h1').textContent = state.link ? `${regionName(LINKS[state.link].from)} – ${regionName(LINKS[state.link].to)} flow` : state.limit ? 'Binding constraint' : TITLES[state.view];
  $('#tabs').hidden = Boolean(state.station) || ['home', 'notices', 'links', 'constraints', 'grid'].includes(state.view) || (state.view === 'prices' && !state.chart);
  showPast(state.at, LOOKS_BACK.includes(state.view));
  drawTabs();
  let tab = state.view;
  while (PARENTS[tab]) [tab] = PARENTS[tab];
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${tab}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const button of document.querySelectorAll('#tabs button')) {
    button.setAttribute('aria-pressed', String(button.value === activeRegion()));
    button.hidden = button.value === 'NEM' && ONE_REGION.includes(state.view);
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
  const [view, region, chart, market] = location.hash.slice(1).split('/');
  const next = VIEWS[view] ? view : 'home';
  const nextStation = next === 'stations' && chart ? decodeURIComponent(chart) : '';
  const nextLink = next === 'links' && LINKS[region] ? region : '';
  const nextLimit = next === 'constraints' && region ? decodeURIComponent(region) : '';
  // Prices start with an overview, and picking a region there opens a chart
  const nextChart = next === 'prices' && TABS.includes(region) ? (CHARTS[chart] ? chart : 'price') : '';
  if (next !== state.view || nextChart !== state.chart || nextStation !== state.station || nextLink !== state.link || nextLimit !== state.limit || !main.childElementCount) {
    state.day = null;
    state.zoom = null;
    state.shown.clear();
    state.notices = NOTICE_PAGE;
    problems.view = null;
    delete main.dataset.key;
    main.innerHTML = '<p class="loading">Loading…</p>';
  }
  state.view = next;
  state.chart = nextChart;
  state.station = nextStation;
  state.link = nextLink;
  state.limit = nextLimit;
  state.kind = next === 'forecasts' && chart === 'demand' ? 'demand' : 'price';
  if (MARKETS.some(([id]) => id === market)) state.market = market;
  else if (nextChart) state.market = 'ENERGY';
  if (TABS.includes(region)) state.region = region;
  render();
}

$('#tabs').innerHTML = TABS.map((id) => `<button type="button" value="${id}">${id === 'NEM' ? id : regionName(id)}<small></small></button>`).join('');
$('#tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button'); // the tap may land on the price inside it
  if (!button) return;
  location.hash = [state.view, button.value, ...(state.chart ? [state.chart, state.market] : []), ...(state.view === 'forecasts' ? [state.kind] : [])].join('/');
});

// Don't redraw underneath someone reading a tooltip or table
const busy = () => $('.tip:not([hidden])') || $('.data-table[open]') || [...document.querySelectorAll('.chart')].some(isGesturing);
const refresh = () => {
  if (!document.hidden && !busy() && !state.at) render();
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
blockPageZoom();
attachMenu($('#menu-button'), $('#menu'));
navigate();
pollLive();
