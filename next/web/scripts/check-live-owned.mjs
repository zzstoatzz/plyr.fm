// Live, signed in as the test account: a track someone bought shows "you bought this on bazaar" and no buy link on
// every surface (track page, now playing, album page), on desktop Chromium and WebKit as an iPhone. The buyers list
// is the only thing faked: it answers with the test account as a buyer, the way the server answers for a real one.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, devices } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const me = 'did:plc:mztj7zist7lpmn535vyd535u';
const trackUrl = `${app}/track/trk_t44345nyd7jmxfs5hxs4doch.3n4vzksmvel2v`; // utter disbelief, sold on bazaar
const output = '/tmp/plyr-live-owned';
await mkdir(output, { recursive: true });
const account = await browserAccount(handle, password, origin);
const extraGoods = [];
let failures = 0;

let current;
async function check(label, fn) {
	try { await fn(); console.log(`ok   ${label}`); }
	catch (error) {
		failures++; console.log(`FAIL ${label}: ${error.message.split('\n')[0]}`);
		await current?.screenshot({ path: `${output}/fail-${label.replace(/[^a-z0-9]+/gi, '-')}.png`, fullPage: true }).catch(() => {});
		console.log('  url: ' + current?.url() + ' h1: ' + await current?.locator('h1').first().textContent().catch(() => '?') + ' actions: ' + await current?.locator('.actions').first().textContent().catch(() => '?'));
		console.log('  owned lines: ' + JSON.stringify(await current?.getByTestId('owned-line').allTextContents().catch(() => [])));
	}
}

for (const [name, type, options] of [['chromium desktop', chromium, { viewport: { width: 1440, height: 900 } }], ['webkit iphone', webkit, devices['iPhone 13']]]) {
	const browser = await type.launch();
	const context = await browser.newContext({ ...options, serviceWorkers: 'allow' });
	await context.addInitScript(() => {
		const play = HTMLMediaElement.prototype.play;
		HTMLMediaElement.prototype.play = function () { this.muted = true; return play.call(this); };
	});
	await context.route('**/xrpc/fm.plyr.unspecced.getTrackBuyers*', async route => {
		console.log('  buyers asked: ' + decodeURIComponent(route.request().url().split('uri=')[1] ?? '') + ' extra=' + extraGoods.length);
		const response = await route.fetch();
		const body = await response.json();
		body.data = [{ did: me, profile: { handle, display_name: 'live check' } }, ...body.data.filter(buyer => buyer.did !== me)];
		body.goods = [...body.goods, ...extraGoods.map(good => ({ ...body.goods[0], good }))];
		await route.fulfill({ response, json: body });
	});
	const page = await context.newPage();
	current = page;
	page.on('console', m => { if (m.type() === 'error') console.log('  console error: ' + m.text().slice(0, 200)); });
	page.on('pageerror', e => console.log('  pageerror: ' + e.message.slice(0, 200)));
	page.setDefaultTimeout(30_000);
	await page.goto(app + '/upload');
	await account.signIn(page, () => {});
	await page.waitForURL(app + '/upload');

	await page.goto(trackUrl);
	const article = page.locator('article');
	await check(`${name}: track page says you bought it`, () => article.getByTestId('owned-line').filter({ hasText: 'you bought this on bazaar' }).first().waitFor());
	await check(`${name}: track page has no buy link`, async () => assert.equal(await article.getByRole('link', { name: /^Buy utter disbelief/ }).count(), 0));
	await check(`${name}: track page has no ways-in panel`, async () => assert.equal(await page.getByText('shares this one with some people').count(), 0));
	await page.screenshot({ path: `${output}/track-${name.replace(' ', '-')}.png` });

	await check(`${name}: now playing says you bought it`, async () => {
		await article.getByRole('button', { name: 'Play', exact: true }).click();
		await page.getByRole('button', { name: 'Open now playing' }).first().dispatchEvent('click');
		const now = page.getByRole('dialog', { name: 'Now playing' });
		await now.getByTestId('owned-line').filter({ hasText: 'you bought this on bazaar' }).first().waitFor();
		assert.equal(await now.getByRole('link', { name: /^Buy utter disbelief/ }).count(), 0, 'no buy link in now playing');
		await page.screenshot({ path: `${output}/now-playing-${name.replace(' ', '-')}.png` });
		await page.evaluate(() => document.querySelectorAll('audio, video').forEach(media => media.pause()));
	});

	await check(`${name}: album page says you bought it when the receipt is for the album`, async () => {
		await page.goto(trackUrl);
		const albumLink = page.locator('article').getByRole('link', { name: 'youthful academics' }).first();
		const seen = new Set();
		const collect = async response => { try { const text = await response.text(); for (const match of text.matchAll(/at:\/\/did:plc:t44345nyd7jmxfs5hxs4doch\/fm\.plyr\.[a-z.]+\/[a-z0-9]+/g)) seen.add(match[0]); } catch {} };
		page.on('response', collect);
		await albumLink.click();
		await page.waitForTimeout(4000);
		page.off('response', collect);
		assert.ok(seen.size, 'album record uri');
		console.log('  album uris seen: ' + [...seen].join(' '));
		extraGoods.push(...[...seen].filter(uri => !uri.includes('fm.plyr.track/')));
		await page.reload();
		await page.getByTestId('owned-line').filter({ hasText: 'you bought this on bazaar' }).first().waitFor();
		assert.equal(await page.getByRole('link', { name: /^Buy youthful academics/ }).count(), 0, 'no album buy link');
		await page.screenshot({ path: `${output}/album-${name.replace(' ', '-')}.png` });
		extraGoods.length = 0;
	});
	await browser.close();
}
console.log(failures ? `${failures} failed` : 'every surface says you bought it');
process.exit(failures ? 1 : 0);
