import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
const tracks = JSON.parse(fs.readFileSync('/tmp/picks.json', 'utf8'));
const pages = {};
<<<<<<< ours
for (const t of tracks) {
  pages[`/next-${t.dl}-${encodeURIComponent(t.id)}`] = `<iframe src="https://next.plyr.fm/embed/track/${t.id}?autoplay=1" allow="autoplay" width=600 height=200></iframe>`;
=======
for (const id of [1790, 1787]) {
  pages[`/prod-${id}`] = `<iframe src="https://plyr.fm/embed/track/${id}?autoplay=1" allow="autoplay" width=600 height=200></iframe>`;
>>>>>>> theirs
}
const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><body>${pages[req.url] ?? ''}</body>`); }).listen(8123);
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
for (const path of Object.keys(pages)) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const log = [];
  page.on('requestfailed', r => log.push(`FAILED ${r.resourceType()} ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', async r => { if (r.status() >= 400) log.push(`HTTP ${r.status()} ${r.url()}`); const t = r.request().resourceType(); if (t === 'media' || /audio|\.mp3|\.m4a|\.flac|\.opus|getBlob/.test(r.url())) { const h = r.headers(); log.push(`RESP ${r.status()} ${t} ${r.url()} acao=${h['access-control-allow-origin']} ct=${h['content-type']} mode=${r.request().headers()['sec-fetch-mode']}`); } });
  page.on('console', m => log.push(`CONSOLE ${m.type()} ${m.text()}`));
  await page.goto(`http://localhost:8123${path}`);
  await page.waitForTimeout(10000);
  const frame = page.frames().find(f => f !== page.mainFrame());
  const state = frame ? await frame.evaluate(() => ({ label: document.querySelector('button')?.getAttribute('aria-label'), text: document.querySelector('[data-testid=track-embed]')?.innerText?.replace(/\\s+/g,' ').slice(0,200), scrub: document.querySelector('input[type=range]')?.value })).catch(e => String(e)) : 'no frame';
  // then click play
  let after = null;
  if (frame) {  await page.waitForTimeout(5000); after = await frame.evaluate(() => ({ label: document.querySelector('button')?.getAttribute('aria-label'), text: document.querySelector('[data-testid=track-embed]')?.innerText?.replace(/\\s+/g,' ').slice(0,200), scrub: document.querySelector('input[type=range]')?.value })).catch(e => String(e)); }
  console.log(`\n##### ${path}\nframe url: ${frame?.url()}\nstate: ${JSON.stringify(state)}\nafter click: ${JSON.stringify(after)}\n${log.join('\n')}`);
  await ctx.close();
}
await browser.close(); server.close();
