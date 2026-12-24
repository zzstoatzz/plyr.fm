import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const src = new URL('../src/', import.meta.url).pathname;
const styles = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => /\.(svelte|css)$/.test(file) && !file.startsWith('routes/embed/'));

// `html:has(x)` makes the browser search the whole page again on every change to it. With a few hundred
// tracks on a phone that was most of the time spent loading the next page. Set an attribute on html instead.
test('no style on html depends on searching the page', () => {
	const found = styles.filter(file => /(?:html|:root)\S*:has\([^…]/.test(readFileSync(join(src, file), 'utf8')));
	assert.deepEqual(found, []);
});
