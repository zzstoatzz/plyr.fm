// temporary: reproduce home row hover flicker in firefox, signed out then signed in as the live-check account
import { firefox, chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const engines = { firefox, chromium };

async function probe(page, label) {
  await page.goto(app + '/', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('home-track-row').nth(3).waitFor({ timeout: 20000 });
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    window.__h = []; window.__m = []; window.__e = [];
    const name = n => n && n.nodeType === 1 ? (n.tagName.toLowerCase() + '.' + [...n.classList].filter(c => !c.startsWith('svelte-')).join('.') + (n.getAttribute('aria-label') ? '[' + n.getAttribute('aria-label').slice(0, 30) + ']' : '')) : String(n && n.nodeName);
    const rows = () => [...document.querySelectorAll('[data-testid=home-track-row]')];
    window.__hit = {}; document.addEventListener('mousemove', e => { window.__pt = [e.clientX, e.clientY]; }, true);
    const tick = () => { const i = rows().findIndex(r => r.matches(':hover')); window.__h.push(i); if (i < 0 && window.__pt) { const el = document.elementFromPoint(...window.__pt); const k = name(el) + ' hov=' + [...document.querySelectorAll(':hover')].map(name).slice(-2).join('>'); window.__hit[k] = (window.__hit[k] || 0) + 1; } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    new MutationObserver(ms => { for (const m of ms) window.__m.push([Math.round(performance.now()), m.type, name(m.target), m.attributeName, m.attributeName ? String(m.target.getAttribute(m.attributeName)).slice(0, 60) : '', [...m.addedNodes].map(name).join(','), [...m.removedNodes].map(name).join(',')]); })
      .observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    for (const t of ['mouseover', 'mouseout']) document.addEventListener(t, e => window.__e.push([Math.round(performance.now()), t, name(e.target), name(e.relatedTarget)]), true);
  });
  const rows = await page.getByTestId('home-track-row').evaluateAll(els => els.slice(1, 4).map(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
  const ro = await page.evaluate(async () => { let n = 0; const o = new ResizeObserver(() => n++); o.observe(document.body); await new Promise(r => setTimeout(r, 1000)); o.disconnect(); return n; });
  console.log(label, 'body resizes in 1s', ro, 'dpr', await page.evaluate(() => devicePixelRatio));
  for (const [ri, b] of rows.slice(0, 2).entries()) {
    for (const fx of [0.25, 0.5, 0.82]) {
      await page.mouse.move(b[0] + b[2] * fx, b[1] + b[3] / 2, { steps: 3 });
      await page.evaluate(() => { window.__h = []; window.__m = []; window.__e = []; window.__hit = {}; });
      await page.waitForTimeout(1200);
      const { h, m, e, hit } = await page.evaluate(() => ({ h: window.__h, m: window.__m, e: window.__e, hit: window.__hit }));
      const flips = h.filter((v, i) => i && v !== h[i - 1]).length;
      console.log(`${label} row${ri + 1} x=${fx} frames=${h.length} flips=${flips} ${flips ? h.slice(0, 60).join(' ') : ''}`);
      if (flips || m.length) console.log('  mutations', m.length, JSON.stringify(m.slice(0, 25)));
      if (Object.keys(hit).length) console.log('  unhovered hit', JSON.stringify(hit));
      if (flips) console.log('  events', JSON.stringify(e.slice(0, 25)));
    }
  }
}

for (const name of (process.env.ENGINES || 'firefox').split(',')) {
  const browser = await engines[name].launch();
  for (const [w, h, dpr] of [[1720, 1400, 1], [2560, 1400, 1], [1720, 1100, 1.1]]) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, serviceWorkers: 'block' });
    await context.addInitScript(() => { const play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { this.muted = true; return play.call(this); }; });
    const page = await context.newPage();
    page.on('pageerror', e => console.log('pageerror', e.message));
    await probe(page, `${name} ${w}x${h}@${dpr} signed-out`);
    if (w === 1720 && h === 1400 && handle && password && origin) {
      const account = await browserAccount(handle, password, origin);
      await page.goto(app + '/upload', { waitUntil: 'domcontentloaded' });
      await account.signIn(page, () => {});
      await page.waitForURL(url => url.origin === app);
      await probe(page, `${name} ${w}x${h}@${dpr} signed-in`);
      await account.signOut(page, '/settings').catch(e => console.log('sign out failed', e.message.split('\n')[0]));
    }
    await context.close();
  }
  await browser.close();
}
