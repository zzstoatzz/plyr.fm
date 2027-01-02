import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notificationRows, notificationToast, shortAge, type Notification } from '../src/notifications.ts';

const now = Date.parse('2027-01-02T12:00:00Z');
const made = (who: string, track: string, minutesAgo: number, more: Partial<Notification> = {}): Notification => ({
	uri: `at://did:plc:${who}/like/${track}-${minutesAgo}`, author: { did: `did:plc:${who}`, displayName: who }, reason: 'like',
	subject: { uri: `at://did:plc:me/track/${track}`, title: track }, isRead: false, indexedAt: new Date(now - minutesAgo * 60_000).toISOString(), ...more });

test('likes on one track share a line, but new and read ones never do', () => {
	const rows = notificationRows([made('ana', 'tide', 5), made('bo', 'tide', 60), made('cy', 'dusk', 70), made('di', 'tide', 90, { isRead: true })]);
	assert.deepEqual(rows.map(row => [row.people.map(person => person.displayName).join(), row.tracks[0].title, row.isNew]),
		[['ana,bo', 'tide', true], ['cy', 'dusk', true], ['di', 'tide', false]]);
});

test('likes more than two days apart get their own lines', () => {
	assert.equal(notificationRows([made('ana', 'tide', 0), made('bo', 'tide', 49 * 60)]).length, 2);
});

test('one person liking several tracks in a row is one line; two tracks are not', () => {
	const rows = notificationRows([made('ana', 'a', 1), made('bo', 'a', 2), made('ana', 'b', 3), made('ana', 'c', 4)]);
	assert.deepEqual(rows.map(row => [row.people.length, row.tracks.length]), [[1, 3], [1, 1]]);
	assert.equal(notificationRows([made('ana', 'a', 1), made('ana', 'b', 2)]).length, 2);
});

test('a reason this client does not know is left out', () => {
	assert.equal(notificationRows([made('ana', 'a', 1, { reason: 'later' })]).length, 0);
	assert.equal(notificationToast([made('ana', 'a', 1, { reason: 'later' })], null, now), undefined);
});

test('the toast says who and what, once', () => {
	const say = (items: Notification[], announced: string | null = null) => notificationToast(items, announced, now)?.message;
	assert.equal(say([made('ana', 'tide', 1)]), 'ana liked tide');
	assert.equal(say([made('ana', 'tide', 1), made('bo', 'tide', 2)]), 'ana and 1 other liked tide');
	assert.equal(say([made('ana', 'tide', 1), made('ana', 'dusk', 2)]), 'ana liked 2 of your tracks');
	assert.equal(say([made('ana', 'tide', 1), made('bo', 'dusk', 2), made('cy', 'dusk', 3)]), 'ana and 2 others liked your tracks');
	assert.equal(say([made('ana', 'duet', 1, { reason: 'feature' })]), 'ana featured you on duet');
	assert.equal(say([made('ana', 'duet', 1, { reason: 'feature' }), made('bo', 'tide', 2)]), '2 new notifications');
	assert.equal(say([made('ana', 'tide', 1)], made('ana', 'tide', 1).indexedAt), undefined);
	assert.equal(say([made('ana', 'tide', 1, { isRead: true })]), undefined);
	assert.equal(say([made('ana', 'tide', 8 * 24 * 60)]), undefined, 'old likes are not news');
});

test('a comment keeps its words and moment, a share its app, page and words without the track link', () => {
	const [comment, share, blog, broken] = [
		made('ana', 'tide', 1, { reason: 'comment', text: 'that bass', timestampMs: 52_900 }),
		made('bo', 'tide', 2, { uri: 'at://did:plc:bo/app.bsky.feed.post/3n5icguhyiujh', reason: 'share', app: 'app.bsky', text: 'https://plyr.fm/track/trk_a.b good stuff' }),
		made('cy', 'tide', 3, { uri: 'at://did:plc:cy/site.standard.document/3n5icguhyiujh', reason: 'share', app: 'pub.leaflet', text: 'my year', url: 'javascript:alert(1)' }),
		made('di', 'tide', 4, { reason: 'share' })];
	const rows = notificationRows([comment, share, blog, broken]);
	assert.deepEqual(rows.map(row => [row.reason, row.text, row.moment, row.app?.domain, row.href]), [
		['comment', 'that bass', 52, undefined, undefined],
		['share', 'good stuff', undefined, 'bsky.app', 'https://bsky.app/profile/did:plc:bo/post/3n5icguhyiujh'],
		['share', 'my year', undefined, 'leaflet.pub', undefined]]);
	assert.equal(notificationToast([comment], null, now)?.message, 'ana commented on tide');
	assert.equal(notificationToast([share], null, now)?.message, 'bo shared tide');
	assert.equal(notificationToast([comment, share], null, now)?.message, '2 new notifications');
});

test('ages', () => {
	const at = (minutes: number) => shortAge(new Date(now - minutes * 60_000).toISOString(), now);
	assert.deepEqual([at(0), at(5), at(125), at(3 * 1440), at(8 * 1440)], ['now', '5m', '2h', '3d', undefined]);
});
