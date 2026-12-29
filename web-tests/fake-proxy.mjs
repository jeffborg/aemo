// A stand-in for nemweb-proxy, serving made-up reports for a fixed moment:
// 22/12/2026 17:07 NEM time. Column names match the real files.
import { deflateRawSync } from 'node:zlib';

export const NOW = Date.UTC(2026, 11, 22, 7, 7); // 17:07 AEST
const MINUTE = 60_000;
const NEM_NOW = NOW + 600 * MINUTE;
const TODAY = Date.UTC(2026, 11, 22);
const DAY = 1440 * MINUTE;
const REGIONS = ['NSW1', 'QLD1', 'SA1', 'TAS1', 'VIC1'];
const PRICE = { NSW1: 97, QLD1: 93.09, SA1: -7.01, TAS1: 261.58, VIC1: 297.57 };

const stamp = (t) => new Date(t).toISOString().replace(/\D/g, '').slice(0, 12);
const quoted = (t) => `"${new Date(t).toISOString().slice(0, 19).replace('T', ' ').replaceAll('-', '/')}"`;

// Every FCAS price is $2, apart from raise regulation at $12.50
const FCAS = ['RAISEREG', 'RAISE1SEC', 'RAISE6SEC', 'RAISE60SEC', 'RAISE5MIN', 'LOWERREG', 'LOWER1SEC', 'LOWER6SEC', 'LOWER60SEC', 'LOWER5MIN'];
const FCAS_COLUMNS = FCAS.map((m) => `${m}RRP`).join(',');
const fcas = () => FCAS.map((m) => (m === 'RAISEREG' ? 12.5 : 2));
const CUMULATIVE_COLUMNS = ['ENERGY', ...FCAS].map((m) => `CUMUL_PRE_AP_${m.replace('SEC', '')}_PRICE`).join(',');
const CUMULATIVE = { NSW1: 185002.5, QLD1: 150000, SA1: 1070000, TAS1: 90000, VIC1: 894000 };

function table(name, columns, rows, version = 1) {
  const id = name.replace('.', ',');
  return [`I,${id},${version},${columns}`, ...rows.map((row) => `D,${id},${version},${row.join(',')}`)].join('\n');
}
const report = (...tables) => ['C,NEMP.WORLD,TEST', ...tables, 'C,"END OF REPORT",0', ''].join('\n');
const perRegion = (make) => REGIONS.map(make);
const range = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

export function zip(text) {
  const data = deflateRawSync(Buffer.from(text));
  const name = Buffer.from('REPORT.CSV');
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name, data, Buffer.from('PK\x01\x02 central directory')]);
}

// folder: { prefix, step, first/last file times, csv(time) }
const HALF = 30 * MINUTE;
// 10,000 MW of capacity and 500 MW of imports, against demand of 7,000 MW. SA dips to LOR1 for one interval.
const reserveTable = (name, from, to) =>
  table(
    `${name}.REGIONSOLUTION`,
    'INTERVAL_DATETIME,REGIONID,DEMAND50,UNCONSTRAINEDCAPACITY,CONSTRAINEDCAPACITY,NETINTERCHANGEUNDERSCARCITY,SURPLUSRESERVE,LORCONDITION,RUNTYPE,CALCULATEDLOR1LEVEL,CALCULATEDLOR2LEVEL,SS_SOLAR_UIGF,SS_WIND_UIGF',
    range(from, to, HALF).flatMap((at) =>
      perRegion((r) => {
        const short = r === 'SA1' && at === TODAY + 3 * DAY + 18.5 * 60 * MINUTE;
        return [quoted(at), r, 7000, 9000, 1000, -500, short ? 400 : 3500, short ? 1 : 0, 'LOR', 500, 250, 800, 1200];
      }),
    ),
    7,
  );
