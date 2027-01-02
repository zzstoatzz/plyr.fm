// The notifications toast and page, signed in to a throwaway account server (ports as in pds-browser-fixture.cjs).
// NOTIFICATIONS_DATA=<json> draws them with other notifications and tracks; SHOTS=<dir> keeps pictures.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const { fixtureAccounts, fixturePage, authorizeFixture } = require(process.env.PDS_FIXTURE || './pds-browser-fixture.cjs');
const { tracks: catalog } = require('./fixture-catalog.cjs');
const { method } = require('./xrpc-fixture.cjs');

const origin = 'https://plyr.fm', jams = 'https://jams.next.plyr.fm';
const engine = process.env.ENGINE === 'webkit' ? webkit : chromium;
const width = Number(process.env.WIDTH || 1280), theme = process.env.THEME || 'light', phone = width < 721, shots = process.env.SHOTS;
const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
const person = name => ({ did: `did:plc:${name.padEnd(24, 'a')}`, handle: `${name}.test`, displayName: name });
const like = (name, track, minutes) => ({ uri: `at://${person(name).did}/fm.plyr.like/${track.record.uri.split('/').pop()}${minutes}`, cid: 'bafy', author: person(name), reason: 'like', reasonSubject: track.record.uri, subject: { uri: track.record.uri, title: track.metadata.title }, createdAt: ago(minutes), indexedAt: ago(minutes) });
const given = process.env.NOTIFICATIONS_DATA && JSON.parse(fs.readFileSync(process.env.NOTIFICATIONS_DATA, 'utf8'));
const tracks = given?.tracks ?? catalog;
const all = given?.notifications ?? [like('ana', tracks[0], 3), like('bo', tracks[0], 40), { ...like('cy', tracks[1], 90), reason: 'feature' }, like('di', tracks[1], 3000),
	{ ...like('ed', tracks[0], 3100), reason: 'comment', text: 'that bass', timestampMs: 52_000 },
	{ ...like('flo', tracks[1], 3200), uri: `at://${person('flo').did}/app.bsky.feed.post/3n5icguhyiujh`, reason: 'share', app: 'app.bsky', text: 'plyr.fm/track/1 good stuff' }];
let seenAt = given?.seenAt ?? ago(200);

