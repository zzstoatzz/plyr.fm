import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { createPersonalPlayback, type PersonalPlaybackTarget } from '@plyr/next-core/personal-playback';
import { hiddenCopy } from '@plyr/next-core/moved-track';
import { keepPlayingSource } from '@plyr/next-core/keep-playing';
import { blockedSet } from './moderation/blocking';
import { api } from './api-client';
import { useAuth } from './auth';
import { NSID } from './auth-config';
import { openCoordinatorSocket } from './coordinator-origin';
import { joinPersonalQueue } from './personal-queue-join';
import { privatePds } from './publishing/private-pds';
import { registerQueueLogin } from './queue-login';
import { queueStorage } from './queue-storage';

export function usePersonalQueue(target: PersonalPlaybackTarget, hiddenTags: readonly string[]) {
  const auth = useAuth();
  const runtime = useRef(target);
  runtime.current = target;
  const account = useRef(auth);
  account.current = auth;
  const hidden = useRef(hiddenTags);
  hidden.current = hiddenTags;
  const [model] = useState(() => createPersonalPlayback({
    target: () => runtime.current,
    account: () => {
      const current = account.current;
      return {
        did: current.did,
        ready: current.ready,
        accountSync: current.accountSync,
        join: current.agent ? (client, seed, resume) => joinPersonalQueue(current, client, seed, resume) : undefined,
      };
    },
    storage: queueStorage,
    id: randomUUID,
    resolve: api.resolveTracks,
    hidden: id => { const current = account.current; return hiddenCopy(id, current.did, NSID.track, rkey => privatePds(current).track(rkey)); },
    recent: keepPlayingSource(api, { did: () => account.current.did ?? undefined, hiddenTags: () => hidden.current, blocked: blockedSet }),
    consumeLogin: () => false,
    socket: openCoordinatorSocket,
  }));
  const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const { state, remote } = snapshot;
  const [, refreshClock] = useState(0);

  useEffect(() => model.start(), [model, auth.ready, auth.did, auth.agent, auth.accountSync]);
  useEffect(() => { model.save(); }, [model, state, target.repeat, target.keepPlaying, target.suspended, remote?.personal?.keepPlaying]);
  useEffect(() => {
    const timer = setInterval(model.tick, 5_000);
    return () => clearInterval(timer);
  }, [model]);
  useEffect(() => registerQueueLogin(model.prepareLogin), [model]);
  useEffect(() => {
    // back in the app: what another device plays may have moved on, and gets ready here again
    const subscription = AppState.addEventListener('change', state => { if (state !== 'active') model.checkpoint(); else if (model.getSnapshot().elsewhere) model.refresh(); });
    return () => subscription.remove();
  }, [model]);
  useEffect(() => { model.refresh(); }, [model, target.suspended]);
  useEffect(() => { model.configureContinuation(); }, [model, target.keepPlaying, target.suspended, remote?.personal?.keepPlaying]);
  const clockRuns = model.hasRemoteClock();
  useEffect(() => {
    if (!clockRuns) return;
    const timer = setInterval(() => refreshClock(value => value + 1), 250);
    return () => clearInterval(timer);
  }, [clockRuns]);
  useEffect(() => { void model.ensureContinuation(); }, [model, state, target.keepPlaying, target.suspended, remote?.personal?.keepPlaying]);

  return {
    ...model,
    ...snapshot,
    keepPlaying: snapshot.keepPlaying ?? target.keepPlaying,
    deviceOnly: !!auth.did && !auth.accountSync,
  };
}
