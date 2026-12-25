import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { coverSources } from '../src/cover-sources.ts';

test('an only-you cover, kept in a file on the device, is drawn', () => {
  const file = 'file:///var/mobile/Library/Caches/plyr-private-covers/bafkreiexample.jpg';
  assert.deepEqual(coverSources(file, 48, 3), [file]);
  assert.deepEqual(coverSources(file, 372, 3), [file]);
});

test('covers on the web are sized, and anything else shows the placeholder', () => {
  assert.deepEqual(coverSources('https://example.com/a.jpg', 48, 3), ['https://example.com/a.jpg']);
  assert.ok(coverSources('https://images.plyr.fm/images/abc.jpg', 300, 3)[0].includes('/cdn-cgi/image/'));
  for (const uri of [undefined, null, '', 'at://did:plc:x', 'data:image/png;base64,AA']) assert.deepEqual(coverSources(uri, 48, 3), []);
});
