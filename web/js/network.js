// Where a constraint is: the high-voltage lines, and the generators it holds back. Made by tools/build_network.py.
const files = {};
/** Loaded once, and only when there's a constraint to map. */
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
export const loadLimit = async (id) => (await loadLimits())[id];
export const loadLimits = () => load('limits.json');
/** [[kV, lat, lon, lat, lon, ...]], in thousandths of a degree */
export const loadNetwork = () => load('network.json');

export const ROLES = ['out', 'trip', 'full']; // in drawing order, so the main one is on top
export const MAP_SIZE = [440, 400];
export const MOST_ZOOM = 100;
const LEAST_SPAN = 500; // about 50 km, so a short line still has something around it
const MOST_SPAN = 6000;

// The whole NEM fits the map before any zooming. Places are in thousandths of a degree.
const MIDDLE = [-27000, 143500];
const SCALE = MAP_SIZE[1] / 34500;
const SQUASH = 0.86; // a degree east is shorter than one north
export const project = {
  x: (lon) => MAP_SIZE[0] / 2 + (lon - MIDDLE[1]) * SQUASH * SCALE,
  y: (lat) => MAP_SIZE[1] / 2 - (lat - MIDDLE[0]) * SCALE,
};
/** Moves the state outlines, where 129°E is 3 and 26°S is 310, into place. */
export const STATES_TRANSFORM = `translate(${project.x(129000)} ${project.y(-26000)}) scale(${(1000 / 17.333) * SQUASH * SCALE} ${50 * SCALE}) translate(-3 -310)`;

/** Where things land on the map in a zoomed view of it. */
export const onScreen = ({ scale, x, y }) => ({
  x: (lon) => project.x(lon) * scale + x * MAP_SIZE[0],
  y: (lat) => project.y(lat) * scale + y * MAP_SIZE[1],
});

// Biggest first, as they are named in this order while there is room
export const TOWNS = [
  ['Sydney', -33870, 151210], ['Melbourne', -37810, 144960], ['Brisbane', -27470, 153030], ['Adelaide', -34930, 138600], ['Hobart', -42880, 147330],
  ['Canberra', -35280, 149130], ['Townsville', -19260, 146820], ['Cairns', -16920, 145770], ['Rockhampton', -23380, 150510], ['Launceston', -41430, 147140],
  ['Newcastle', -32930, 151780], ['Mildura', -34190, 142160], ['Broken Hill', -31960, 141470], ['Dubbo', -32250, 148600], ['Wagga Wagga', -35110, 147370],
  ['Tamworth', -31090, 150930], ['Port Augusta', -32490, 137770], ['Mount Gambier', -37830, 140780], ['Mackay', -21140, 149190], ['Toowoomba', -27560, 151950],
  ['Bendigo', -36760, 144280], ['Albury', -36080, 146920], ['Coffs Harbour', -30300, 153110], ['Mount Isa', -20730, 139490], ['Roma', -26570, 148790],
  ['Bourke', -30090, 145940], ['Port Lincoln', -34730, 135860], ['Ballarat', -37560, 143850], ['Horsham', -36710, 142200], ['Orange', -33280, 149100],
  ['Moree', -29460, 149850], ['Armidale', -30510, 151670], ['Gladstone', -23840, 151260], ['Bundaberg', -24870, 152350], ['Traralgon', -38200, 146540],
  ['Griffith', -34290, 146050], ['Parkes', -33140, 148170], ['Port Macquarie', -31430, 152910], ['Lismore', -28810, 153280], ['Renmark', -34170, 140750],
];
/** Capitals and big towns only, until there is room for the rest. */
export const townsAt = (scale) => TOWNS.slice(0, scale < 2 ? 6 : scale < 4 ? 20 : TOWNS.length);

const pointsOf = ([, ...values]) => Array.from({ length: values.length / 2 }, (_, i) => [values[2 * i], values[2 * i + 1]]);

/** The view to open with, as { scale, x, y } for the map zoom, or null with too little to show. */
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
  const [width, height] = MAP_SIZE;
  const across = Math.max((east - west) * SQUASH * 1.35, LEAST_SPAN) * SCALE;
  const down = Math.max((north - south) * 1.35, LEAST_SPAN) * SCALE;
  const scale = Math.max(Math.min(width / across, height / down), 1);
  const offset = (middle) => Math.min(Math.max(0.5 - middle * scale, 1 - scale), 0);
  return { scale, x: offset(project.x((west + east) / 2) / width), y: offset(project.y((south + north) / 2) / height) };
}

/**
 * Where to mark a constraint on a map of them all: { id, role, lines, lat, lon }, or null if it has no place.
 * That's the line it's about or, without one, the generator it holds back most, as { gen }.
 */
export function spotFor(id, limit, network) {
  const role = ROLES.toReversed().find((each) => limit?.[each]?.lines.length);
  if (!role) {
    const gen = limit?.gens?.find((each) => each.length > 3);
    return gen ? { id, gen: gen[0], lines: [], lat: gen[3], lon: gen[4] } : null;
  }
  const { lines } = limit[role];
  // Between bends as well as on them, or a straight line would be marked at one end
  const points = lines.flatMap((i) => {
    const bends = pointsOf(network[i]);
    return [...bends, ...bends.slice(1).map(([lat, lon], j) => [(lat + bends[j][0]) / 2, (lon + bends[j][1]) / 2])];
  });
  const middle = [0, 1].map((axis) => (Math.min(...points.map((p) => p[axis])) + Math.max(...points.map((p) => p[axis]))) / 2);
  const away = ([lat, lon]) => Math.hypot(lat - middle[0], (lon - middle[1]) * SQUASH);
  // On the line itself, as the middle of a bent one can be well off it
  const [lat, lon] = points.reduce((best, point) => (away(point) < away(best) ? point : best));
  return { id, role, lines, lat, lon };
}

/** Marks too close to tell apart share one, at the first of them: [{ x, y, spots }]. */
export function groupSpots(spots, { x, y }, apart = 24) {
  const groups = [];
  for (const spot of spots) {
    const [cx, cy] = [x(spot.lon), y(spot.lat)];
    const near = groups.find((group) => Math.hypot(group.x - cx, group.y - cy) < apart);
    if (near) near.spots.push(spot);
    else groups.push({ x: cx, y: cy, spots: [spot] });
  }
  return groups;
}

/** The constraints whose lines pass within `reach` of a point on screen. */
export function spotsOnLine(spots, network, { x, y }, [px, py], reach = 12) {
  const near = (line) => {
    const points = pointsOf(line).map(([lat, lon]) => [x(lon) - px, y(lat) - py]);
    return points.slice(1).some(([bx, by], i) => {
      const [ax, ay] = points[i];
      const [dx, dy] = [bx - ax, by - ay];
      const along = Math.min(Math.max(-(ax * dx + ay * dy) / (dx * dx + dy * dy || 1), 0), 1);
      return Math.hypot(ax + along * dx, ay + along * dy) < reach;
    });
  };
  return spots.filter(({ lines }) => lines.some((i) => near(network[i])));
}

/** SVG path data for some lines, on the whole map. */
export const linePaths = (lines) =>
  lines.map((line) => `M${pointsOf(line).map(([lat, lon]) => `${project.x(lon).toFixed(3)} ${project.y(lat).toFixed(3)}`).join('L')}`).join('');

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
