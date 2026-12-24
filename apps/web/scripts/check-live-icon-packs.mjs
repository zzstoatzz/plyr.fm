// Makes an icon pack on plyr.fm as the live-check account, the way a person does: wear plyr.fm's painted pack,
// change an icon, draw one on doodl's pad, share it (allowing that takes one trip to the account's host),
// wear it from its link after a reload, then delete it. Takes the pack and the drawing off the account whatever happens.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const output = '/tmp/plyr-live-icon-packs';
const collections = ['tech.waow.doodl.iconpack', 'tech.waow.doodl.drawing'];
mkdirSync(output, { recursive: true });

const account = await browserAccount(handle, password, origin);
async function call(method, { token, body, query } = {}) {
  const response = await fetch(new URL('/xrpc/com.atproto.' + method, account.pds).href + (query ? '?' + new URLSearchParams(query) : ''), {
    method: query ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  assert.ok(response.ok, `${method} returned HTTP ${response.status}`);
  return response.json().catch(() => ({}));
}
const session = await call('server.createSession', { body: { identifier: handle, password } });
const saved = async collection => (await call('repo.listRecords', { query: { repo: session.did, collection, limit: '100' } })).records;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(25_000);
let stage = 'opening icon packs', signedIn = false;
const shot = name => page.screenshot({ path: `${output}/${name}.png` });
const main = page.locator('main');
const worn = name => page.locator(`nav [data-icon="${name}"].doodle`).filter({ visible: true }).first();
const name = `live icon pack check ${new Date().toISOString()}`;
const errors = [];
try {
  await page.goto(app + '/library');
  await account.signIn(page, label => { stage = label; });
  await page.waitForURL(app + '/library');
  signedIn = true;

  stage = "wearing plyr.fm's pack";
  await page.goto(app + '/icon-packs');
  await main.getByRole('button', { name: 'wear gouache', exact: true }).click();
  await worn('home').waitFor();
  await shot('1-worn');

  stage = 'changing an icon';
  await main.getByRole('link', { name: 'change icons' }).click();
  await main.getByLabel('pack name').waitFor();
  await main.getByRole('button', { name: 'change home', exact: true }).click();
  await main.getByRole('button', { name: 'plyr.fm', exact: true }).click();
  await main.locator('.drawings .paper').first().click();
  await main.getByRole('button', { name: 'share', exact: true }).waitFor();

  // drawing is offered only while doodl's pad is up
  const padUp = (await (await fetch('https://doodl.waow.tech/pad.html')).text()).includes('<title>doodl pad</title>');
  if (padUp) {
    stage = "drawing one on doodl's pad";
    await main.getByRole('button', { name: 'change search', exact: true }).click();
    await main.getByRole('button', { name: 'draw one' }).click();
    const pad = page.frameLocator('iframe[title="drawing pad"]');
    const paper = await pad.locator('#pad').boundingBox();
    await page.mouse.move(paper.x + paper.width * 0.2, paper.y + paper.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(paper.x + paper.width * 0.8, paper.y + paper.height * 0.7, { steps: 12 });
    await page.mouse.up();
    await shot('2-pad');
    await pad.getByRole('button', { name: 'use it' }).click();
    await main.locator('[data-slot="search"] .doodle').waitFor();
  }
  await main.getByLabel('pack name').fill(name);
  await main.getByLabel('pack name').press('Tab');
  await shot('3-changed');

  stage = 'sharing it';
  await main.getByRole('button', { name: 'share', exact: true }).click();
  const allow = page.getByRole('dialog').getByRole('button', { name: 'continue' });
  const shared = page.waitForURL(/\/icon-packs\/did/).then(() => 'shared');
  if (await Promise.race([allow.waitFor().then(() => 'ask', () => null), shared.catch(() => null)]) === 'ask') {
    stage = 'allowing plyr.fm to save packs';
    await allow.click();
    await page.waitForURL(url => url.origin === account.pds.origin);
    const typed = page.locator('input[name=password]:visible'), approve = page.getByRole('button', { name: /^(authorize|allow)$/i });
    await typed.or(approve).first().waitFor();
    if (await typed.isVisible()) {
      await typed.fill(password);
      const next = page.getByRole('button', { name: 'Sign in', exact: true });
      if (await next.isVisible()) await next.click();
      await approve.waitFor();
    }
    await approve.click();
    stage = 'sharing it after allowing that';
  }
  await page.waitForURL(/\/icon-packs\/did/, { timeout: 60_000 });
  await main.getByRole('heading', { name, level: 1 }).waitFor();
  const [packs, drawings] = await Promise.all(collections.map(saved));
  assert.equal(packs.length, 1);
  assert.equal(drawings.length, padUp ? 1 : 0, 'only a new drawing is saved');
  assert.equal(packs[0].value.icons.length, 31);
  if (padUp) assert.equal(packs[0].value.icons.find(icon => icon.slot === 'search').drawing.uri, drawings[0].uri);
  assert.ok(packs[0].value.parent.uri.startsWith('at://did:plc:vs3hnzq2daqbszxlysywzy54/'), 'the remix credits the pack it came from');

  stage = 'wearing it after a reload';
  await page.reload();
  await worn('search').waitFor();
  await main.getByRole('button', { name: 'wearing' }).waitFor();
  await shot('4-shared');

  stage = 'deleting it';
  await main.getByRole('button', { name: `delete ${name}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'delete', exact: true }).click();
  await page.waitForURL(app + '/icon-packs');
  await page.waitForFunction(() => !document.querySelector('nav .doodle'));
  assert.deepEqual(await saved(collections[0]), []);
  console.log(`icon pack: worn, changed, ${padUp ? 'drawn' : "NOT drawn (doodl's pad is not up)"}, shared, reloaded and deleted`);
} catch (error) {
  await shot('failed').catch(() => {});
  errors.push(new Error(`live icon pack check failed at ${stage} on ${new URL(page.url()).pathname} (${error.name}: ${error.message.split('\n')[0]})`));
} finally {
  if (signedIn) {
    // the account goes back to plyr.fm's own icons for the next check
    await page.goto(app + '/settings').then(async () => {
      const back = page.getByRole('button', { name: "use plyr.fm's" });
      if (await back.isVisible()) await back.click();
    }).catch(() => {});
    await account.signOut(page, '/settings').catch(error => errors.push(new Error(`sign-out failed (${error.name})`)));
  }
  await browser.close();
  for (const collection of collections) for (const record of await saved(collection)) await call('repo.deleteRecord', { token: session.accessJwt,
    body: { repo: session.did, collection, rkey: record.uri.split('/').pop() } });
  await call('server.deleteSession', { token: session.refreshJwt });
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
