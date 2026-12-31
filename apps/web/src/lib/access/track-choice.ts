import { pathPart } from '@plyr/next-core/site-paths';
import { PlainError } from '@plyr/next-core/plain-error';
import { agentTrackMoves } from '@plyr/next-core/access/move-agent';
import { listPolicies } from '@plyr/next-core/access/policy-read';
import type { Audience } from '@plyr/next-core/access/audience';
import { auth } from '$lib/auth';
import { authConfig } from '$lib/auth-config';

type Account = ReturnType<typeof auth.getAuth>;

/** the artist's ways in for one of their spaces, read from their public repo */
export const spacePolicies = (did: string) => (space: string) =>
  listPolicies({ policyCollection: authConfig.NSID.policy, audioSpaceType: authConfig.AUDIO_SPACE_TYPE }, did, space);

/** moves between who-can-listen choices on this account's PDS; refuses once the account changes */
export function trackMoves(account: Account) {
  if (!account.did || !account.agent) throw new PlainError('sign in to change who can listen.');
  const { did, agent, rpc } = account;
  return agentTrackMoves(authConfig, agent, did, () => {
    if (auth.getAuth().did !== did || auth.getAuth().rpc !== rpc) throw new PlainError('account changed. return to the original account.');
  });
}

/** where a track is after a move: its public page, or its page in your private library */
export function trackPathAfter(did: string, rkey: string, publicPath: string, audience: Audience): string {
  return audience === 'only-you' ? `/track/${pathPart(`${did}|${rkey}`)}` : publicPath;
}