const FOLDERS = {
  DispatchIS_Reports: {
    prefix: 'PUBLIC_DISPATCHIS_',
    times: () => range(TODAY - DAY + 5 * MINUTE, TODAY + 1030 * MINUTE, 5 * MINUTE),
    csv: (t) =>
      report(
        table(
          'DISPATCH.PRICE',
          `SETTLEMENTDATE,REGIONID,INTERVENTION,RRP,${FCAS_COLUMNS},${CUMULATIVE_COLUMNS}`,
          perRegion((r) => [quoted(t), r, 0, PRICE[r], ...fcas(), CUMULATIVE[r], ...FCAS.map(() => 3000)]),
        ),
        table(
          'DISPATCH.REGIONSUM',
          'SETTLEMENTDATE,REGIONID,INTERVENTION,TOTALDEMAND,AVAILABLEGENERATION,NETINTERCHANGE,DEMAND_AND_NONSCHEDGEN,DISPATCHABLEGENERATION,SEMISCHEDULE_CLEAREDMW,SS_WIND_CLEAREDMW,SS_SOLAR_CLEAREDMW',
          perRegion((r) => [quoted(t), r, 0, 6800, 9000, -500, 7000, 6500, 1500, 900, 600]),
        ),
        table('DISPATCH.INTERCONNECTORRES', 'SETTLEMENTDATE,INTERCONNECTORID,INTERVENTION,MWFLOW,EXPORTLIMIT,IMPORTLIMIT,EXPORTGENCONID,IMPORTGENCONID', [
          [quoted(t), 'V-SA', 0, 109.5, 109.5, -600, 'N>NIL_969', 'X'],
          [quoted(t), 'NSW1-QLD1', 0, -442, 600, -1150, 'X', 'X'],
        ]),
        table('DISPATCH.CONSTRAINT', 'SETTLEMENTDATE,CONSTRAINTID,INTERVENTION,MARGINALVALUE', [
          [quoted(t), 'NOT_BINDING', 0, 0],
          [quoted(t), 'NEW<b>ONE', 0, -50],
          [quoted(t), 'N>NIL_969', 0, -1083.33],
          [quoted(t), 'SVML_ZERO', 0, -26912000],
          [quoted(t), 'F_T+RREG_0050', 0, 3.47],
        ]),
      ),
  },
  P5_Reports: {
    prefix: 'PUBLIC_P5MIN_',
    times: () => [TODAY + 1030 * MINUTE],
    csv: (t) =>
      report(
        table(
          'P5MIN.REGIONSOLUTION',
          `INTERVENTION,INTERVAL_DATETIME,REGIONID,RRP,${FCAS_COLUMNS}`,
          // Climbs from $5 above the price now to $16 above
          range(t, t + 55 * MINUTE, 5 * MINUTE).flatMap((at, i) => perRegion((r) => [0, quoted(at), r, PRICE[r] + 5 + i, ...fcas()])),
        ),
      ),
  },
  PredispatchIS_Reports: {
    prefix: 'PUBLIC_PREDISPATCHIS_',
    // Each run says $1 and 10 MW more than the one before, up to $80 and 7,000 MW in the latest
    times: () => range(TODAY, TODAY + 1050 * MINUTE, HALF),
    csv: (t) =>
      report(
        table(
          'PREDISPATCH.REGION_PRICES',
          `REGIONID,INTERVENTION,RRP,DATETIME,${FCAS_COLUMNS}`,
          range(t, TODAY + DAY + 240 * MINUTE, HALF).flatMap((at) => perRegion((r) => [r, 0, r === 'VIC1' ? 17000 : 80 - (TODAY + 1050 * MINUTE - t) / HALF, quoted(at), ...fcas()])),
        ),
        table(
          'PREDISPATCH.REGION_SOLUTION',
          'REGIONID,INTERVENTION,TOTALDEMAND,DATETIME',
          range(t, TODAY + DAY + 240 * MINUTE, HALF).flatMap((at) => perRegion((r) => [r, 0, 7000 - (10 * (TODAY + 1050 * MINUTE - t)) / HALF, quoted(at)])),
        ),
      ),
  },
  PDPASA: {
    prefix: 'PUBLIC_PDPASA_',
    times: () => [TODAY + 1050 * MINUTE],
    csv: (t) => report(reserveTable('PDPASA', t, TODAY + DAY + 240 * MINUTE)),
  },
  Short_Term_PASA_Reports: {
    prefix: 'PUBLIC_STPASA_',
    times: () => [TODAY + 1020 * MINUTE],
    // Starts early, so the overlap has to be dropped
    csv: () => report(reserveTable('STPASA', TODAY + DAY + 180 * MINUTE, TODAY + 7 * DAY + 240 * MINUTE)),
  },
  TradingIS_Reports: {
    prefix: 'PUBLIC_TRADINGIS_',
    times: () => range(TODAY - DAY + 5 * MINUTE, TODAY + 1025 * MINUTE, 5 * MINUTE),
    csv: (t) => report(table('TRADING.PRICE', `SETTLEMENTDATE,REGIONID,RRP,${FCAS_COLUMNS}`, perRegion((r) => [quoted(t), r, PRICE[r], ...fcas()]))),
  },
  Trading_Cumulative_Price: {
    prefix: 'PUBLIC_TRADING_CUMULATIVE_PRICE_',
    times: () => [TODAY + 1025 * MINUTE],
    csv: (t) => report(table('TRADING.CUMULATIVE_PRICE', 'SETTLEMENTDATE,REGIONID,CUMULATIVE_PRICE_THRESHOLD', perRegion((r) => [quoted(t), r, 1250000]))),
  },
  Public_Prices: {
    prefix: 'PUBLIC_PRICES_',
    times: () => range(TODAY - 60 * DAY, TODAY - DAY, DAY),
    // Half the day at $100 and 1,000 MW, half at $200 and 3,000 MW: $175 by volume.
    // The latest day is $100 dearer.
    csv: (t) => {
      const extra = t === TODAY - DAY ? 100 : 0;
      const rows = [[100, 1000], [200, 3000]].flatMap(([price, mw], i) => perRegion((r) => [quoted(t + (i ? DAY + 240 * MINUTE : 960 * MINUTE)), r, 0, price + extra, mw, ...fcas()]));
      const columns = `SETTLEMENTDATE,REGIONID,INTERVENTION,RRP,TOTALDEMAND,${FCAS_COLUMNS}`;
      return report(table('DREGION.', columns, rows, 2), table('DREGION.', columns, rows, 3));
    },
  },
  'Operational_Demand/ACTUAL_HH': {
    prefix: 'PUBLIC_ACTUAL_OPERATIONAL_DEMAND_HH_',
    times: () => range(TODAY - DAY + HALF, TODAY + 1020 * MINUTE, HALF),
    csv: (t) =>
      report(table('OPERATIONAL_DEMAND.ACTUAL', 'REGIONID,INTERVAL_DATETIME,OPERATIONAL_DEMAND', perRegion((r) => [r, quoted(t), 5000]))),
  },
  'Operational_Demand/ACTUAL_DAILY': {
    prefix: 'PUBLIC_ACTUAL_OPERATIONAL_DEMAND_DAILY_',
    times: () => range(TODAY - 60 * DAY, TODAY - DAY, DAY),
    csv: (t) =>
      report(
        table(
          'OPERATIONAL_DEMAND.ACTUAL',
          'REGIONID,INTERVAL_DATETIME,OPERATIONAL_DEMAND',
          range(t + 270 * MINUTE, t + DAY + 240 * MINUTE, HALF).flatMap((at) => perRegion((r) => [r, quoted(at), 5000])),
          3,
        ),
      ),
  },
  'Operational_Demand/FORECAST_HH': {
    prefix: 'PUBLIC_FORECAST_OPERATIONAL_DEMAND_HH_',
    times: () => range(TODAY - 40 * DAY, TODAY + 1050 * MINUTE, HALF),
    csv: (t) =>
      report(
        table(
          'OPERATIONAL_DEMAND.FORECAST',
          'REGIONID,INTERVAL_DATETIME,OPERATIONAL_DEMAND_POE10,OPERATIONAL_DEMAND_POE50,OPERATIONAL_DEMAND_POE90',
          // POE50 encodes how many half hours ahead the run was, so tests can tell runs apart
          range(t, t + 2 * DAY, HALF).flatMap((at) =>
            perRegion((r) => [r, quoted(at), 6000, 4800 + (at - t) / HALF, 4000]),
          ),
        ),
      ),
  },
  Dispatch_SCADA: {
    prefix: 'PUBLIC_DISPATCHSCADA_',
    times: () => range(TODAY - DAY, TODAY + 1025 * MINUTE, 5 * MINUTE),
    csv: (t) =>
      report(
        table('DISPATCH.UNIT_SCADA', 'SETTLEMENTDATE,DUID,SCADAVALUE', [
          [quoted(t), 'BW01', 600], // black coal, NSW
          [quoted(t), 'HPR1', -50], // battery, SA
          [quoted(t), 'NOTREGISTERED', 999],
        ]),
      ),
  },
  'ROOFTOP_PV/ACTUAL': {
    prefix: 'PUBLIC_ROOFTOP_PV_ACTUAL_SATELLITE_',
    times: () => range(TODAY + HALF, TODAY + 990 * MINUTE, HALF),
    csv: (t) => report(table('ROOFTOP.ACTUAL', 'INTERVAL_DATETIME,REGIONID,POWER', perRegion((r) => [quoted(t - HALF), r, 100]))),
  },
};

