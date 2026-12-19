// Live: how long a press takes to make sound on a closed (space) track, next to a public one, in Chromium and in
// WebKit as an iPhone. Signs in as the dedicated test account, uploads a ~12 MB only-you mp3 (the same chain a
// bought track runs: delegation token, authorizeSpaceSync, signed getRecord, getBlob through the service worker),
// presses play on a fresh page each time and prints press -> playing in ms plus every request in between.
// The track is deleted afterwards, whatever happened. Nothing plays out loud: every element is muted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, devices } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const runs = Number(process.env.TIMING_RUNS || 3);
const output = '/tmp/plyr-live-playback';
await mkdir(output, { recursive: true });
const file = `${output}/gated-timing.mp3`;
// five minutes at 320k CBR is ~12 MB, the size of a real bought track
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anoisesrc=d=300:c=pink:a=0.05', '-ac', '2', '-ar', '44100', '-b:a', '320k', file]);

const account = await browserAccount(handle, password, origin);
const title = `live gated timing check ${new Date().toISOString()}`;
const results = [];
let trackUrl = '';

function muteAndRecord() {
	window.__media = [];
	const play = HTMLMediaElement.prototype.play;
	HTMLMediaElement.prototype.play = function () {
		this.muted = true;
		if (!window.__media.includes(this)) {
			window.__media.push(this);
			for (const type of ['loadstart', 'loadedmetadata', 'canplay', 'playing']) this.addEventListener(type, () => window.__events?.push({ type, at: Date.now() - window.__t0 }));
		}
		return play.call(this);
	};
}

async function publicTrackUrl() {
	const body = await (await fetch('https://api.plyr.fm/xrpc/fm.plyr.unspecced.listTracks?limit=50')).json();
	const open = body.data.find(track => !track.access?.space_uri && !track.access?.gate && track.id);
	assert.ok(open, 'no public track to compare with');
	return { url: `${app}/track/${open.id}`, title: open.metadata.title };
}

async function signedInContext(browserType, options) {
	const browser = await browserType.launch();
	const context = await browser.newContext({ ...options, serviceWorkers: 'allow' });
	await context.addInitScript(muteAndRecord);
	const page = await context.newPage();
	page.setDefaultTimeout(30_000);
	page.on('dialog', dialog => dialog.accept());
	await page.goto(app + '/upload');
	await account.signIn(page, () => {});
	await page.waitForURL(app + '/upload');
	return { browser, context, page };
}

/** press the track page's play on a freshly loaded page; ms from the press until the element is playing past 0.2s */
async function timePress(page, url, label) {
	await page.goto(url, { waitUntil: 'load' });
	const play = page.locator('article').getByRole('button', { name: 'Play', exact: true });
	await play.waitFor();
	await page.waitForTimeout(1500);
	const requests = [];
	await page.evaluate(() => {
		window.__events = [];
		const t0 = Date.now();
		for (const media of window.__media) for (const type of ['loadstart', 'loadedmetadata', 'canplay', 'playing']) media.addEventListener(type, () => window.__events.push({ type, at: Date.now() - t0 }));
		window.__t0 = t0;
	});
	const t0 = Date.now();
	const onRequest = request => requests.push({ request, at: Date.now() - t0 });
	page.context().on('request', onRequest);
	const consoleLines = [];
	const onConsole = message => consoleLines.push(`${message.type()} ${message.text()}`.slice(0, 300));
	page.on('console', onConsole);
	page.on('pageerror', error => consoleLines.push('pageerror ' + error.message));
	await play.click();
	try {
		await page.waitForFunction(() => window.__media.some(media => !media.paused && media.currentTime > 0.2), null, { timeout: 30_000, polling: 50 });
	} catch (error) {
		const media = await page.evaluate(() => window.__media.map(m => `paused=${m.paused} t=${m.currentTime.toFixed(2)} rs=${m.readyState} ns=${m.networkState} err=${m.error?.code ?? '-'}:${m.error?.message ?? ''} src=${(m.currentSrc || '').slice(0, 80)}`).join(' | ')).catch(() => '?');
		const statuses = await Promise.all(requests.map(async ({ request, at }) => {
			const response = await request.response().catch(() => null);
			const u = new URL(request.url());
			return `    +${at}ms ${request.method()} ${u.host}${u.pathname.slice(0, 60)} range=${request.headers().range ?? '-'} -> ${response?.status() ?? request.failure()?.errorText ?? 'pending'} ${response?.headers()['content-range'] ?? ''} ${response?.headers()['content-length'] ?? ''}`;
		}));
		const shown = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
		throw new Error(`${label}: no sound in 30s\nmedia: ${media}\npage: ${shown}\nconsole:\n${consoleLines.slice(-30).join('\n')}\nrequests:\n${statuses.join('\n')}`, { cause: error });
	} finally { page.off('console', onConsole); }
	const ms = Date.now() - t0;
	page.context().off('request', onRequest);
	await page.evaluate(() => window.__media.forEach(media => media.pause()));
	const media = await page.evaluate(() => window.__events ?? []);
	const lines = await Promise.all(requests.filter(({ at, request }) => at <= ms && !/_app\/immutable|\/images\//.test(request.url())).map(async ({ request, at }) => {
		const u = new URL(request.url());
		const response = await request.response().catch(() => null);
		const timing = request.timing();
		const ttfb = timing.responseStart >= 0 ? Math.round(timing.responseStart) : '?';
		return `    +${String(at).padStart(5)}ms ${request.method()} ${u.host}${u.pathname.slice(0, 60)} range=${request.headers().range ?? '-'} -> ${response?.status() ?? '?'} first byte +${ttfb}ms`;
	}));
	lines.push(...media.filter(e => e.at <= ms + 50).map(e => `    +${String(e.at).padStart(5)}ms <audio> ${e.type}`));
	console.log(`${label}: ${ms}ms\n${lines.join('\n')}`);
	return ms;
}

