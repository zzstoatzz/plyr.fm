import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const scrollers = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').match(/<ScrollView\b[^\n]*(?:\n[^<]*)?/g) ?? [];

for (const file of ['Search.tsx', 'Catalog.tsx', 'Portal.tsx', 'Sheet.tsx', 'publishing/AlbumPicker.tsx']) {
  test(`every scroller in ${file} lets the first tap through while the keyboard is up`, () => {
    const found = scrollers(file);
    assert.ok(found.length > 0);
    for (const tag of found) assert.match(tag, /keyboardShouldPersistTaps="handled"/);
  });
}
