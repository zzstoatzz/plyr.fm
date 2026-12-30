import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { APP_LINKS } from '../edge/app-links.js';
import worker from '../edge/link-preview.js';

const components: { '/': string; exclude?: boolean }[] = APP_LINKS.applinks.details[0].components;
/** Apple's matching: the first component whose path fits decides; `*` is any run of characters, `?` is one */
function opensApp(path: string) {
	const fits = components.find(component =>
		new RegExp(`^${component['/'].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(path));
	return !!fits && !fits.exclude;
}

const html = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(text => text.includes('apple-itunes-app'))!;
/** the banner tag the page's own script adds for an address, or undefined */
function banner(address: string) {
	const { origin, pathname, search } = new URL(address, 'https://plyr.fm');
	const added: { name?: string; content?: string }[] = [];
	runInNewContext(script, { location: { origin, pathname, search }, document: { createElement: () => ({}), head: { appendChild: (tag: object) => added.push(tag) } } });
	return added[0]?.content;
}

const inApp = ['/', '/track/1667', '/track/trk_a3vq3hjlkz2nbf67bpv5z6qs.3n2zqt7q3v522', '/album/alb_a.b', '/playlist/pls_a.b', '/u/plyr.fm', '/u/did:plc:abc', '/jam/did:plc:abc~k3y', '/radio', '/radio/loved', '/atlas', '/stats', '/icon-packs', '/icon-packs/did:plc:abc/3n2zqt'];
const inBrowser = ['/oauth/callback', '/login', '/settings', '/portal', '/upload', '/edit-track/1', '/track/1667/access', '/u/plyr.fm/album/first', '/u/plyr.fm/liked', '/playlist/new', '/playlist/0f0e7a52-1c2b-4d3e-8f90-123456789abc', '/icon-packs/edit', '/embed/track/1667', '/moderation', '/terms', '/privacy', '/app', '/at/did:plc:abc', '/og/track/1667.jpg', '/oauth-native-client-metadata.json', '/.well-known/apple-app-site-association'];

test('links open in the app only for pages it has', () => {
	for (const path of inApp) assert.equal(opensApp(path), true, path);
	for (const path of inBrowser) assert.equal(opensApp(path), false, path);
});

test('Apple gets the list as json, straight from its address', async () => {
	const env = { ASSETS: { fetch: async () => { throw new Error('the page must not answer for it'); } } };
	const answer = await worker.fetch(new Request('https://plyr.fm/.well-known/apple-app-site-association'), env);
	assert.equal(answer.status, 200);
	assert.equal(answer.headers.get('content-type'), 'application/json');
	assert.deepEqual(await answer.json(), APP_LINKS);
});

test("Safari's banner opens the app on the page you're on, and on home when the app doesn't have it", () => {
	for (const path of inApp) assert.equal(banner(path), `app-id=6820399998, app-argument=https://plyr.fm${path}`);
	assert.equal(banner('/jam/did:plc:abc~k3y?track=trk_a.b'), 'app-id=6820399998, app-argument=https://plyr.fm/jam/did:plc:abc~k3y?track=trk_a.b');
	assert.equal(banner('/track/1667?from=a,b'), 'app-id=6820399998, app-argument=https://plyr.fm/track/1667?from=a%2Cb');
	for (const path of ['/app', '/terms', '/settings', '/search?q=a']) assert.equal(banner(path), 'app-id=6820399998');
});

test('no banner while signing in or inside another site', () => {
	for (const path of ['/login', '/oauth/callback?code=a&state=b', '/embed/track/1667']) assert.equal(banner(path), undefined, path);
});
