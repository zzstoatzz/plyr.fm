import type { Did } from './auth-state.ts';
import { listRecords, RepoResponseError, type RepoRpc } from './publishing/repo-rpc.ts';

type Nsid = `${string}.${string}.${string}`;

const FIRST = ['comment', 'like', 'list', 'release', 'policy', 'track'];
const LAST = ['profile', 'preferences'];

/** the order collections go in: what points at other records first, the profile and preferences last */
export function erasureOrder(nsid: Record<string, string>): Nsid[] {
	const rest = Object.keys(nsid).filter(key => !FIRST.includes(key) && !LAST.includes(key));
	return [...FIRST, ...rest, ...LAST].map(key => nsid[key]).filter((value): value is Nsid => !!value);
}

/**
 * Deletes every plyr.fm record in the listener's own account, one collection at a time.
 * Each pass lists from the start again, since deleting moves any cursor; a collection that
 * won't empty after a few passes stops the run with an error instead of looping.
 */
export async function eraseRecords(rpc: RepoRpc, did: Did, collections: Nsid[], progress?: (deleted: number) => void): Promise<number> {
	let deleted = 0;
	for (const collection of collections) {
		for (let pass = 0; ; pass++) {
			const page = await listRecords(rpc, { params: { repo: did, collection, limit: 100 } });
			if (!page.ok) throw new RepoResponseError(page);
			if (!page.data.records.length) break;
			if (pass >= 50) throw new Error(`couldn't empty ${collection}`);
			for (const record of page.data.records) {
				const rkey = record.uri.split('/').pop()!;
				const result = await rpc.post('com.atproto.repo.deleteRecord', { input: { repo: did, collection, rkey } });
				if (!result.ok && result.data.error !== 'RecordNotFound') throw new RepoResponseError(result);
				progress?.(++deleted);
			}
		}
	}
	return deleted;
}
