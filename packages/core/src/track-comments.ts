import { PlainError } from './plain-error.ts';
import type { Artist, Track, TrackComment, TrackCommentPage } from './api.ts';
import type { createPublicPds } from './pds.ts';
import type { DeviceStore } from './checked-today.ts';

export const MAX_COMMENT_BYTES = 1000;
/** `enabled` stays false until the server says the artist opted in, so nothing invites a comment the artist didn't ask for. */
export interface Snapshot { comments: TrackComment[]; loading: boolean; error: boolean; enabled: boolean }

/** A comment being written: its words, and the moment it is pinned to once there are any. */
export interface CommentDraft { text: string; at?: number }

const noDraft: CommentDraft = { text: '' };
const empty: Snapshot = { comments: [], loading: true, error: false, enabled: false };
type CommentAccount = { did: string | null; handle: string | null; rpc: unknown };
type CommentWriter = Pick<ReturnType<typeof createPublicPds>, 'newCommentAttempt' | 'comment' | 'deleteComment'>;

interface Options<Account extends CommentAccount> {
  api: {
    artist(did: string): Promise<Artist>;
    trackComments(id: string): Promise<TrackCommentPage>;
  };
  getAuth(): Account;
  createPds(account: NoInfer<Account>): CommentWriter;
  /** where unsent words wait out a reload or a restart */
  storage?: DeviceStore;
}

const DRAFTS_KEY = 'plyr.comment-drafts';

/** the unsent comments kept from before a reload; anything unreadable is nothing */
function keptDrafts(text: string | null | undefined): { did: string | null; drafts: Map<string, CommentDraft> } {
  const drafts = new Map<string, CommentDraft>();
  try {
    const stored = JSON.parse(text ?? 'null') as { did?: unknown; drafts?: unknown } | null;
    if (typeof stored?.did !== 'string' || !Array.isArray(stored.drafts)) return { did: null, drafts };
    for (const [id, draft] of stored.drafts as [unknown, Partial<CommentDraft> | null][]) {
      if (typeof id === 'string' && typeof draft?.text === 'string' && draft.text) drafts.set(id, { text: draft.text, at: typeof draft.at === 'number' ? draft.at : undefined });
    }
    return { did: stored.did, drafts };
  } catch { return { did: null, drafts: new Map() }; }
}

