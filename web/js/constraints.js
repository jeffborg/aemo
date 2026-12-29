// Binding constraints: the network and system limits that changed what was dispatched, in plain English.
import { isAtLimit, physicalRun, readInterval } from './data.js';
import { readLatest } from './nemweb.js';
import { parseTime } from './time.js';

const TABLES = ['DISPATCH.INTERCONNECTORRES', 'DISPATCH.CONSTRAINT'];

/** The most energy can cost in 2026-27, in $/MWh. A constraint worth more can't be relieved at any price. */
export const PRICE_CAP = 23_200;

let descriptions;
/** AEMO's wording, as { id: [description, what it affects, limit type] }. The list goes on without it. */
const loadDescriptions = () => (descriptions ??= fetch('constraints.json').then((r) => r.json()).catch(() => ({})));

/**
 * The constraints that limited a dispatch, dearest first: { time, binding: [{ id, cost }], setBy: { interconnector: id } }.
 * `cost` is what 1 MW more room would have saved, in $/MWh.
 */
export function bindingConstraints(tables) {
  const rows = physicalRun(tables['DISPATCH.CONSTRAINT']);
  const setBy = {};
  for (const row of physicalRun(tables['DISPATCH.INTERCONNECTORRES'])) {
    const [flow, high, low] = [+row.MWFLOW, +row.EXPORTLIMIT, +row.IMPORTLIMIT];
    if (!isAtLimit(flow, high, low)) continue;
    setBy[row.INTERCONNECTORID] = flow >= high - 1 ? row.EXPORTGENCONID : row.IMPORTGENCONID;
  }
  return {
    time: rows.length ? parseTime(rows[0].SETTLEMENTDATE) : undefined,
    binding: rows
      .filter((row) => +row.MARGINALVALUE)
      .map((row) => ({ id: row.CONSTRAINTID, cost: Math.abs(+row.MARGINALVALUE) }))
      .sort((a, b) => b.cost - a.cost),
    setBy,
  };
}

