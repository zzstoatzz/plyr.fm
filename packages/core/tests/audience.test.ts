import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audienceOf, chosen, keepWays, lastChoice, pickAlone, pickChoice } from '../src/access/audience.ts';
import type { StoreProduct } from '../src/access/providers.ts';
import { OPEN, setReceipt, type AccessDraft } from '../src/publishing/upload-access.ts';

const store = { provider: 'bazaar', format: 'diamonds.whereditgo.bazaar.receipt', issuer: 'did:web:shop.example', kind: 'bundle', files: 3 } as const;
const album: StoreProduct = { ...store, good: 'at://did:plc:shop/catalog.product/album', title: 'Quiet Rooms', forSale: true };
const other: StoreProduct = { ...store, good: 'at://did:plc:shop/catalog.product/other', title: 'loud halls', forSale: true };
const offered = [other, album];
const none = { kept: [], offered, title: 'quiet rooms' };

test('picking someone closes the track to just them, and more can be added', () => {
  const supporters = pickChoice(OPEN, 'supporter', true, none);
  assert.deepEqual(supporters, { closed: true, ways: [{ kind: 'supporter' }] });
  const both = pickChoice(supporters, 'signedIn', true, none);
  assert.deepEqual(both.ways.map(way => way.kind).sort(), ['signedIn', 'supporter']);
  assert.equal(lastChoice(both, 'supporter'), false);
  assert.equal(lastChoice(pickChoice(both, 'signedIn', false, none), 'supporter'), true);
  assert.equal(audienceOf(pickChoice(pickAlone('only-you'), 'signedIn', true, none)), 'supporters');
});

test('people who bought it starts with what the store sells under the same name', () => {
  assert.deepEqual(pickChoice(OPEN, 'bought', true, none), setReceipt({ closed: true, ways: [] }, album, true));
  const unknown = pickChoice(OPEN, 'bought', true, { ...none, title: 'something else' });
  assert.deepEqual(unknown.ways, []);
  assert.equal(chosen(unknown, 'bought'), true);
  assert.deepEqual(pickChoice(OPEN, 'bought', true, { ...none, offered: [{ ...album, forSale: false }] }).ways, []);
});

test('leaving a choice and coming back keeps what was picked and typed under it', () => {
  const named: AccessDraft = { closed: true, ways: [{ kind: 'members', people: 'luna.example' }] };
  const mixed = setReceipt(named, other, true);
  const kept = keepWays([], mixed);
  assert.equal(audienceOf(pickAlone('everyone')), 'everyone');
  const back = pickChoice(pickAlone('everyone'), 'members', true, { ...none, kept });
  assert.deepEqual(back.ways, [{ kind: 'members', people: 'luna.example' }]);
  // their own pick comes back, not the one matched by name
  const bought = pickChoice(back, 'bought', true, { ...none, kept: keepWays(kept, back) });
  assert.deepEqual(bought.ways.filter(way => way.kind === 'receipt').map(way => way.good), [other.good]);
});
