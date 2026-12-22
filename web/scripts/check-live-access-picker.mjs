// Signs in to live Next as the dedicated test account and walks who can listen on /upload:
// it's one list, everyone gives way to whoever is picked, "people who bought it" opens
// "bought where?" with a way to connect a store, and get paid offers every artist the stores card (open to all since #3376).
// A file is picked to open the form but never uploaded, so nothing needs deleting.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
// a second of quiet WAV: picking a file opens the track form; nothing is uploaded
const audio = Buffer.alloc(44 + 8000 * 2);
audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32);
audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);

const account = await browserAccount(handle, password, origin);
const browser = await chromium.launch();
const errors = [];
let page, consented = false, stage = 'signing in to the test account';
const shot = name => page && mkdir('/tmp/plyr-live-playback', { recursive: true }).then(() => page.screenshot({ path: `/tmp/plyr-live-playback/access-picker-${name}.png`, fullPage: true })).catch(() => {});

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 850 }, hasTouch: true, serviceWorkers: 'block' });
  await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(20_000);

  await page.goto(app + '/upload');
  await account.signIn(page, label => { stage = label; });
  consented = true;
  await page.waitForURL(app + '/upload');

  stage = 'choosing an audio file';
  const editor = page.locator('form:visible');
  await editor.getByLabel('audio file', { exact: true }).setInputFiles({ name: 'access picker check.wav', mimeType: 'audio/wav', buffer: audio });

  stage = 'picking who can listen';
  const list = editor.getByRole('group', { name: 'who can listen' });
  const pick = name => list.getByRole('checkbox', { name, exact: true });
  for (const name of ['everyone', 'people who bought it', 'people who support you', 'anyone signed in', 'people you name', 'only you']) await pick(name).waitFor();
  assert.equal(await pick('everyone').isChecked(), true, 'a new track starts open to everyone');
  await pick('people who support you').check();
  assert.equal(await pick('everyone').isChecked(), false, 'picking someone leaves everyone picked');

  stage = 'opening bought where?';
  await pick('people who bought it').check();
  const where = editor.getByRole('group', { name: 'bought where?' });
  await where.getByRole('link', { name: 'connect your store' }).waitFor();
  await shot('bought-where');

  stage = 'unticking people who bought it';
  await pick('people who bought it').uncheck();
  await where.waitFor({ state: 'detached' });

  stage = 'going back to everyone';
  await pick('everyone').check();
  assert.equal(await pick('people who support you').isChecked(), false, 'everyone leaves someone else picked');

  stage = 'opening get paid';
  await page.goto(app + '/get-paid');
  await page.getByText('support link', { exact: false }).first().waitFor({ timeout: 30_000 });
  // stores are open to every artist (RECEIPT_ARTISTS = "*"), the test account included
  await page.getByText('connect a store you sell through', { exact: false }).waitFor({ timeout: 30_000 });
  await shot('get-paid');
  console.log('who can listen is one list, bought where? offers to connect a store, and get paid offers stores to the test account');
} catch (error) {
  const shown = await page?.locator('body').innerText().catch(() => '') ?? '';
  errors.push(new Error(`live access picker check failed at ${stage}: ${error.message.split('\n')[0]} (page reads: ${shown.replace(/\s+/g, ' ').slice(0, 400)})`));
  await shot('failure');
} finally {
  try { if (consented) { await page.setViewportSize({ width: 1280, height: 900 }); await account.signOut(page, '/settings'); } }
  catch (error) { errors.push(new Error(`browser sign-out failed: ${error.message.split('\n')[0]}`)); }
  try { await browser.close(); }
  catch (error) { errors.push(new Error(`browser cleanup failed (${error.name})`)); }
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
