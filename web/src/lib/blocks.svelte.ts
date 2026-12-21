import { blockedSet, subscribeBlocked } from './blocked-accounts';

/** the block list as reactive state, for components: `blocks.has(did)` re-renders when it changes */
let current = $state.raw(blockedSet());
subscribeBlocked(() => { current = blockedSet(); });

export const blocks = {
	has: (did: string) => current.has(did),
	get set(): ReadonlySet<string> { return current; }
};
