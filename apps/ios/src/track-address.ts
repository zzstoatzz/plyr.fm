import { useCallback, useState } from 'react';
import type { Track } from '@plyr/next-core/api';
import { movedTrackId, notThere } from '@plyr/next-core/moved-track';
import { api } from './api-client';
import { restoreAuth } from './auth';
import { NSID } from './auth-config';
import { getAuth } from './auth-state';
import { privatePds } from './publishing/private-pds';

/** Runs a read of the track at its address; when nothing is there, looks where a change in who can listen would have put it. */
export type FindTrack = <T extends Track | undefined>(read: () => Promise<T>) => Promise<T>;

/** The address a track is at now, for a screen opened with one it may have moved from. */
export function useTrackAddress(opened: string): { id: string; find: FindTrack } {
  const [moved, setMoved] = useState({ opened, id: opened });
  const id = moved.opened === opened ? moved.id : opened;
  const find = useCallback<FindTrack>(async read => {
    let failure: unknown;
    try {
      const track = await read();
      if (track) return track;
    } catch (error) {
      if (!notThere(error)) throw error;
      failure = error;
    }
    if (!getAuth().ready) await restoreAuth();
    const auth = getAuth();
    const now = await movedTrackId(id, auth.did, NSID.track, {
      hidden: rkey => privatePds(auth).track(rkey),
      listed: listed => api.track(listed, { fresh: true }),
    });
    if (now && getAuth().did === auth.did) {
      setMoved({ opened, id: now });
      // the screen reads again at the new address; this read has nothing to show
      return new Promise<never>(() => {});
    }
    if (failure) throw failure;
    return undefined as Awaited<ReturnType<typeof read>>;
  }, [opened, id]);
  return { id, find };
}