// 35 notices, a minute apart up to 17:05. The newest is number 147035.
const NOTICES = Array.from({ length: 35 }, (_, i) => {
  const id = 147001 + i;
  const [date, time] = new Date(TODAY + (991 + i) * MINUTE).toISOString().slice(0, 19).split('T');
  const day = date.split('-').reverse().join('/');
  const rule = '-'.repeat(67);
  const review = ['are subject to review', 'are now confirmed'][i];
  const heading = review ? `[EventId:${id}] Prices for interval 22-Dec-2026 10:00 ${review}` : i === 34 ? 'Direction - SA region <b>22/12/2026</b>' : `[EventId:${id}_review] Prices for interval ${i} are subject to review`;
  const text = `${rule}
                           MARKET NOTICE
${rule}

From :              AEMO
To   :              NEMITWEB1
Creation Date :     ${day}     ${time}

${rule}

Notice ID               :         ${id}
Notice Type ID          :         ${i === 34 ? 'MARKET INTERVENTION' : 'PRICES SUBJECT TO REVIEW'}
Notice Type Description :         Made up for tests
Issue Date              :         ${day}
External Reference      :         ${heading}

${rule}

Reason :

AEMO ELECTRICITY MARKET NOTICE

Text of notice ${id} with <i>odd</i> characters & all.


Manager NEM Real Time Operations

${rule}
END OF REPORT
${rule}
`;
  return { name: `NEMITWEB1_MKTNOTICE_20261222.R${id}`, text: text.replaceAll('\n', '\r\n') };
});
// AEMO touches old files again, which puts them first in the listing
const NOTICE_LISTING = [NOTICES[2], ...NOTICES.toReversed().filter((notice) => notice !== NOTICES[2])];