const engines = [
	{ name: 'chromium desktop', type: chromium, options: { viewport: { width: 1280, height: 860 } } },
	{ name: 'webkit iphone', type: webkit, options: { ...devices['iPhone 13'] } }
];
const failures = [];
let owner;
try {
	owner = await signedInContext(chromium, { viewport: { width: 390, height: 850 }, hasTouch: true });
	const { page } = owner;
	const editor = page.locator('form:visible');
	await editor.getByLabel('audio file', { exact: true }).setInputFiles(file);
	await editor.getByRole('textbox', { name: 'title', exact: true }).fill(title);
	await editor.getByRole('radiogroup', { name: 'who can listen' }).getByRole('radio', { name: /^only you/ }).check();
	await page.getByRole('button', { name: 'upload', exact: true }).click();
	await page.waitForURL('**/portal', { timeout: 180_000 });
	const row = page.getByRole('list', { name: 'Your tracks' }).getByRole('listitem').filter({ hasText: title });
	await row.getByRole('link', { name: title }).click();
	await page.getByRole('heading', { name: title, exact: true }).waitFor();
	trackUrl = page.url().replace(/#.*$/, '');
	const open = await publicTrackUrl();
	console.log(`closed: "${title}" ${trackUrl}\npublic: "${open.title}" ${open.url}`);

	for (const engine of engines) {
		let session;
		try {
			session = await signedInContext(engine.type, engine.options);
			for (let i = 1; i <= runs; i += 1) {
				results.push({ engine: engine.name, kind: 'closed', ms: await timePress(session.page, trackUrl, `${engine.name} closed #${i}`) });
				results.push({ engine: engine.name, kind: 'public', ms: await timePress(session.page, open.url, `${engine.name} public #${i}`) });
			}
		} catch (error) {
			failures.push(`${engine.name}: ${error.message.split('\n')[0]}`);
			console.log(error.message);
			await session?.page.screenshot({ path: `${output}/gated-timing-${engine.name.replace(/\W+/g, '-')}.png` }).catch(() => {});
		} finally {
			if (session) {
				await account.signOut(session.page, '/settings').catch(() => {});
				await session.browser.close().catch(() => {});
			}
		}
	}
} catch (error) {
	failures.push(`setup: ${error.message.split('\n')[0]}`);
	await owner?.page.screenshot({ path: `${output}/gated-timing-setup.png`, fullPage: true }).catch(() => {});
	console.log((await owner?.page.locator('body').innerText().catch(() => '') ?? '').replace(/\s+/g, ' ').slice(0, 600));
} finally {
	if (owner) {
		const { page } = owner;
		try {
			if (trackUrl) {
				await page.goto(trackUrl);
				await page.getByRole('button', { name: 'delete track', exact: true }).click();
				await page.getByRole('button', { name: 'delete track', exact: true }).click();
				await page.getByRole('heading', { name: title, exact: true }).waitFor({ state: 'detached' });
			}
		} catch (error) { failures.push(`deleting the test track failed (${error.message.split('\n')[0]})`); }
		await account.signOut(owner.page, '/settings').catch(() => {});
		await owner.browser.close().catch(() => {});
	}
}

// how far each server is from this runner: five small requests each, after a warm-up (TLS kept alive)
async function rtt(label, url) {
	const times = [];
	for (let i = 0; i < 6; i += 1) {
		const t = performance.now();
		await fetch(url, { signal: AbortSignal.timeout(10_000) }).then(r => r.arrayBuffer()).catch(() => {});
		if (i) times.push(Math.round(performance.now() - t));
	}
	console.log(`round trip ${label.padEnd(28)} ${times.join(', ')} ms`);
}
async function pdsOf(did) {
	const doc = await (await fetch(`https://plc.directory/${did}`)).json();
	return doc.service.find(s => s.id === '#atproto_pds').serviceEndpoint;
}
try {
	await rtt('api.plyr.fm', 'https://api.plyr.fm/health');
	await rtt('media.plyr.fm (CDN)', 'https://media.plyr.fm/');
	await rtt('pds.plyr.fm (test artist)', 'https://pds.plyr.fm/xrpc/_health');
	for (const [label, did] of [['artist incognitothief PDS', 'did:plc:t44345nyd7jmxfs5hxs4doch']]) {
		const pds = await pdsOf(did).catch(() => null);
		if (pds) await rtt(`${label} ${new URL(pds).host}`, `${pds}/xrpc/_health`);
	}
	await rtt('listener PDS zds.zzstoatzz.io', 'https://zds.zzstoatzz.io/xrpc/_health');
} catch (error) { console.log('round trips: ' + error.message); }

const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
console.log('\npress -> playing (ms)');
for (const engine of engines) for (const kind of ['closed', 'public']) {
	const list = results.filter(r => r.engine === engine.name && r.kind === kind).map(r => r.ms);
	if (list.length) console.log(`${engine.name.padEnd(18)} ${kind.padEnd(7)} median ${median(list)}  runs ${list.join(', ')}`);
}
if (failures.length) throw new Error(failures.join('; '));
