import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../../core/src/api.ts';
import type { Policy } from '../../core/src/access/policy.ts';
import type { StoreProduct } from '../../core/src/access/providers.ts';
import { describeChange, findProduct, findTrack, parseArgs, readTarget, UsageError } from '../src/plan.ts';

const did = 'did:plc:artist';
const track = (rkey: string, title: string, space?: string): Track => ({
  object: 'track', id: `trk_${rkey}`, record: { uri: `at://${did}/fm.plyr.track/${rkey}`, cid: 'c', revision: null, collection: 'fm.plyr.track', rkey },
  metadata: { title, description: null, album: null, duration_seconds: 1, created_at: '' },
  artist: { did, profile: { handle: 'a.test', display_name: 'a', avatar_url: null } }, media: {},
  access: { visibility: space ? 'supporters' : 'public', space_uri: space ?? null }, metrics: { play_count: 0, like_count: 0 },
});
const product: StoreProduct = { provider: 'bazaar', storefront: 'did:web:bazaar.whereditgo.diamonds', product: 'at://did:plc:shop/diamonds.whereditgo.bazaar.catalog.product/x1', title: 'RX TAPES', files: 3, price: { amount: 500, currency: 'USD' }, forSale: true };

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
  assert.equal(findProduct([product], product.product), product);
  assert.throws(() => findProduct([product], 'RX'), /no product/);
});

test('people needs a way in; everyone takes none', () => {
  assert.throws(() => readTarget(['people'], {}, [product], []), /at least one way in/);
  assert.throws(() => readTarget(['everyone'], { 'signed-in': [''] }, [], []), UsageError);
  assert.throws(() => readTarget(['only-you'], {}, [], []), /plyr.fm itself/);
  const target = readTarget(['people'], { bought: ['RX TAPES'], 'signed-in': [''] }, [product], []);
  assert.deepEqual(target.rules, [{ kind: 'receipt', provider: 'bazaar', storefront: product.storefront, product: product.product }, { kind: 'signedIn' }]);
});

test('the dry run says what moves, and nothing when nothing would', () => {
  const open = track('a1', 'Song');
  const change = describeChange(open, [], readTarget(['people'], { bought: ['RX TAPES'] }, [product], []), [product]);
  assert.ok(change.changes);
  assert.match(change.lines.join('\n'), /now: {3}everyone/);
  assert.match(change.lines.join('\n'), /people who bought "RX TAPES" on bazaar \(\$5\.00\)/);
  const space = `at://${did}/space/fm.plyr.next.audio/a1`;
  const closed = track('a1', 'Song', space);
  const policy: Policy = { uri: `at://${did}/fm.plyr.policy/p`, cid: 'c', rkey: 'p', spaces: [space], rule: { kind: 'receipt', provider: 'bazaar', storefront: product.storefront, product: product.product } };
  assert.equal(describeChange(closed, [policy], readTarget(['people'], { bought: ['RX TAPES'] }, [product], []), [product]).changes, false);
  assert.equal(describeChange(closed, [policy], readTarget(['everyone'], {}, [], []), [product]).changes, true);
});
