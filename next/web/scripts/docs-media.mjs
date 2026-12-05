// Takes the docs' pictures from live next.plyr.fm at 2x, in dark and light, and where each picture's
// numbered pointers go. Every picture is cut to the slot it fills in the docs:
//   wide   a whole screen. computer: 1440x900. phone: the top 4:5 of a 390x844 screen.
//   detail one part of a page with a margin around it; on a phone, the full screen width.
// Files are named {scene}-{computer|phone}-{dark|light}.jpg. pins.json holds, per scene and device,
// each pointer's place as a percentage of the picture.
// Signed-out scenes always run; the signed-in ones (upload, who can listen, get paid) run when the
// dedicated live-check account is in the environment. Nothing is uploaded or written to the account.
// usage: node scripts/docs-media.mjs [output dir, default ../docs/public/media]
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const output = path.resolve(process.argv[2] || new URL('../../docs/public/media', import.meta.url).pathname);
await mkdir(output, { recursive: true });
for (const file of await readdir(output)) if (/\.(jpg|mp4)$/.test(file)) await rm(path.join(output, file));
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pds } = process.env;
const devices = {
  computer: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, touch: true }
};
const themes = ['dark', 'light'];
const browser = await chromium.launch();
const made = [];
const failed = [];
const pins = {};

async function context(device) {
  const { viewport, touch } = devices[device];
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, serviceWorkers: 'block', hasTouch: !!touch, isMobile: !!touch });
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

function wide(page, device) {
  const { width, height } = page.viewportSize();
  return device === 'phone' ? { x: 0, y: 0, width, height: Math.round(width * 5 / 4) } : { x: 0, y: 0, width, height };
}

// the element(s) with a margin; on a phone the box spans the screen so the picture fills the column
async function detail(page, device, locators, pad = 24) {
  locators = [locators].flat();
  await locators[0].evaluate(element => element.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(400);
  const boxes = await Promise.all(locators.map(locator => locator.boundingBox()));
  const vp = page.viewportSize();
  const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y));
  const right = Math.max(...boxes.map(b => b.x + b.width)), bottom = Math.max(...boxes.map(b => b.y + b.height));
  const x = device === 'phone' ? 0 : Math.max(0, left - pad);
  const y = Math.max(0, top - pad);
  const width = device === 'phone' ? vp.width : Math.min(vp.width - x, right - left + 2 * pad);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(Math.min(vp.height - y, bottom - top + 2 * pad)) };
}

// where a pointer goes: just past the end of a label, or on the right edge of a row
async function pointers(scene, device, box, targets) {
  const points = [];
  for (const [locator, at] of targets) {
    // a label's own box can span its row, so measure the words themselves
    const b = at === 'edge' ? await locator.boundingBox() : await locator.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    });
    const px = at === 'edge' ? b.x + b.width : b.x + b.width + 14;
    points.push([+(100 * (px - box.x) / box.width).toFixed(1), +(100 * (b.y + b.height / 2 - box.y) / box.height).toFixed(1)]);
  }
  (pins[scene] ??= {})[device] = points;
}

const name = (scene, device, theme) => `${scene}-${device}-${theme}.jpg`;

async function still(page, file, clip) {
  await page.screenshot({ path: path.join(output, file), type: 'jpeg', quality: 85, clip });
  made.push(file);
}

// live pages are sometimes slow to load; each picture gets a second try
async function attempt(label, work) {
  try { await work(); } catch {
    try { await work(); } catch (error) { failed.push(`${label}: ${error.message.split('\n')[0]}`); }
  }
}

const firstPlay = page => page.locator('main').getByRole('button', { name: /^Play / }).first();
const label = (page, text) => page.locator('main').getByText(text, { exact: true }).first();

