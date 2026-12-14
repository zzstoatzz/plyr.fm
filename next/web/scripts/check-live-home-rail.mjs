// Live: the desktop home rail ends with every radio station and stays on screen when the page scrolls past it; phones have no rail.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const site = 'https://plyr.fm';
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-home-rail';
await mkdir(output, { recursive: true });

const browser = await chromium.launch();
try {
  for (const [width, height, scheme] of [[1440, 900, 'dark'], [1440, 900, 'light'], [1024, 768, 'dark'], [390, 844, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 2 });
    await page.goto(site + '/');
    await page.getByTestId('home-track-row').first().waitFor({ timeout: 20_000 });
    const radio = page.getByTestId('home-radio');
    const name = `${width}-${scheme}`;
    if (width < 901) {
      assert.equal(await radio.isVisible(), false, 'phones have no radio rail');
      await page.screenshot({ path: path.join(output, `${name}-top.png`) });
      console.log(`${name}: no rail`);
      await page.close();
      continue;
    }
    const stations = radio.getByRole('button', { name: /^Listen to .+ radio$/ });
    assert.equal(await stations.count(), 5, 'the rail lists every station');
    // each station says what it airs once its feed answers
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="home-radio"] small')].every(node => node.textContent && node.textContent !== 'tuning in…'), undefined, { timeout: 20_000 });
    await page.screenshot({ path: path.join(output, `${name}-top.png`) });
    // scroll until the rail's end has come up past the screen's bottom, however tall live content makes it (a
    // narrow rail lists one tag per row and can run well over two screens), then let the scroll come to rest:
    // a wheel scrolls smoothly, so a fixed amount and a fixed wait measured the rail mid-scroll or before it pinned
    const railNode = page.getByRole('complementary', { name: 'explore' });
    const railEnd = await railNode.evaluate(node => node.getBoundingClientRect().bottom + window.scrollY);
    const target = Math.max(1500, Math.ceil(railEnd - height + 300));
    await page.mouse.move(width / 3, height / 2);
    for (let step = 0; step < 40 && await page.evaluate(() => window.scrollY) < target; step++) {
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(80);
    }
    await page.waitForFunction(() => new Promise(done => {
      const start = window.scrollY;
      requestAnimationFrame(() => requestAnimationFrame(() => done(window.scrollY === start)));
    }), undefined, { timeout: 5_000 });
    const scrolled = await page.evaluate(() => window.scrollY);
    assert.ok(scrolled >= target, `the page scrolled past the rail's end (${Math.round(scrolled)}px of ${target}px)`);
    const rail = await railNode.evaluate(node => { const box = node.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; });
    assert.ok(rail.bottom > height / 2 && rail.bottom <= height, `the rail stays on screen after scrolling (bottom at ${Math.round(rail.bottom)}px, rail ${Math.round(rail.bottom - rail.top)}px tall, scrolled ${Math.round(scrolled)}px)`);
    assert.ok(await radio.isVisible(), 'radio is still in view');
    await page.screenshot({ path: path.join(output, `${name}-scrolled.png`) });
    // hold the wheel down through more pages of latest: the pinned rail must not move when the end is reached or a page lands
    const rows = page.getByTestId('home-track-row');
    const startRows = await rows.count();
    await page.evaluate(() => {
      const node = document.querySelector('aside.rail');
      const samples = window.__railBottoms = [];
      const sample = () => { samples.push(node.getBoundingClientRect().bottom); window.__railFrame = requestAnimationFrame(sample); };
      sample();
    });
    for (let step = 0; step < 200 && await rows.count() < startRows + 48 && await page.locator('.latest .more').count(); step++) {
      await page.mouse.wheel(0, 240);
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(1500);
    const bottoms = await page.evaluate(() => { cancelAnimationFrame(window.__railFrame); return window.__railBottoms; });
    const loaded = await rows.count() - startRows;
    assert.ok(loaded >= 24, `latest loaded more tracks while scrolling (${loaded} rows)`);
    const drift = Math.max(...bottoms) - Math.min(...bottoms);
    assert.ok(drift <= 1, `the pinned rail holds still while latest loads more (moved ${Math.round(drift)}px)`);
    console.log(`${name}: rail pinned, bottom at ${Math.round(rail.bottom)}px, held within ${drift.toFixed(1)}px over ${loaded} more rows; ${(await radio.locator('small').allTextContents()).join(' | ')}`);
    await page.close();
  }
} finally { await browser.close(); }
