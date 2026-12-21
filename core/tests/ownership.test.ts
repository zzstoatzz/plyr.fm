import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseOwnership, trackOwnership } from '../src/ownership.ts';
import { RECEIPT_PROVIDERS } from '../src/access/providers.ts';

const track = { artist: { did: 'did:plc:artist' } } as never;
const format = RECEIPT_PROVIDERS[0].format;
const buyers = { data: [{ did: 'did:plc:me' }] as never, goods: [{ format, issuer: 'did:web:shop', good: 'at://did:plc:artist/fm.plyr.release/a' }] };

test('the public buyers list says a viewer bought it, naming the store', () => {
  const owned = trackOwnership(track, { viewer: 'did:plc:me', buyers });
  assert.equal(owned?.kind, 'bought');
  assert.equal(owned?.kind === 'bought' ? owned.line : '', 'you bought this on bazaar');
});

test('someone else in the buyers list is not ownership', () => {
  assert.equal(trackOwnership(track, { viewer: 'did:plc:other', buyers }), undefined);
  assert.equal(trackOwnership(track, { viewer: undefined, buyers }), undefined);
});

test('the artist owns their own track', () => {
  assert.deepEqual(trackOwnership(track, { viewer: 'did:plc:artist' }), { kind: 'artist' });
});

test('a grant counts as bought only when the rules say a purchase is how in', () => {
  const receipt = [{ rule: { kind: 'receipt', format, issuer: 'did:web:shop', good: 'at://x' } }] as never;
  assert.equal(trackOwnership(track, { viewer: 'did:plc:me', granted: true, rules: receipt })?.kind, 'bought');
  assert.equal(trackOwnership(track, { viewer: 'did:plc:me', granted: true, rules: [] }), undefined);
  assert.equal(trackOwnership(track, { viewer: 'did:plc:me', granted: false, rules: receipt }), undefined);
});

test('a release is owned only with a receipt for the release itself', () => {
  const release = { uri: 'at://did:plc:artist/fm.plyr.release/a', artist: 'did:plc:artist' };
  assert.equal(releaseOwnership(release, { viewer: 'did:plc:me', buyers })?.kind, 'bought');
  assert.equal(releaseOwnership({ ...release, uri: 'at://other' }, { viewer: 'did:plc:me', buyers }), undefined);
});
