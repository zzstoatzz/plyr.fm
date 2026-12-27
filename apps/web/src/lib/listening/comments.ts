import { createTrackComments } from '@plyr/next-core/track-comments';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { blockedSet, subscribeBlocked } from '$lib/blocked-accounts';
import { createPds } from '$lib/pds';
import { tabStore } from '$lib/storage/device-store';

const store = createTrackComments({ api, getAuth: auth.getAuth, createPds, storage: tabStore });

/** track comments without the accounts the listener blocked, as in the iOS app; a block takes theirs away at once */
export const comments = {
	...store,
	snapshot(id?: string) {
		const all = store.snapshot(id);
		const blocked = blockedSet();
		return blocked.size ? { ...all, comments: all.comments.filter(comment => !blocked.has(comment.author.did)) } : all;
	},
	subscribe(id: string, listener: () => void) {
		const stopComments = store.subscribe(id, listener);
		const stopBlocks = subscribeBlocked(listener);
		return () => { stopComments(); stopBlocks(); };
	}
};
