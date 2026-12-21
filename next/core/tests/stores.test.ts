import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHOICES, audienceOf, chosen, lastChoice, withAudience } from '../src/access/audience.ts';
import { formatPrice } from '../src/access/policy.ts';
import { BAZAAR_RECEIPT, BAZAAR_STOREFRONT, bazaarItemUrl, bazaarProducts, openProviders, receiptProvider, webStorefront } from '../src/access/providers.ts';
import { findStorefront, titleKey, productDetail, productLine, productsFor, readStores, singleInstead, singleInsteadLine, storeProducts, withStore, withoutStore } from '../src/access/stores.ts';
import { accessFromRules, accessProblem, accessRules, accessSummary, onlyYou, readAccessDraft, setBuying, setReceipt, setWay, type AccessDraft } from '../src/publishing/upload-access.ts';

const SHOP = 'did:plc:t44345nyd7jmxfs5hxs4doch';
const product = (rkey: string) => `at://${SHOP}/diamonds.whereditgo.bazaar.catalog.product/${rkey}`;
const item = (rkey: string) => `at://${SHOP}/diamonds.whereditgo.bazaar.catalog.item/${rkey}`;
const listing = (rkey: string) => `at://${SHOP}/diamonds.whereditgo.bazaar.catalog.listing/${rkey}`;

// shapes from whereditgo.diamonds' real catalog (RX TAPES is $5, five files)
const products = [
  { uri: product('3mvencome4c2d'), value: { $type: 'diamonds.whereditgo.bazaar.catalog.product', title: 'RX TAPES', items: [1, 2, 3, 4, 5].map(n => ({ uri: item(`rx${n}`), cid: 'bafy' })), merchantDid: SHOP } },
  { uri: product('3mvenhhffde2d'), value: { $type: 'diamonds.whereditgo.bazaar.catalog.product', title: 'bike lane', items: [{ uri: item('b1'), cid: 'bafy' }] } },
  { uri: product('3paused'), value: { title: 'old tape', items: [] } },
  { uri: product('3untitled'), value: { items: [] } },
  { uri: `at://did:plc:someone-else/diamonds.whereditgo.bazaar.catalog.product/3x`, value: { title: 'not this shop' } },
];
const listings = [
  { uri: listing('3mvenn2vrmn2i'), value: { item: { uri: product('3mvencome4c2d'), cid: 'bafy' }, price: { amount: 500, currency: 'USD' }, status: 'active', createdAt: '2026-09-13T03:27:34.728Z' } },
  // a per-track listing under the album's: not the product's price
  { uri: listing('3mvennhsjv22b'), value: { item: { uri: item('rx2'), cid: 'bafy' }, price: { amount: 200, currency: 'USD' }, status: 'active', parentListing: listing('3mvenn2vrmn2i') } },
  { uri: listing('3bike-old'), value: { item: { uri: product('3mvenhhffde2d') }, price: { amount: 100, currency: 'USD' }, status: 'paused', createdAt: '2026-09-14T00:00:00Z' } },
  { uri: listing('3bike'), value: { item: { uri: product('3mvenhhffde2d') }, price: { amount: 300, currency: 'USD' }, status: 'active', createdAt: '2026-09-13T03:28:22.731Z' } },
  { uri: listing('3old'), value: { item: { uri: product('3paused') }, price: { amount: 100, currency: 'USD' }, status: 'paused' } },
];

test('a bazaar shop lists its products, priced from their own active listing, for sale first', () => {
  const found = bazaarProducts(SHOP, products, listings);
  assert.deepEqual(found.map(p => [p.title, p.files, p.price?.amount, p.forSale]), [
    ['bike lane', 1, 300, true],
    ['RX TAPES', 5, 500, true],
    ['old tape', 0, 100, false],
  ]);
  assert.ok(found.every(p => p.provider === 'bazaar' && p.format === BAZAAR_RECEIPT && p.issuer === BAZAAR_STOREFRONT));
  assert.equal(productLine(found[1], formatPrice), '$5');
  assert.equal(productLine(found[2], formatPrice), 'not for sale');
});

