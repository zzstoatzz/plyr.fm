import { PlainError } from '../plain-error.ts';
import type { AwaitStatus, Track } from '../api.ts';
import type { Auth } from '../auth-state.ts';
import { catalogChanged } from '../catalog/changes.ts';
import type { DownloadPolicy } from '../pds.ts';
import { accessFromRules, accessRules, downloadsFor, type AccessDraft, type UploadOptions } from '../publishing/upload-access.ts';
import { trackAudience, type Audience } from './audience.ts';
import { ownRules } from './move.ts';
import { implicitRule, spaceParts, trackSpace, type Policy, type Rule } from './policy.ts';

// what edit track shows for who can listen, read from the track as it is, and
// what saving a different choice needs and does.

const DOWNLOADS: readonly DownloadPolicy[] = ['open', 'ask', 'supporters', 'off'];

export interface TrackChoice {
  audience: Audience;
  access: AccessDraft;
  options: UploadOptions;
  /** ways in this section doesn't edit (set up for an album, or people picked by name), left as they are */
  others: Policy[];
  /** the track's audio shares a space with other tracks, so its ways in are theirs too */
  shared: boolean;
}

export async function trackChoice(track: Track, record: Record<string, unknown> | undefined, audioSpaceType: string, policies: (space: string) => Promise<Policy[]>): Promise<TrackChoice> {
  const audience = trackAudience(track);
  const listed = record?.visibility !== 'unlisted';
  const downloads = DOWNLOADS.find(value => value === record?.downloadPolicy);
  const options: UploadOptions = { listed, ...(downloads ? { downloads } : {}) };
  if (audience === 'everyone') return { audience, access: { closed: false, ways: [] }, options, others: [], shared: false };
  if (audience === 'only-you') return { audience, access: { closed: true, ways: [] }, options: { listed: true }, others: [], shared: false };
  const space = trackSpace(track, audioSpaceType);
  const found = space ? await policies(space) : [];
  const own = ownRules(found);
  const fallback = space && !found.length ? implicitRule(space) : undefined;
  const rules: Rule[] = own.length ? own.map(policy => policy.rule) : fallback ? [fallback] : [{ kind: 'supporter' }];
  return { audience, access: accessFromRules(rules), options, others: found.filter(policy => !own.includes(policy)), shared: !!space && spaceParts(space)?.skey !== track.record.rkey };
}

/** whether saving `access` changes who can listen, so a move (and its permissions) is needed */
export function choiceChanged(choice: TrackChoice, access: AccessDraft): boolean {
  const key = (draft: AccessDraft) => JSON.stringify({ closed: draft.closed, ways: [...draft.ways].map(way => JSON.stringify(way)).sort() });
  return key(choice.access) !== key(access);
}

/** waits for the catalog to show a moved track: the public record at `cid`, or with none (only you) its public listing gone.
 *  a cid is needed because without one awaitRecord waits for the record to disappear. lists kept from before the move are
 *  read again after it, whatever the catalog answered */
export async function settleMove(awaitRecord: (uri: string, cid?: string) => Promise<{ status: AwaitStatus }>, uri: string, cid: string | undefined, tries = 4): Promise<AwaitStatus> {
  let answer: AwaitStatus = 'pending';
  for (let attempt = 0; attempt < tries && answer === 'pending'; attempt++) {
    answer = (await awaitRecord(uri, cid).catch(() => ({ status: 'pending' as const }))).status;
  }
  catalogChanged(uri.split('/')[2], 'tracks');
  return answer;
}

/** the rules a people-you-choose choice writes; empty for the other two */
export function choiceRules(access: AccessDraft): Promise<Rule[]> {
  return accessRules(access, async () => { throw new PlainError('pick people by name from the track’s page.'); });
}

/** the download setting saved with a choice */
export function choiceDownloads(access: AccessDraft, options: UploadOptions): DownloadPolicy | undefined {
  return options.downloads === undefined && !access.closed ? undefined : downloadsFor(access, options.downloads);
}

/** the permission this session is missing for a move, said as what to do */
export function moveBlocked(auth: Pick<Auth<unknown>, 'closing' | 'policyEditing' | 'privatePublishing' | 'privateDeleting'>, from: Audience, to: Audience): string | undefined {
  const allowed = (from !== 'supporters' && to !== 'supporters' || auth.closing && auth.policyEditing)
    && (from !== 'only-you' || from === to || auth.privateDeleting)
    && (to !== 'only-you' || from === to || auth.privatePublishing);
  return allowed ? undefined : 'sign in again to allow changing who can listen.';
}

/** what saving `to` does to people who could listen before, when it takes something away */
export function moveWarning(track: Track, from: Audience, to: Audience, paid: boolean): string | undefined {
  if (from === to) return undefined;
  const likes = track.metrics.like_count;
  if (to === 'only-you') {
    return ['this takes it down from your public page.',
      likes ? `its ${likes === 1 ? 'like comes' : `${likes} likes come`} back if you make it public again.` : '',
      paid ? 'people who paid lose access until then.' : '',
      'anyone who already downloaded it keeps their copy.'].filter(Boolean).join(' ');
  }
  if (from === 'everyone' && to === 'supporters') return 'people who could play it for free will need one of these ways in.';
  return undefined;
}
