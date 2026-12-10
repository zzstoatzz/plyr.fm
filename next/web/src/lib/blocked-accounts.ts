import { readBlocked } from '@plyr/next-core/blocked-accounts';
import { auth } from './auth';
import { authConfig } from './auth-config';

/** the accounts the signed-in listener blocked on any app, read from their own preferences record */
const EMPTY: ReadonlySet<string> = new Set();
let owner: string | null = null;
let blocked = EMPTY;

function follow() {
	const { did, rpc, feedPreferences } = auth.getAuth();
	if (did === owner) return;
	owner = did ?? null;
	blocked = EMPTY;
	if (!did || !rpc || !feedPreferences) return;
	readBlocked({ rpc, did, collection: authConfig.NSID.preferences }).then(dids => { if (owner === did) blocked = new Set(dids); }, () => {});
}
auth.subscribe(follow);

export function blockedSet(): ReadonlySet<string> {
	follow();
	return blocked;
}
