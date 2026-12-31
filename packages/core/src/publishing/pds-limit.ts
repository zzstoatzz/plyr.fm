import { RepoResponseError, type RepoRpc } from './repo-rpc.ts';
import { MAX_AUDIO_BYTES } from './track-audio.ts';

const asked = new WeakMap<RepoRpc, Promise<number>>();

/**
 * The most bytes a track's audio may take on this account's PDS: what the PDS advertises, or the
 * track lexicon's `audioBlob` limit when that is smaller. An older PDS says nothing, so the lexicon's
 * limit stands and `refusedAsTooBig` catches what it won't take.
 */
export function pdsAudioLimit(rpc: RepoRpc): Promise<number> {
  const known = asked.get(rpc);
  if (known) return known;
  const answer = (async () => {
    const response = await rpc.get('com.atproto.server.describeServer', { params: {} });
    if (!response.ok) throw new RepoResponseError(response);
    const limit = (response.data as { blobUploadLimit?: unknown } | null)?.blobUploadLimit;
    return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_AUDIO_BYTES) : MAX_AUDIO_BYTES;
  })().catch(() => {
    asked.delete(rpc);
    return MAX_AUDIO_BYTES;
  });
  asked.set(rpc, answer);
  return answer;
}

/** `limit` for people: "100 MB" */
export const limitLabel = (limit: number) => `${Math.max(1, Math.min(100, Math.floor(limit / 1_000_000)))} MB`;

/** The PDS (or a proxy before it) refused a file for its size. */
export function refusedAsTooBig(failure: unknown): boolean {
  return failure instanceof RepoResponseError && (failure.status === 413 || /too ?large/i.test(failure.error));
}
