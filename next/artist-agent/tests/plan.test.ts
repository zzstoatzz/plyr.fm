import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../../core/src/api.ts';
import type { Policy } from '../../core/src/access/policy.ts';
import type { StoreProduct } from '../../core/src/access/providers.ts';
import { describeChange, findProduct, findTrack, parseArgs, readTarget, trackSingle, UsageError } from '../src/plan.ts';

const did = 'did:plc:artist';
const track = (rkey: string, title: string, space?: string): Track => ({
  object: 'track', id: `trk_${rkey}`, record: { uri: `at://${did}/fm.plyr.track/${rkey}`, cid: 'c', revision: null, collection: 'fm.plyr.track', rkey },
  metadata: { title, description: null, album: null, duration_seconds: 1, created_at: '' },
  artist: { did, profile: { handle: 'a.test', display_name: 'a', avatar_url: null } }, media: {},
  access: { visibility: space ? 'supporters' : 'public', space_uri: space ?? null }, metrics: { play_count: 0, like_count: 0 },
});
const single = (rkey: string, title: string, soldAlone: boolean, partOf = ['RX TAPES']): StoreProduct => ({ provider: 'bazaar', format: 'diamonds.whereditgo.bazaar.purchase.receipt', issuer: 'did:web:bazaar.whereditgo.diamonds', good: `at://did:plc:shop/diamonds.whereditgo.bazaar.catalog.item/${rkey}`, kind: 'single', title, files: 1, partOf, soldAlone, forSale: true, ...(soldAlone ? { price: { amount: 200, currency: 'USD' } } : {}) });
const product: StoreProduct = { provider: 'bazaar', format: 'diamonds.whereditgo.bazaar.purchase.receipt', issuer: 'did:web:bazaar.whereditgo.diamonds', good: 'at://did:plc:shop/diamonds.whereditgo.bazaar.catalog.product/x1', kind: 'bundle', title: 'RX TAPES', files: 3, contents: ['rise', 'deep cut'], price: { amount: 500, currency: 'USD' }, forSale: true };

test('flags repeat and take values', () => {
  const { positional, flags } = parseArgs(['song', 'people', '--bought', 'RX TAPES', '--bought=b', '--signed-in', '--confirm']);
  assert.deepEqual(positional, ['song', 'people']);
  assert.deepEqual(flags.bought, ['RX TAPES', 'b']);
  assert.ok(flags['signed-in'] && flags.confirm);
  assert.throws(() => parseArgs(['--bought']), UsageError);
});

test('tracks are found by id or exact title, never a guess', () => {
  const tracks = [track('a1', 'Song'), track('b2', 'Other'), track('c3', 'Twin'), track('d4', 'twin')];
  assert.equal(findTrack(tracks, 'a1').metadata.title, 'Song');
  assert.equal(findTrack(tracks, 'song').record.rkey, 'a1');
  assert.throws(() => findTrack(tracks, 'Twin'), /2 tracks/);
  assert.throws(() => findTrack(tracks, 'Son'), /no track/);
});

test('products are found by title or address', () => {
  assert.equal(findProduct([product], 'rx tapes'), product);
  assert.equal(findProduct([product], product.good), product);
  assert.throws(() => findProduct([product], 'RX'), /nothing called "RX"/);
  // a one-track release and its track share a title: the track covers both
  const bold = { ...product, good: 'at://did:plc:shop/diamonds.whereditgo.bazaar.catalog.product/b', title: 'bold', files: 1 };
  const boldTrack = single('bt', 'bold', false, ['bold']);
  assert.equal(findProduct([bold, boldTrack], 'bold'), boldTrack);
  assert.throws(() => findProduct([bold, single('other', 'bold', true, [])], 'bold'), /more than one/);
});

test('people needs a way in; everyone takes none', () => {
  assert.throws(() => readTarget(['people'], {}, [product], []), /at least one way in/);
  assert.throws(() => readTarget(['everyone'], { 'signed-in': [''] }, [], []), UsageError);
  assert.throws(() => readTarget(['only-you'], {}, [], []), /plyr.fm itself/);
  const target = readTarget(['people'], { bought: ['RX TAPES'], 'signed-in': [''] }, [product], []);
  assert.deepEqual(target.rules, [{ kind: 'receipt', format: product.format, issuer: product.issuer, good: product.good }, { kind: 'signedIn' }]);
});

test('the dry run says what moves, and nothing when nothing would', () => {
  const open = track('a1', 'Song');
  const change = describeChange(open, [], readTarget(['people'], { bought: ['RX TAPES'] }, [product], []), [product]);
  assert.ok(change.changes);
  assert.match(change.lines.join('\n'), /now: {3}everyone/);
  assert.match(change.lines.join('\n'), /people who bought "RX TAPES" on bazaar \(\$5\.00\)/);
  const space = `at://${did}/space/fm.plyr.next.audio/a1`;
  const closed = track('a1', 'Song', space);
  const policy: Policy = { uri: `at://${did}/fm.plyr.policy/p`, cid: 'c', rkey: 'p', spaces: [space], rule: { kind: 'receipt', format: product.format, issuer: product.issuer, good: product.good } };
  assert.equal(describeChange(closed, [policy], readTarget(['people'], { bought: ['RX TAPES'] }, [product], []), [product]).changes, false);
  assert.equal(describeChange(closed, [policy], readTarget(['everyone'], {}, [], []), [product]).changes, true);
});

test('--bought-track names each track’s own single, and a release-only pick of a track sold alone is called out', () => {
  const rise = single('r1', 'rise', true);
  const deep = single('d1', 'deep cut', false);
  const products = [product, rise, deep];
  assert.equal(trackSingle(products, 'Rise'), rise);
  assert.throws(() => trackSingle(products, 'missing'), /no track called "missing"/);
  const target = readTarget(['people'], { 'bought-track': [''], bought: ['rise'] }, products, [], 'rise');
  assert.deepEqual(target.rules, [{ kind: 'receipt', format: rise.format, issuer: rise.issuer, good: rise.good }]);
  const text = describeChange(track('a1', 'rise'), [], target, products).lines.join('\n');
  assert.match(text, /people who bought "rise" on bazaar \(\$2\.00\), alone or with "RX TAPES"/);
  assert.doesNotMatch(text, /heads up/);
  const albumOnly = describeChange(track('a1', 'rise'), [], readTarget(['people'], { bought: ['RX TAPES'] }, products, []), products).lines.join('\n');
  assert.match(albumOnly, /heads up: "rise" is also sold alone \(\$2\)\. pick it instead/);
  // only inside the release: the release is the whole story
  assert.doesNotMatch(describeChange(track('d1', 'deep cut'), [], readTarget(['people'], { bought: ['RX TAPES'] }, products, []), products).lines.join('\n'), /heads up/);
});

test('a store rule saved in the older form is rewritten, and the dry run says so', () => {
  const space = `at://${did}/space/fm.plyr.next.audio/a1`;
  const closed = track('a1', 'RX song', space);
  const rule = { kind: 'receipt' as const, format: product.format, issuer: product.issuer, good: product.good };
  const old: Policy = { uri: `at://${did}/fm.plyr.policy/p`, cid: 'c', rkey: 'p', spaces: [space], rule: { ...rule, legacy: true } };
  const change = describeChange(closed, [old], readTarget(['people'], { bought: ['RX TAPES'] }, [product], []), [product]);
  assert.ok(change.changes);
  assert.match(change.lines.join('\n'), /older form/);
  assert.equal(describeChange(closed, [{ ...old, rule }], readTarget(['people'], { bought: ['RX TAPES'] }, [product], []), [product]).changes, false);
});
