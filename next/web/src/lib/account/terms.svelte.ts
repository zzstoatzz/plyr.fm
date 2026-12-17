import { createTermsStore, termsTransport, type TermsSnapshot } from '@plyr/next-core/terms';
import { auth } from '$lib/auth';
import { authConfig } from '$lib/auth-config';

const store = createTermsStore({
  getAuth: auth.getAuth,
  subscribeAuth: auth.subscribe,
  transport: (agent, signal) => termsTransport(agent, authConfig, 'web', signal)
});

let snapshot = $state.raw<TermsSnapshot>(store.snapshot);
store.subscribe(() => { snapshot = store.snapshot; });

/** Whether the signed-in account still has to accept the current terms. */
export const terms = {
  get state() { return snapshot; },
  check: store.check, accept: store.accept
};