// whereditgo.diamonds' real catalog, 2026-12-10: bike lane ($3) holds rise and
// what set you on, each also sold alone for $2 under the album's listing
const bike = {
  products: [{ uri: product('3mvenhhffde2d'), value: { title: 'bike lane', items: [{ uri: item('3mveni3zmbw2e'), cid: 'bafy' }, { uri: item('3mveni476th2k'), cid: 'bafy' }] } },
    { uri: product('3mvenflkylm2d'), value: { title: 'bold', items: [{ uri: item('3mveng27d2a22'), cid: 'bafy' }] } }],
  items: [{ uri: item('3mveni3zmbw2e'), value: { title: 'rise', format: 'wav' } }, { uri: item('3mveni476th2k'), value: { title: 'what set you on' } },
    { uri: item('3mveng27d2a22'), value: { title: 'bold' } }, { uri: item('3loose'), value: { title: 'never listed' } }],
  listings: [
    { uri: listing('3mvenoikvlt2c'), value: { item: { uri: product('3mvenhhffde2d') }, price: { amount: 300, currency: 'USD' }, status: 'active' } },
    { uri: listing('3mvenoiypnh2d'), value: { item: { uri: item('3mveni3zmbw2e') }, price: { amount: 200, currency: 'USD' }, status: 'active', parentListing: listing('3mvenoikvlt2c') } },
    { uri: listing('3mvennzr5lc2b'), value: { item: { uri: product('3mvenflkylm2d') }, price: { amount: 100, currency: 'USD' }, status: 'active' } },
  ],
};

test('a shop lists its singles too: sold alone, or only inside a bundle, with what each bundle holds', () => {
  const found = bazaarProducts(SHOP, bike.products, bike.listings, bike.items);
  assert.deepEqual(found.map(p => [p.kind, p.title, p.price?.amount, p.forSale, productDetail(p)]), [
    ['bundle', 'bike lane', 300, true, '2 files: rise, what set you on'],
    ['bundle', 'bold', 100, true, '1 file: bold'],
    ['single', 'bold', undefined, true, 'comes with bold'],
    ['single', 'rise', 200, true, 'sold alone · also in bike lane'],
    ['single', 'what set you on', undefined, true, 'comes with bike lane'],
  ]);
  assert.equal(bazaarItemUrl(BAZAAR_STOREFRONT, item('3mveni3zmbw2e')), 'https://bazaar.whereditgo.diamonds/item/3mveni3zmbw2e');
});

test('for a track, its own single comes first and a bundle-only pick of a track sold alone is caught', () => {
  const found = bazaarProducts(SHOP, bike.products, bike.listings, bike.items);
  assert.deepEqual(productsFor(found, ' Rise ').map(p => `${p.kind} ${p.title}`), ['single rise', 'bundle bike lane', 'bundle bold']);
  assert.deepEqual(productsFor(found, 'rise', p => p.title === 'what set you on').map(p => p.title), ['rise', 'bike lane', 'bold', 'what set you on']);
  const album = found.filter(p => p.title === 'bike lane');
  const caught = singleInstead(found, album, 'rise');
  assert.equal(caught?.single.title, 'rise');
  assert.equal(singleInsteadLine(caught!, formatPrice), '"rise" is also sold alone ($2). pick it instead: people who bought it alone or with bike lane both get in.');
  // not sold alone, already picked, or a different track: nothing to say
  assert.equal(singleInstead(found, album, 'what set you on'), undefined);
  assert.equal(singleInstead(found, [...album, found.find(p => p.title === 'rise')!], 'rise'), undefined);
  assert.equal(singleInstead(found, album, 'bold'), undefined);
});

test('products come only from stores the server says count for this artist', async () => {
  const list = async (_repo: string, collection: string) => ({ records: collection.endsWith('.product') ? products : listings });
  const stores = [{ provider: 'bazaar', shop: SHOP }];
  assert.equal((await storeProducts(stores, ['bazaar'], list)).length, 3);
  assert.deepEqual(await storeProducts(stores, [], list), []);
  assert.deepEqual(await storeProducts(stores, undefined, list), []);
  assert.deepEqual(openProviders(['bazaar', 'unknown']).map(p => p.id), ['bazaar']);
  assert.ok(receiptProvider('bazaar'));
});

