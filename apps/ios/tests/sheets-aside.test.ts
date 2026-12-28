import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSheetsAside } from '../src/behaviors/sheets-aside.ts';

function sheet(log: string[], name: string) {
  let gone = () => {};
  return { hide: () => new Promise<void>(resolve => { log.push(`hide ${name}`); gone = resolve; }), show: () => { log.push(`show ${name}`); }, gone: () => gone() };
}

test('hiding waits until every open sheet is gone', async () => {
  const log: string[] = [], sheets = createSheetsAside();
  const one = sheet(log, 'one'), two = sheet(log, 'two');
  sheets.add(one);
  sheets.add(two);
  const hidden = sheets.hide().then(back => { log.push('clear'); return back; });
  one.gone();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log, ['hide one', 'hide two']);
  two.gone();
  (await hidden)();
  assert.deepEqual(log, ['hide one', 'hide two', 'clear', 'show one', 'show two']);
});

test('a sheet closed while it was away stays closed, and a closed one is never asked', async () => {
  const log: string[] = [], sheets = createSheetsAside();
  const one = sheet(log, 'one');
  const close = sheets.add(one);
  const hidden = sheets.hide();
  one.gone();
  const back = await hidden;
  close();
  back();
  (await sheets.hide())();
  assert.deepEqual(log, ['hide one']);
});
