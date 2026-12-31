// Run against Vite with PUBLIC_MODERATION_GROUP_URL=https://groups.example/g/mods.groups.example
// PUBLIC_MODERATION_GROUP_HOST_DID=did:web:groups.example PUBLIC_API_URL=http://127.0.0.1:5389
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const site = process.env.MODERATION_TEST_SITE || 'http://127.0.0.1:5174';
const group = 'https://groups.example/g/mods.groups.example';

async function check(browser, width, colorScheme) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme, hasTouch: true });
  page.setDefaultTimeout(12000);
  const proofs = [];
  let approved = false;
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === site) return route.continue();
    if (url.origin === 'http://127.0.0.1:5389' && url.pathname.endsWith('.moderation.getQueue')) {
      proofs.push(req.headers()['x-group-proof']);
      return approved ? route.fulfill({ json: { items: [] } }) : route.fulfill({ status: 403, json: {error:'Forbidden'} });
    }
    return route.fulfill({ json: {data: [], has_more: false} });
  });
  await page.addInitScript(() => performance.setResourceTimingBufferSize(5000));
  await page.goto(site + '/moderation');
  const join = page.getByRole('link', { name: /request to join/ });
  await page.getByText('sign in', {exact: true}).last().waitFor();
  assert.equal(await join.getAttribute('href'), group);
  const capture = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/' + name + '-' + width + '.png' });
  };
  await capture('join');
  async function login(granted) {
    await page.evaluate(async granted => {
      const loaded = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/lib/auth.ts');
      const { auth } = await import(loaded.name);
      const { authConfig: config } = await import('/src/lib/auth-config.ts');
      const agent = { async handle(path) {
        const query = new URL(path, location.href).searchParams;
        return Response.json({token: query.get('aud') + '/' + query.get('lxm')});
      }};
      auth.setAuth('did:plc:member', agent, granted ? [...config.GRANULAR_MODERATOR_PARTS, config.MODERATION_GROUP.scope].join(' ') : 'atproto');
    }, granted);
  }
  await login(false);
  await page.getByRole('button', { name: 'open the queue' }).waitFor();
  await capture('consent');
  await login(true);
  await page.getByText('only moderators can see this.').waitFor();
  await join.waitFor();
  approved = true;
  await login(true);
  await page.getByRole('link', { name: /review join requests/ }).waitFor();
  await page.getByRole('button',{name:'done',exact:true}).tap();
  await page.waitForLoadState('networkidle');
  assert.ok(proofs.length >= 3);
  assert.ok(proofs.every(value => value === 'did:web:groups.example/org.atgrp.listJoinRequests'));
  assert.equal(await page.getByRole('button',{ name: 'agents' }).count(), 0);
  await capture('member');
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  try {
    await check(browser, 350, 'dark');
    await check(browser, 390, 'light');
    await check(browser, 1280, 'dark');
  } finally { await browser.close(); }
})();
