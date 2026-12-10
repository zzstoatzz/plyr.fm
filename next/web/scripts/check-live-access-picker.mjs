// Signs in to live Next as the dedicated test account and walks who can listen on /upload:
// "people you choose" shows its four ticks, "people who bought it" opens "bought where?" with
// plyr.fm checkout, and get paid hides the stores card from an artist no store counts for.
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

  stage = 'picking people you choose';
  await editor.getByRole('radiogroup', { name: 'who can listen' }).getByRole('radio', { name: /^people you choose/ }).check();
  const ticks = editor.getByRole('list', { name: 'who can play it' });
  for (const name of ['people who bought it', 'people who support you', 'anyone signed in', 'people you name'])
    await ticks.getByRole('checkbox', { name: new RegExp(`^${name}`) }).waitFor();
  assert.equal(await ticks.getByRole('checkbox', { name: /^people who support you/ }).isChecked(), true, 'people you choose starts with supporters ticked');
  assert.equal(await editor.getByText(/supporters & buyers|anyone sees it, they play it/).count(), 0, 'the old who-can-listen copy is still on the page');

  stage = 'opening bought where?';
  await ticks.getByRole('checkbox', { name: /^people who bought it/ }).check();
  const where = editor.getByRole('group', { name: 'bought where?' });
  await where.getByText('people who buy it in any of these can play it here.').waitFor();
  await where.getByText('plyr.fm checkout', { exact: true }).waitFor();
  await where.getByText('coming soon', { exact: true }).waitFor();
  await shot('bought-where');

  stage = 'unticking people who bought it';
  await ticks.getByRole('checkbox', { name: /^people who bought it/ }).uncheck();
  await where.waitFor({ state: 'detached' });

  stage = 'opening get paid';
  await page.goto(app + '/get-paid');
  await page.getByText('support link', { exact: false }).first().waitFor({ timeout: 30_000 });
  // no store counts for the test account, so it is never offered one
  assert.equal(await page.getByText('connect a store you sell through', { exact: false }).count(), 0, 'stores card shown to an artist no store counts for');
  await shot('get-paid');
  console.log('people you choose shows its four ticks, bought where? opens with plyr.fm checkout, and get paid hides stores from the test account');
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
