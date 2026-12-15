import { createBlockList } from '@plyr/next-core/block-list';
import { addGrants, auth } from './auth';
import { authConfig } from './auth-config';
import { filterBlocked } from './api';

/** the accounts the signed-in listener blocked on any app; the same list and rules as the iOS app */
const list = createBlockList({
	getAuth: () => auth.getAuth(),
	subscribeAuth: listener => auth.subscribe(listener),
	collection: authConfig.NSID.preferences,
	storage: {
		read: key => { try { return localStorage.getItem(key); } catch { return null; } },
		write: (key, value) => { try { localStorage.setItem(key, value); } catch {} }
	},
	authorize: () => addGrants([`repo:${authConfig.NSID.preferences}`], location.pathname + location.search)
});

filterBlocked(list.blocked);

export const blockedSet = list.blocked;
export const subscribeBlocked = list.subscribe;
export const unblocks = list.unblocks;
/** blocks or unblocks an account; the list on this device changes first, and goes back if saving fails */
export const setBlocked = list.set;
