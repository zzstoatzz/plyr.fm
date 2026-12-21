import { PlainError } from '@plyr/next-core/plain-error';
import { agentTrackMoves } from '@plyr/next-core/access/move-agent';
import type { Audience } from '@plyr/next-core/access/audience';
import * as config from '../auth-config';
import { getAuth, type Auth } from '../auth-state';

/** moves between who-can-listen choices on this account's PDS; refuses once the account changes */
export function trackMoves(auth: Auth) {
  if (!auth.did || !auth.agent) throw new PlainError('sign in to change who can listen.');
  const { did, agent, rpc } = auth;
  return agentTrackMoves(config, agent, did, () => {
    if (getAuth().did !== did || getAuth().rpc !== rpc) throw new PlainError('account changed. return to the original account.');
  });
}

/** a track's page id after a move: its public id, or its id in your private library */
export function trackIdAfter(did: string, rkey: string, publicId: string, audience: Audience): string {
  return audience === 'only-you' ? `${did}|${rkey}` : publicId;
}
