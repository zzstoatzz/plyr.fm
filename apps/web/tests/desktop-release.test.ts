import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { LINUX_APP_URL, MAC_APP_URL } from '../src/lib/app-store.ts';

test('the downloads and the installed apps get the same version', () => {
	const latest = JSON.parse(readFileSync(new URL('../static/desktop/latest.json', import.meta.url), 'utf8'));
	for (const download of [MAC_APP_URL, LINUX_APP_URL]) assert.ok(download.includes(`/desktop/${latest.version}/`), download);
	for (const platform of ['darwin-aarch64', 'darwin-x86_64', 'linux-x86_64']) {
		const { url, signature } = latest.platforms[platform];
		assert.ok(url.includes(`/desktop/${latest.version}/`), url);
		// the app refuses a file signed for another version
		assert.match(Buffer.from(signature, 'base64').toString(), new RegExp(`version:${latest.version.replaceAll('.', '\\.')}\\n`));
	}
});
