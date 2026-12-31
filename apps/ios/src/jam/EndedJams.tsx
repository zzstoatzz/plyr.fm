import { useEffect } from 'react';
import { createJamCleanup } from '@plyr/next-core/jam-cleanup';
import { useAuth } from '../auth';
import { JAM_COORDINATOR_URL, JAM_JOIN_METHOD, JAM_SERVICE_AUDIENCE, JAM_SPACE } from '../auth-config';
import { getAuth } from '../auth-state';
import { coordinatorHeaders } from '../coordinator-origin';
import { usePlayback } from '../playback';

const ended = createJamCleanup({ JAM_SPACE, JAM_COORDINATOR_URL, JAM_SERVICE_AUDIENCE, JAM_JOIN_METHOD }).watch(getAuth, coordinatorHeaders);

/** Lets a jam you hosted take its space with it when it's over: once you've left it, and for older ones when the app opens. */
export function EndedJamsHost() {
  const { agent } = useAuth(), { jam } = usePlayback();
  useEffect(() => { ended.account(); }, [agent]);
  useEffect(() => { ended.jam(jam); }, [jam]);
  return null;
}
