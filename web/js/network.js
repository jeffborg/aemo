// Where a constraint is: the high-voltage lines, and the generators it holds back. Made by tools/build_network.py.
const files = {};
/** Loaded once, and only when a constraint is opened. */
const load = (name) =>
  (files[name] ??= fetch(name)
    .then((response) => {
      if (!response.ok) throw new Error(`Couldn't load ${name}`);
      return response.json();
    })
    .catch((error) => {
      delete files[name];
      throw error;
    }));

/** { full, trip, out: { places: [[name, lat, lon]], lines: [index] }, gens: [[station, fuel, share, lat, lon]], count } */
export const loadLimit = async (id) => (await load('limits.json'))[id];
/** [[kV, lat, lon, lat, lon, ...]], in thousandths of a degree */
export const loadNetwork = () => load('network.json');

export const ROLES = ['out', 'trip', 'full']; // in drawing order, so the main one is on top
export const MAP_SIZE = [440, 400];
const LEAST_SPAN = 500; // about 50 km, so a short line still has something around it
const MOST_SPAN = 6000;

const pointsOf = ([, ...values]) => Array.from({ length: values.length / 2 }, (_, i) => [values[2 * i], values[2 * i + 1]]);

/** The part of the world to show, as { x, y } functions from thousandths of a degree to the map, or null with too little to show. */
export function frame(limit, network) {
  const lines = ROLES.flatMap((role) => limit[role]?.lines ?? []).flatMap((i) => pointsOf(network[i]));
  const placed = (limit.gens ?? []).filter((gen) => gen.length > 3);
  const spread = (points) => {
    const [lats, lons] = [0, 1].map((axis) => points.map((point) => point[axis]));
    return [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  };
  let points = lines.length ? lines : placed.map((gen) => gen.slice(3));
  // One dot on its own says nothing about where it is
  if (!lines.length && new Set(points.map(String)).size < 2) return null;
  // Take in the generators that matter most, unless that would shrink the lines to nothing
  const wider = [...points, ...placed.filter((gen) => gen[2] >= 50).map((gen) => gen.slice(3))];
  const [low, high, left, right] = spread(wider);
  if (Math.max(high - low, right - left) < MOST_SPAN) points = wider;

  const [south, north, west, east] = spread(points);
  const squash = Math.cos((((south + north) / 2000) * Math.PI) / 180);
  const [width, height] = MAP_SIZE;
  const scale = Math.min(width / Math.max((east - west) * squash * 1.35, LEAST_SPAN), height / Math.max((north - south) * 1.35, LEAST_SPAN));
  const [middleLat, middleLon] = [(south + north) / 2, (west + east) / 2];
  return { x: (lon) => width / 2 + (lon - middleLon) * squash * scale, y: (lat) => height / 2 - (lat - middleLat) * scale };
}

/** SVG path data for some lines, leaving out any wholly off the map. */
export function linePaths(lines, { x, y }) {
  const [width, height] = MAP_SIZE;
  return lines
    .map((line) => pointsOf(line).map(([lat, lon]) => [x(lon), y(lat)]))
    .filter((points) => {
      const [xs, ys] = [0, 1].map((axis) => points.map((point) => point[axis]));
      return Math.max(...xs) > 0 && Math.min(...xs) < width && Math.max(...ys) > 0 && Math.min(...ys) < height;
    })
    .map((points) => `M${points.map((point) => point.map((value) => value.toFixed(1)).join(' ')).join('L')}`)
    .join('');
}

/** Put a name beside each place, on whichever side is free: [{ name, x, y, left, top }]. Ones with no room get no name. */
export function placeNames(places, { x, y }) {
  const [width, height] = MAP_SIZE;
  const taken = places.map(([, lat, lon]) => [x(lon) - 5, y(lat) - 5, x(lon) + 5, y(lat) + 5]);
  return places.map(([name, lat, lon], i) => {
    const [cx, cy, w, h] = [x(lon), y(lat), name.length * 7.6 + 4, 17];
    const spots = [[cx + 9, cy - h / 2], [cx - 9 - w, cy - h / 2], [cx - w / 2, cy - h - 8], [cx - w / 2, cy + 8]];
    const spot = spots.find(
      ([left, top]) =>
        left > 2 && top > 2 && left + w < width - 2 && top + h < height - 2 &&
        taken.every((box, j) => j === i || left > box[2] || left + w < box[0] || top > box[3] || top + h < box[1]),
    );
    if (spot) taken.push([spot[0], spot[1], spot[0] + w, spot[1] + h]);
    return { name: spot ? name : '', x: cx, y: cy, left: spot?.[0], top: spot?.[1] };
  });
}
