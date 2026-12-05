// Takes the docs' screenshots from live next.plyr.fm at 2x, in light and dark, on a computer and on a phone.
// A picture is never a slice of the screen: it is the box around whole parts of a page (a heading, a form,
// a row of cards), so it always ends where something on the page ends. Lists that would run past a
// picture's height lose their extra rows first, so a picture never stops halfway through a row.
// Files: {scene}-{theme}.jpg (computer) and {scene}-phone-{theme}.jpg, which the docs' Frame component swaps by width.
// Signed-out scenes always run; the signed-in ones (upload, who can listen, get paid) run when the
// dedicated live-check account is in the environment. Nothing is uploaded or written to the account.
// usage: node scripts/docs-media.mjs [output dir, default ../docs/public/shots]
import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const output = path.resolve(process.argv[2] || new URL('../../docs/public/shots', import.meta.url).pathname);
await mkdir(output, { recursive: true });
for (const file of await readdir(output)) if (file.endsWith('.jpg')) await rm(path.join(output, file));
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pds } = process.env;
const devices = {
  computer: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, touch: true }
};
const themes = ['light', 'dark'];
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
  // lazy covers only load once they have been on screen
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight / 2) { scrollTo(0, y); await new Promise(r => setTimeout(r, 120)); }
    scrollTo(0, 0);
  });
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(800);
}

// things that float over the page (player dock, phone tab bar, the form's upload bar, toasts) would cross a picture
const floating = '.dock, form .bar, .toasts { visibility: hidden !important; } @media (max-width: 720px) { nav[aria-label="Main navigation"] { visibility: hidden !important; } }';

// The picture around whole parts of the page. `parts` are CSS selectors whose union is the picture.
// `trim` are selectors of rows to drop, innermost first, once they would end past the picture's height:
// at most `tall` x the picture's width (phone: the screen's width; computer: the parts' width).
// `css` hides what follows the parts inside them, so a picture ends on its last part.
async function shoot(page, device, file, { parts, trim = [], tall = 1.3, css = '', pad = device === 'phone' ? 16 : 28 }) {
  await page.addStyleTag({ content: floating + css });
  const phone = device === 'phone';
  const box = await page.evaluate(({ parts, trim, tall, pad, phone }) => {
    const found = parts.map(selector => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`nothing matches ${selector}`);
      return element;
    });
    const union = () => {
      const rects = found.map(element => element.getBoundingClientRect()).filter(rect => rect.height > 0);
      return {
        left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)) + scrollY,
        right: Math.max(...rects.map(r => r.right)), bottom: Math.max(...rects.map(r => r.bottom)) + scrollY
      };
    };
    const first = union();
    const width = phone ? innerWidth : first.right - first.left + 2 * pad;
    const limit = first.top - pad + tall * width - pad;
    for (const selector of trim) {
      for (const element of document.querySelectorAll(selector)) {
        if (element.getBoundingClientRect().bottom + scrollY > limit) element.style.setProperty('display', 'none', 'important');
      }
    }
    const { left, top, right, bottom } = union();
    // a little less room below, where the next part of the page starts
    const below = Math.min(pad, 16);
    return phone
      ? { x: 0, top: top - pad, width: innerWidth, height: bottom - top + pad + below }
      : { x: Math.max(0, left - pad), top: top - pad, width: right - left + 2 * pad, height: bottom - top + pad + below };
  }, { parts, trim, tall, pad, phone });
  // bring the picture on screen, then cut it from the screen
  const scroll = await page.evaluate(top => { scrollTo(0, Math.max(0, top)); return scrollY; }, box.top);
  await page.waitForTimeout(500);
  const vp = page.viewportSize();
  const y = Math.max(0, box.top - scroll);
  const clip = { x: Math.round(box.x), y: Math.round(y), width: Math.round(Math.min(box.width, vp.width - box.x)), height: Math.round(Math.min(box.height, vp.height - y)) };
  if (clip.height < box.height - 1) throw new Error(`${file} is taller than the screen (${Math.round(box.height)}px)`);
  await page.screenshot({ path: path.join(output, file), type: 'jpeg', quality: 88, clip });
  made.push(`${file} ${clip.width}x${clip.height}`);
}

// a whole screen, for the one view that fills it
async function screen(page, file) {
  await page.screenshot({ path: path.join(output, file), type: 'jpeg', quality: 88 });
  made.push(`${file} screen`);
}

const file = (scene, device, theme) => `${scene}${device === 'phone' ? '-phone' : ''}-${theme}.jpg`;

// live pages are sometimes slow to load; each picture gets a second try
async function attempt(label, work) {
  try { await work(); } catch {
    try { await work(); } catch (error) { failed.push(`${label}: ${error.message.split('\n')[0]}`); }
  }
}

