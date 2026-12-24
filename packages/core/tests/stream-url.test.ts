import assert from 'node:assert/strict';
import test from 'node:test';
import { streamUrl } from '../src/stream-url.ts';

test('only plyr\'s stored uploads are asked for from their first sound', () => {
  const stored = 'https://media.plyr.fm/audio/bafkreifbec5sqkptigb5akdpouwbpw3loe44blnlsquk3spgt6ezeefyuq';
  assert.equal(streamUrl(stored), `${stored}?stream`);
  for (const url of [
    `${stored}?stream`,
    'https://media.plyr.fm/media/507526dc525610a606ae85b9949b9d1c4bd35fc083365b6f7dd13ea639d63bf0/aa40d84b-812d-47f7-ad9d-8838ac1f0a39',
    'https://audio.plyr.fm/audio/89d18ada205c48ad.mp3',
    'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did:plc:a&cid=b',
  ]) assert.equal(streamUrl(url), url);
});
