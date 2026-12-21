import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boughtLine, buyerName, storeCheckout } from '../src/track-buyers.ts';
import { BAZAAR_RECEIPT } from '../src/access/providers.ts';

const good = 'at://did:plc:artist/diamonds.whereditgo.bazaar.catalog.item/3rise';

test('a receipt rule names the store page to buy it on', () => {
  assert.deepEqual(storeCheckout([{ format: BAZAAR_RECEIPT, issuer: 'did:web:bazaar.whereditgo.diamonds', good }]),
    { url: 'https://bazaar.whereditgo.diamonds/item/3rise', store: 'bazaar' });
  // a rule written before 2026-12-10 carries the store id
  assert.equal(storeCheckout([{ format: 'bazaar', issuer: 'did:web:bazaar.whereditgo.diamonds', good }])?.store, 'bazaar');
  assert.equal(storeCheckout([{ format: 'com.example.receipt', issuer: 'did:web:shop.example', good }]), undefined);
  assert.equal(storeCheckout([]), undefined);
});

test('buyers read by count and name', () => {
  assert.equal(boughtLine(1), '1 bought this');
  assert.equal(boughtLine(100), '100+ bought this');
  assert.equal(buyerName({ did: 'did:plc:a', profile: { handle: 'a.example', display_name: 'A' } }), 'A');
  assert.equal(buyerName({ did: 'did:plc:a', profile: { handle: 'a.example', display_name: '' } }), 'a.example');
  assert.equal(buyerName({ did: 'did:plc:a', profile: null }), 'a listener');
});
