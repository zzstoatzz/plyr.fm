// Takes the docs' screenshots and short clips from live next.plyr.fm, in dark mode at 2x.
// Signed-out shots always run; the signed-in ones (upload, who can listen, get paid) run when the
// dedicated live-check account is in the environment. Nothing is uploaded or written to the account.
// Clips are recorded as webm and cut to mp4 with ffmpeg so Safari plays them.
// usage: node scripts/docs-media.mjs [output dir, default ../docs/public/media]
import { execFileSync } from 'node:child_process';
import { mkdir, rm, rename } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const output = path.resolve(process.argv[2] || new URL('../../docs/public/media', import.meta.url).pathname);
const raw = path.join(output, '.raw');
await mkdir(raw, { recursive: true });
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pds } = process.env;
const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };
const browser = await chromium.launch();
const made = [];
const failed = [];

async function context(viewport, video) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: video ? 1 : 2, colorScheme: 'dark', serviceWorkers: 'block',
    hasTouch: viewport === phone, isMobile: viewport === phone,
    ...(video ? { recordVideo: { dir: raw, size: viewport } } : {})
  });
  ctx.setDefaultTimeout(30_000);
  return ctx;
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
}

async function shot(name, viewport, route, prepare) {
  const ctx = await context(viewport);
  const page = await ctx.newPage();
  try {
    await page.goto(app + route);
    await settle(page);
    if (prepare) { await prepare(page); await settle(page); }
    await page.screenshot({ path: path.join(output, name + '.png') });
    made.push(name + '.png');
  } catch (error) {
    failed.push(`${name}: ${error.message.split('\n')[0]}`);
  } finally { await ctx.close(); }
}

// records `act` on its own page; the mp4 starts when `act` calls mark() and ends when it returns
async function clip(name, viewport, act, ctx) {
  const own = !ctx;
  ctx ??= await context(viewport, true);
  const page = await ctx.newPage();
  const opened = Date.now();
  let from = 0;
  try {
    await act(page, () => { from = (Date.now() - opened) / 1000; });
    const to = (Date.now() - opened) / 1000;
    await page.close();
    const webm = await page.video().path();
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', from.toFixed(2), '-to', to.toFixed(2), '-i', webm,
      '-vf', 'fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '28', '-an', '-movflags', '+faststart',
      path.join(output, name + '.mp4')]);
    made.push(name + '.mp4');
  } catch (error) {
    failed.push(`${name}: ${error.message.split('\n')[0]}`);
  } finally { if (own) await ctx.close(); }
}

const firstPlay = page => page.locator('main').getByRole('button', { name: /^Play / }).first();

await shot('home-desktop', desktop, '/', page => firstPlay(page).waitFor());
await shot('home-phone', phone, '/', page => firstPlay(page).waitFor());
await shot('radio-desktop', desktop, '/radio');
await shot('search-phone', phone, '/search?q=a', page => page.locator('main').getByRole('link').nth(3).waitFor());

await clip('play', phone, async (page, mark) => {
  await page.goto(app + '/');
  await firstPlay(page).waitFor();
  await settle(page);
  mark();
  await page.waitForTimeout(700);
  await firstPlay(page).tap();
  await page.waitForTimeout(2200);
  await page.getByRole('button', { name: 'Open now playing' }).first().tap();
  await page.waitForTimeout(3500);
});

if (handle && password && pds) {
  const account = await browserAccount(handle, password, pds);
  // a second of quiet WAV: picking a file opens the track form; nothing is uploaded
  const audio = Buffer.alloc(44 + 8000 * 2);
  audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);
  const pick = async page => {
    await page.goto(app + '/upload');
    const form = page.locator('form:visible');
    await form.getByLabel('audio file', { exact: true }).setInputFiles({ name: 'my new track.wav', mimeType: 'audio/wav', buffer: audio });
    await form.getByRole('radiogroup', { name: 'who can listen' }).waitFor();
    return form;
  };

  // one signed-in session, recorded; screenshots come from the same pages
  const ctx = await context(desktop, true);
  let signedIn = false;
  try {
    const page = await ctx.newPage();
    await page.goto(app + '/upload');
    await account.signIn(page, () => {});
    await page.waitForURL(app + '/upload');
    signedIn = true;
    await pick(page);
    await settle(page);
    await page.screenshot({ path: path.join(output, 'upload-desktop.png') });
    made.push('upload-desktop.png');
    await page.goto(app + '/get-paid');
    await page.getByText('support link', { exact: false }).first().waitFor();
    await settle(page);
    await page.screenshot({ path: path.join(output, 'get-paid-desktop.png') });
    made.push('get-paid-desktop.png');
    await clip('who-can-listen', desktop, async (page, mark) => {
      const form = await pick(page);
      const who = form.getByRole('radiogroup', { name: 'who can listen' });
      await who.scrollIntoViewIfNeeded();
      await settle(page);
      mark();
      await page.waitForTimeout(800);
      for (const name of [/^people you choose/, /^only you/, /^everyone/, /^people you choose/]) {
        await who.getByRole('radio', { name }).click();
        await page.waitForTimeout(1300);
      }
      await page.waitForTimeout(1200);
    }, ctx);
    await page.close();
  } catch (error) {
    failed.push(`signed in: ${error.message.split('\n')[0]}`);
  } finally {
    if (signedIn) {
      const page = await ctx.newPage();
      await account.signOut(page, '/settings').catch(error => failed.push(`sign-out: ${error.message.split('\n')[0]}`));
    }
    await ctx.close();
  }
} else {
  console.log('no live-check account in this environment: signed-in media skipped');
}

await browser.close();
await rm(raw, { recursive: true, force: true });
console.log(`made ${made.length}: ${made.join(', ')}`);
if (failed.length) { console.error(`failed ${failed.length}:\n${failed.join('\n')}`); process.exit(1); }
