import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { createTrackComments, type CommentDraft, type Snapshot } from '@plyr/next-core/track-comments';
import { api } from './api-client';
import { getAuth } from './auth-state';
import { createPds } from './pds';
import { deviceStore } from './storage';

const { subscribe, snapshot, hasLoaded, loadComments, addComment, removeComment, refresh: refreshComments, draft, setDraft } = createTrackComments({ api, getAuth, createPds, storage: deviceStore });
export { addComment, removeComment, refreshComments };

export function useCommentDraft(id: string): [CommentDraft, (next: CommentDraft) => void] {
  const listen = useCallback((listener: () => void) => subscribe(id, listener), [id]);
  return [useSyncExternalStore(listen, () => draft(id)), useCallback(next => setDraft(id, next), [id])];
}

/** What is known about a track's comments, without asking for them. For anything drawn inside a view that already asks:
 *  a second ask on mount clears a failure, which takes the view away, and it all starts over. */
export function useKnownComments(id: string | undefined): Snapshot {
  const listen = useCallback((listener: () => void) => id ? subscribe(id, listener) : () => {}, [id]);
  return useSyncExternalStore(listen, () => snapshot(id));
}

export function useTrackComments(id: string | undefined): Snapshot & { retry: () => void } {
  const current = useKnownComments(id);
  useEffect(() => { if (id && !hasLoaded(id)) loadComments(id); }, [id]);
  const retry = useCallback(() => { if (id) loadComments(id); }, [id]);
  return { ...current, retry };
}