const firstPlay = page => page.locator('main').getByRole('button', { name: /^Play / }).first();

for (const device of Object.keys(devices)) {
  const ctx = await context(device);
  const page = await ctx.newPage();
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    await attempt(file('home', device, theme), async () => {
      await page.goto(app + '/');
      await page.locator('[data-testid="home-track-row"]').first().waitFor();
      await settle(page);
      await shoot(page, device, file('home', device, theme), device === 'phone'
        // on a phone the page is one column: the name, artist of the week, then the latest
        ? {
          parts: ['.home .mobile-brand', '.home .featured', '.home .latest'], trim: ['.home .latest > *'], tall: 1.8,
          // the sideways rows (top tracks, tags) would end cut at the screen's edge
          css: '.home .chart, .home .tag-shelf, .home .rail > * { display: none !important; }'
        }
        // artist of the week and the latest beside the rail's atlas and top tracks
        : { parts: ['.home .main', '.home .rail'], trim: ['.home .rail .chart li', '.home .latest > *', '.home .main > *', '.home .rail > *'], tall: 0.56 });
    });
    await attempt(file('now-playing', device, theme), async () => {
      await page.goto(app + '/');
      await firstPlay(page).waitFor();
      await settle(page);
      await (device === 'phone' ? firstPlay(page).tap() : firstPlay(page).click());
      // on a computer the track title and artist link sit over the dock's open button
      const open = page.getByRole('button', { name: 'Open now playing' }).first();
      await open.waitFor();
      await page.waitForTimeout(1500);
      await (device === 'phone' ? open.tap() : open.evaluate(button => button.click()));
      await page.locator('[data-testid="now-playing-hero"] .utilities').waitFor();
      await page.waitForTimeout(2000);
      await page.evaluate(() => document.querySelectorAll('audio').forEach(audio => audio.pause()));
      await screen(page, file('now-playing', device, theme));
    });
    await attempt(file('search', device, theme), async () => {
      await page.goto(app + '/search');
      await page.locator('section[aria-labelledby="popular-tracks"] li').first().waitFor();
      await settle(page);
      await shoot(page, device, file('search', device, theme), {
        parts: ['.search-page h1', 'section[aria-labelledby="popular-tracks"]'], tall: 1.4,
        // on a phone the row scrolls sideways; show two whole covers rather than a third cut at the edge
        css: '@media (max-width: 720px) { section[aria-labelledby="popular-tracks"] .covers { grid-auto-columns: calc(50% - 0.43rem); overflow: hidden; } section[aria-labelledby="popular-tracks"] .covers li:nth-child(n+3) { display: none; } }'
      });
    });
    await attempt(file('radio', device, theme), async () => {
      await page.goto(app + '/radio');
      await page.locator('[data-testid="radio-stations"] > *').first().waitFor();
      await settle(page);
      await shoot(page, device, file('radio', device, theme), { parts: ['.radio h1', '[data-testid="radio-stations"]'], trim: ['[data-testid="radio-stations"] > *'], tall: 1.1 });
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
        await attempt(file('upload', device, theme), async () => {
          const form = await pick(page);
          await form.getByLabel('title').fill('my new track');
          await settle(page);
          // the heading, the cover and the file beside the title, down to the preview of the audio;
          // without the line naming the check account
          await shoot(page, device, file('upload', device, theme), { parts: ['.top h1', 'form .sheet .side', 'form .sheet .copy'], tall: 2.1, css: 'form .sheet .main > :not(.copy), form .copy .owner { display: none !important; }' });
        });
        await attempt(file('who-can-listen', device, theme), async () => {
          const form = await pick(page);
          await settle(page);
          const who = form.getByRole('radiogroup', { name: 'who can listen' });
          await who.getByRole('radio', { name: /^people you choose/ }).click();
          const ticks = form.getByRole('list', { name: 'who can play it' });
          for (const choice of [/^people who support you/, /^anyone signed in/]) await ticks.getByRole('checkbox', { name: choice }).check();
          await page.waitForTimeout(600);
          await shoot(page, device, file('who-can-listen', device, theme), { parts: ['#who-can-listen > h2', '#who-can-listen .card'], tall: 2.1, pad: 16, css: '#who-can-listen .more, #who-can-listen .warning { display: none !important; }' });
        });
        await attempt(file('get-paid', device, theme), async () => {
          await page.goto(app + '/get-paid');
          await page.locator('.sell .card').nth(1).waitFor();
          await settle(page);
          // the heading through the support link and buy links cards
          await shoot(page, device, file('get-paid', device, theme), { parts: ['.get-paid > header', '.sell > div.card', '.sell > form.card'], tall: 2 });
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
console.log(`made ${made.length}:\n${made.join('\n')}`);
if (failed.length) { console.error(`failed ${failed.length}:\n${failed.join('\n')}`); process.exit(1); }
