import assert from 'node:assert/strict';
import test from 'node:test';
import { artworkSources, coverUrl, displayUrl, nowPlayingArtwork, thumbnailUrl } from '../src/artwork.ts';

test('plyr artwork uses the stored 96px thumbnail', () => {
  assert.equal(thumbnailUrl('https://images.plyr.fm/images/46848fb2bcc66ae1.jpeg'), 'https://images.plyr.fm/images/46848fb2bcc66ae1_thumb.webp');
  assert.equal(thumbnailUrl('https://images.plyr.fm/images/a106de797085e832.PNG'), 'https://images.plyr.fm/images/a106de797085e832_thumb.webp');
});

test('bluesky avatars use the avatar thumbnail', () => {
  assert.equal(thumbnailUrl('https://cdn.bsky.app/img/avatar/plain/did:plc:abc/bafkrei'), 'https://cdn.bsky.app/img/avatar_thumbnail/plain/did:plc:abc/bafkrei');
});

test('other artwork is unchanged', () => {
  for (const uri of [
    'https://images.plyr.fm/images/46848fb2bcc66ae1_thumb.webp',
    'https://images.plyr.fm/other/46848fb2bcc66ae1.jpeg',
    'https://example.com/cover.jpg',
    'https://images.plyr.fm/images/abc.jpeg?x=1',
  ]) assert.equal(thumbnailUrl(uri), uri);
});

test('large plyr artwork is resized at the CDN in shared widths', () => {
  const original = 'https://images.plyr.fm/images/46848fb2bcc66ae1.jpeg';
  assert.equal(displayUrl(original, 372, 3), 'https://images.plyr.fm/cdn-cgi/image/width=1280,quality=82,format=auto/images/46848fb2bcc66ae1.jpeg');
  assert.equal(displayUrl(original, 160, 2), 'https://images.plyr.fm/cdn-cgi/image/width=320,quality=82,format=auto/images/46848fb2bcc66ae1.jpeg');
  assert.equal(displayUrl(original, 40, 2), 'https://images.plyr.fm/images/46848fb2bcc66ae1_thumb.webp');
  assert.equal(displayUrl(original, 40, 3), 'https://images.plyr.fm/cdn-cgi/image/width=192,quality=82,format=auto/images/46848fb2bcc66ae1.jpeg');
});

test('legacy r2.dev artwork loads through images.plyr.fm', () => {
  assert.equal(displayUrl('https://pub-7ea7ea9a6f224f4f8c0321a2bb008c5a.r2.dev/images/398147982ab1d2b0.png', 48, 2),
    'https://images.plyr.fm/images/398147982ab1d2b0_thumb.webp');
  assert.equal(displayUrl('https://pub-7ea7ea9a6f224f4f8c0321a2bb008c5a.r2.dev/images/398147982ab1d2b0.png', 300, 2),
    'https://images.plyr.fm/cdn-cgi/image/width=640,quality=82,format=auto/images/398147982ab1d2b0.png');
  // the first bucket kept its files at the root, staging kept them under images/
  assert.deepEqual(artworkSources('https://pub-308b393655d9474fa790a0ff4200a3ca.r2.dev/f12af1808fa2ae1e.png', 40, 2),
    ['https://images.plyr.fm/cdn-cgi/image/width=192,quality=82,format=auto/f12af1808fa2ae1e.png', 'https://pub-308b393655d9474fa790a0ff4200a3ca.r2.dev/f12af1808fa2ae1e.png']);
  assert.equal(displayUrl('https://pub-148bea22ba8645d5b056ad9980e6f752.r2.dev/images/d1fba814dcfc9578.jpeg', 160, 2),
    'https://images.plyr.fm/cdn-cgi/image/width=320,quality=82,format=auto/images/d1fba814dcfc9578.jpeg');
});

test('other hosts and transformed urls are unchanged', () => {
  for (const uri of ['https://cdn.bsky.app/img/avatar/plain/did:plc:abc/bafkrei', 'https://images.plyr.fm/cdn-cgi/image/width=320/images/a.jpg', 'https://example.com/cover.jpg'])
    assert.equal(displayUrl(uri, 300, 3), uri);
});

