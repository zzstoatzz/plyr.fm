// Makes a playlist on plyr.fm as the live-check account, everyone's and only-you, the way a person does:
// open the page, name it, add from the suggestions, reload, add on its own page, delete it.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const output = '/tmp/plyr-live-playlist-making';
const prefix = 'live playlist check ';
mkdirSync(output, { recursive: true });

const account = await browserAccount(handle, password, origin);
const xrpc = method => new URL('/xrpc/com.atproto.' + method, account.pds).href;
async function call(method, { token, body, query } = {}) {
  const response = await fetch(xrpc(method) + (query ? '?' + new URLSearchParams(query) : ''), {
    method: query ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  assert.ok(response.ok, `${method} returned HTTP ${response.status}`);
  return response.json().catch(() => ({}));
}
const session = await call('server.createSession', { body: { identifier: handle, password } });
const left = async () => (await call('repo.listRecords', { query: { repo: session.did, collection: 'fm.plyr.list', limit: '100' } })).records
  .filter(record => record.value.name?.startsWith(prefix));

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 850 }, hasTouch: true, serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(25_000);
let stage = 'opening the library', signedIn = false;
const shot = name => page.screenshot({ path: `${output}/${name}.png` });
const main = page.locator('main');
const adding = main.getByRole('region', { name: 'add tracks' });
const held = count => page.waitForFunction(wanted => document.querySelector('.hero-chip b')?.textContent === String(wanted)
  || [...document.querySelectorAll('.hero-chip')].some(chip => chip.textContent.trim().startsWith(wanted + ' track')), count);
// a new count shows before it is saved; reloading then would cut the save off
const saved = () => main.getByRole('button', { name: 'edit playlist' }).and(page.locator(':enabled')).waitFor();

async function make(hidden) {
  const kind = hidden ? 'only-you' : 'public';
  const name = prefix + kind + ' ' + new Date().toISOString();
  stage = `opening a new ${kind} playlist`;
  await page.goto(app + '/library');
  await main.getByRole('link', { name: 'new playlist' }).click();
  await page.waitForURL(app + '/playlist/new');
  await adding.getByRole('button', { name: /^Add / }).first().waitFor();
  if (hidden) await main.getByRole('combobox', { name: 'who can see it' }).selectOption('you');
  await main.getByRole('textbox', { name: 'playlist name' }).fill(name);
  await page.waitForTimeout(1500);
  await shot(kind + '-1-start');

  stage = `adding the first tracks to the ${kind} playlist`;
  await adding.getByRole('button', { name: /^Add / }).first().click();
  await adding.getByRole('heading', { name: 'goes with these' }).waitFor();
  await adding.getByRole('button', { name: /^Add / }).first().click();
  await held(2);
  await page.waitForURL(url => /^\/playlist\/(?!new$)/.test(url.pathname));
  await saved();
  await shot(kind + '-2-two-tracks');
  const records = await left();
  if (hidden) assert.deepEqual(records, [], 'an only-you playlist must not be a public record');
  else assert.deepEqual(records.map(record => [record.value.name, record.value.items.length]), [[name, 2]]);

  stage = `reloading the ${kind} playlist with two tracks`;
  await page.reload();
  await main.getByRole('heading', { name, level: 1 }).waitFor();
  await held(2);
  stage = `adding on the ${kind} playlist's own page`;
  const add = adding.getByRole('button', { name: /^Add / }).first();
  // the rows and covers above are still arriving on a slow machine: measure once the page stands still.
  // the trial click does the scrolling a real one would, so that isn't taken for the page moving
  let before, still = 0;
  for (const end = Date.now() + 25_000; still < 4; ) {
    assert.ok(Date.now() < end, 'the page never stood still');
    await add.click({ trial: true });
    const y = (await adding.boundingBox()).y;
    still = y === before ? still + 1 : 0;
    before = y;
    await page.waitForTimeout(400);
  }
  await add.click();
  await held(3);
  const moved = Math.abs((await adding.boundingBox()).y - before);
  assert.ok(moved < 4, `the suggestions moved ${Math.round(moved)}px under the finger`);
  await saved();
  await page.waitForTimeout(1500);
  stage = `reloading the ${kind} playlist with three tracks`;
  await page.reload();
  await held(3);
  await shot(kind + '-3-own-page');

  stage = `dragging a track in the ${kind} playlist`;
  const rows = main.locator('.members li');
  // by address: one title can be there twice
  const order = () => rows.locator('a.title').evaluateAll(links => links.map(link => link.getAttribute('href')));
  const was = await order(), wanted = [was[2], was[0], was[1]];
  assert.equal(was.length, 3);
  await main.getByRole('button', { name: 'edit playlist' }).click();
  await rows.locator('.drag-handle').last().waitFor();
  await rows.last().scrollIntoViewIfNeeded();
  const from = await rows.last().locator('.drag-handle').boundingBox(), to = await rows.first().boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height * 0.2, { steps: 10 });
  await shot(kind + '-4-dragging');
  await page.mouse.up();
  await main.getByRole('button', { name: 'save', exact: true }).click();
  await saved();
  assert.deepEqual(await order(), wanted);
  stage = `reloading the reordered ${kind} playlist`;
  await page.reload();
  await held(3);
  await rows.nth(2).waitFor();
  assert.deepEqual(await order(), wanted, 'the new order is kept');

  stage = `deleting the ${kind} playlist`;
  await main.getByRole('button', { name: 'edit playlist' }).click();
  await main.getByRole('button', { name: 'delete playlist' }).click();
  await main.getByRole('button', { name: 'delete it' }).click();
  await page.waitForURL(app + '/library');
  assert.deepEqual(await left(), []);
  console.log(`${kind} playlist: made, filled, reordered, reloaded and deleted`);
}

const errors = [];
try {
  await page.goto(app + '/library');
  await account.signIn(page, label => { stage = label; });
  await page.waitForURL(app + '/library');
  signedIn = true;
  await make(false);
  await make(true);
} catch (error) {
  await shot('failed').catch(() => {});
  errors.push(new Error(`live playlist check failed at ${stage} on ${new URL(page.url()).pathname} (${error.name}: ${error.message.split('\n')[0]})`));
} finally {
  if (signedIn) await account.signOut(page, '/settings').catch(error => errors.push(new Error(`sign-out failed (${error.name})`)));
  await browser.close();
  for (const record of await left()) await call('repo.deleteRecord', { token: session.accessJwt,
    body: { repo: session.did, collection: 'fm.plyr.list', rkey: record.uri.split('/').pop() } });
  await call('server.deleteSession', { token: session.refreshJwt });
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