(async () => {
	const name = `n${width}${Date.now().toString(36)}`;
	const accounts = await fixtureAccounts([name]);
	const browser = await engine.launch(process.env.CHROMIUM && engine === chromium ? { executablePath: process.env.CHROMIUM } : {});
	try {
		const { page, context } = await fixturePage(browser, accounts, { dist: path.join(__dirname, '../build'), blockMetricWrites: false,
			context: { viewport: { width, height: phone ? 780 : 860 }, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone, colorScheme: theme, serviceWorkers: 'block' } });
		const errors = [], calls = [];
		page.on('pageerror', error => errors.push(error.message));
		await context.route(url => url.hostname.endsWith('plyr.fm') && url.hostname !== 'plyr.fm', route => route.abort());
		await context.route(`${jams}/**`, route => route.fulfill({ status: 503, json: {}, headers: { 'access-control-allow-origin': origin } }));
		await context.route(`${jams}/v1/terms`, route => route.fulfill({ json: { accepted: true }, headers: { 'access-control-allow-origin': origin } }));
		await context.route(`${jams}/v1/preferences`, route => route.fulfill({ json: { preferences: { theme } }, headers: { 'access-control-allow-origin': origin } }));
		await context.route('https://typeahead.waow.tech/**', route => route.fulfill({ json: { actors: [] } }));
		if (given) await context.route('https://media.plyr.fm/apps/**', route => route.continue());
		if (given) await context.route(/^https:\/\/[^/]*images[^/]*\.plyr\.fm\//, route => route.continue());
		await context.route('https://api.plyr.fm/**', async route => {
			const request = route.request(), url = new URL(request.url()), headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'authorization, content-type' };
			if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
			if (url.pathname.includes('.notification.')) {
				const lxm = url.pathname.split('/').pop(), [, claims] = (request.headers().authorization || '').split('.');
				const claim = JSON.parse(Buffer.from(claims, 'base64url').toString());
				assert.equal(claim.lxm, lxm, 'the token is for the method called');
				assert.equal(claim.aud, 'did:web:api.plyr.fm#plyr_appview');
				calls.push(lxm.split('.').pop());
				if (lxm.endsWith('updateSeen')) { seenAt = request.postDataJSON().seenAt; return route.fulfill({ status: 200, headers }); }
				const read = item => item.indexedAt <= seenAt;
				if (lxm.endsWith('getUnreadCount')) return route.fulfill({ json: { count: all.filter(item => !read(item)).length }, headers });
				return route.fulfill({ json: { notifications: all.map(item => ({ ...item, isRead: read(item) })), seenAt }, headers });
			}
			const name = method(url);
			if (name === 'resolveTracks') { const { uris } = request.postDataJSON(); const data = tracks.filter(track => uris.includes(track.record.uri)); return route.fulfill({ json: { object: 'list', data, missing: [] }, headers }); }
			if (given && request.method() === 'GET') return route.continue();
			return route.fulfill({ json: { object: 'list', data: [], has_more: false }, headers });
		});
		const shot = async label => { if (shots) { await page.waitForTimeout(given ? 1500 : 500); await page.screenshot({ path: path.join(shots, `${label}-${width}-${theme}.png`) }); } };

		await page.goto(`${origin}/notifications`);
		await page.getByText('sign in to see your notifications.').waitFor();
		await shot('signed-out');
		assert.equal(await page.locator('nav').getByRole('link', { name: /notifications/ }).count(), 0, 'nothing in the nav when signed out');
		await page.goto(`${origin}/`);
		await page.getByRole('link', { name: /^sign in$/ }).first().click();
		await authorizeFixture(page, accounts, `${name}.test`);
		await page.waitForURL(`${origin}/`);

		const toast = page.getByTestId('toast');
		if (!given) {
			// someone who signed in before plyr.fm asked to read notifications: nothing breaks, nothing nags, and signing in again is all it takes
			await toast.waitFor();
			const dropped = await page.evaluate(() => new Promise((resolve, reject) => {
				const open = indexedDB.open('@atproto-oauth-client');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const store = open.result.transaction('session', 'readwrite').objectStore('session'), cursor = store.openCursor();
					cursor.onerror = () => reject(cursor.error);
					cursor.onsuccess = () => {
						const row = cursor.result;
						if (!row) return resolve(0);
						const tokens = row.value.value.tokenSet, parts = tokens.scope.split(' ');
						tokens.scope = parts.filter(part => !part.startsWith('rpc:fm.plyr.notification.')).join(' ');
						row.update(row.value).onsuccess = () => { open.result.close(); resolve(parts.length - tokens.scope.split(' ').length); };
					};
				};
			}));
			assert.equal(dropped, 3, 'the session held the three notification permissions');
			await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('plyr-next:notified:')) localStorage.removeItem(key); });
			calls.length = 0;
			await page.goto(`${origin}/portal`);
			await page.getByRole('link', { name: 'notifications', exact: true }).filter({ visible: true }).first().click();
			await page.getByText('sign in to this account again to see your notifications.').waitFor();
			await shot('before-permission');
			assert.deepEqual(calls.filter(call => /^(listNotifications|getUnreadCount|updateSeen)$/.test(call)), [], 'a session without the permission never asks');
			assert.equal(await toast.count(), 0);
			assert.deepEqual(errors, []);
			await page.locator('main').getByRole('link', { name: 'sign in', exact: true }).click();
			// their handle is filled in already
			const next = page.locator('main').getByRole('button', { name: /^continue at /i });
			await next.waitFor();
			await shot('again');
			await next.click();
			const yes = page.getByRole('button', { name: /^authorize$/i }), password = page.locator('input[name=password]');
			await yes.or(password).first().waitFor();
			if (await password.isVisible()) { await password.fill(accounts[`${name}.test`].pass); await page.getByRole('button', { name: 'Sign in', exact: true }).click(); }
			await yes.click();
			await page.waitForURL(`${origin}/notifications`);
			await page.getByTestId('notification').first().waitFor();
			await page.waitForTimeout(300);
			seenAt = ago(200);
			await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('plyr-next:notified:')) localStorage.removeItem(key); });
			calls.length = 0;
			await page.goto(`${origin}/`);
		}
		await toast.waitFor();
		console.log('toast:', (await toast.innerText()).replace(/\n/g, ' '));
		if (!given) assert.match(await toast.innerText(), /^3 new notifications/);
		await shot('toast');
		const dot = page.locator('nav .new:visible');
		await dot.waitFor();
		if (phone) { await page.goto(`${origin}/portal`); await page.getByRole('link', { name: 'notifications, something new' }).waitFor(); await shot('you'); }
		else await page.reload();
		await dot.waitFor();
		await page.waitForTimeout(800);
		assert.equal(await toast.count(), 0, 'a toast is said once, not on every reload');

		await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('plyr-next:notified:')) localStorage.removeItem(key); });
		await page.goto(`${origin}/`);
		await toast.getByRole('button').click();
		await page.waitForURL(`${origin}/notifications`);
		await page.getByTestId('notification').first().waitFor();
		await shot('page');
		const lines = (await page.getByTestId('notification').locator('p').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
		console.log(lines.join('\n'));
		if (!given) { assert.match(lines[0], /^ana and bo liked /); assert.match(lines[2], /^cy featured you on/); 
			const words = (await page.getByTestId('notification').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
			assert.match(words[3], /^ed commented on .* that bass 2d · at 0:52$/); assert.match(words[4], /flo shared .* good stuff 2d · bsky\.app$/); assert.equal(words.length, 5);
			assert.equal(await page.getByRole('link', { name: 'bsky.app' }).getAttribute('href'), `https://bsky.app/profile/${person('flo').did}/post/3n5icguhyiujh`); }
		assert.equal(await dot.count(), 0, 'opening the page clears the dot');
		await page.waitForTimeout(300);
		assert.equal(calls.filter(call => call === 'updateSeen').length, 1);
		assert.equal(seenAt, all[0].indexedAt);
		const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
		assert.ok(wide <= 0, `the page scrolls sideways by ${wide}px`);
		assert.deepEqual(errors, []);
		console.log(`ok notifications ${engine.name()} ${width} ${theme}`);
	} finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
