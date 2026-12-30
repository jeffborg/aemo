// Zooming and panning a chart's time axis and the map, and resizing text.
import { HOUR } from './time.js';

const MIN_SPAN = HOUR;
const MAX_SCALE = 4;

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

export const WHOLE_MAP = { scale: 1, x: 0, y: 0 };

/**
 * Zoom a map so the point that was under `from` ends up under `to`, without leaving
 * a gap at the edges. Offsets and points are fractions of the map's size.
 */
export function zoomMap({ scale, x, y }, factor, from = [0.5, 0.5], to = from, most = MAX_SCALE) {
  const next = Math.min(Math.max(scale * factor, 1), most);
  const offset = (old, a, b) => Math.min(Math.max(b - ((a - old) / scale) * next, 1 - next), 0);
  return { scale: next, x: offset(x, from[0], to[0]), y: offset(y, from[1], to[1]) };
}

/**
 * Pinch, Ctrl + wheel or the buttons zoom the map in `root`, and dragging pans it once
 * it has left `start`. Until then one finger scrolls the page as usual. `draw` shows a
 * view of it. Returns a function to go to a view.
 */
export function attachMapZoom(root, draw, zoomIn, zoomOut, { start = WHOLE_MAP, most = MAX_SCALE } = {}) {
  const pointers = new Map(); // id -> [x, y] as fractions of the map
  let view = start;
  let origin = null; // where the current gesture began
  let moved = false;

  const place = ({ clientX, clientY }) => {
    const box = root.getBoundingClientRect();
    return [(clientX - box.left) / box.width, (clientY - box.top) / box.height];
  };
  const gesture = () => {
    const points = [...pointers.values()];
    const centre = [mean(points.map((p) => p[0])), mean(points.map((p) => p[1]))];
    const [a, b = a] = points;
    const { width, height } = root.getBoundingClientRect();
    return { view, centre, apart: Math.max(Math.hypot((a[0] - b[0]) * width, (a[1] - b[1]) * height), 20) };
  };
  const show = (next) => {
    view = next;
    draw(view);
    root.classList.toggle('zoomed', view.scale > 1 && view !== start);
    zoomIn.disabled = view.scale >= most;
    zoomOut.disabled = view.scale <= 1;
  };

  root.addEventListener('pointerdown', (event) => {
    if (event.button || event.target.closest('button, .popup')) return;
    if (!pointers.size) moved = false;
    else if (moved) root.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, place(event));
    origin = gesture();
  });
  root.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, place(event));
    const { centre, apart } = gesture();
    if (!moved) {
      // Leave a tap alone, as it opens whatever is under it
      const { width, height } = root.getBoundingClientRect();
      const shift = Math.hypot((centre[0] - origin.centre[0]) * width, (centre[1] - origin.centre[1]) * height);
      if (shift < 6 && Math.abs(apart - origin.apart) < 6) return;
      moved = true;
      for (const id of pointers.keys()) root.setPointerCapture(id);
    }
    show(zoomMap(origin.view, apart / origin.apart, origin.centre, centre, most));
  });
  const finish = (event) => {
    if (pointers.delete(event.pointerId) && pointers.size) origin = gesture();
  };
  root.addEventListener('pointerup', finish);
  root.addEventListener('pointercancel', finish);
  root.addEventListener('pointerleave', finish);
  root.addEventListener('dragstart', (event) => event.preventDefault());
  root.addEventListener('click', (event) => {
    // The end of a drag isn't a tap. Keyboard clicks have no detail.
    if (moved && event.detail && !event.target.closest('button, .popup')) event.preventDefault();
  });
  root.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey || event.target.closest('.popup')) return;
      event.preventDefault();
      show(zoomMap(view, Math.exp(-event.deltaY / 200), place(event), place(event), most));
    },
    { passive: false },
  );
  zoomIn.addEventListener('click', () => show(zoomMap(view, 2, undefined, undefined, most)));
  zoomOut.addEventListener('click', () => show(zoomMap(view, 0.5, undefined, undefined, most)));
  show(view);
  return show;
}

/**
 * Safari on iPhones and iPads can still zoom the page during a scroll, whatever the styles say.
 * It alone sends these events, and the map, charts and text don't use them.
 */
export function blockPageZoom() {
  for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (event) => event.preventDefault(), { passive: false });
}

const TEXT_SCALE = 'textScale';
const TEXT_LIMITS = [0.8, 2.5];

export const fitTextScale = (scale) => Math.min(Math.max(scale || 1, TEXT_LIMITS[0]), TEXT_LIMITS[1]);

function savedTextScale() {
  try {
    return fitTextScale(+localStorage.getItem(TEXT_SCALE));
  } catch {
    return 1;
  }
}

/** Pinching any of `nodes` resizes the text they share, remembered on the device. */
export function attachTextZoom(...nodes) {
  let scale = savedTextScale();
  let origin = null; // { apart, scale } where the pinch began
  const show = () => nodes.forEach((node) => node.style.setProperty('--text-scale', scale));
  const apart = ([a, b]) => Math.max(Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), 20);
  for (const node of nodes) {
    node.addEventListener(
      'touchstart',
      ({ touches }) => {
        origin = touches.length === 2 ? { apart: apart(touches), scale } : null;
      },
      { passive: true },
    );
    node.addEventListener(
      'touchmove',
      (event) => {
        if (!origin || event.touches.length !== 2) return;
        event.preventDefault(); // or two fingers would scroll as well
        scale = fitTextScale(origin.scale * (apart(event.touches) / origin.apart));
        show();
      },
      { passive: false },
    );
    const finish = () => {
      if (!origin) return;
      origin = null;
      try {
        localStorage.setItem(TEXT_SCALE, scale);
      } catch {
        // Without storage it lasts until the page is left
      }
    };
    node.addEventListener('touchend', finish);
    node.addEventListener('touchcancel', finish);
  }
  show();
}
