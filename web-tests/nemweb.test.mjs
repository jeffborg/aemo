import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { listFiles, parseReport, unzipStream } from '../web/js/nemweb.js';

const CSV = `C,NEMP.WORLD,DISPATCHIS
I,DISPATCH,PRICE,5,SETTLEMENTDATE,REGIONID,RRP
D,DISPATCH,PRICE,5,"2026/12/22 17:00:00",NSW1,105.99
D,DISPATCH,PRICE,5,"2026/12/22 17:00:00",SA1,-78.01
I,DISPATCH,CONSTRAINT,5,SETTLEMENTDATE,CONSTRAINTID
D,DISPATCH,CONSTRAINT,5,"2026/12/22 17:00:00",X
C,"END OF REPORT",7
`;

function zip(text) {
  const data = deflateRawSync(Buffer.from(text));
  const name = Buffer.from('REPORT.CSV');
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name, data, Buffer.from('PK\x01\x02 central directory')]);
}

function chunked(buffer, size) {
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < buffer.length; i += size) controller.enqueue(new Uint8Array(buffer.subarray(i, i + size)));
      controller.close();
    },
  });
}

for (const size of [1, 7, 10_000]) {
  test(`reads a zipped report arriving ${size} bytes at a time`, async () => {
    const tables = await parseReport(unzipStream(chunked(zip(CSV), size)), ['DISPATCH.PRICE']);
    assert.deepEqual(tables['DISPATCH.PRICE'], [
      { SETTLEMENTDATE: '2026/12/22 17:00:00', REGIONID: 'NSW1', RRP: '105.99' },
      { SETTLEMENTDATE: '2026/12/22 17:00:00', REGIONID: 'SA1', RRP: '-78.01' },
    ]);
  });
}

test('rejects something that is not a zip', async () => {
  const page = Buffer.from('<!DOCTYPE html><p>Request throttled, try again later</p>');
  await assert.rejects(parseReport(unzipStream(chunked(page, 100)), ['DISPATCH.PRICE']), /Not a zip/);
});

test('filters listings itself when the proxy ignores the query', async (t) => {
  const items = ['A_202612220010.zip', 'A_202612220005.zip', 'A_202612212355.zip'].map((name) => ({ name, type: 'zip' }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [{ name: 'DUPLICATE', type: 'directory' }, ...items] }));
  assert.deepEqual(await listFiles('X', { match: ['_20261222'] }), ['A_202612220005.zip', 'A_202612220010.zip']);
  assert.deepEqual(await listFiles('X', { limit: 1 }), ['A_202612220010.zip']);
});
