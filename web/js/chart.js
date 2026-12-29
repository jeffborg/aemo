// A small SVG time series chart: lines, a confidence band, or stacked areas.
import { HOUR, formatDate, formatDateTime, formatTime } from './time.js';
import { attachGestures, zoomRange } from './zoom.js';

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

function lineSwatch({ color, dashed }) {
  const swatch = html('i', dashed ? 'dashes' : '');
  swatch.style.color = color;
  swatch.style.background = dashed ? '' : color;
  return swatch;
}

function drawLegend(root, { series, band, spans, stacked, lines = [], onToggle }) {
  if (series.length < 2 && !band && !spans?.ranges.length) return;
  const legend = html('div', 'legend');
  if (band) {
    const item = html('span', 'key');
    const swatch = html('i', 'block');
    swatch.style.background = band.color;
    item.append(swatch, band.name);
    legend.append(item);
  }
  if (spans?.name && spans.ranges.length) {
    const item = html('span', 'key');
    const swatch = html('i', 'block');
    swatch.style.background = spans.color;
    item.append(swatch, spans.name);
    legend.append(item);
  }
  for (const line of lines) {
    const item = html('span', 'key');
    item.append(lineSwatch(line), line.name);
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

/** A line's points in runs, so the parts within its `dashed` ranges can be drawn that way. */
export function splitDashed({ points, dashed = [] }) {
  const runs = [];
  points.forEach((point, i) => {
    const isDashed = dashed.some(([from, to]) => point[0] > from && point[0] <= to);
    const last = runs.at(-1);
    if (last?.dashed === isDashed) last.points.push(point);
    else runs.push({ dashed: isDashed, points: i ? [points[i - 1], point] : [point] });
  });
  return runs;
}

const charts = new WeakMap(); // root -> what its gestures need, updated on every draw

/**
 * series: [{ id, name, color, points: [[time, value]], hidden, dashed: [[from, to]] }]
 * band:   { name, short, color, points: [[time, low, high]] }
 * spans:  { name, color, ranges: [[from, to]] } stretches of time to shade
 * axis:   how to write the value axis, if not like `format`
 * marks:  [{ from, to, color, label }] stretches of time to shade, each with a numbered dot on top
 * clip:   [low, high] limits for the value axis; lines run off the plot beyond them
 * zoom:   [from, to] to show part of start..end; onZoom hears about changes
 * stacked: draw the series as stacked areas, first at the bottom
 * lines:  [{ name, color, points, dashed: true or false }] to draw over stacked areas
 */
export function drawChart(root, options) {
  const { series, band, spans, marks: notes = [], stacked = false, lines = [], clip = [-Infinity, Infinity], now, format, axis = format, label, onToggle } = options;
  const limits = [options.start, options.end];
  const [start, end] = options.zoom ?? limits;
  root.replaceChildren();
  root.classList.add('chart');
  const withData = series.filter((s) => s.points.length);
  const visible = withData.filter((s) => !s.hidden);
  // With every line switched off, keep the axes the lines would have had
  const measured = visible.length ? visible : withData;

  const width = Math.max(root.clientWidth, 280);
  const height = Math.round(Math.min(Math.max(width * 0.85, 300), 440));
  const inner = { w: width - MARGIN.left - MARGIN.right, h: height - MARGIN.top - MARGIN.bottom };

  const allTimes = [...new Set(measured.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => a - b);
  const inView = (t) => t >= start && t <= end;
  const times = allTimes.some(inView) ? allTimes.filter(inView) : allTimes;
  const lookup = new Map(measured.map((s) => [s, new Map(s.points)]));

  // Stacked tops, bottom series first
  const layers = [];
  if (stacked) {
    const base = new Map(allTimes.map((t) => [t, 0]));
    for (const s of measured) {
      layers.push({
        series: s,
        points: allTimes.map((t) => {
          const low = base.get(t);
          const high = low + (lookup.get(s).get(t) ?? 0);
          base.set(t, high);
          return [t, low, high];
        }),
      });
    }
  }

  const values = stacked
    ? [0, ...(layers.at(-1)?.points.filter((p) => times.includes(p[0])).map((p) => p[2]) ?? []), ...lines.flatMap((line) => line.points.filter(([t]) => times.includes(t)).map(([, value]) => value))]
    : [...measured.flatMap((s) => s.points), ...(band?.points.flatMap(([t, a, b]) => [[t, a], [t, b]]) ?? [])]
        .filter(([t]) => times.includes(t))
        .map(([, value]) => value);

  if (!withData.length) {
    root.append(html('p', 'empty', 'No data published for this period.'));
    drawLegend(root, options);
    return;
  }

  const clamped = values.map((v) => Math.min(Math.max(v, clip[0]), clip[1]));
  const ticks = niceTicks(Math.min(...clamped), Math.max(...clamped));
  const [low, high] = [ticks[0], ticks.at(-1)];
  const x = (t) => MARGIN.left + ((t - start) / (end - start)) * inner.w;
  const y = (v) => MARGIN.top + (1 - (v - low) / (high - low)) * inner.h;

  const timeAt = (clientX) => {
    const box = root.querySelector('.plot svg').getBoundingClientRect();
    const px = ((clientX - box.left) / box.width) * width;
    return Math.min(Math.max(start + ((px - MARGIN.left) / inner.w) * (end - start), start), end);
  };

  const canvas = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });

  for (const tick of ticks) {
    canvas.append(
      svg('line', { x1: MARGIN.left, x2: width - MARGIN.right, y1: y(tick), y2: y(tick), class: tick === 0 ? 'axis' : 'grid' }),
      svg('text', { x: MARGIN.left - 8, y: y(tick) + 4, 'text-anchor': 'end' }, axis(tick)),
    );
  }
  const spacing = [0.25, 0.5, 1, 2, 3, 4, 6, 12, 24, 48, 96, 168].find((h) => ((end - start) / HOUR / h) * 52 <= inner.w) * HOUR;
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

  const clipPath = svg('clipPath', { id: 'plot-area' });
  clipPath.append(svg('rect', { x: MARGIN.left, y: MARGIN.top, width: inner.w, height: inner.h }));
  const marks = svg('g', { 'clip-path': 'url(#plot-area)' });
  canvas.append(clipPath, marks);
  for (const [from, to] of spans?.ranges ?? []) {
    marks.append(svg('rect', { x: x(from), width: Math.max(x(to) - x(from), 1), y: MARGIN.top, height: inner.h, fill: spans.color, class: 'span' }));
  }
  if (band?.points.length) marks.append(area(band.points, band.color, 'band'));
  const areas = new Map((visible.length ? layers : []).map((layer) => [layer.series, area(layer.points, layer.series.color, 'layer')]));
  marks.append(...areas.values());
  for (const { points, color, dashed } of lines) {
    const d = linePath(points.map((p) => [x(p[0]), y(p[1])]));
    // Outlined, to stand out from whichever areas it crosses
    marks.append(svg('path', { d, class: 'line outline' }), svg('path', { d, stroke: color, class: dashed ? 'line over dashed' : 'line over' }));
  }
  if (!stacked) {
    for (const s of visible) {
      for (const { points, dashed } of splitDashed(s)) {
        marks.append(svg('path', { d: linePath(points.map((p) => [x(p[0]), y(p[1])])), stroke: s.color, class: dashed ? 'line dashed' : 'line' }));
      }
    }
  }
  const dots = [];
  for (const { from, to, color, label: text } of notes) {
    if (to < start || from > end) continue;
    const [left, right] = [Math.max(x(from), MARGIN.left), Math.min(x(to), width - MARGIN.right)];
    marks.append(svg('rect', { x: left, width: Math.max(right - left, 2), y: MARGIN.top, height: inner.h, fill: color, class: 'span' }));
    // Drop below any dot already there
    const dot = { x: Math.min(Math.max((left + right) / 2, MARGIN.left + 10), width - MARGIN.right - 10), y: MARGIN.top + 11 };
    while (dots.some((other) => Math.hypot(other.x - dot.x, other.y - dot.y) < 20)) dot.y += 5;
    dots.push(dot);
    canvas.append(svg('circle', { cx: dot.x, cy: dot.y, r: 9.5, fill: color, class: 'mark' }), svg('text', { x: dot.x, y: dot.y + 4, 'text-anchor': 'middle', class: 'mark-label' }, text));
  }
  if (now > start && now < end) {
    canvas.append(svg('line', { x1: x(now), x2: x(now), y1: MARGIN.top, y2: MARGIN.top + inner.h, class: 'now' }));
  }

  if (!visible.length) {
    const middle = { x: MARGIN.left + inner.w / 2, y: MARGIN.top + inner.h / 2, 'text-anchor': 'middle', class: 'hint' };
    canvas.append(svg('text', middle, 'Tap a name below to show its line'));
  }

  // The range being dragged out with a mouse
  const selection = svg('rect', { y: MARGIN.top, height: inner.h, class: 'selection', visibility: 'hidden' });
  canvas.append(selection);

  // Hover and touch readout
  const cursor = svg('line', { y1: MARGIN.top, y2: MARGIN.top + inner.h, class: 'cursor', visibility: 'hidden' });
  const readings = svg('g');
  canvas.append(cursor, readings);
  const tip = html('div', 'tip');
  tip.hidden = true;

  const show = (event) => {
    if (!visible.length) return;
    const box = canvas.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * width;
    const time = times.reduce((best, t) => (Math.abs(x(t) - px) < Math.abs(x(best) - px) ? t : best));
    cursor.setAttribute('x1', x(time));
    cursor.setAttribute('x2', x(time));
    cursor.setAttribute('visibility', 'visible');
    readings.replaceChildren();
    // The stacked area being pointed at, if any
    const py = ((event.clientY - box.top) / box.height) * height;
    const pointed = layers.find(({ points }) => points.some(([t, bottom, top]) => t === time && py <= y(bottom) && py > y(top)))?.series;
    for (const [s, node] of areas) node.classList.toggle('faded', Boolean(pointed) && s !== pointed);
    tip.replaceChildren(html('strong', '', formatDateTime(time)));
    const add = (name, color, text, isPointed) => {
      const row = html('div', isPointed ? 'tip-row pointed' : 'tip-row');
      const swatch = html('i', stacked ? 'block' : '');
      swatch.style.background = color;
      row.append(swatch, html('span', '', name), html('b', '', text));
      tip.append(row);
    };
    let total = 0;
    for (const s of stacked ? visible.toReversed() : visible) {
      const value = lookup.get(s).get(time);
      if (value === undefined) continue;
      total += value;
      add(s.name, s.color, format(value), s === pointed);
      if (!stacked) readings.append(svg('circle', { cx: x(time), cy: y(Math.min(Math.max(value, low), high)), r: 4, fill: s.color, class: 'dot' }));
    }
    if (stacked) add('Total', 'transparent', format(total));
    for (const line of lines) {
      const value = line.points.find(([t]) => t === time)?.[1];
      if (value === undefined) continue;
      const row = html('div', 'tip-row');
      row.append(lineSwatch(line), html('span', '', line.name), html('b', '', format(value)));
      tip.append(row);
    }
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
    readings.replaceChildren();
    for (const node of areas.values()) node.classList.remove('faded');
  };
  // Touches are handled with the zoom gestures, which share the same fingers
  const ifMouse = (action) => (event) => event.pointerType === 'mouse' && action(event);
  canvas.addEventListener('pointermove', ifMouse(show));
  canvas.addEventListener('pointerleave', ifMouse(hide));

  const plot = html('div', 'plot');
  plot.append(canvas, tip);
  root.append(plot);

  const zoomTo = (zoom) => {
    options.onZoom?.(zoom);
    drawChart(root, { ...options, zoom });
  };
  const gestures = charts.get(root)?.gestures ?? attachGestures(root, () => charts.get(root));
  charts.set(root, {
    gestures,
    limits,
    range: [start, end],
    timeAt,
    pxPerMs: ((inner.w / (end - start)) * canvas.getBoundingClientRect().width) / width,
    zoomTo,
    show,
    hide,
    select(a, b) {
      hide();
      selection.setAttribute('visibility', a === null ? 'hidden' : 'visible');
      if (a === null) return;
      selection.setAttribute('x', x(Math.min(a, b)));
      selection.setAttribute('width', Math.abs(x(b) - x(a)));
    },
  });

  const buttons = html('div', 'zoom');
  const button = (text, name, disabled, action) => {
    const node = html('button', '', text);
    node.type = 'button';
    node.disabled = disabled;
    node.setAttribute('aria-label', name);
    node.addEventListener('click', action);
    buttons.append(node);
  };
  const zoomed = Boolean(options.zoom);
  // Home in on the present whenever it's in view
  const centre = now > start && now < end ? now : (start + end) / 2;
  button('−', 'Zoom out', !zoomed, () => zoomTo(zoomRange([start, end], limits, 2)));
  button('+', 'Zoom in', end - start <= HOUR, () => zoomTo(zoomRange([start, end], limits, 0.5, centre)));
  if (zoomed) button('Reset', 'Reset zoom', false, () => zoomTo(null));
  root.append(buttons);

  drawLegend(root, options);

  // The same numbers as a table, built only when opened
  const details = html('details', 'data-table');
  details.append(html('summary', '', 'Show as table'));
  details.addEventListener('toggle', () => {
    if (!details.open || details.querySelector('table')) return;
    const table = html('table');
    const columns = [...visible, ...lines].map(({ name, points }) => ({ name, values: new Map(points) }));
    const head = table.createTHead().insertRow();
    for (const name of ['Time', ...columns.map((s) => s.name)]) head.append(html('th', '', name));
    const body = table.createTBody();
    for (const time of allTimes) {
      const row = body.insertRow();
      row.insertCell().textContent = formatDateTime(time);
      for (const { values: readings } of columns) {
        const value = readings.get(time);
        row.insertCell().textContent = value === undefined ? '–' : format(value);
      }
    }
    const scroller = html('div', 'scroller');
    scroller.append(table);
    details.append(scroller);
  });
  root.append(details);
}

/** Whether someone is mid-drag or mid-pinch, when a redraw would interrupt them. */
export const isGesturing = (root) => Boolean(charts.get(root)?.gestures.active());
