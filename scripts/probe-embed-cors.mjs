import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
const tracks = fs.readFileSync('/tmp/tracks.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l));
const id = tracks[0].id;
const pages = {
  '/legacy-noallow': `<iframe src="https://plyr.fm/embed/track/${id}?autoplay=1" width=600 height=200></iframe>`,
  '/legacy-allow': `<iframe src="https://plyr.fm/embed/track/${id}?autoplay=1" allow="autoplay; encrypted-media" width=600 height=200></iframe>`,
  '/next-noallow': `<iframe src="https://next.plyr.fm/embed/track/${id}?autoplay=1" width=600 height=200></iframe>`,
};
const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><body>${pages[req.url] ?? ''}</body>`); }).listen(8123);
const browser = await chromium.launch();
for (const path of Object.keys(pages)) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const log = [];
  page.on('requestfailed', r => log.push(`FAILED ${r.resourceType()} ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', async r => { const t = r.request().resourceType(); if (t === 'media' || /audio|\.mp3|\.m4a|\.flac|\.opus|getBlob/.test(r.url())) { const h = r.headers(); log.push(`RESP ${r.status()} ${t} ${r.url()} acao=${h['access-control-allow-origin']} ct=${h['content-type']} mode=${r.request().headers()['sec-fetch-mode']}`); } });
  page.on('console', m => log.push(`CONSOLE ${m.type()} ${m.text()}`));
  await page.goto(`http://localhost:8123${path}`);
  await page.waitForTimeout(8000);
  const frame = page.frames().find(f => f !== page.mainFrame());
  const state = frame ? await frame.evaluate(() => { const a = document.querySelector('audio'); return a && { src: a.currentSrc, crossOrigin: a.crossOrigin, paused: a.paused, t: a.currentTime, rs: a.readyState, err: a.error?.code, err2: a.error?.message }; }).catch(e => String(e)) : 'no frame';
  // then click play
  let after = null;
  if (frame) { await frame.locator('button').first().click().catch(() => {}); await page.waitForTimeout(5000); after = await frame.evaluate(() => { const a = document.querySelector('audio'); return a && { paused: a.paused, t: a.currentTime, rs: a.readyState, err: a.error?.code }; }).catch(e => String(e)); }
  console.log(`\n##### ${path}\nframe url: ${frame?.url()}\nstate: ${JSON.stringify(state)}\nafter click: ${JSON.stringify(after)}\n${log.join('\n')}`);
  await ctx.close();
}
await browser.close(); server.close();
