import { useEffect, useRef, useState } from 'react';
import { createJamPlayback, type ActiveJam, type JamPlaybackTarget } from '@plyr/next-core/jam-playback';
import { TID } from '@atproto/common-web';
import { accountRecords } from '@plyr/next-core/jam-records';
import { api } from './api-client';
import { JAM_SPACE } from './auth-config';
import { getAuth, type Did } from './auth-state';
import { coordinatorHeaders, openCoordinatorSocket } from './coordinator-origin';
import { joinJam } from './jam-space';

export function useJamPlayback(target: JamPlaybackTarget & { observedPosition: number }, did: string | null, ended: () => void) {
  const runtime = useRef(target);
  runtime.current = target;
  const over = useRef(ended);
  over.current = ended;
  const [jam, setJam] = useState<ActiveJam>();
  const model = useRef<ReturnType<typeof createJamPlayback> | null>(null);
  model.current ??= createJamPlayback({
    target: () => runtime.current, did, socket: openCoordinatorSocket, track: api.track, changed: setJam,
    admitTo: (host, key) => joinJam(getAuth(), host as Did, key, undefined, coordinatorHeaders), ended: () => over.current(),
    records: room => accountRecords(getAuth(), JAM_SPACE.type, room, () => TID.nextStr()),
  });
  const controller = model.current;
  const playingHere = target.playing();
  useEffect(() => {
    controller.observe();
  }, [controller, jam?.state?.epoch, jam?.state?.occurrence, jam?.state?.playing, jam?.pendingSeekMs, target.ready, target.buffering, target.observedPosition, playingHere]);
  useEffect(() => { controller.setAccount(did); }, [controller, did]);
  useEffect(() => () => { controller.close(); }, [controller]);
  return { ...controller, jam };
}
