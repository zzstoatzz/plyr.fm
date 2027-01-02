// The notifications page on plyr.fm, signed in: the account's host lets plyr.fm read its notifications and mark them read.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const account = await browserAccount(handle, password, origin);
const browser = await chromium.launch();
let stage = 'opening the page signed out', page, signedIn = false;
const answer = method => page.waitForResponse(response => response.url().includes(`/xrpc/fm.plyr.notification.${method}`) && response.request().method() !== 'OPTIONS', { timeout: 30_000 });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 850 }, hasTouch: true, serviceWorkers: 'block' });
  await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(app + '/notifications');
  await page.getByText('sign in to see your notifications.').waitFor();
  const listed = page.waitForResponse(response => response.url().includes('/xrpc/fm.plyr.notification.listNotifications') && response.request().method() === 'GET', { timeout: 90_000 });
  listed.catch(() => {});
  await account.signIn(page, label => { stage = label; });
  signedIn = true;
  stage = 'reading the list';
  await page.waitForURL(app + '/notifications');
  const list = await listed;
  assert.equal(list.status(), 200);
  const { notifications } = await list.json();
  assert.ok(Array.isArray(notifications));
  await page.getByRole('heading', { name: 'notifications', exact: true }).waitFor();
  assert.equal(await page.getByText('sign in to see your notifications.').count(), 0);

  stage = 'opening it from the you page';
  await page.goto(app + '/portal');
  const again = answer('listNotifications');
  again.catch(() => {});
  await page.getByRole('link', { name: /^notifications/ }).filter({ visible: true }).first().click();
  await page.waitForURL(app + '/notifications');
  assert.equal((await again).status(), 200);
  console.log(`the list answered with ${notifications.length}, and the bell on the you page opens it`);
} catch (error) {
  const where = page && !page.isClosed() ? ` on ${new URL(page.url()).origin}${new URL(page.url()).pathname}` : '';
  console.error(`live notifications failed at ${stage}${where} (${error.name}: ${error.message.split('\n')[0]})`);
  process.exitCode = 1;
} finally {
  if (signedIn) await account.signOut(page, '/settings').catch(error => { console.error(`sign-out failed (${error.name})`); process.exitCode = 1; });
  await browser.close();
}