const capitalise = (text) => text[0].toUpperCase() + text.slice(1);
/** "Gunnedah to Tamworth (969) 132kV line" is "Gunnedah to Tamworth" */
const shorten = (text) =>
  text
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(\s?kV)?(\/\d+)*\s?kV\b/gi, ' ')
    .replace(/\busing .*? rating\b/i, ' ')
    .replace(/\b(lines?|circuits?)\b(?! \d)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** Equipment as it reads in a sentence. A pair of places is a line, unless it says otherwise. */
function equipment(text) {
  const name = shorten(text);
  const line = / to | - /.test(name) && !/transformer|cable|bus|unit/i.test(name) ? ' line' : '';
  return `${/^(the|one|either|any|all|both|line) /i.test(name) ? '' : 'the '}${name}${line}`;
}

const FULL = 'It was as full as it can safely run.';

/** Say what a constraint is for, from AEMO's description: { place, why }. Falls back to AEMO's words, tidied. */
export function explain(description) {
  const text = description
    .replace(/\s*[,.;]?\s*(Feedback|Feed back)\b.*$/i, '')
    .replace(/\s*\[Note.*$/i, '')
    .replace(/\btxfmrs?\b/gi, 'transformer')
    .replace(/\bon nil trip\b/i, 'on trip of Nil')
    .replace(/\s+/g, ' ')
    .replace(/^Out ?= ?nil\b(?: ?\([^)]*\))? ?,? ?/i, '')
    .trim();
  const [, outage = '', rest = text] = text.match(/^Out ?= ?([^,]+?)(?: ?, ?| (?=avoid))((?:avoid|limit|prevent|maintain|rate)\b.+)$/i) ?? [];
  const during = outage && `While ${shorten(outage)} is out of service, `;
  const say = (place, why) => ({ place: capitalise(place), why: during ? during + why[0].toLowerCase() + why.slice(1) : why });

  // Only the first clause names the equipment
  const [, line, trip] = rest.match(/^avoid (?:O\/L|overload(?:ing)?)(?: of| on)? (.+?) (?:on|for) (?:the )?(?:trip|loss)(?: of)? ([^,.]+)/i) ?? [];
  if (line) return say(shorten(line), /^nil\b/i.test(trip) ? FULL : `It would overload if ${equipment(trip)} tripped.`);
  const [, full] = rest.match(/^(?:avoid|prevent)(?: pre-contingent)? (?:O\/L|overload(?:ing)?)(?: of| on)? ([^,.]+)$/i) ?? [];
  if (full) return say(shorten(full), FULL);
  const [, lost] = rest.match(/voltage collapse.*?(?:trip|loss) of (?:the )?([^,.]+)/i) ?? [];
  if (lost) {
    const place = rest.match(/^limit (?!power)(.+?) flow/i)?.[1] ?? rest.match(/collapse (?:at|in|around) (.+?) (?:for|on)\b/i)?.[1] ?? lost;
    return say(shorten(place), `Voltage could collapse if ${equipment(lost)} tripped.`);
  }
  const [, step, minutes, link] = rest.match(/^rate of change .*?\((\d+) MW ?\/ ?(\d+) Min\) for ([^,.]+)/i) ?? [];
  if (step) return say(link, `Its flow can only change by ${step} MW every ${minutes} minutes.`);
  const [, path, most] = rest.match(/^(.+?) upper transfer limit of (\d+) MW/i) ?? [];
  if (most) return say(path, `Its flow is held to ${most} MW${/test/i.test(rest) ? ' during testing' : ''}.`);
  const [, residue] = rest.match(/^negative residue management constraint for (.+?) flow/i) ?? [];
  if (residue) return say(`${residue} flow`, 'AEMO is holding it back, so the market loses less money on power moving against price.');
  const [, target] = rest.match(/^(?:soft|hard) ramping constraint for constraint ([^,]+)/i) ?? [];
  if (target) return say('Ramping', `This brings in ${target} gradually.`);
  return { place: '', why: capitalise(text.replace(/\bO\/L\b/g, 'overloading').replace(/\.?$/, '.')) };
}

const isFrequency = (id) => id.startsWith('F_');

/** Join AEMO's wording to the binding constraints, split into the ones worth reading first and the rest. */
export function describeConstraints({ time, binding, setBy }, known) {
  const all = binding.map(({ id, cost }) => {
    const [description, affects] = known[id] ?? [];
    return {
      id,
      cost,
      affects,
      links: Object.keys(setBy).filter((link) => setBy[link] === id),
      ...(description ? explain(description) : { place: '', why: '' }),
    };
  });
  const isMain = ({ id, cost }) => !isFrequency(id) && cost >= 1 && cost <= PRICE_CAP;
  return { time, main: all.filter(isMain), rest: all.filter((each) => !isMain(each)), frequency: all.filter(({ id }) => isFrequency(id)).length };
}

/** What a constraint is for, whether or not it's limiting anything: { place, why, affects, wording }. */
export async function describeConstraint(id) {
  const [wording, affects] = (await loadDescriptions())[id] ?? [];
  return { affects, wording, ...(wording ? explain(wording) : { place: '', why: '' }) };
}

/** For the interval at `at`, or the latest. */
const loadBinding = (at) =>
  at ? readInterval('DispatchIS_Reports', 'DISPATCHIS_', at, TABLES, bindingConstraints) : readLatest('DispatchIS_Reports', TABLES, bindingConstraints);

export async function loadConstraints(at) {
  const [found, known] = await Promise.all([loadBinding(at), loadDescriptions()]);
  return describeConstraints(found, known);
}

/** What holds an interconnector at its limit: { time, id, place, why }, or nothing if it isn't at one. */
export async function loadLimitReason(link, at) {
  const [{ time, setBy }, known] = await Promise.all([loadBinding(at), loadDescriptions()]);
  const id = setBy[link];
  return id && { time, id, ...(known[id] ? explain(known[id][0]) : { place: '', why: '' }) };
}
