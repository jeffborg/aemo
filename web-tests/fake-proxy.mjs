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

function table(name, columns, rows) {
  const id = name.replace('.', ',');
  return [`I,${id},1,${columns}`, ...rows.map((row) => `D,${id},1,${row.join(',')}`)].join('\n');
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
const FOLDERS = {
  DispatchIS_Reports: {
    prefix: 'PUBLIC_DISPATCHIS_',
    times: () => range(TODAY + 5 * MINUTE, TODAY + 1030 * MINUTE, 5 * MINUTE),
    csv: (t) =>
      report(
        table('DISPATCH.PRICE', 'SETTLEMENTDATE,REGIONID,INTERVENTION,RRP', perRegion((r) => [quoted(t), r, 0, PRICE[r]])),
        table(
          'DISPATCH.REGIONSUM',
          'SETTLEMENTDATE,REGIONID,INTERVENTION,TOTALDEMAND,DISPATCHABLEGENERATION,SEMISCHEDULE_CLEAREDMW',
          perRegion((r) => [quoted(t), r, 0, 7000, 6500, 1500]),
        ),
        table('DISPATCH.INTERCONNECTORRES', 'SETTLEMENTDATE,INTERCONNECTORID,INTERVENTION,MWFLOW,EXPORTLIMIT,IMPORTLIMIT', [
          [quoted(t), 'V-SA', 0, 109.5, 109.5, -600],
          [quoted(t), 'NSW1-QLD1', 0, -442, 600, -1150],
        ]),
        table('DISPATCH.CONSTRAINT', 'SETTLEMENTDATE,CONSTRAINTID', [[quoted(t), 'X']]),
      ),
  },
  P5_Reports: {
    prefix: 'PUBLIC_P5MIN_',
    times: () => [TODAY + 1030 * MINUTE],
    csv: (t) =>
      report(
        table(
          'P5MIN.REGIONSOLUTION',
          'INTERVENTION,INTERVAL_DATETIME,REGIONID,RRP',
          range(t, t + 55 * MINUTE, 5 * MINUTE).flatMap((at) => perRegion((r) => [0, quoted(at), r, PRICE[r] + 10])),
        ),
      ),
  },
  PredispatchIS_Reports: {
    prefix: 'PUBLIC_PREDISPATCHIS_',
    times: () => [TODAY + 1050 * MINUTE],
    csv: (t) =>
      report(
        table(
          'PREDISPATCH.REGION_PRICES',
          'REGIONID,INTERVENTION,RRP,DATETIME',
          range(t, TODAY + DAY + 240 * MINUTE, HALF).flatMap((at) => perRegion((r) => [r, 0, r === 'VIC1' ? 17000 : 80, quoted(at)])),
        ),
      ),
  },
  TradingIS_Reports: {
    prefix: 'PUBLIC_TRADINGIS_',
    times: () => range(TODAY - DAY + 5 * MINUTE, TODAY + 1025 * MINUTE, 5 * MINUTE),
    csv: (t) => report(table('TRADING.PRICE', 'SETTLEMENTDATE,REGIONID,RRP', perRegion((r) => [quoted(t), r, PRICE[r]]))),
  },
  'Operational_Demand/ACTUAL_HH': {
    prefix: 'PUBLIC_ACTUAL_OPERATIONAL_DEMAND_HH_',
    times: () => range(TODAY - DAY + HALF, TODAY + 1020 * MINUTE, HALF),
    csv: (t) =>
      report(table('OPERATIONAL_DEMAND.ACTUAL', 'REGIONID,INTERVAL_DATETIME,OPERATIONAL_DEMAND', perRegion((r) => [r, quoted(t), 5000]))),
  },
  'Operational_Demand/FORECAST_HH': {
    prefix: 'PUBLIC_FORECAST_OPERATIONAL_DEMAND_HH_',
    times: () => range(TODAY - 2 * DAY, TODAY + 1050 * MINUTE, HALF),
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
        totalDemand: 7000,
        scheduledGeneration: 5000,
        semischeduledGeneration: 1500,
        interconnectorFlows,
      })),
    },
  };
}

/** Answer a proxy URL as { status, type, body }. */
export function respond(url) {
  const { pathname, searchParams } = new URL(url);
  if (pathname === '/dashboard/config') return { status: 200, type: 'application/json', body: '{"xApiKey":"test-key"}' };
  const path = pathname.replace('/Reports/CURRENT/', '');
  const slash = path.lastIndexOf('/');
  const folder = FOLDERS[path.slice(0, slash)];
  const name = path.slice(slash + 1);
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
