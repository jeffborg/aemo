// Zooming and panning a chart's time axis.
import { HOUR } from './time.js';

const MIN_SPAN = HOUR;

/** Shift and shrink a range to fit the limits. Null means showing everything. */
export function fitRange([from, to], [start, end]) {
  const span = Math.max(to - from, MIN_SPAN);
  if (span >= end - start) return null;
  const left = Math.min(Math.max(from, start), end - span);
  return [left, left + span];
}

/** Zoom by a factor (below 1 zooms in), keeping `centre` where it is on screen. */
export function zoomRange([from, to], limits, factor, centre = (from + to) / 2) {
  const span = Math.max((to - from) * factor, MIN_SPAN);
  const left = centre - ((centre - from) / (to - from)) * span;
  return fitRange([left, left + span], limits);
}

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const spread = (values) => Math.max(...values) - Math.min(...values);

/**
 * Pinch or two finger drag to zoom. One finger reads values, or pans once zoomed.
 * A mouse drag selects a range to zoom to, or pans once zoomed. Ctrl + wheel zooms,
 * which is also what a trackpad pinch sends.
 *
 * Listeners go on the chart's root because redrawing replaces everything inside it.
 * getChart() returns the latest drawing's { limits, range, timeAt, pxPerMs, zoomTo,
 * select, show, hide }.
 */
export function attachGestures(root, getChart) {
  const pointers = new Map(); // id -> clientX
  let mode = null; // 'read', 'select', 'pan' or 'pinch'
  let origin = null; // where the current gesture began
  let moved = false;

  const begin = (event) => {
    const { range, limits, timeAt, pxPerMs } = getChart();
    const xs = [...pointers.values()];
    origin = { xs, range, centre: timeAt(mean(xs)), pxPerMs };
    moved = false;
    if (xs.length > 1) mode = 'pinch';
    else if (range[0] > limits[0] || range[1] < limits[1]) mode = 'pan';
    else mode = event.pointerType === 'mouse' ? 'select' : 'read';
  };

  root.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.plot svg') || event.button) return;
    pointers.set(event.pointerId, event.clientX);
    root.setPointerCapture(event.pointerId);
    begin(event);
    if (mode === 'pinch') getChart().hide();
    else if (event.pointerType !== 'mouse') getChart().show(event);
  });

  root.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, event.clientX);
    const chart = getChart();
    const xs = [...pointers.values()];
    if (mode === 'read') return chart.show(event);
    if (mode === 'select') return chart.select(origin.centre, chart.timeAt(xs[0]));
    // Ignore the wobble of a finger held still to read a value
    const shift = mean(xs) - mean(origin.xs);
    moved ||= Math.abs(shift) > 6 || Math.abs(spread(xs) - spread(origin.xs)) > 6;
    if (!moved) return;
    const factor = mode === 'pinch' ? Math.max(spread(origin.xs), 20) / Math.max(spread(xs), 20) : 1;
    const [from, to] = origin.range;
    const left = origin.centre - (origin.centre - from) * factor - (shift / origin.pxPerMs) * factor;
    chart.zoomTo(fitRange([left, left + (to - from) * factor], chart.limits));
  });

  const finish = (event) => {
    if (!pointers.delete(event.pointerId)) return;
    const chart = getChart();
    if (mode === 'select') {
      const ends = [origin.centre, chart.timeAt(event.clientX)].sort((a, b) => a - b);
      const dragged = (ends[1] - ends[0]) * chart.pxPerMs > 10;
      if (event.type === 'pointerup' && dragged) chart.zoomTo(fitRange(ends, chart.limits));
      else chart.select(null);
    } else if (event.pointerType !== 'mouse') chart.hide();
    if (pointers.size) begin(event);
    else mode = null;
  };
  root.addEventListener('pointerup', finish);
  root.addEventListener('pointercancel', finish);

  root.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey || !event.target.closest('.plot svg')) return;
      event.preventDefault();
      const chart = getChart();
      chart.zoomTo(zoomRange(chart.range, chart.limits, Math.exp(event.deltaY / 200), chart.timeAt(event.clientX)));
    },
    { passive: false },
  );

  return { active: () => pointers.size > 0 };
}
