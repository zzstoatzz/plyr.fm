// Live: a press actually makes sound on plyr.fm — signed out and signed in (account queue), on a phone and a desktop.
// Each step taps the way a person does and passes only when an <audio> element is playing and its clock moves.
// It covers a row press, the dock's next, and the dock's play after a reload (the restored queue), on the home each
// of them gets: drawn ahead of the app when signed out (src/lib/first-screen.ts), the app's own when signed in.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';
import { closedTrackTitles, firstOpenPlay } from './live-open-tracks.mjs';

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-playback';
await mkdir(output, { recursive: true });
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pdsUrl } = process.env;
const signedIn = !!(handle && password && pdsUrl);
if (!signedIn) console.log('no dedicated account in this environment: running the signed-out checks only');

function recordMedia() {
	new MutationObserver(() => { window.__painted ||= 'painted' in document.documentElement.dataset; }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-painted'] });
	window.__media = [];
	window.__mediaLog = [];
	const t0 = performance.now();
	const log = (element, event) => {
		const index = window.__media.indexOf(element);
		window.__mediaLog.push(`${Math.round(performance.now() - t0)} #${index} ${event} t=${element.currentTime.toFixed(1)} rs=${element.readyState} paused=${element.paused} err=${element.error?.code ?? '-'} src=${(element.currentSrc || element.getAttribute('src') || '').slice(0, 90)}`);
		if (window.__mediaLog.length > 300) window.__mediaLog.shift();
	};
	const track = element => {
		if (window.__media.includes(element)) return;
		window.__media.push(element);
		for (const event of ['loadstart', 'loadedmetadata', 'play', 'playing', 'waiting', 'stalled', 'pause', 'ended', 'error', 'emptied', 'abort']) element.addEventListener(event, () => log(element, event));
	};
	const play = HTMLMediaElement.prototype.play;
	HTMLMediaElement.prototype.play = function () {
		track(this);
		log(this, 'play()');
		const result = play.call(this);
		result?.catch?.(error => log(this, 'play() rejected ' + error?.name));
		return result;
	};
	const load = HTMLMediaElement.prototype.load;
	HTMLMediaElement.prototype.load = function () { track(this); return load.call(this); };
}

/** Waits until one element is playing with its clock at least `advance` seconds past where it was when the wait began. */
async function heard(page, step, { advance = 1.5, timeout = 25_000, differentFrom } = {}) {
	const start = await page.evaluate(() => window.__media.map(element => element.currentTime));
	try {
		return await page.waitForFunction(({ start, advance, differentFrom }) => {
			const element = window.__media.find((element, index) => !element.paused && !element.ended && element.readyState >= 2
				&& element.currentTime - (start[index] ?? 0) >= advance
				&& (!differentFrom || element.currentSrc !== differentFrom));
			return element ? element.currentSrc : false;
		}, { start, advance, differentFrom }, { timeout, polling: 250 }).then(handle => handle.jsonValue());
	} catch (error) {
		await page.screenshot({ path: path.join(output, `${step.replace(/\W+/g, '-')}.png`) }).catch(() => {});
		const log = await page.evaluate(() => window.__mediaLog.slice(-40).join('\n')).catch(() => '(no media log)');
		const dock = await page.locator('[aria-label="Pause"], [aria-label="Play"]').first().getAttribute('aria-label').catch(() => '?');
		const alerts = await page.locator('[role=status], [role=alert]').allInnerTexts().catch(() => []);
		throw new Error(`${step}: no audio was heard within ${timeout / 1000}s (dock button: ${dock}; status: ${alerts.filter(Boolean).join(' | ').slice(0, 300) || 'none'})\nmedia log:\n${log || '(no media element was ever played)'}`, { cause: error });
	}
}

// sign out from settings and wait for the stored session to go (same steps as check-live-upload-page)
async function signOut(page) {
	await page.goto(app + '/settings', { waitUntil: 'domcontentloaded' });
	const button = page.getByRole('button', { name: 'sign out', exact: true });
	await button.or(page.getByRole('link', { name: 'sign in', exact: true })).first().waitFor();
	if (!await button.isVisible()) return;
	await button.click();
	await page.waitForURL(app + '/');
	await page.waitForFunction(() => new Promise((resolve, reject) => {
		const open = indexedDB.open('@atproto-oauth-client');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const count = db.transaction('session').objectStore('session').count();
			db.close();
			count.onerror = () => reject(count.error);
			count.onsuccess = () => resolve(count.result === 0);
		};
	}), null, { timeout: 30_000 });
}

async function dockPlay(page) {
	const dock = page.locator('.dock, [class*=dock]').getByRole('button', { name: 'Play', exact: true });
	return (await dock.count() ? dock : page.getByRole('button', { name: 'Play', exact: true })).first();
}

