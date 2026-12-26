import { audioOrigin } from './downloads/manifest.ts';

/**
 * Records in other apps that point at a track, per collection and app, from `getTrackMentions`. `app` is the start of the NSIDs
 * of the app that wrote them (`pub.leaflet`), not always the collection's: many blogs write `site.standard.document`. `uri` names
 * the record when there is one.
 */
export type TrackMention = { collection: string; app?: string; count: number; uri?: string };

/**
 * One "129 plays" on teal.fm in the list behind a track's "in the atmosphere" button. `href` is the record's own page when there
 * is one record and its app has pages; anything else opens a list of `collections`' records (track-mention-list.ts).
 */
export type MentionPart = { domain: string; /** the app's small icon; a 404 when it has none, so keep a letter behind it */ icon: string; noun: string; label: string; collections: string[]; app?: string; href?: string };

/**
 * Names each app by its NSID authority read as a domain (`fm.teal.feed.play`
 * is teal.fm) and the thing by the NSID's last part (`publicationPage` is a
 * publication page), so no app needs code of its own. Most first.
 */
export function mentionParts(mentions: readonly TrackMention[]): MentionPart[] {
	const merged = new Map<string, { domain: string; icon: string; noun: string; count: number; uri?: string; app?: string; collections: string[] }>();
	for (const { collection, app, count, uri } of mentions) {
		const parts = collection.split('.');
		if (parts.length < 3 || !Number.isSafeInteger(count) || count <= 0) continue;
		const [top, name] = (app ?? collection).toLowerCase().split('.');
		const domain = `${name}.${top}`, noun = parts[parts.length - 1].replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
		const key = `${domain} ${noun}`;
		const found = merged.get(key);
		if (found) { found.count += count; found.collections.push(collection); }
		else merged.set(key, { domain, icon: `${audioOrigin}/apps/${top}.${name}`, noun, count, uri, app, collections: [collection] });
	}
	return [...merged.values()]
		.sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
		.map(({ domain, icon, noun, count, uri, app, collections }) => {
			const href = count === 1 && uri ? recordPage(uri) : null;
			return { domain, icon, noun, label: countLabel(count, noun), collections, ...(app ? { app } : {}), ...(href ? { href } : {}) };
		});
}

/** "40" for the button: everything in every app. */
export function mentionTotal(mentions: readonly TrackMention[]): string {
	return compactCount(mentions.reduce((sum, { count }) => sum + (Number.isSafeInteger(count) && count > 0 ? count : 0), 0));
}

/**
 * Where an app shows one of its records. AT Protocol has no way to ask, so
 * this lists the apps whose record pages are addressed by account and key.
 * A standard.site post says where its page is, so it needs no line here.
 */
const RECORD_PAGES: Record<string, (did: string, rkey: string) => string> = {
	'app.bsky.feed.post': (did, rkey) => `https://bsky.app/profile/${did}/post/${rkey}`,
	'pub.leaflet.document': (did, rkey) => `https://leaflet.pub/p/${did}/${rkey}`,
	'com.pdewey.atjams.share': (did, rkey) => `https://atjams.pdewey.com/profile/${did}/${rkey}`
};

/** The page an app has for a record, or null when it has none we know of. */
export function recordPage(uri: string): string | null {
	const [, did, collection, rkey] = /^at:\/\/(did:[a-z]+:[A-Za-z0-9._:-]+)\/([A-Za-z0-9.-]+)\/([A-Za-z0-9._~:-]+)$/.exec(uri) ?? [];
	return rkey && hasRecordPages(collection) ? RECORD_PAGES[collection](did, rkey) : null;
}

/** Whether an app shows single records of a collection on pages of their own. */
export function hasRecordPages(collection: string): boolean {
	return Object.hasOwn(RECORD_PAGES, collection);
}

/** "1 post", "129 plays", "1.2k entries" */
export function countLabel(count: number, noun: string): string {
	return `${compactCount(count)} ${count === 1 ? noun : plural(noun)}`;
}

function plural(noun: string) {
	if (/[^aeiou]y$/.test(noun)) return `${noun.slice(0, -1)}ies`;
	if (/(s|x|z|ch|sh)$/.test(noun)) return `${noun}es`;
	return `${noun}s`;
}

function compactCount(count: number) {
	if (count < 1000) return String(count);
	const unit = count >= 1_000_000 ? 1_000_000 : 1000;
	return `${Math.floor(count / unit * 10) / 10}${unit === 1000 ? 'k' : 'm'}`;
}