test('covers copied to next\'s image worker load in its fixed sizes', () => {
  const mirrored = 'https://media.plyr.fm/images/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq?did=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  assert.equal(thumbnailUrl(mirrored), `${mirrored}&w=96`);
  assert.equal(displayUrl(mirrored, 48, 2), `${mirrored}&w=96`);
  assert.equal(displayUrl(mirrored, 48, 3), `${mirrored}&w=192`);
  assert.equal(displayUrl(mirrored, 160, 2), `${mirrored}&w=320`);
  assert.equal(displayUrl(mirrored, 372, 3), `${mirrored}&w=1280`);
  assert.equal(displayUrl(`${mirrored}&w=320`, 372, 3), `${mirrored}&w=320`);
  const old = mirrored.replace('https://media.plyr.fm', 'https://plyr-next-audio.n8-3e9.workers.dev');
  assert.equal(displayUrl(old, 160, 2), `${old}&w=320`);
});

test('a cover blob loads through the sized copy, never straight off the PDS', () => {
  const cover = coverUrl('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', 'bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq');
  assert.equal(cover, 'https://media.plyr.fm/images/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq?did=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(displayUrl(cover, 44, 2), `${cover}&w=96`);
});

test('bluesky avatars drawn larger than their thumbnail load as one of next\'s sized copies', () => {
  const avatar = 'https://cdn.bsky.app/img/avatar/plain/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq@jpeg';
  assert.equal(displayUrl(avatar, 40, 2), 'https://cdn.bsky.app/img/avatar_thumbnail/plain/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq@jpeg');
  assert.equal(displayUrl(avatar, 200, 2), 'https://media.plyr.fm/images/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq?did=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa&avatar=1&w=640');
});

test('a small bluesky avatar tries next\'s copy, then bluesky\'s thumbnail, never its ~1000px original', () => {
  const avatar = 'https://cdn.bsky.app/img/avatar/plain/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq';
  const copy = 'https://media.plyr.fm/images/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq?did=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa&avatar=1';
  const thumbnail = 'https://cdn.bsky.app/img/avatar_thumbnail/plain/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq';
  // the home page's 52pt and 40pt slots at 2x: what the live image check caught loading the original
  assert.deepEqual(artworkSources(avatar, 52, 2), [`${copy}&w=192`, thumbnail]);
  // thumbnail-sized: bluesky's thumbnail first, next's 96 copy when it's gone
  assert.deepEqual(artworkSources(avatar, 40, 2), [thumbnail, `${copy}&w=96`]);
  // large: the original is a fair last resort
  assert.deepEqual(artworkSources(avatar, 300, 2), [`${copy}&w=640`, avatar]);
  assert.deepEqual(artworkSources('https://example.com/a.jpg', 52, 2), ['https://example.com/a.jpg']);
});

test('a plyr upload whose original is gone ends on its stored thumbnail', () => {
  const original = 'https://images.plyr.fm/images/46848fb2bcc66ae1.jpeg';
  const thumbnail = 'https://images.plyr.fm/images/46848fb2bcc66ae1_thumb.webp';
  assert.deepEqual(artworkSources(original, 300, 2), ['https://images.plyr.fm/cdn-cgi/image/width=640,quality=82,format=auto/images/46848fb2bcc66ae1.jpeg', original, thumbnail]);
  assert.deepEqual(artworkSources(original, 40, 2), [thumbnail, original]);
  const legacy = 'https://pub-7ea7ea9a6f224f4f8c0321a2bb008c5a.r2.dev/images/46848fb2bcc66ae1.jpeg';
  assert.equal(artworkSources(legacy, 300, 2).at(-1), thumbnail);
});

test('now playing artwork offers a sized copy before the original', () => {
  const plyr = 'https://images.plyr.fm/images/46848fb2bcc66ae1.jpeg';
  assert.deepEqual(nowPlayingArtwork(plyr), [
    { src: 'https://images.plyr.fm/cdn-cgi/image/width=640,quality=82,format=auto/images/46848fb2bcc66ae1.jpeg', sizes: '512x512' },
    { src: plyr },
    { src: 'https://images.plyr.fm/images/46848fb2bcc66ae1_thumb.webp' },
  ]);
  const copy = 'https://media.plyr.fm/images/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq?did=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  assert.deepEqual(nowPlayingArtwork(copy), [{ src: `${copy}&w=640`, sizes: '512x512' }, { src: copy }]);
  assert.deepEqual(nowPlayingArtwork('https://example.com/a.jpg'), [{ src: 'https://example.com/a.jpg' }]);
  assert.deepEqual(nowPlayingArtwork(undefined), []);
});
