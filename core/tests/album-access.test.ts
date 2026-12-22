import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Rule } from '../src/access/policy.ts';
import type { StoreProduct } from '../src/access/providers.ts';
import { productsFor } from '../src/access/stores.ts';
import { albumTrackAccess, closedAlbumProblem, soldAloneLine } from '../src/publishing/album-access.ts';
import { readAlbumUploadPlan } from '../src/publishing/album-upload-plan.ts';
import { MAX_AUDIO_BYTES } from '../src/publishing/track-audio.ts';
import { queuedUploadDraft, queuedUploadKey, readQueuedUploadDraft, reattachQueuedUpload } from '../src/publishing/queued-upload-draft.ts';

const owner = 'did:plc:fixture';
const albumKey = '3222222222232';
const store = { provider: 'bazaar', format: 'diamonds.whereditgo.bazaar.receipt', issuer: 'did:web:shop.example' };
const album: StoreProduct = { ...store, good: 'at://did:plc:shop/catalog.product/album', kind: 'bundle', title: 'youthful academics', files: 3, forSale: true };
const single: StoreProduct = { ...store, good: 'at://did:plc:shop/catalog.item/rise', kind: 'single', title: 'rise', files: 1, partOf: ['youthful academics'], soldAlone: true, forSale: true };
const inside: StoreProduct = { ...single, good: 'at://did:plc:shop/catalog.item/bold', title: 'bold', soldAlone: false };
const products = [album, single, inside];
const receipt = (product: StoreProduct): Rule => ({ kind: 'receipt', format: product.format, issuer: product.issuer, good: product.good });

test('an open album writes no space and no ways in', () => {
  assert.deepEqual(albumTrackAccess([], products, albumKey, 'rise'), {});
});

test('a closed album puts every track in one space with the same ways in', () => {
  const rules = [receipt(album), { kind: 'supporter' } as const];
  for (const title of ['bold', 'intro']) assert.deepEqual(albumTrackAccess(rules, products, albumKey, title), { waysIn: rules, spaceKey: albumKey });
  assert.equal(soldAloneLine(products, rules, ['bold', 'intro']), undefined);
});

test('a track the store also sells alone keeps its own space, opened by either sale', () => {
  const rules = [receipt(album), { kind: 'supporter' } as const];
  assert.deepEqual(albumTrackAccess(rules, products, albumKey, 'Rise (ft. dawn)'), { waysIn: [{ kind: 'supporter' }, receipt(single)] });
  assert.match(soldAloneLine(products, rules, ['rise', 'bold']) ?? '', /^also sold alone: rise\. people who bought just that track/);
  // nothing to do with a sale: the whole album still shares one space
  assert.deepEqual(albumTrackAccess([{ kind: 'signedIn' }], products, albumKey, 'rise'), { waysIn: [{ kind: 'signedIn' }], spaceKey: albumKey });
});

test('tracks that share their ways in are never offered a single', () => {
  assert.deepEqual(productsFor(products, 'rise'), [single, album]);
  assert.deepEqual(productsFor(products, 'rise', () => false, true), [album]);
  // one already ticked still shows, so it can be unticked
  assert.deepEqual(productsFor(products, 'rise', product => product === single, true), [album, single]);
});

test('a file too big to close is named before anything uploads', () => {
  assert.equal(closedAlbumProblem([{ name: 'a.wav', size: MAX_AUDIO_BYTES }]), undefined);
  assert.match(closedAlbumProblem([{ name: 'a.wav', size: 1 }, { name: 'b.wav', size: MAX_AUDIO_BYTES + 1 }]) ?? '', /smaller file for b\.wav, or open the album/);
});

test('a saved album upload keeps each track\'s space, and one it can\'t read fails rather than closing it somewhere else', () => {
  const file = { name: 'a.mp3', type: 'audio/mpeg', size: 3, arrayBuffer: async () => new ArrayBuffer(3) };
  const input = { file, title: 'bold', artist: 'a', album: 'youthful academics', waysIn: [receipt(album)], spaceKey: albumKey };
  const slot = JSON.parse(JSON.stringify(queuedUploadDraft(input, owner, 'one', '3222222222222')));
  const plan = readAlbumUploadPlan({ id: 'plan', owner, reservedRkey: albumKey, name: 'youthful academics', slots: [slot] }, owner);
  assert.equal(plan.slots[0].spaceKey, albumKey);
  assert.equal(reattachQueuedUpload(plan.slots[0], file).spaceKey, albumKey);
  assert.throws(() => readQueuedUploadDraft({ ...slot, spaceKey: '../else' }, owner, queuedUploadKey({ owner, id: 'one' })), /could not read/);
});
