import type { Page } from './api.ts';
import { createCatalogPages } from './catalog/pages.ts';
import { shortDate } from './dates.ts';
import { audioOrigin } from './downloads/manifest.ts';

/**
 * Everything one account did with a track in one app, from `getTrackMentionAccounts`. `app` is the start of the NSIDs of the app
 * that wrote the records (`pub.leaflet`), not always the collection's: many blogs write `site.standard.document`. `records` are
 * the newest few; `kinds` counts them all.
 */
export type MentionAccount = { did: string; app: string; kinds: { collection: string; count: number }[]; records: { uri: string; /** a blog post's */ title?: string; url?: string }[] };
export type MentionAccounts = { total: number; data: MentionAccount[]; cursor?: string };

/** A record with a page of its own. `text` is a post's words or a blog post's title. */
export type MentionLink = { uri: string; href: string; text: string; date: string };

/** A row in the list behind "17 in the atmosphere": one person in one app. */
export type MentionRow = {
	key: string; did: string; name: string; handle?: string; avatar?: string;
	/** `teal.fm` */ domain: string;
	/** the app's small icon; a 404 when it has none, so keep a letter behind it */ icon: string;
	/** `3 plays` */ summary: string;
	/** of the newest record */ date: string;
	/** newest first; without any, the row leads to the person on plyr.fm */ links: MentionLink[];
};

/** `total` counts the rows of every page, so the button says how many rows its list has. */
export type TrackMentions = Page<MentionRow> & { total: number };

type Person = { name: string; handle?: string; avatar?: string };

const POST = 'app.bsky.feed.post';
/** rows in one page, and the most getPosts and getProfiles take at once */
export const MENTION_PAGE = 25;
/** how long rows wait for names and words */
const NAMES_WAIT = 4000;

/**
 * Where an app shows one of its records. AT Protocol has no way to ask, so
 * this lists the apps whose record pages are addressed by account and key.
 * A standard.site post says where its page is, so it needs no line here.
 */
const RECORD_PAGES: Record<string, (did: string, rkey: string) => string> = {
	[POST]: (did, rkey) => `https://bsky.app/profile/${did}/post/${rkey}`,
	'pub.leaflet.document': (did, rkey) => `https://leaflet.pub/p/${did}/${rkey}`,
	'com.pdewey.atjams.share': (did, rkey) => `https://atjams.pdewey.com/profile/${did}/${rkey}`
};

/** The page an app has for a record, or null when it has none we know of. */
export function recordPage(uri: string): string | null {
	const [, did, collection, rkey] = /^at:\/\/(did:[a-z]+:[A-Za-z0-9._:-]+)\/([A-Za-z0-9.-]+)\/([A-Za-z0-9._~:-]+)$/.exec(uri) ?? [];
	return rkey && Object.hasOwn(RECORD_PAGES, collection) ? RECORD_PAGES[collection](did, rkey) : null;
}

/** How an app is named and drawn, from the start of its NSIDs: `app.bsky` is bsky.app. */
export function mentionApp(app: string): Pick<MentionRow, 'domain' | 'icon'> {
	const [top, name] = app.toLowerCase().split('.');
	return { domain: `${name}.${top}`, icon: `${audioOrigin}/apps/${top}.${name}` };
}

/** One page of rows with their names, faces and words, so a row never shows up as nobody and fills in later. */
export async function mentionRows(found: MentionAccounts, request: typeof fetch = fetch): Promise<TrackMentions> {
	const [people, posts] = await Promise.all([
		readPeople(found.data.map(account => account.did), request),
		readPosts(found.data.flatMap(account => account.records.map(record => record.uri)).filter(uri => collectionOf(uri) === POST), request)
	]);
	const data = found.data.flatMap(({ did, app, kinds, records }): MentionRow[] => {
		// bluesky answered without it: deleted, or its account is gone
		const left = records.filter(({ uri }) => collectionOf(uri) !== POST || !posts || posts.has(uri));
		const summary = kindsLabel(kinds.map(({ collection, count }) => ({ collection, count: collection === POST ? count - (records.length - left.length) : count })));
		if (!left.length || !summary) return [];
		const links = left.flatMap(({ uri, title, url }): MentionLink[] => {
			const href = recordPage(uri) ?? (url?.startsWith('https://') ? url : null);
			return href ? [{ uri, href, text: posts?.get(uri) || title || '', date: recordDate(uri) }] : [];
		});
		return [{ key: `${did} ${app}`, did, ...(people.get(did) ?? { name: 'someone' }), ...mentionApp(app), summary, date: recordDate(left[0].uri), links }];
	});
	// what bluesky no longer has, or this listener blocked, isn't in the list either; later pages can't be known yet
	return { object: 'list', total: found.cursor ? found.total : data.length, data, has_more: !!found.cursor, next_cursor: found.cursor ?? null };
}

