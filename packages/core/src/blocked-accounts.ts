import { readPreferenceRecord, updatePreferenceRecord, type PreferenceRecord } from './feed-preferences.ts';

/** how many accounts one listener can block; the lexicon allows the same */
export const BLOCK_LIMIT = 1000;

/** the record's blocked accounts as a clean list of DIDs, or undefined when it isn't one */
export function blockedAccounts(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || value.length > BLOCK_LIMIT) return;
	const dids = new Set<string>();
	for (const item of value) {
		if (typeof item !== 'string' || !/^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2000}$/.test(item)) return;
		dids.add(item);
	}
	return [...dids];
}

/** the accounts this listener has blocked; empty when the record or the field is missing */
export async function readBlocked(record: PreferenceRecord): Promise<string[]> {
	const value = await readPreferenceRecord(record);
	return blockedAccounts(value?.blockedAccounts) ?? [];
}

export function writeBlocked(record: PreferenceRecord, dids: string[]): Promise<void> {
	const list = blockedAccounts(dids);
	if (!list) throw new Error('invalid blocked accounts');
	return updatePreferenceRecord(record, { blockedAccounts: list });
}

/** who made a thing in a list the appview returns: a track, comment, like, album, playlist, search hit or artist */
function maker(item: unknown): string | undefined {
	if (!item || typeof item !== 'object') return;
	const value = item as Record<string, any>;
	return value.artist?.did ?? value.author?.did ?? value.owner?.did ?? value.actor?.did ?? value.track?.artist?.did
		?? (typeof value.did === 'string' ? value.did : undefined);
}

export function madeByBlocked(item: unknown, blocked: ReadonlySet<string>): boolean {
	const did = maker(item);
	return !!did && blocked.has(did);
}

/**
 * An appview answer with everything blocked accounts made taken out: the items of a list,
 * or of any list one level down (a page's `data`, an album's `members`). A single record
 * asked for by name is left alone; the screen showing it decides what to do.
 */
export function withoutBlocked<T>(value: T, blocked: ReadonlySet<string>): T {
	if (!blocked.size || !value || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.filter(item => !madeByBlocked(item, blocked)) as T;
	let changed: Record<string, unknown> | undefined;
	for (const [key, field] of Object.entries(value)) {
		if (!Array.isArray(field)) continue;
		const kept = field.filter(item => !madeByBlocked(item, blocked));
		if (kept.length !== field.length) (changed ??= { ...value as Record<string, unknown> })[key] = kept;
	}
	return (changed ?? value) as T;
}

/**
 * What a queue has to lose once accounts are blocked: the positions of upcoming tracks
 * they made (highest first, so removing them one by one keeps the rest in place), and
 * whether the track playing now is theirs.
 */
export function blockedInQueue(queue: readonly { artist: { did: string } }[], index: number, blocked: ReadonlySet<string>): { remove: number[]; current: boolean } {
	if (!blocked.size) return { remove: [], current: false };
	const remove: number[] = [];
	for (let at = queue.length - 1; at > index; at--) if (blocked.has(queue[at].artist.did)) remove.push(at);
	return { remove, current: index >= 0 && index < queue.length && blocked.has(queue[index].artist.did) };
}