const fileName = (folder, t) => `${folder.prefix}${stamp(t)}_0000000555000000.zip`;

/** AEMO dashboard summary for an interval, given as minutes past midnight. */
export function dashboard(minutes = 1030, prices = PRICE) {
  const settlementDate = new Date(TODAY + minutes * MINUTE).toISOString().replace('.000Z', '+10:00');
  const flow = (name, value, exportlimit, importlimit) => ({ name, value, exportlimit, importlimit });
  const interconnectorFlows = JSON.stringify([flow('V-SA', 109.5, 109.5, -600), flow('NSW1-QLD1', -442, 600, -1150)]);
  return {
    data: {
      summary: REGIONS.map((regionId) => ({
        settlementDate,
        regionId,
        price: prices[regionId],
        scheduledGeneration: 5000,
        interconnectorFlows,
      })),
      prices: REGIONS.map((regionId) => ({
        regionId,
        rrp: prices[regionId],
        raiseRegRrp: 12.5,
        ...Object.fromEntries(
          ['raise1Sec', 'raise6Sec', 'raise60Sec', 'raise5Min', 'lowerReg', 'lower1Sec', 'lower6Sec', 'lower60Sec', 'lower5Min'].map((m) => [`${m}Rrp`, 2]),
        ),
      })),
    },
  };
}