test("a self-hosted bazaar shop's products are signed for by its own storefront, not whereditgo.diamonds'", async () => {
  const list = async (_repo: string, collection: string) => ({ records: collection.endsWith('.product') ? products : listings });
  const own = await storeProducts([{ provider: 'bazaar', shop: SHOP, storefront: 'did:web:shop.example' }], ['bazaar'], list);
  assert.ok(own.length && own.every(p => p.issuer === 'did:web:shop.example'));
  assert.equal(receiptProvider('bazaar')?.checkoutUrl({ kind: 'receipt', format: BAZAAR_RECEIPT, issuer: own[0].issuer, good: own[0].good }), `https://shop.example/item/${own[0].good.split('/').pop()}`);
  // saved before stores carried a storefront: whereditgo.diamonds' own shop
  const saved = await storeProducts([{ provider: 'bazaar', shop: SHOP }], ['bazaar'], list);
  assert.ok(saved.every(p => p.issuer === BAZAAR_STOREFRONT));
});

test('a bazaar address is checked when it is entered, and a wrong one says what is wrong', async () => {
  const bazaar = receiptProvider('bazaar')!;
  const asked: string[] = [];
  const answer = (result: 'store' | 'not_a_store' | 'unreachable_address') => async (provider: string, did: string) => { asked.push(`${provider} ${did}`); return result; };
  assert.equal(await findStorefront(bazaar, 'https://Shop.Example.com/', answer('store')), 'did:web:shop.example.com');
  assert.deepEqual(asked, ['bazaar did:web:shop.example.com']);
  await assert.rejects(findStorefront(bazaar, 'shop.exmaple.com', answer('not_a_store')), /shop\.exmaple\.com isn't a bazaar store/);
  await assert.rejects(findStorefront(bazaar, 'shop.example.com', answer('unreachable_address')), /couldn't reach shop\.example\.com/);
  await assert.rejects(findStorefront(bazaar, 'not an address', answer('store')), /isn't a web address/);
  assert.equal(asked.length, 3);
  // a store with no storefront of its own asks nothing
  assert.equal(await findStorefront({ ...bazaar, storefront: undefined }, '', answer('not_a_store')), undefined);
});

test('a storefront web address becomes its did:web however it is typed', () => {
  for (const typed of ['shop.example.com', ' https://Shop.Example.com/ ', 'did:web:shop.example.com']) assert.equal(webStorefront(typed), 'did:web:shop.example.com');
  for (const typed of ['', 'localhost', 'shop example.com', 'https://shop.example.com/item/3x', '-bad.example']) assert.equal(webStorefront(typed), undefined);
});

test('the stores setting keeps only known stores and real accounts, one shop per store', () => {
  assert.deepEqual(readStores({ stores: [{ provider: 'bazaar', shop: SHOP }, { provider: 'nope', shop: SHOP }, { provider: 'bazaar', shop: 'whereditgo.diamonds' }] }), [{ provider: 'bazaar', shop: SHOP }]);
  assert.deepEqual(readStores({}), []);
  assert.deepEqual(readStores({ stores: [{ provider: 'bazaar', shop: SHOP, storefront: 'did:web:shop.example' }] }), [{ provider: 'bazaar', shop: SHOP, storefront: 'did:web:shop.example' }]);
  assert.deepEqual(readStores({ stores: [{ provider: 'bazaar', shop: SHOP, storefront: 'shop.example' }] }), [{ provider: 'bazaar', shop: SHOP }]);
  const one = withStore([], { provider: 'bazaar', shop: SHOP });
  assert.deepEqual(withStore(one, { provider: 'bazaar', shop: 'did:plc:label' }), [{ provider: 'bazaar', shop: 'did:plc:label' }]);
  assert.deepEqual(withoutStore(one, 'bazaar'), []);
});

const rx = { format: BAZAAR_RECEIPT, issuer: BAZAAR_STOREFRONT, good: product('3mvencome4c2d') };

test('people who bought it is one tick, and asks where before it can save', () => {
  let access: AccessDraft = withAudience({ closed: false, ways: [] }, 'supporters');
  access = setBuying(access, true);
  assert.equal(chosen(access, 'bought'), true);
  assert.equal(accessProblem(access), 'pick where people buy it.');
  access = setReceipt(access, rx, true);
  assert.equal(accessProblem(access), undefined);
  access = setWay(access, 'supporter', false);
  assert.equal(lastChoice(access, 'bought'), true);
  assert.equal(audienceOf(access), 'supporters');
  assert.equal(onlyYou(access), false);
  assert.deepEqual(accessSummary(access), { label: 'people you choose', detail: 'bought in your store' });
  // unticking drops every place to buy it
  const cleared = setBuying(setWay(access, 'purchase', true), false);
  assert.deepEqual(cleared.ways, []);
  assert.equal(chosen(cleared, 'bought'), false);
});

test('a ticked product writes the receipt rule it names, and comes back ticked', async () => {
  const access = setReceipt(setReceipt({ closed: true, ways: [{ kind: 'supporter' }] }, rx, true), { ...rx, good: product('3other') }, true);
  const rules = await accessRules(access, async handle => handle);
  assert.deepEqual(rules.filter(rule => rule.kind === 'receipt').map(rule => rule.kind === 'receipt' && rule.good), [rx.good, product('3other')]);
  assert.deepEqual(accessFromRules(rules).ways, access.ways);
  assert.deepEqual(setReceipt(access, rx, false).ways.filter(way => way.kind === 'receipt').length, 1);
  assert.deepEqual(readAccessDraft(JSON.parse(JSON.stringify(access))), access);
  // a draft queued before 2026-12-10 comes back in the current shape
  const queued = { closed: true, ways: [{ kind: 'receipt', provider: 'bazaar', storefront: rx.issuer, product: rx.good }] };
  assert.deepEqual(readAccessDraft(queued).ways, [{ kind: 'receipt', ...rx }]);
});

test('switching to people you choose keeps what was ticked; switching away and back starts with supporters', () => {
  const access = setReceipt({ closed: true, ways: [] }, rx, true);
  assert.equal(withAudience(access, 'supporters'), access);
  assert.deepEqual(withAudience(withAudience(access, 'only-you'), 'supporters').ways, [{ kind: 'supporter' }]);
  assert.deepEqual(CHOICES.map(choice => choice.title), ['people who bought it', 'people who support you', 'anyone signed in', 'people you name']);
});

test('a bazaar product or single opens on its storefront item page; anything else has no buy page', () => {
  assert.equal(bazaarItemUrl(BAZAAR_STOREFRONT, product('3mvencome4c2d')), 'https://bazaar.whereditgo.diamonds/item/3mvencome4c2d');
  assert.equal(receiptProvider('bazaar')?.checkoutUrl({ kind: 'receipt', ...rx }), 'https://bazaar.whereditgo.diamonds/item/3mvencome4c2d');
  assert.equal(bazaarItemUrl('did:plc:abc', product('3x')), undefined);
  assert.equal(bazaarItemUrl('did:web:evil.example/x', product('3x')), undefined);
  assert.equal(bazaarItemUrl(BAZAAR_STOREFRONT, item('3x')), 'https://bazaar.whereditgo.diamonds/item/3x');
  assert.equal(bazaarItemUrl(BAZAAR_STOREFRONT, listing('3x')), undefined);
  assert.equal(bazaarItemUrl(BAZAAR_STOREFRONT, `${product('3x')}?go=1`), undefined);
});

test('a track matches its store title through credits and punctuation, not through other words', () => {
  // whereditgo.diamonds' plyr.fm titles against its bazaar titles, 2026-12-10
  assert.equal(titleKey("i'm on fire - live ft. Woot Noot, Alexander Souris"), titleKey("I'm on fire ( live )"));
  assert.equal(titleKey('polymath on parade ft. celerlogica'), titleKey('polymath on parade'));
  assert.equal(titleKey('city of the stick up (feat. mae)'), titleKey('city of the stick up'));
  assert.notEqual(titleKey('rise again'), titleKey('rise'));
  assert.notEqual(titleKey('after'), titleKey('aft'));
});
