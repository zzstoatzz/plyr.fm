import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { screenHeader, TAB_ROOTS } from '../src/screen-header.ts';

const pages = readdirSync(new URL('../app/(main)/', import.meta.url), { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.tsx') && !file.includes('_layout'))
  .map(file => '/' + file.replace(/\.tsx$/, '').split('/').filter(part => !part.startsWith('(') && part !== 'index').join('/'));

test('every page has its own header', () => {
  assert.ok(pages.length > 25);
  const missing = screenHeader('/nothing/here');
  for (const page of pages) {
    if (page === '/[...missing]' || page === '/private' || page === '/profile') continue; // the last two only send you on
    assert.notDeepEqual(screenHeader(page.replaceAll(/\[[^\]]+\]/g, 'x')), missing, page);
  }
});

test('the first page of every tab has a name', () => {
  for (const root of Object.values(TAB_ROOTS)) assert.ok(screenHeader(root).name);
});

test('a page with a title of its own only gets a label', () => {
  assert.deepEqual(screenHeader('/playlist/pls_a.b'), { kind: 'playlist' });
  assert.deepEqual(screenHeader('/playlist/new'), { kind: 'new playlist' });
  assert.deepEqual(screenHeader('/icon-packs/did:plc:a/b'), { kind: 'icon pack' });
  assert.deepEqual(screenHeader('/icon-packs'), { name: 'icon packs' });
});
