import { useEffect } from 'react';
import { catalogChanged } from '@plyr/next-core/catalog/changes';
import { bringOverLegacyGated, findLegacyGated, legacyGatedKey, readLegacyAudio } from '@plyr/next-core/publishing/legacy-gated';
import { checkedToday, markChecked } from '@plyr/next-core/checked-today';
import { reportError } from '@plyr/next-core/report-error';
import * as config from './auth-config';
import { getAuth, useAuth, type Auth } from './auth-state';
import { trackMoves } from './access/track-choice';
import { deviceStore } from './storage';

/** once per sign-in: tracks gated on the old plyr.fm move to where their old gate said, through this session. quiet;
 *  one this session can't move yet (a permission it lacks, a failure) stays put for the next sign-in */
async function bringOverLegacy(account: Auth) {
  const { did, agent, rpc } = account;
  if (!did || !agent || !rpc || !account.uploadStorage) return;
  if (checkedToday(deviceStore, legacyGatedKey(did))) return;
  try {
    const found = await findLegacyGated(rpc, did, config.NSID.track as `${string}.${string}.${string}`);
    if (!found.length) markChecked(deviceStore, legacyGatedKey(did));
    const movable = found.filter(track => track.audience === 'only-you' ? account.privatePublishing : account.closing && account.policyEditing);
    if (!movable.length || getAuth().rpc !== rpc) return;
    const moved = await bringOverLegacyGated(movable, track => readLegacyAudio(config, agent, track.uri), trackMoves(account),
      (track, error) => reportError(new Error(`couldn’t bring over ${track.uri}`, { cause: error })));
    if (moved) catalogChanged(did, 'tracks');
  } catch (error) { reportError(error); }
}

export function LegacyGatedHost() {
  const auth = useAuth();
  useEffect(() => { if (auth.ready && auth.rpc) void bringOverLegacy(getAuth()); }, [auth.ready, auth.rpc]);
  return null;
}