/** Answer a proxy URL as { status, type, body }. */
export function respond(url) {
  const { pathname, searchParams } = new URL(url);
  if (pathname === '/live') return { status: 200, type: 'application/json', body: JSON.stringify(dashboard()) };
  const path = pathname.replace('/Reports/CURRENT/', '');
  const slash = path.lastIndexOf('/');
  const folder = FOLDERS[path.slice(0, slash)];
  const name = path.slice(slash + 1);
  if (path.startsWith('Market_Notice/')) {
    if (!name) return { status: 200, type: 'application/json', body: JSON.stringify({ items: NOTICE_LISTING.map((notice) => ({ name: notice.name, type: 'file' })) }) };
    const notice = NOTICES.find((each) => each.name === name);
    return { status: notice ? 200 : 404, type: 'text/plain', body: notice?.text ?? '' };
  }
  if (!folder) return { status: 404, type: 'text/plain', body: '' };
  const times = folder.times().filter((t) => t <= NEM_NOW + HALF);
  if (name) {
    const time = times.find((t) => fileName(folder, t) === name);
    if (time === undefined) return { status: 404, type: 'text/plain', body: '' };
    return { status: 200, type: 'application/zip', body: zip(folder.csv(time)) };
  }
  const match = searchParams.get('match')?.split(',');
  const limit = Number(searchParams.get('limit')) || Infinity;
  const items = times
    .map((t) => ({ name: fileName(folder, t), type: 'zip' }))
    .reverse()
    .filter((item) => !match || match.some((text) => item.name.includes(text)))
    .slice(0, limit);
  return { status: 200, type: 'application/json', body: JSON.stringify({ items }) };
}

/** The files tools/build_daily.py makes. Solar falls 50 MW short until noon, and makes 10 MW too much after. */
export function dailyData(url) {
  const path = new URL(url).pathname.replace('/data/', '');
  if (path === 'days.json') return { errors: ['20261220', '20261221'], bids: ['20261221'] };
  const flat = (value) => Array.from({ length: 288 }, (_, i) => (i === 287 ? null : value));
  if (path.startsWith('bids/')) {
    const all = (value) => Array.from({ length: 288 }, () => value);
    const each = (make) => Object.fromEntries(REGIONS.map((r) => [r, make(r)]));
    return { steps: [0, 50, 100, 300, 5000], bands: each(() => [5000, 1000, 200, 100, 300, 400].map(all)), price: each((r) => all(PRICE[r]).with(100, r === 'SA1' ? 900 : 50)) };
  }
  if (path.startsWith('demand/')) {
    const each = (value) => Object.fromEntries(REGIONS.map((r) => [r, Array.from({ length: 288 }, () => value)]));
    return { demand: each(5500), output: each(6100) };
  }
  if (path.startsWith('errors/')) {
    const solar = flat(0).map((value, i) => (value === null ? null : i < 95 ? 50 : -10));
    return {
      series: { 'NSW1|black_coal': flat(5), 'NSW1|solar': solar, 'NSW1|wind': flat(3), 'NSW1|hydro': flat(1), 'SA1|battery': flat(2) },
      misses: { NSW1: [['BW01', 0, 600, 480]], SA1: [['HPR1', 12, -20, -50]] },
    };
  }
}
