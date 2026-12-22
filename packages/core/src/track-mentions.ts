/** Records in other apps that point at a track, per collection, from `getTrackMentions`. */
export type TrackMention = { collection: string; count: number };

/** One "129 plays on teal.fm" piece of the line under a track's stats. */
export type MentionPart = { domain: string; label: string };

/**
 * Names each app by its collection's NSID authority read as a domain
 * (`fm.teal.feed.play` is teal.fm) and the thing by the NSID's last part, so
 * no app needs code of its own. Most first, at most `limit` pieces.
 */
export function mentionParts(mentions: readonly TrackMention[], limit = 3): MentionPart[] {
	const merged = new Map<string, { domain: string; noun: string; count: number }>();
	for (const { collection, count } of mentions) {
		const parts = collection.toLowerCase().split('.');
		if (parts.length < 3 || !Number.isSafeInteger(count) || count <= 0) continue;
		const domain = `${parts[1]}.${parts[0]}`, noun = parts[parts.length - 1];
		const key = `${domain} ${noun}`;
		const found = merged.get(key);
		if (found) found.count += count;
		else merged.set(key, { domain, noun, count });
	}
	return [...merged.values()]
		.sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
		.slice(0, limit)
		.map(({ domain, noun, count }) => ({ domain, label: `${compactCount(count)} ${count === 1 ? noun : plural(noun)}` }));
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
