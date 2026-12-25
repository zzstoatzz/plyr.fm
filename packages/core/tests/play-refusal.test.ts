import assert from 'node:assert/strict';
import test from 'node:test';
import { ListenBlocked } from '../src/listen-blocked.ts';
import { buyWay, playRefusal, refusalWays } from '../src/access/play-refusal.ts';
import type { WayIn } from '../src/access/ways-in.ts';

const way = (kind: WayIn['kind'], url?: string): WayIn => ({ key: kind, kind, title: kind, detail: '', ...(url ? { url, action: 'buy' } : {}) });

test('a refused play offers to buy from a store whose receipt opens it here', () => {
  const denied = new ListenBlocked('no-access').message;
  const ways = [way('buy', 'https://shop.example/link'), way('support', 'https://ko-fi.com/x'), way('receipt', 'https://bazaar.example/item/1')];
  assert.deepEqual(buyWay(ways)?.url, 'https://bazaar.example/item/1');
  const refusal = playRefusal(denied, 'incognitothief', ways);
  assert.equal(refusal.type, 'info');
  assert.deepEqual(refusal.action, { kind: 'buy', label: 'buy it', url: 'https://bazaar.example/item/1' });
  assert.equal(refusal.message, 'incognitothief shares this one with some people');
  assert.ok(refusal.message.split(' ').length <= 10);
  // a plain buy link never unlocks the track, so the toast leads to the page that says so instead
  assert.equal(playRefusal(denied, 'x', [way('buy', 'https://shop.example/link')]).action?.kind, 'ways-in');
});

test('with nothing to buy, or before the ways in are known, it leads to them', () => {
  const denied = new ListenBlocked('no-access').message;
  assert.equal(playRefusal(denied, 'x').action?.kind, 'ways-in');
  assert.equal(playRefusal(denied, 'x', [way('members'), way('receipt')]).action?.kind, 'ways-in');
});

test('sign-in blocks say so once, the action carries the words', () => {
  const signIn = playRefusal(new ListenBlocked('sign-in').message, 'x');
  assert.equal(signIn.action?.kind, 'sign-in');
  assert.doesNotMatch(signIn.message, /sign in/);
  const sold = playRefusal(new ListenBlocked('sign-in').message, 'incognitothief', [way('receipt', 'https://bazaar.example/item/1')]);
  assert.equal(sold.message, 'incognitothief sells this one. sign in if you own it');
  assert.equal(sold.action?.kind, 'buy');
  // a plain buy link doesn't open it, so signing in is still the thing to do
  assert.equal(playRefusal(new ListenBlocked('sign-in').message, 'x', [way('buy', 'https://shop.example/link')]).action?.kind, 'sign-in');
  const reconnect = playRefusal(new ListenBlocked('reconnect').message, 'x');
  assert.equal(reconnect.action?.label, 'sign in again');
  assert.doesNotMatch(reconnect.message, /sign in/);
  const host = playRefusal(new ListenBlocked('unsupported-host').message, 'x');
  assert.equal(host.action, undefined);
  assert.ok(host.message.split(' ').length <= 10);
});

test('a damaged file says so, with nothing for the listener to do', () => {
  assert.deepEqual(playRefusal(new ListenBlocked('damaged').message, 'x'), { message: 'this track’s file is damaged', type: 'error' });
});

test('any other failure is an error that says what happened', () => {
  assert.deepEqual(playRefusal('could not load this audio', 'x'), { message: 'could not load this audio', type: 'error' });
});

test('the ways come from the artist, the album and the rules, and a failed read only drops that part', async () => {
  const track = { artist: { did: 'did:plc:a' }, record: { uri: 'at://did:plc:a/fm.plyr.track/1' } } as never;
  const space = 'at://did:plc:a/space/fm.plyr.next.audio/buyers';
  const ways = await refusalWays(track, {
    space,
    artist: async () => ({ offers: [], support_url: null }) as never,
    album: async () => { throw new Error('offline'); },
    policies: async () => [{ rule: { kind: 'receipt', format: 'x.receipt', issuer: 'did:web:shop.example', good: 'at://did:plc:a/fm.plyr.track/1' } }] as never,
    viewer: 'did:plc:me',
    artistName: 'a'
  });
  assert.ok(ways.some(way => way.kind === 'receipt'));
  assert.deepEqual(await refusalWays(track, { space: undefined, artist: async () => undefined, album: async () => null, policies: async () => [], viewer: undefined, artistName: 'a' }), []);
});