export function createTrackComments<Account extends CommentAccount>({ api, getAuth, createPds, storage }: Options<Account>) {
  interface Entry { server?: TrackComment[]; enabled: boolean; error: boolean; loading: boolean; again?: boolean; mine: TrackComment[]; removed: Set<string>; snapshot: Snapshot }
  const entries = new Map<string, Entry>();
  const listeners = new Map<string, Set<() => void>>();
  const profiles = new Map<string, Promise<Artist | undefined>>();
  const attempts = new Map<string, ReturnType<CommentWriter['newCommentAttempt']>>();

  const kept = keptDrafts(storage?.read(DRAFTS_KEY));
  const drafts = kept.drafts;
  let writing = kept.did;

  const byTime = (a: TrackComment, b: TrackComment) => a.timestamp_ms - b.timestamp_ms || a.created_at.localeCompare(b.created_at) || a.record.uri.localeCompare(b.record.uri);

  function entry(id: string) {
    let found = entries.get(id);
    if (!found) { found = { enabled: false, error: false, loading: false, mine: [], removed: new Set(), snapshot: empty }; entries.set(id, found); }
    return found;
  }

  function publish(id: string) {
    const current = entry(id);
    const indexed = new Set(current.server?.map(comment => comment.record.uri));
    current.mine = current.mine.filter(comment => !indexed.has(comment.record.uri));
    const comments = [...(current.server ?? []), ...current.mine].filter(comment => !current.removed.has(comment.record.uri)).sort(byTime);
    current.snapshot = { comments: current.enabled ? comments : [], loading: current.loading && !current.server, error: current.error && !current.server, enabled: current.enabled };
    tell(id);
  }

  function tell(id: string) { for (const listener of listeners.get(id) ?? []) listener(); }

  /** What the listener has written for a track and not sent. It outlives the sheet it was written in, but not the account. */
  function draft(id: string): CommentDraft { return writing === getAuth().did ? drafts.get(id) ?? noDraft : noDraft; }

  function setDraft(id: string, next: CommentDraft) {
    const { did } = getAuth();
    if (writing !== did) { drafts.clear(); writing = did; }
    if (next.text) drafts.set(id, next); else drafts.delete(id);
    storage?.write(DRAFTS_KEY, JSON.stringify({ did, drafts: [...drafts] }));
    tell(id);
  }

  function loadComments(id: string) {
    const current = entry(id);
    if (current.loading) return;
    current.loading = true;
    current.error = false;
    publish(id);
    api.trackComments(id).then(page => { if (current.again) return; current.server = page.data; current.enabled = page.comments_enabled === true; }, () => { current.error = true; }).finally(() => {
      current.loading = false;
      if (current.again) { current.again = false; if (listeners.has(id)) { loadComments(id); return; } }
      publish(id);
    });
  }

  function viewerProfile(did: string) {
    let load = profiles.get(did);
    if (!load) {
      load = api.artist(did).catch(() => undefined);
      profiles.set(did, load);
    }
    return load;
  }

  async function addComment(track: Track, text: string, timestampMs: number): Promise<void> {
    const auth = getAuth();
    if (!auth.did || !auth.rpc) throw new PlainError('sign in to comment');
    if (!entry(track.id).enabled) throw new PlainError('comments are off for this track');
    const writer = createPds(auth);
    const moment = Math.max(0, Math.round(timestampMs));
    const key = JSON.stringify([auth.did, track.record.uri, track.record.cid, text, moment]);
    const attempt = attempts.get(key) ?? writer.newCommentAttempt();
    attempts.set(key, attempt);
    const [written, profile] = await Promise.all([writer.comment(track, text, moment, attempt), viewerProfile(auth.did)]);
    attempts.delete(key);
    if (getAuth().did === auth.did && draft(track.id).text.trim() === text) setDraft(track.id, noDraft);
    const current = entry(track.id);
    if (current.mine.some(comment => comment.record.uri === written.uri)) return;
    current.mine.push({
      record: { uri: written.uri, cid: written.cid, rkey: written.rkey }, subject: written.subject, text, timestamp_ms: moment,
      author: { did: auth.did, handle: profile?.handle ?? auth.handle, display_name: profile?.display_name ?? null, avatar_url: profile?.avatar_url ?? null },
      created_at: attempt.createdAt, updated_at: null,
    });
    publish(track.id);
  }

  async function removeComment(trackId: string, comment: TrackComment): Promise<void> {
    const current = entry(trackId);
    current.removed.add(comment.record.uri);
    publish(trackId);
    try {
      await createPds(getAuth()).deleteComment(comment.record.rkey, comment.record.cid);
    } catch (error) {
      current.removed.delete(comment.record.uri);
      publish(trackId);
      throw error;
    }
  }

  /** An artist changed their comment setting: reread what's on screen, and everything else on its next view. */
  function refresh() {
    for (const [id, current] of entries) {
      current.server = undefined;
      current.enabled = false;
      current.again = current.loading; // an answer already on its way is from before the change
      if (listeners.has(id)) loadComments(id); else publish(id);
    }
  }

  function subscribe(id: string, listener: () => void) {
    let set = listeners.get(id);
    if (!set) { set = new Set(); listeners.set(id, set); }
    set.add(listener);
    return () => { set.delete(listener); if (!set.size) listeners.delete(id); };
  }

  return { subscribe, snapshot: (id?: string) => id ? entry(id).snapshot : empty,
    hasLoaded: (id: string) => !!entry(id).server, loadComments, addComment, removeComment, refresh, draft, setDraft };
}
