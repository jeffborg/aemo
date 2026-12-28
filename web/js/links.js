// Interconnectors: what is flowing between regions, against its limits and the prices at each end.
import { isAtLimit, loadDispatchSpan } from './data.js';
import { HOUR } from './time.js';

// Positive flow runs from the first region to the second
export const LINKS = {
  'NSW1-QLD1': { from: 'NSW1', to: 'QLD1', name: 'QNI' },
  'N-Q-MNSP1': { from: 'NSW1', to: 'QLD1', name: 'Terranora' },
  'VIC1-NSW1': { from: 'VIC1', to: 'NSW1' },
  'NSW1-SA1': { from: 'NSW1', to: 'SA1' },
  'V-SA': { from: 'VIC1', to: 'SA1', name: 'Heywood' },
  'V-S-MNSP1': { from: 'VIC1', to: 'SA1', name: 'Murraylink' },
  'T-V-MNSP1': { from: 'TAS1', to: 'VIC1', name: 'Basslink' },
};

/** How much cheaper, in $/MWh, the receiving region has to be before a flow counts as against price. */
export const AGAINST_PRICE = 5;

/** Whether power is moving to the cheaper region, given the price where positive flow starts and ends. */
export const isAgainstPrice = (flow, fromPrice, toPrice) =>
  Math.abs(flow) >= 1 && (flow > 0 ? fromPrice - toPrice : toPrice - fromPrice) >= AGAINST_PRICE;

/** One interconnector in a dispatch: { id, name, source, sink, flow, high, low, atLimit, against, closed }. */
export function describeLink(id, { links, regions }) {
  const { from, to, name } = LINKS[id];
  const { flow, high, low } = links[id];
  const [source, sink] = flow < 0 ? [to, from] : [from, to];
  return {
    id,
    name,
    from,
    to,
    source,
    sink,
    flow,
    high,
    low,
    atLimit: isAtLimit(flow, high, low),
    against: isAgainstPrice(flow, regions[from].prices.ENERGY, regions[to].prices.ENERGY),
    closed: high === 0 && low === 0,
  };
}

/** Every interconnector in a dispatch: against price first, then at a limit, then the biggest flow. */
export const describeLinks = (dispatch) =>
  Object.keys(LINKS)
    .filter((id) => dispatch.links[id])
    .map((id) => describeLink(id, dispatch))
    .sort((a, b) => b.against - a.against || b.atLimit - a.atLimit || Math.abs(b.flow) - Math.abs(a.flow));

export const LINK_HOURS = 8;

/** The hours up to `to`, every 5 minutes: { points: [[time, MW]], limits: [[time, low, high]], prices, against: [[from, to]] }. */
export async function loadLinkHistory(id, to, onProgress) {
  const history = await loadDispatchSpan(to - LINK_HOURS * HOUR, to, onProgress);
  return linkHistory(id, history);
}

export function linkHistory(id, history) {
  const { from, to } = LINKS[id];
  const found = history.filter(({ links }) => links[id]);
  const against = [];
  let previous;
  for (const dispatch of found) {
    const { time } = dispatch;
    if (describeLink(id, dispatch).against) {
      const last = against.at(-1);
      // An interval runs up to the time that names it
      if (last && last[1] === previous) last[1] = time;
      else against.push([previous ?? time, time]);
    }
    previous = time;
  }
  return {
    points: found.map(({ time, links }) => [time, links[id].flow]),
    limits: found.map(({ time, links }) => [time, links[id].low, links[id].high]),
    prices: Object.fromEntries([from, to].map((region) => [region, found.map(({ time, regions }) => [time, regions[region].prices.ENERGY])])),
    against,
  };
}
