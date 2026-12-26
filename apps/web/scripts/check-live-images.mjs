// Live: covers and avatars on plyr.fm load, at the size they're drawn, and repeat loads come from the edge cache.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const site = 'https://plyr.fm';
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-images';
await mkdir(output, { recursive: true });
// an image may come in the next of the shared widths (core/artwork.ts) above its box; 192 is the smallest
// for covers with no stored thumbnail, and every thumbnail (96, bluesky's 128) is below it
const steps = [192, 320, 640, 1280];
const allowed = drawn => steps.find(width => width >= drawn) ?? 1280;

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  // lazy images below the fold load as they scroll in: walk the page so they're asked for, then come back up
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < Math.min(height, 6000); y += 700) {
    await page.evaluate(top => window.scrollTo(0, top), y);
    await page.waitForTimeout(150);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  // every image on screen has finished, loaded or failed; lazy ones that never came near it (further down, or
  // along a sideways shelf) are left out of the audit
  const pending = () => [...document.images].filter(image => {
    const box = image.getBoundingClientRect();
    const away = box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth || box.width === 0;
    return !image.complete && !away;
  }).map(image => image.currentSrc || image.src);
  try {
    await page.waitForFunction(`(${pending})().length === 0`, undefined, { timeout: 20_000 });
  } catch (error) {
    throw new Error(`images on screen still loading after 20s: ${(await page.evaluate(pending)).join(', ')}`, { cause: error });
  }
}

async function audit(page, label) {
  const images = await page.evaluate(() => [...document.images].filter(image => image.complete).map(image => {
    const box = image.getBoundingClientRect();
    return { src: image.currentSrc || image.src, natural: image.naturalWidth, drawn: Math.max(box.width, box.height) * devicePixelRatio, wash: !!image.closest('.wash') || image.classList.contains('wash') };
  }));
  const covers = images.filter(image => /\/images\/|cdn\.bsky\.app|images\.plyr\.fm/.test(image.src));
  assert.ok(covers.length >= 4, `${label}: expected covers on the page, found ${covers.length}`);
  const broken = covers.filter(image => image.natural === 0);
  assert.deepEqual(broken.map(image => image.src), [], `${label}: images that failed to load`);
  const oversized = covers.filter(image => image.wash ? image.natural > 1280 : image.drawn > 0 && image.natural > allowed(image.drawn));
  assert.deepEqual(oversized.map(image => `${image.src} (${image.natural}px for ${Math.round(image.drawn)}px)`), [], `${label}: images far larger than drawn`);
  console.log(`${label}: ${covers.length} images load at their drawn size`);
  return covers.map(image => image.src);
}

const browser = await chromium.launch();
const seen = new Set();
try {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await page.goto(site + '/');
    await page.getByTestId('home-track-row').first().waitFor({ timeout: 20_000 });
    await settle(page);
    for (const src of await audit(page, `${width}px home`)) seen.add(src);
    await page.screenshot({ path: path.join(output, `home-${width}.png`) });

    const artist = await page.getByTestId('home-featured').getByRole('link').first().getAttribute('href');
    assert.ok(artist, 'the artist of the week links to their page');
    await page.goto(site + artist);
    await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20_000 });
    await settle(page);
    for (const src of await audit(page, `${width}px ${artist}`)) seen.add(src);
    await page.screenshot({ path: path.join(output, `artist-${width}.png`) });
    await page.close();
  }
} finally { await browser.close(); }

// (an avatar changed since the last identity refresh is a stand-in, kept for an hour only)
// next's cover copies answer repeat requests from the edge cache, without running the worker or reading storage
const copies = [...seen].filter(src => src.startsWith('https://media.plyr.fm/images/') && !src.includes('avatar=1')).slice(0, 4);
assert.ok(copies.length, 'the pages drew at least one of next\'s cover copies');
for (const src of copies) {
  let status = '';
  for (let attempt = 0; attempt < 4 && status !== 'HIT'; attempt++) {
    // the edge stores a response after serving it, so give each miss a moment to land
    if (attempt) await new Promise(done => setTimeout(done, 1000));
    const response = await fetch(src);
    await response.arrayBuffer();
    assert.equal(response.status, 200, `${src} answers`);
    assert.match(response.headers.get('cache-control') ?? '', /immutable/, `${src} is cached for good by browsers`);
    status = response.headers.get('cf-cache-status') ?? '';
  }
  assert.equal(status, 'HIT', `${src} is served from the edge cache (cf-cache-status ${status || 'missing'})`);
  console.log(`edge cache HIT: ${src}`);
}
