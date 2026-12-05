// Takes the docs' screenshots (jpg) and clips (mp4) from live next.plyr.fm at 2x, in dark and light.
// Every picture is shot at the proportion of the slot it fills in the docs, so nothing is shrunk
// into a corner or letterboxed:
//   wide   a whole screen. computer: 1440x900 (16:10). phone: the top 4:5 of a 390x844 screen.
//   detail one part of a page, widened around it to 4:3 on a computer and 4:5 on a phone.
// Files are named {scene}-{computer|phone}-{dark|light}.{jpg|mp4}.
// Signed-out scenes always run; the signed-in ones (upload, who can listen, get paid) run when the
// dedicated live-check account is in the environment. Nothing is uploaded or written to the account.
// usage: node scripts/docs-media.mjs [output dir, default ../docs/public/media]
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const output = path.resolve(process.argv[2] || new URL('../../docs/public/media', import.meta.url).pathname);
const raw = path.join(output, '.raw');
for (const file of await readdir(output).catch(() => [])) if (/\.(jpg|mp4)$/.test(file)) await rm(path.join(output, file));
await mkdir(raw, { recursive: true });
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pds } = process.env;
const devices = {
  computer: { viewport: { width: 1440, height: 900 }, detail: 4 / 3 },
  phone: { viewport: { width: 390, height: 844 }, detail: 4 / 5, touch: true }
};
const themes = ['dark', 'light'];
const browser = await chromium.launch();
const made = [];
const failed = [];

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

// the box a wide scene shows: the whole computer screen, or the top 4:5 of the phone
function wide(page, device) {
  const { width, height } = page.viewportSize();
  return device === 'phone' ? { x: 0, y: 0, width, height: Math.round(width * 5 / 4) } : { x: 0, y: 0, width, height };
}

