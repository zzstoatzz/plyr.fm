import type { Page } from './api.ts';
import { shortDate } from './dates.ts';
import { countLabel, hasRecordPages, recordPage, type MentionPart } from './track-mentions.ts';

/** One page of `getTrackMentionRecords`. */
export type MentionRecords = { total: number; data: { uri: string; count: number; /** a blog post's */ title?: string; url?: string }[]; cursor?: string };

/**
 * A row in the list behind "129 plays on teal.fm". Records with pages of their own are a row each and link there;
 * the rest are a row per person, since one listener can be most of a track's plays, and lead to them on plyr.fm.
 */
export type MentionRow = { key: string; did: string; name: string; handle?: string; avatar?: string; detail: string; date: string; href?: string };

type Read = (collections: string[], group: 'record' | 'account', cursor?: string, app?: string) => Promise<MentionRecords>;
type Person = { name: string; handle?: string; avatar?: string };

const POST = 'app.bsky.feed.post';
/** standard.site's blog post, which many apps write and which says where its page is */
const DOCUMENT = 'site.standard.document';
/** the most getPosts and getProfiles take at once */
export const MENTION_PAGE = 25;

export async function mentionRows(part: MentionPart, read: Read, cursor?: string, request: typeof fetch = fetch): Promise<Page<MentionRow>> {
	const linked = part.collections.every(collection => collection === DOCUMENT || hasRecordPages(collection));
	const found = await read(part.collections, linked ? 'record' : 'account', cursor, part.app);
	const uris = found.data.map(item => item.uri);
	const posts = part.collections.every(collection => collection === POST) ? await readPosts(uris, request) : null;
	const people = posts ? null : await readPeople(uris.map(didOf), request);
	const data = found.data.flatMap(({ uri, count, title, url }): MentionRow[] => {
		const did = didOf(uri);
		const post = posts?.get(uri);
		// bluesky answered without it: deleted, or its account is gone
		if (posts && !post) return [];
		const person = post ?? people?.get(did) ?? { name: 'someone' };
		const at = recordTime(uri);
		const handle = person.handle ? `@${person.handle}` : '';
		return [{ key: uri, did, name: person.name, handle: person.handle, avatar: person.avatar,
			detail: linked ? post?.text || title || handle : countLabel(count, part.noun), date: at ? shortDate(at) : '',
			...(linked ? { href: recordPage(uri) ?? (url?.startsWith('https://') ? url : undefined) } : {}) }];
	});
	return { object: 'list', data, has_more: !!found.cursor, next_cursor: found.cursor ?? null };
}

function didOf(uri: string) {
	return uri.split('/')[2] ?? '';
}

/** When a record was made, from its key; null when the key isn't a timestamp. */
export function recordTime(uri: string, now = Date.now()): number | null {
	const key = uri.split('/')[4] ?? '';
	if (!/^[2-7a-j][2-7a-z]{12}$/.test(key)) return null;
	let micros = 0;
	// the last two characters tell apart clocks, not times
	for (const char of key.slice(0, 11)) micros = micros * 32 + '234567abcdefghijklmnopqrstuvwxyz'.indexOf(char);
	const at = Math.floor(micros / 1000);
	return at > Date.UTC(2022, 0) && at < now + 86_400_000 ? at : null;
}

async function ask(method: string, name: string, values: string[], request: typeof fetch): Promise<unknown> {
	const url = new URL(`https://public.api.bsky.app/xrpc/${method}`);
	for (const value of values) url.searchParams.append(name, value);
	const response = await request(url);
	if (!response.ok) throw new Error(`${method} answered ${response.status}`);
	return response.json();
}

type Account = { did?: unknown; handle?: unknown; displayName?: unknown; avatar?: unknown; labels?: { val?: unknown }[] };

function person(account: Account): Person {
	const handle = typeof account.handle === 'string' && account.handle !== 'handle.invalid' ? account.handle : undefined;
	const name = typeof account.displayName === 'string' ? account.displayName.trim() : '';
	return { name: name || handle || 'someone', handle, avatar: typeof account.avatar === 'string' ? account.avatar : undefined };
}

async function readPosts(uris: string[], request: typeof fetch) {
	const posts = new Map<string, Person & { text: string }>();
	if (!uris.length) return posts;
	const body = await ask('app.bsky.feed.getPosts', 'uris', uris, request) as { posts?: { uri?: unknown; author?: Account; record?: { text?: unknown }; labels?: unknown[] }[] };
	for (const post of body.posts ?? []) {
		if (typeof post.uri !== 'string' || !post.author) continue;
		// a labelled post, or one whose author hides posts from signed-out people, is listed without its words
		const quiet = !!post.labels?.length || !!post.author.labels?.some(label => label.val === '!no-unauthenticated');
		const text = typeof post.record?.text === 'string' ? post.record.text.replace(/\s+/g, ' ').trim() : '';
		posts.set(post.uri, { ...person(post.author), text: quiet ? '' : text });
	}
	return posts;
}

/** Names and faces; the list still works without them. */
async function readPeople(dids: string[], request: typeof fetch) {
	const people = new Map<string, Person>();
	const unique = [...new Set(dids)];
	if (!unique.length) return people;
	try {
		const body = await ask('app.bsky.actor.getProfiles', 'actors', unique, request) as { profiles?: Account[] };
		for (const profile of body.profiles ?? []) if (typeof profile.did === 'string') people.set(profile.did, person(profile));
	} catch { /* rows say "someone" */ }
	return people;
}
