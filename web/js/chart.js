// A small SVG time series chart: lines, a confidence band, or stacked areas.
import { HOUR, formatDate, formatDateTime, formatTime } from './time.js';

const NS = 'http://www.w3.org/2000/svg';
const MARGIN = { top: 10, right: 10, bottom: 38, left: 72 };

function svg(tag, attributes = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function html(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function niceTicks(min, max, count = 6) {
  const span = max - min || Math.abs(max) || 1;
  const rough = span / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough);
  const ticks = [];
  for (let i = Math.floor(min / step); ; i++) {
    ticks.push(i * step);
    if (i * step >= max && ticks.length > 1) return ticks;
  }
}

const linePath = (points) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

/**
 * series: [{ id, name, color, points: [[time, value]], hidden, onShow }]
 * band:   { name, short, color, points: [[time, low, high]] }
 * clip:   [low, high] limits for the value axis; anything beyond is drawn at the edge
 * stacked: draw the series as stacked areas, first at the bottom
 */
export function drawChart(root, options) {
  const { series, band, stacked = false, clip = [-Infinity, Infinity], start, end, now, format, label, onToggle } = options;
  root.replaceChildren();
  root.className = 'chart';
  const visible = series.filter((s) => !s.hidden && s.points.length);

  const width = Math.max(root.clientWidth, 280);
  const height = Math.round(Math.min(Math.max(width * 0.85, 300), 440));
  const inner = { w: width - MARGIN.left - MARGIN.right, h: height - MARGIN.top - MARGIN.bottom };

  const times = [...new Set(visible.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => a - b);
  const lookup = new Map(visible.map((s) => [s, new Map(s.points)]));

  // Stacked tops, bottom series first
  const layers = [];
  if (stacked) {
    const base = new Map(times.map((t) => [t, 0]));
    for (const s of visible) {
      layers.push({
        series: s,
        points: times.map((t) => {
          const low = base.get(t);
          const high = low + (lookup.get(s).get(t) ?? 0);
          base.set(t, high);
          return [t, low, high];
        }),
      });
    }
  }

  const values = stacked
    ? [0, ...(layers.at(-1)?.points.map((p) => p[2]) ?? [])]
    : [...visible.flatMap((s) => s.points.map((p) => p[1])), ...(band?.points.flatMap((p) => [p[1], p[2]]) ?? [])];

  if (!values.length || !times.length) {
    root.append(html('p', 'empty', 'No data published for this period.'));
    return;
  }

  const clamped = values.map((v) => Math.min(Math.max(v, clip[0]), clip[1]));
  const ticks = niceTicks(Math.min(...clamped), Math.max(...clamped));
  const [low, high] = [ticks[0], ticks.at(-1)];
  const x = (t) => MARGIN.left + ((t - start) / (end - start)) * inner.w;
  const y = (v) => MARGIN.top + (1 - (Math.min(Math.max(v, low), high) - low) / (high - low)) * inner.h;

  const canvas = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });

  for (const tick of ticks) {
    canvas.append(
      svg('line', { x1: MARGIN.left, x2: width - MARGIN.right, y1: y(tick), y2: y(tick), class: tick === 0 ? 'axis' : 'grid' }),
      svg('text', { x: MARGIN.left - 8, y: y(tick) + 4, 'text-anchor': 'end' }, format(tick)),
    );
  }
  const spacing = [3, 4, 6, 12, 24].find((h) => ((end - start) / HOUR / h) * 52 <= inner.w) * HOUR;
  for (let t = Math.ceil(start / spacing) * spacing; t <= end; t += spacing) {
    canvas.append(svg('line', { x1: x(t), x2: x(t), y1: MARGIN.top, y2: MARGIN.top + inner.h, class: 'grid' }));
    const anchor = x(t) > width - 24 ? 'end' : 'middle';
    canvas.append(
      svg('text', { x: x(t), y: height - 22, 'text-anchor': anchor }, formatTime(t)),
      svg('text', { x: x(t), y: height - 8, 'text-anchor': anchor }, formatDate(t)),
    );
  }

  const area = (points, color, className) =>
    svg('path', {
      d: `${linePath(points.map((p) => [x(p[0]), y(p[2])]))}${linePath(points.toReversed().map((p) => [x(p[0]), y(p[1])])).replace('M', 'L')}Z`,
      fill: color,
      class: className,
    });

  if (band?.points.length) canvas.append(area(band.points, band.color, 'band'));
  for (const layer of layers) canvas.append(area(layer.points, layer.series.color, 'layer'));
  if (!stacked) {
    for (const s of visible) {
      canvas.append(svg('path', { d: linePath(s.points.map((p) => [x(p[0]), y(p[1])])), stroke: s.color, class: 'line' }));
    }
  }
  if (now > start && now < end) {
    canvas.append(svg('line', { x1: x(now), x2: x(now), y1: MARGIN.top, y2: MARGIN.top + inner.h, class: 'now' }));
  }

  // Hover and touch readout
  const cursor = svg('line', { y1: MARGIN.top, y2: MARGIN.top + inner.h, class: 'cursor', visibility: 'hidden' });
  const dots = svg('g');
  canvas.append(cursor, dots);
  const tip = html('div', 'tip');
  tip.hidden = true;

  const show = (event) => {
    const box = canvas.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * width;
    const time = times.reduce((best, t) => (Math.abs(x(t) - px) < Math.abs(x(best) - px) ? t : best));
    cursor.setAttribute('x1', x(time));
    cursor.setAttribute('x2', x(time));
    cursor.setAttribute('visibility', 'visible');
    dots.replaceChildren();
    tip.replaceChildren(html('strong', '', formatDateTime(time)));
    const add = (name, color, text) => {
      const row = html('div', 'tip-row');
      const swatch = html('i');
      swatch.style.background = color;
      row.append(swatch, html('span', '', name), html('b', '', text));
      tip.append(row);
    };
    let total = 0;
    for (const s of stacked ? visible.toReversed() : visible) {
      const value = lookup.get(s).get(time);
      if (value === undefined) continue;
      total += value;
      add(s.name, s.color, format(value));
      if (!stacked) dots.append(svg('circle', { cx: x(time), cy: y(value), r: 4, fill: s.color, class: 'dot' }));
    }
    if (stacked) add('Total', 'transparent', format(total));
    const range = band?.points.find((p) => p[0] === time);
    if (range) add(band.short, band.color, `${format(range[1])} – ${format(range[2])}`);
    tip.hidden = false;
    const left = (x(time) / width) * box.width;
    const beside = left > box.width / 2 ? left - 12 - tip.offsetWidth : left + 12;
    tip.style.left = `${Math.max(0, Math.min(beside, box.width - tip.offsetWidth))}px`;
  };
  const hide = () => {
    tip.hidden = true;
    cursor.setAttribute('visibility', 'hidden');
    dots.replaceChildren();
  };
  canvas.addEventListener('pointermove', show);
  canvas.addEventListener('pointerdown', show);
  canvas.addEventListener('pointerleave', hide);

  const plot = html('div', 'plot');
  plot.append(canvas, tip);
  root.append(plot);

  if (series.length > 1 || band) {
    const legend = html('div', 'legend');
    if (band) {
      const item = html('span', 'key');
      const swatch = html('i', 'block');
      swatch.style.background = band.color;
      item.append(swatch, band.name);
      legend.append(item);
    }
    for (const s of series) {
      const item = html(onToggle ? 'button' : 'span', 'key');
      const swatch = html('i', stacked ? 'block' : '');
      swatch.style.background = s.color;
      item.append(swatch, s.name);
      if (onToggle) {
        item.type = 'button';
        item.setAttribute('aria-pressed', String(!s.hidden));
        item.addEventListener('click', () => onToggle(s.id));
      }
      legend.append(item);
    }
    root.append(legend);
  }

  // The same numbers as a table, built only when opened
  const details = html('details', 'data-table');
  details.append(html('summary', '', 'Show as table'));
  details.addEventListener('toggle', () => {
    if (!details.open || details.querySelector('table')) return;
    const table = html('table');
    const head = table.createTHead().insertRow();
    for (const name of ['Time', ...visible.map((s) => s.name)]) head.append(html('th', '', name));
    const body = table.createTBody();
    for (const time of times) {
      const row = body.insertRow();
      row.insertCell().textContent = formatDateTime(time);
      for (const s of visible) {
        const value = lookup.get(s).get(time);
        row.insertCell().textContent = value === undefined ? '–' : format(value);
      }
    }
    const scroller = html('div', 'scroller');
    scroller.append(table);
    details.append(scroller);
  });
  root.append(details);
}