// the box a detail scene shows: the element, centred, padded out to the device's detail proportion
async function detail(page, device, locators, pad = 24) {
  locators = [locators].flat();
  await locators[0].evaluate(element => element.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(400);
  const boxes = await Promise.all(locators.map(locator => locator.boundingBox()));
  const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y));
  const box = { x: left, y: top, width: Math.max(...boxes.map(b => b.x + b.width)) - left, height: Math.max(...boxes.map(b => b.y + b.height)) - top };
  const vp = page.viewportSize();
  const ratio = devices[device].detail;
  let width = Math.max(box.width + 2 * pad, (box.height + 2 * pad) * ratio);
  let height = width / ratio;
  if (width > vp.width) { width = vp.width; height = width / ratio; }
  if (height > vp.height) { height = vp.height; width = height * ratio; }
  const x = Math.min(Math.max(0, box.x + box.width / 2 - width / 2), vp.width - width);
  const y = Math.min(Math.max(0, box.y + box.height / 2 - height / 2), vp.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

const name = (scene, device, theme, ext) => `${scene}-${device}-${theme}.${ext}`;

async function still(page, file, clip) {
  await page.screenshot({ path: path.join(output, file), type: 'jpeg', quality: 85, clip });
  made.push(file);
}

// films `act` from when it awaits mark() until it returns, by taking 2x screenshots back to back
// (playwright's recorder and CDP capture both film at 1x in headless). `act` returns the box to keep.
async function clip(page, file, act) {
  const frames = [];
  const dir = path.join(raw, file);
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
  const box = await act(async () => { loop = film(); });
  const end = Date.now() / 1000;
  filming = false;
  await loop;
  if (frames.length < 2) throw new Error('the screencast caught no frames');
  // each frame shows until the next one; the last until act returned
  const list = [];
  for (const [index, frame] of frames.entries()) {
    const frameFile = path.join(dir, `${String(index).padStart(5, '0')}.jpg`);
    await writeFile(frameFile, frame.data);
    const until = frames[index + 1]?.at ?? end;
    list.push(`file '${frameFile}'`, `duration ${Math.max(0.001, until - frame.at).toFixed(3)}`);
  }
  list.push(`file '${path.join(dir, `${String(frames.length - 1).padStart(5, '0')}.jpg`)}'`);
  await writeFile(path.join(dir, 'list.txt'), list.join('\n'));
  const crop = `crop=iw*${box.width / size.width}:ih*${box.height / size.height}:iw*${box.x / size.width}:ih*${box.y / size.height},`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'),
    '-vf', `${crop}fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', '-an', '-movflags', '+faststart',
    path.join(output, file)]);
  made.push(file);
}

// live pages are sometimes slow to load; each picture gets a second try
async function attempt(label, work) {
  try { await work(); } catch {
    try { await work(); } catch (error) { failed.push(`${label}: ${error.message.split('\n')[0]}`); }
  }
}

const firstPlay = page => page.locator('main').getByRole('button', { name: /^Play / }).first();
const press = (device, locator) => device === 'phone' ? locator.tap() : locator.click();

// signed out: home, search, radio, and a clip of pressing play
const screens = [
  ['home', '/', page => firstPlay(page).waitFor()],
  ['search', '/search', page => page.locator('main').getByRole('link').nth(3).waitFor()],
  ['radio', '/radio', null]
];
for (const device of Object.keys(devices)) {
  const ctx = await context(device);
  const page = await ctx.newPage();
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    for (const [scene, route, ready] of screens) {
      await attempt(name(scene, device, theme, 'jpg'), async () => {
        await page.goto(app + route);
        await settle(page);
        if (ready) { await ready(page); await settle(page); }
        await still(page, name(scene, device, theme, 'jpg'), wide(page, device));
      });
    }
    await attempt(name('play', device, theme, 'mp4'), async () => {
      await page.goto(app + '/');
      await firstPlay(page).waitFor();
      await settle(page);
      await clip(page, name('play', device, theme, 'mp4'), async mark => {
        await mark();
        await page.waitForTimeout(700);
        await press(device, firstPlay(page));
        await page.waitForTimeout(2200);
        // on a computer the track title and artist link sit over the dock's open button
        const open = page.getByRole('button', { name: 'Open now playing' }).first();
        await (device === 'phone' ? open.tap() : open.evaluate(button => button.click()));
        await page.waitForTimeout(3500);
        return wide(page, device);
      });
      await page.evaluate(() => document.querySelector('audio')?.pause());
    });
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
        await attempt(name('upload', device, theme, 'jpg'), async () => {
          await pick(page);
          await settle(page);
          await page.evaluate(() => window.scrollTo(0, 0));
          await still(page, name('upload', device, theme, 'jpg'), wide(page, device));
        });
        await attempt(name('get-paid', device, theme, 'jpg'), async () => {
          await page.goto(app + '/get-paid');
          await page.getByText('support link', { exact: false }).first().waitFor();
          await settle(page);
          await still(page, name('get-paid', device, theme, 'jpg'), await detail(page, device, page.locator('section.get-paid')));
        });
        await attempt(name('who-can-listen', device, theme, 'mp4'), async () => {
          const form = await pick(page);
          await settle(page);
          // the floating upload bar would sit across the middle of a close-up
          await page.addStyleTag({ content: 'html, body, * { overflow-anchor: none !important; } form .bar { visibility: hidden !important; }' });
          const who = form.getByRole('radiogroup', { name: 'who can listen' });
          await who.getByRole('radio', { name: /^people you choose/ }).click();
          await page.waitForTimeout(600);
          // switching between everyone and people you choose scrolls the page, so the clip stays
          // inside people you choose and ticks who can play it
          const ticks = form.getByRole('list', { name: 'who can play it' });
          const box = await detail(page, device, [who, ticks]);
          await clip(page, name('who-can-listen', device, theme, 'mp4'), async mark => {
            await mark();
            await page.waitForTimeout(1000);
            for (const [label, on] of [[/^anyone signed in/, true], [/^people who support you/, false], [/^people who support you/, true], [/^anyone signed in/, false]]) {
              await ticks.getByRole('checkbox', { name: label })[on ? 'check' : 'uncheck']();
              await page.waitForTimeout(1300);
            }
            await page.waitForTimeout(1200);
            return box;
          });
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
await rm(raw, { recursive: true, force: true });
console.log(`made ${made.length}: ${made.join(', ')}`);
if (failed.length) { console.error(`failed ${failed.length}:\n${failed.join('\n')}`); process.exit(1); }