async function run(browser, { width, height, signIn }) {
	const label = `${width}px ${signIn ? 'signed in' : 'signed out'}`;
	// the edge takes a browser that calls itself headless for a link-preview bot
	const userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`;
	const context = await browser.newContext({ userAgent, viewport: { width, height }, hasTouch: width < 720, isMobile: width < 720, serviceWorkers: 'block' });
	await context.addInitScript(recordMedia);
	const page = await context.newPage();
	page.setDefaultTimeout(20_000);
	page.on('dialog', dialog => dialog.accept());
	const consoleLines = [];
	page.on('console', message => { if (/plays|queue|playback|audio/i.test(message.text())) consoleLines.push(`${message.type()} ${message.text()}`.slice(0, 240)); });
	page.on('pageerror', error => consoleLines.push('pageerror ' + error.message));
	let signedInHere = false;
	try {
		if (signIn) {
			await page.goto(app + '/upload', { waitUntil: 'domcontentloaded' });
			await (await browserAccount(handle, password, pdsUrl)).signIn(page, () => {});
			signedInHere = true;
			// the callback page is on plyr.fm too: leaving it before it hands over to /upload drops the sign-in
			await page.waitForURL(app + '/upload');
		}
		const drawnAhead = async () => {
			await page.goto(app + '/');
			await page.locator('#app #main').getByTestId('home-track-row').first().waitFor();
			await page.waitForFunction(() => !document.getElementById('first-screen'));
			return page.evaluate(() => !!window.__painted);
		};
		// the first visit after a deploy or a quiet spell gets the plain app when drawing home takes too long
		// (edge/first-screen.js); the drawing is kept, so the next one has it
		assert.equal(await drawnAhead() || (!signIn && await drawnAhead()), !signIn, `${label}: home is drawn ahead of the app only when signed out`);
		if (signIn) assert.equal(await page.getByRole('link', { name: 'sign in', exact: true }).count(), 0, `${label}: home knows you're signed in`);
		// a shelf can lead with a track the listener can't hear (a new gated release, a closed track the account pressed before):
		// this check is about sound, so it presses the first row anyone can hear
		const { control: row, title: name } = await firstOpenPlay(page.locator('main').getByRole('button', { name: /^Play / }), await closedTrackTitles());
		await row.click();
		const first = await heard(page, `${label} row press ("${name}")`);
		console.log(`${label}: pressing "${name}" plays ${first}`);

		const next = page.getByRole('button', { name: 'Next track', exact: true }).first();
		if (await next.isVisible()) {
			await next.click();
			const second = await heard(page, `${label} next track`, { differentFrom: first, advance: 1 });
			console.log(`${label}: next track plays ${second}`);
		}

		await page.reload();
		const play = await dockPlay(page);
		await play.waitFor();
		await play.click();
		const restored = await heard(page, `${label} dock play after reload`);
		console.log(`${label}: the restored queue plays from the dock (${restored})`);
		await page.screenshot({ path: path.join(output, `${width}-${signIn ? 'in' : 'out'}.png`) });
		if (!signIn) {
			// last, since it leaves a track this listener can't hear in the queue: it must say why in a toast with a way in (sign in, or buy it when it's sold), not sit on play at 0:00
			const latest = await (await fetch('https://api.plyr.fm/xrpc/fm.plyr.unspecced.listTracks?limit=30')).json();
			const closed = latest.data?.find(track => track.access?.space_uri || track.access?.gate);
			const closedRow = closed && page.locator('main').getByRole('button', { name: 'Play ' + closed.metadata.title, exact: true }).first();
			if (closedRow && await closedRow.count()) {
				await closedRow.click();
				const reason = page.getByTestId('toast').filter({ hasText: /this track requires an account|sells this one\. sign in if you own it/ });
				await reason.waitFor({ timeout: 20_000 });
				assert.match(await reason.innerText(), /(sign in|buy it) ›/, `${label}: the toast offers a way in`);
				console.log(`${label}: pressing closed "${closed.metadata.title}" says "${(await reason.innerText()).replace(/\s+/g, ' ')}"`);
			} else console.log(`${label}: no closed track in latest right now; skipped the says-why check`);
		}
	} catch (error) {
		if (consoleLines.length) error.message += '\nconsole:\n' + consoleLines.slice(-30).join('\n');
		throw error;
	} finally {
		if (signedInHere) await signOut(page).catch(error => console.log('sign-out after the check failed: ' + error.message));
		await context.close();
	}
}

const browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
const failures = [];
try {
	for (const options of [{ width: 390, height: 844, signIn: false }, { width: 1280, height: 860, signIn: false },
		...(signedIn ? [{ width: 390, height: 844, signIn: true }, { width: 1280, height: 860, signIn: true }] : [])]) {
		try { await run(browser, options); }
		catch (error) { failures.push(error); console.error(String(error.message)); }
	}
} finally {
	await browser.close();
}
assert.equal(failures.length, 0, `${failures.length} playback check(s) failed`);
console.log('live playback: every press made sound');