for (const device of Object.keys(devices)) {
  const ctx = await context(device);
  const page = await ctx.newPage();
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await attempt(name('home', device, theme), async () => {
      await page.goto(app + '/');
      await firstPlay(page).waitFor();
      await settle(page);
      const box = wide(page, device);
      await pointers('home', device, box, [[firstPlay(page), 'after'], [label(page, 'top tracks'), 'after'], [label(page, 'latest'), 'after']]);
      await still(page, name('home', device, theme), box);
    });
    await attempt(name('now-playing', device, theme), async () => {
      await page.goto(app + '/');
      await firstPlay(page).waitFor();
      await settle(page);
      await (device === 'phone' ? firstPlay(page).tap() : firstPlay(page).click());
      // on a computer the track title and artist link sit over the dock's open button
      const open = page.getByRole('button', { name: 'Open now playing' }).first();
      await open.waitFor();
      await page.waitForTimeout(1500);
      await (device === 'phone' ? open.tap() : open.evaluate(button => button.click()));
      await page.waitForTimeout(2000);
      await page.evaluate(() => document.querySelectorAll('audio').forEach(audio => audio.pause()));
      await still(page, name('now-playing', device, theme), wide(page, device));
    });
    for (const [scene, route, ready] of [
      ['search', '/search', () => page.locator('main').getByRole('link').nth(3).waitFor()],
      ['radio', '/radio', null]
    ]) {
      await attempt(name(scene, device, theme), async () => {
        await page.goto(app + route);
        await settle(page);
        if (ready) { await ready(); await settle(page); }
        await still(page, name(scene, device, theme), wide(page, device));
      });
    }
  }
  await ctx.close();
}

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

  for (const device of Object.keys(devices)) {
    const ctx = await context(device);
    const page = await ctx.newPage();
    let signedIn = false;
    try {
      await page.goto(app + '/upload');
      await account.signIn(page, () => {});
      await page.waitForURL(app + '/upload');
      signedIn = true;
      for (const theme of themes) {
        await page.emulateMedia({ colorScheme: theme });
        await attempt(name('upload', device, theme), async () => {
          await pick(page);
          await settle(page);
          await page.evaluate(() => window.scrollTo(0, 0));
          await still(page, name('upload', device, theme), wide(page, device));
        });
        await attempt(name('who-can-listen', device, theme), async () => {
          const form = await pick(page);
          await settle(page);
          // the floating upload bar, and the tab bar on a phone, would sit across a close-up
          await page.addStyleTag({ content: 'form .bar { visibility: hidden !important; } @media (max-width: 760px) { nav[aria-label="Main navigation"] { visibility: hidden !important; } }' });
          const who = form.getByRole('radiogroup', { name: 'who can listen' });
          await who.getByRole('radio', { name: /^people you choose/ }).click();
          const ticks = form.getByRole('list', { name: 'who can play it' });
          for (const choice of [/^people who support you/, /^anyone signed in/]) await ticks.getByRole('checkbox', { name: choice }).check();
          await page.waitForTimeout(600);
          const box = await detail(page, device, [who, ticks]);
          const row = choice => ticks.locator('li').filter({ has: page.getByRole('checkbox', { name: choice }) }).first();
          await pointers('who-can-listen', device, box, [[row(/^anyone signed in/), 'edge'], [row(/^people who bought it/), 'edge']]);
          await still(page, name('who-can-listen', device, theme), box);
        });
        await attempt(name('get-paid', device, theme), async () => {
          await page.goto(app + '/get-paid');
          await label(page, 'support link').waitFor();
          await settle(page);
          const box = await detail(page, device, page.locator('section.get-paid'));
          await pointers('get-paid', device, box, [[label(page, 'support link'), 'after'], [label(page, 'buy links'), 'after']]);
          await still(page, name('get-paid', device, theme), box);
        });
      }
    } catch (error) {
      failed.push(`signed in on ${device}: ${error.message.split('\n')[0]}`);
    } finally {
      if (signedIn) await account.signOut(page, '/settings').catch(error => failed.push(`sign-out: ${error.message.split('\n')[0]}`));
      await ctx.close();
    }
  }
} else {
  console.log('no live-check account in this environment: signed-in media skipped');
}

await browser.close();
await writeFile(path.join(output, 'pins.json'), JSON.stringify(pins, null, 2) + '\n');
console.log(`made ${made.length}: ${made.join(', ')}`);
if (failed.length) { console.error(`failed ${failed.length}:\n${failed.join('\n')}`); process.exit(1); }
