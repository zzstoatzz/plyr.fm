import { PlainError } from '@plyr/next-core/plain-error';
import { getAuth, type Auth } from '../auth-state';

export function downloadSession(auth: Auth, signal: AbortSignal) {
  return () => {
    signal.throwIfAborted();
    const current = getAuth();
    if (!auth.did || !auth.agent) throw new PlainError('sign in to download this protected track.');
    if (current.did !== auth.did || current.agent !== auth.agent || current.rpc !== auth.rpc) throw new PlainError('account changed. try the download again.');
  };
}
