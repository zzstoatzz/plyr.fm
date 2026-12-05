// Takes the docs' screenshots (jpg) and short clips (mp4) from live next.plyr.fm, in dark mode at 2x.
// Signed-out shots always run; the signed-in ones (upload, who can listen, get paid) run when the
// dedicated live-check account is in the environment. Nothing is uploaded or written to the account.
// Clips are recorded as webm and cut to mp4 with ffmpeg so Safari plays them.
// usage: node scripts/docs-media.mjs [output dir, default ../docs/public/media]
import { execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const output = path.resolve(process.argv[2] || new URL('../../docs/public/media', import.meta.url).pathname);
const raw = path.join(output, '.raw');
await mkdir(raw, { recursive: true });
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pds } = process.env;
const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };
const tallDesktop = { width: 1280, height: 960 };
const browser = await chromium.launch();
const made = [];
const failed = [];

async function context(viewport) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 2, colorScheme: 'dark', serviceWorkers: 'block',
    hasTouch: viewport === phone, isMobile: viewport === phone
  });
  ctx.setDefaultTimeout(30_000);
  // one-time hints would sit in every shot
  await ctx.addInitScript(() => {
    const seen = JSON.stringify(['now-playing.more-below', 'queue.reorder']);
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) { return key.startsWith('hints:seen:') ? seen : original.call(this, key); };
  });
  return ctx;
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
}

async function still(page, name, element) {
  await (element ?? page).screenshot({ path: path.join(output, name + '.jpg'), type: 'jpeg', quality: 85 });
  made.push(name + '.jpg');
}

async function shot(name, viewport, route, prepare) {
  const ctx = await context(viewport);
  const page = await ctx.newPage();
  try {
    await page.goto(app + route);
    await settle(page);
    if (prepare) { await prepare(page); await settle(page); }
    await still(page, name);
  } catch (error) {
    failed.push(`${name}: ${error.message.split('\n')[0]}`);
  } finally { await ctx.close(); }
}

// films `act` from when it awaits mark() until it returns, by taking 2x screenshots back to back
// (playwright's recorder and CDP capture both film at 1x in headless). `act` may return a box in css
// pixels to crop to.
async function clip(name, viewport, act, ctx) {
  const own = !ctx;
  ctx ??= await context(viewport);
  const page = await ctx.newPage();
  const frames = [];
  const dir = path.join(raw, name);
  try {
    await mkdir(dir, { recursive: true });
    const size = page.viewportSize();
    let filming = true, loop;
    const film = async () => {
      while (filming) {
        const at = Date.now() / 1000;
        const data = await page.screenshot({ type: 'jpeg', quality: 90, animations: 'allow', caret: 'initial', scale: 'device' }).catch(() => null);
        if (data) frames.push({ data, at });
      }
    };
    const box = await act(page, async () => { loop = film(); });
    const end = Date.now() / 1000;
    filming = false;
    await loop;
    if (frames.length < 2) throw new Error('the screencast caught no frames');
    // each frame shows until the next one; the last until act returned
    const list = [];
    for (const [index, frame] of frames.entries()) {
      const file = path.join(dir, `${String(index).padStart(5, '0')}.jpg`);
      await writeFile(file, frame.data);
      const until = frames[index + 1]?.at ?? end;
      list.push(`file '${file}'`, `duration ${Math.max(0.001, until - frame.at).toFixed(3)}`);
    }
    list.push(`file '${path.join(dir, `${String(frames.length - 1).padStart(5, '0')}.jpg`)}'`);
    await writeFile(path.join(dir, 'list.txt'), list.join('\n'));
    const crop = box ? `crop=iw*${box.width / size.width}:ih*${box.height / size.height}:iw*${box.x / size.width}:ih*${box.y / size.height},` : '';
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'),
      '-vf', `${crop}fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', '-an', '-movflags', '+faststart',
      path.join(output, name + '.mp4')]);
    made.push(name + '.mp4');
  } catch (error) {
    failed.push(`${name}: ${error.message.split('\n')[0]}`);
  } finally { await page.close().catch(() => {}); if (own) await ctx.close(); }
}

const firstPlay = page => page.locator('main').getByRole('button', { name: /^Play / }).first();

await shot('home-desktop', desktop, '/', page => firstPlay(page).waitFor());
await shot('home-phone', phone, '/', page => firstPlay(page).waitFor());
await shot('radio-desktop', desktop, '/radio');
await shot('search-phone', phone, '/search', page => page.locator('main').getByRole('link').nth(3).waitFor());

await clip('play', phone, async (page, mark) => {
  await page.goto(app + '/');
  await firstPlay(page).waitFor();
  await settle(page);
  await mark();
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
  const ctx = await context(tallDesktop);
  let signedIn = false;
  try {
    const page = await ctx.newPage();
    await page.goto(app + '/upload');
    await account.signIn(page, () => {});
    await page.waitForURL(app + '/upload');
    signedIn = true;
    await pick(page);
    await settle(page);
    await still(page, 'upload-desktop');
    await page.goto(app + '/get-paid');
    await page.getByText('support link', { exact: false }).first().waitFor();
    await settle(page);
    await still(page, 'get-paid-desktop', page.locator('section.get-paid'));
    await clip('who-can-listen', desktop, async (page, mark) => {
      const form = await pick(page);
      const who = form.getByRole('radiogroup', { name: 'who can listen' });
      await who.scrollIntoViewIfNeeded();
      await settle(page);
      // the card at its tallest (people you choose lists its ticks), plus a margin
      const target = page.locator('#who-can-listen');
      // keep the page still while the card grows and shrinks
      await page.addStyleTag({ content: 'html, body, * { overflow-anchor: none !important; }' });
      await who.getByRole('radio', { name: /^people you choose/ }).click();
      await target.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(600);
      const tall = await target.boundingBox();
      await who.getByRole('radio', { name: /^everyone/ }).click();
      await page.waitForTimeout(600);
      await mark();
      await page.waitForTimeout(800);
      // only you reshapes the form above and scrolls the page, so the clip stays between these two
      await who.getByRole('radio', { name: /^people you choose/ }).click();
      await page.waitForTimeout(1300);
      const ticks = form.getByRole('list', { name: 'who can play it' });
      await ticks.getByRole('checkbox', { name: /^anyone signed in/ }).check();
      await page.waitForTimeout(1300);
      await ticks.getByRole('checkbox', { name: /^anyone signed in/ }).uncheck();
      await page.waitForTimeout(900);
      await who.getByRole('radio', { name: /^everyone/ }).click();
      await page.waitForTimeout(1300);
      await who.getByRole('radio', { name: /^people you choose/ }).click();
      await page.waitForTimeout(1200);
      const pad = 16, vp = page.viewportSize();
      const x = Math.max(0, tall.x - pad), y = Math.max(0, tall.y - pad);
      // the upload bar floats over the bottom of the page
      return { x, y, width: Math.min(vp.width - x, tall.width + 2 * pad), height: Math.min(vp.height - 90 - y, tall.height + 2 * pad) };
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
