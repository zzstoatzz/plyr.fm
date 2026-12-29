import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSheetsAside } from '../src/behaviors/sheets-aside.ts';
import { shareOpen } from '../src/share-open.ts';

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

test('a sheet just closed is waited for while iOS puts it away', async () => {
  const sheets = createSheetsAside();
  const close = sheets.add(sheet([], 'one'));
  assert.equal(sheets.any, true);
  const from = Date.now();
  close(true);
  assert.equal(sheets.any, true);
  await sheets.hide();
  assert.ok(Date.now() - from >= 400);
  assert.equal(sheets.any, false);
});

test('nothing waits for the share sheet until it is open, then for its last moments too', async () => {
  await shareOpen.over();
  let done = () => {};
  const shared = shareOpen.during(() => new Promise<void>(resolve => { done = resolve; }));
  let over = false;
  const waiting = shareOpen.over().then(() => { over = true; });
  done();
  await shared;
  assert.deepEqual([over, shareOpen.now], [false, true]);
  await waiting;
  assert.equal(shareOpen.now, false);
});
