// Live: two tabs of one signed-in account. The tab that isn't playing names the one that is, shows its play state,
// its pause steers that tab, and "listen here" brings the sound over. A track pressed while the account queue is slow
// shows its own start, not where the last one was. Media elements are muted; the check pauses at the end.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';
import { closedTrackTitles, firstOpenPlay } from './live-open-tracks.mjs';
import { markMoves, moveTimes } from './live-move-times.mjs';

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-playing-elsewhere';
await mkdir(output, { recursive: true });
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pdsUrl } = process.env;
if (!(handle && password && pdsUrl)) { console.log('no dedicated account in this environment: skipped'); process.exit(0); }

function recordMedia() {
	window.__media = [];
	const play = HTMLMediaElement.prototype.play;
	HTMLMediaElement.prototype.play = function () {
		this.muted = true;
		if (!window.__media.includes(this)) window.__media.push(this);
		return play.call(this);
	};
	// while `__held` is a list, a pressed track waits in it instead of reaching the account queue
	const send = WebSocket.prototype.send;
	WebSocket.prototype.send = function (data) {
		if (window.__held && String(data).includes('"playContext"')) window.__held.push(() => send.call(this, data));
		else send.call(this, data);
	};
}
// every play either tab reports, with what the api made of it
const plays = [];
const sounding = page => page.evaluate(() => window.__media.some(element => !element.paused && !element.ended && element.readyState >= 2));
async function heard(page, step) {
	const start = await page.evaluate(() => window.__media.map(element => element.currentTime));
	await page.waitForFunction(start => window.__media.some((element, index) => !element.paused && element.readyState >= 2 && element.currentTime - (start[index] ?? 0) >= 1.5),
		start, { timeout: 25_000, polling: 250 }).catch(async error => {
		await page.screenshot({ path: path.join(output, step.replace(/\W+/g, '-') + '.png') }).catch(() => {});
		throw new Error(`${step}: no audio was heard`, { cause: error });
	});
}
async function silent(page, step) {
	await page.waitForFunction(() => window.__media.every(element => element.paused || element.ended), null, { timeout: 15_000, polling: 250 })
		.catch(error => { throw new Error(`${step}: audio kept playing`, { cause: error }); });
}

const browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
await context.addInitScript(recordMedia);
await context.addInitScript(markMoves);
const started = Date.now();
const since = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
// when each tab joins the account queue: the bar can only show once both have
context.on('response', response => { if (response.url().endsWith('/v1/playback/join') && response.request().method() === 'POST') console.log(`${since()} queue join ${response.status()} from ${response.frame().page() === first ? 'first' : 'second'} tab`); });
context.on('response', async response => {
	if (!response.url().includes('unspecced.recordPlay') || response.request().method() !== 'POST') return;
	const receipt = await response.json().catch(() => ({}));
	plays.push({ tab: response.frame().page() === first ? 'first' : 'second', occurrence: receipt.occurrence, status: receipt.dedup?.status });
	console.log(`${since()} play from the ${plays.at(-1).tab} tab: ${plays.at(-1).status}`);
});
async function reported(tab, step) {
	for (let waited = 0; waited < 45_000; waited += 250) {
		const play = plays.find(play => play.tab === tab);
		if (play) return play;
		await new Promise(resolve => setTimeout(resolve, 250));
	}
	throw new Error(`${step}: no play was reported`);
}
const first = await context.newPage();
first.setDefaultTimeout(20_000);
let second;
let signedIn = false;
try {
	await first.goto(app + '/upload', { waitUntil: 'domcontentloaded' });
	await (await browserAccount(handle, password, pdsUrl)).signIn(first, () => {});
	signedIn = true;
	await first.waitForURL(url => url.origin === app);
	// the sign-in callback trades its code for a session on this page: leaving before the session is stored left the
	// check signed out, playing a local queue with nothing to share
	await first.waitForFunction(() => new Promise(resolve => {
		const open = indexedDB.open('@atproto-oauth-client');
		open.onerror = () => resolve(false);
		open.onsuccess = () => {
			const db = open.result;
			if (!db.objectStoreNames.contains('session')) { db.close(); resolve(false); return; }
			const count = db.transaction('session').objectStore('session').count();
			db.close();
			count.onerror = () => resolve(false);
			count.onsuccess = () => resolve(count.result > 0);
		};
	}), null, { timeout: 30_000, polling: 500 });
	console.log(`${since()} signed in`);
	// stay in the page the sign-in returned to: a full reload right after it came back signed out (the session store was
	// empty), so the check moves on inside the app instead
	await first.waitForResponse(response => response.url().endsWith('/v1/playback/join') && response.request().method() === 'POST', { timeout: 30_000 })
		.catch(async error => {
			// what the account granted decides whether the queue may sync: name the grants (no tokens) so a refusal is plain
			const granted = await first.evaluate(() => new Promise(resolve => {
				const open = indexedDB.open('@atproto-oauth-client');
				open.onerror = () => resolve('(no session store)');
				open.onsuccess = () => {
					const read = open.result.transaction('session').objectStore('session').getAll();
					read.onsuccess = () => resolve(read.result.map(entry => entry?.value?.tokenSet?.scope ?? entry?.tokenSet?.scope ?? Object.keys(entry ?? {}).join(',')).join(' | '));
					read.onerror = () => resolve('(unreadable)');
				};
			})).catch(() => '(unreadable)');
			const requests = await first.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name).filter(name => /jams|playback|getServiceAuth/.test(name)).join(' ')).catch(() => '');
			throw new Error(`${since()} the signed-in tab never joined the account queue (granted: ${granted}; queue requests: ${requests || 'none'})`, { cause: error });
		});
	console.log(`${since()} first tab joined the account queue`);
	await first.locator('nav').getByRole('link', { name: 'home' }).first().click();
	// home can lead with a closed track this account can't hear: press one anyone can
	const { control: row, title } = await firstOpenPlay(first.locator('main').getByRole('button', { name: /^Play / }), await closedTrackTitles());
	await row.click();
	await heard(first, `first tab row press ("${title}")`);
	console.log(`first tab: playing "${title}"`);

	second = await context.newPage();
	second.setDefaultTimeout(20_000);
	await second.goto(app + '/');
	const bar = second.getByTestId('playing-elsewhere');
	await bar.waitFor({ timeout: 60_000 }).catch(async error => {
		await second.screenshot({ path: path.join(output, 'no-bar.png') }).catch(() => {});
		const dockText = await second.getByTestId('player-dock').innerText().catch(() => '(no dock)');
		throw new Error(`${since()} the quiet tab never named the playing tab (dock reads: ${dockText.replace(/\s+/g, ' ').slice(0, 200)})`, { cause: error });
	});
	console.log(`${since()} second tab shows the bar`);
	assert.match(await bar.innerText(), /playing on/);
	assert.equal(await sounding(second), false, 'the quiet tab must not play too');
	const dock = second.getByTestId('player-dock');
	await dock.getByRole('button', { name: 'Pause', exact: true }).waitFor();
	console.log(`second tab: "${(await bar.innerText()).replace(/\s+/g, ' ')}", dock shows pause`);
	await second.screenshot({ path: path.join(output, 'quiet-tab.png') });

	await dock.getByRole('button', { name: 'Pause', exact: true }).click();
	await silent(first, 'pause from the quiet tab');
	await bar.getByText(/paused on/).waitFor();
	assert.equal(await sounding(second), false, 'pausing from the quiet tab must not move the sound');
	console.log('second tab pause: first tab paused, sound stayed put');

	await dock.getByRole('button', { name: 'Play', exact: true }).click();
	await heard(first, 'play from the quiet tab');
	console.log('second tab play: first tab plays again');

	// far enough for the first tab to count the play, so the tab that takes over must not count it again
	const counted = await reported('first', 'first tab, thirty seconds in');
	await bar.getByRole('button', { name: 'listen here', exact: true }).click();
	await heard(second, 'listen here');
	await silent(first, 'first tab after listen here');
	await first.getByTestId('playing-elsewhere').waitFor();
	console.log('listen here: the second tab plays, the first names it');
	console.log(`measured: first ${await moveTimes(second, first)}`);
	const again = await reported('second', 'second tab after listen here');
	assert.equal(again.occurrence, counted.occurrence, 'one listen across two tabs must be one play');
	assert.equal(again.status, 'duplicate');
	console.log('one listen across two tabs: one play');
	// a tab someone is at has the song ready before the press; one out of sight waits for the press to load it
	for (const ready of [false, true]) {
		const tab = await context.newPage();
		if (!ready) await tab.addInitScript(() => Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }));
		const open = new Set();
		tab.on('request', request => open.add(request));
		for (const end of ['requestfinished', 'requestfailed']) tab.on(end, request => open.delete(request));
		await tab.goto(app + '/', { waitUntil: 'domcontentloaded' });
		// twice the load event didn't come in 30 s: say what it waits for
		await tab.waitForLoadState('load', { timeout: 15_000 }).catch(() => console.log(`measured: no load event after 15 s, still open: ${[...open].map(request => `${request.resourceType()} ${request.url().split('?')[0]}`).join(', ') || 'nothing'}`));
		const press = tab.getByTestId('playing-elsewhere').getByRole('button', { name: 'listen here', exact: true });
		await press.waitFor({ timeout: 60_000 });
		if (ready) await tab.waitForFunction(() => window.__moves.some(mark => mark.step === 'seeked'), null, { timeout: 25_000 })
			.catch(error => { throw new Error('the quiet tab never got the song ready', { cause: error }); });
		await press.click();
		await heard(tab, 'listen here in a new tab');
		await silent(second, 'the tab before it');
		console.log(`measured: ${ready ? 'song ready' : 'nothing ready'}, ${await moveTimes(tab, second)}`);
		await second.getByTestId('playing-elsewhere').getByRole('button', { name: 'listen here', exact: true }).click();
		await heard(second, 'listen here, back again');
		await silent(tab, 'the new tab');
		console.log(`measured: and back, ${await moveTimes(second, tab)}`);
		await tab.close();
	}

	const scrubber = dock.getByRole('slider', { name: 'Playback position' });
	assert.ok(Number(await scrubber.inputValue()) > 10, 'the last track is well under way');
	const next = await firstOpenPlay(second.locator('main').getByRole('button', { name: /^Play / }), new Set([...await closedTrackTitles(), title]));
	await second.evaluate(() => { window.__held = []; });
	await next.control.click();
	await second.waitForFunction(() => window.__held.length > 0, null, { timeout: 10_000 });
	await dock.getByText(next.title, { exact: true }).first().waitFor();
	assert.equal(Number(await scrubber.inputValue()), 0, 'a pressed track must not show where the last one was');
	await second.screenshot({ path: path.join(output, 'pressed-while-slow.png') });
	await second.evaluate(() => { const held = window.__held; window.__held = undefined; for (const go of held) go(); });
	await second.waitForFunction(() => window.__media.some(element => !element.paused && element.readyState >= 2 && element.currentTime >= 1.5 && element.currentTime < 10), null, { timeout: 25_000, polling: 250 })
		.catch(error => { throw new Error('the pressed track never played from its start once the queue answered', { cause: error }); });
	assert.ok(Number(await scrubber.inputValue()) < 10, 'the scrubber follows the pressed track');
	console.log(`pressed "${next.title}" with the queue slow: the scrubber waited at the start`);
} finally {
	for (const page of [second, first]) {
		const pause = page?.getByTestId('player-dock').getByRole('button', { name: 'Pause', exact: true });
		if (pause && await pause.isVisible().catch(() => false)) await pause.click().catch(() => {});
	}
	if (signedIn) {
		await first.goto(app + '/settings', { waitUntil: 'domcontentloaded' }).catch(() => {});
		await first.getByRole('button', { name: 'sign out', exact: true }).click({ timeout: 10_000 }).catch(error => console.log('sign-out after the check failed: ' + error.message));
	}
	await browser.close();
}
console.log('live playing elsewhere: the quiet tab names, steers and takes over the sound');
