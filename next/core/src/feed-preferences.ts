import type { Did } from './auth-state.ts';
import { DEFAULT_HIDDEN_TAGS, hiddenTags } from './hidden-tags.ts';
import { getRecord, putRecord, repoOk, RepoResponseError, type RepoRpc } from './publishing/repo-rpc.ts';

/** the tags that mean "made with AI": what the show AI-made tracks switch adds and removes */
export const AI_TAGS = ['ai', 'ai-slop', 'suno'] as const;

export function showsAi(tags: readonly string[]): boolean {
	return !AI_TAGS.some(tag => tags.includes(tag));
}

/** the hidden tags with the AI ones taken out or put back; undefined when that would pass the limit */
export function withAi(tags: readonly string[], show: boolean): string[] | undefined {
	const rest = tags.filter(tag => !(AI_TAGS as readonly string[]).includes(tag));
	return hiddenTags(show ? rest : [...rest, ...AI_TAGS]);
}

/** where a listener's feed choices live: a record at key `self` in their own account */
export type PreferenceRecord = { rpc: RepoRpc; did: Did; collection: `${string}.preferences` };

type Nsid = `${string}.${string}.${string}`;

const RKEY = 'self';

/** the hidden tags the account has saved, or null when it has never saved any */
export async function readHiddenTags({ rpc, did, collection: name }: PreferenceRecord): Promise<string[] | null> {
	const collection = name as Nsid;
	const result = await getRecord(rpc, { params: { repo: did, collection, rkey: RKEY } });
	if (!result.ok) {
		if (result.status === 400 && result.data.error === 'RecordNotFound') return null;
		throw new RepoResponseError(result);
	}
	return hiddenTags(result.data.value.hiddenTags) ?? null;
}

/** saves the hidden tags, keeping any fields another app or a newer build put on the record */
export function writeHiddenTags(record: PreferenceRecord, tags: string[]): Promise<void> {
	return updatePreferenceRecord(record, { hiddenTags: tags });
}

/** reads the record, if any */
export async function readPreferenceRecord({ rpc, did, collection: name }: PreferenceRecord): Promise<Record<string, unknown> | null> {
	const collection = name as Nsid;
	const result = await getRecord(rpc, { params: { repo: did, collection, rkey: RKEY } });
	if (!result.ok) {
		if (result.status === 400 && result.data.error === 'RecordNotFound') return null;
		throw new RepoResponseError(result);
	}
	return result.data.value as Record<string, unknown>;
}

/** sets some fields on the record, keeping the rest, and saves over a concurrent write once or twice */
export async function updatePreferenceRecord({ rpc, did, collection: name }: PreferenceRecord, fields: Record<string, unknown>): Promise<void> {
	const collection = name as Nsid;
	for (let attempt = 0; ; attempt++) {
		const current = await getRecord(rpc, { params: { repo: did, collection, rkey: RKEY } });
		if (!current.ok && !(current.status === 400 && current.data.error === 'RecordNotFound')) throw new RepoResponseError(current);
		const existing = current.ok ? current.data : undefined;
		const record = { ...existing?.value, ...fields, $type: collection, updatedAt: new Date().toISOString() };
		const result = await putRecord(rpc, { input: { repo: did, collection, rkey: RKEY, record, ...(existing?.cid ? { swapRecord: existing.cid } : {}) } });
		// someone else saved in between: read theirs and save over it once more
		if (!result.ok && result.data.error === 'InvalidSwap' && attempt < 2) continue;
		repoOk(result);
		return;
	}
}

type Transport = (patch?: Record<string, unknown>) => Promise<unknown>;

/**
 * Settings go to plyr.fm's settings service, except hidden tags, which live in the listener's
 * own account so any app can honor them. Without a record to use (no grant yet), hidden tags
 * stay on this device. An account that has never saved them is given this device's, so a choice
 * made before the grant, or before this record existed, is what the account starts with.
 * A failed save throws, so the caller keeps the change and tries again.
 */
export function withHiddenTagsRecord(call: Transport, record: PreferenceRecord | null, onDevice: () => string[]): Transport {
	return async patch => {
		const { hiddenTags: requested, ...fields } = patch ?? {};
		const response = await call(Object.keys(fields).length ? fields : undefined);
		const settings: Record<string, unknown> = response && typeof response === 'object' ? { ...response } : {};
		delete settings.hiddenTags;
		if (!record) return settings;
		if (patch && 'hiddenTags' in patch) {
			const tags = hiddenTags(requested);
			if (!tags) throw new Error('invalid hidden tags');
			await writeHiddenTags(record, tags);
			return { ...settings, hiddenTags: tags };
		}
		try {
			let saved = await readHiddenTags(record);
			if (!saved) {
				saved = hiddenTags(onDevice()) ?? [...DEFAULT_HIDDEN_TAGS];
				await writeHiddenTags(record, saved);
			}
			settings.hiddenTags = saved;
		} catch {
			// can't reach the account right now: keep what this device has
		}
		return settings;
	};
}