/** The list, starting from the rows the button already has. `load` reads a page after them. */
export function mentionPages(first: TrackMentions, load: (cursor: string) => Promise<TrackMentions>) {
	// someone can move down a page between two answers
	const shown = new Set(first.data.map(row => row.key));
	return createCatalogPages<MentionRow>(async cursor => {
		const page = cursor ? await load(cursor) : first;
		const data = cursor ? page.data.filter(row => !shown.has(row.key)) : page.data;
		for (const row of data) shown.add(row.key);
		return { ...page, data };
	}, () => 0, first);
}

/**
 * Names a thing by its NSID's last part (`publicationPage` is a publication page), so no app needs code of its own. teal.fm has two
 * collections for a play.
 */
function kindsLabel(kinds: { collection: string; count: number }[]): string {
	const counts = new Map<string, number>();
	for (const { collection, count } of kinds) {
		if (count <= 0) continue;
		const noun = collection.slice(collection.lastIndexOf('.') + 1).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
		counts.set(noun, (counts.get(noun) ?? 0) + count);
	}
	return [...counts].sort((a, b) => b[1] - a[1]).map(([noun, count]) => `${compactCount(count)} ${count === 1 ? noun : plural(noun)}`).join(', ');
}

function plural(noun: string) {
	if (/[^aeiou]y$/.test(noun)) return `${noun.slice(0, -1)}ies`;
	if (/(s|x|z|ch|sh)$/.test(noun)) return `${noun}es`;
	return `${noun}s`;
}

/** "17", "1.2k" */
export function compactCount(count: number): string {
	if (count < 1000) return String(count);
	const unit = count >= 1_000_000 ? 1_000_000 : 1000;
	return `${Math.floor(count / unit * 10) / 10}${unit === 1000 ? 'k' : 'm'}`;
}

function collectionOf(uri: string) {
	return uri.split('/')[3] ?? '';
}

function recordDate(uri: string) {
	const at = recordTime(uri);
	return at ? shortDate(at) : '';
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

/** One answer per 25 values. Undefined when bluesky fails or is slow: the rows show without it. */
async function ask<T>(method: string, name: string, values: string[], request: typeof fetch): Promise<T[] | undefined> {
	const unique = [...new Set(values)];
	const pages: string[][] = [];
	for (let at = 0; at < unique.length; at += MENTION_PAGE) pages.push(unique.slice(at, at + MENTION_PAGE));
	let settle = () => {};
	try {
		return await Promise.race([
			Promise.all(pages.map(async page => {
				const url = new URL(`https://public.api.bsky.app/xrpc/${method}`);
				for (const value of page) url.searchParams.append(name, value);
				const response = await request(url);
				if (!response.ok) throw new Error(`${method} answered ${response.status}`);
				return await response.json() as T;
			})),
			new Promise<undefined>(done => {
				const timer = setTimeout(done, NAMES_WAIT);
				settle = () => clearTimeout(timer);
			})
		]);
	} catch {
		return undefined;
	} finally { settle(); }
}

type Account = { did?: unknown; handle?: unknown; displayName?: unknown; avatar?: unknown; labels?: { val?: unknown }[] };

async function readPeople(dids: string[], request: typeof fetch) {
	const people = new Map<string, Person>();
	for (const { profiles } of await ask<{ profiles?: Account[] }>('app.bsky.actor.getProfiles', 'actors', dids, request) ?? []) for (const account of profiles ?? []) {
		if (typeof account.did !== 'string') continue;
		const handle = typeof account.handle === 'string' && account.handle !== 'handle.invalid' ? account.handle : undefined;
		const name = typeof account.displayName === 'string' ? account.displayName.trim() : '';
		people.set(account.did, { name: name || handle || 'someone', handle, avatar: typeof account.avatar === 'string' ? account.avatar : undefined });
	}
	return people;
}

/** Each post's words; one that is gone is missing. Undefined when bluesky can't say. */
async function readPosts(uris: string[], request: typeof fetch) {
	const answers = await ask<{ posts?: { uri?: unknown; author?: Account; record?: { text?: unknown }; labels?: unknown[] }[] }>('app.bsky.feed.getPosts', 'uris', uris, request);
	if (!answers) return;
	const posts = new Map<string, string>();
	for (const post of answers.flatMap(answer => answer.posts ?? [])) {
		if (typeof post.uri !== 'string' || !post.author) continue;
		// a labelled post, or one whose author hides posts from signed-out people, is listed without its words
		const quiet = !!post.labels?.length || !!post.author.labels?.some(label => label.val === '!no-unauthenticated');
		const text = typeof post.record?.text === 'string' ? post.record.text.replace(/\s+/g, ' ').trim() : '';
		posts.set(post.uri, quiet ? '' : text);
	}
	return posts;
}
