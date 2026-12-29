import { useEffect, useSyncExternalStore } from 'react';
import * as Haptics from 'expo-haptics';
import { jamArrivals, noteStays, peopleShown } from '@plyr/next-core/jam-arrivals';
import { useAuth } from '../auth';
import { usePlayback } from '../playback';
import { playerSheet } from '../player-sheet';

const none: readonly string[] = [];
const listeners = new Set<() => void>();
let arrived = none;
let watch = jamArrivals();
let since = 0;
let going: ReturnType<typeof setTimeout> | undefined;

function show(next: readonly string[]) {
  clearTimeout(going);
  if (!arrived.length) since = Date.now();
  if (next.length) going = setTimeout(() => show(none), noteStays(since, Date.now()));
  arrived = next;
  for (const listener of listeners) listener();
}

/** Who just came into the jam, for a moment, unless their face landing on the jam's page already said so. */
export const useArrived = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => arrived);
export const seenArrived = () => show(none);

/** Watches the jam from the root of the app, so someone joining is felt wherever the phone's owner is in it. */
export function useWatchArrivals() {
  const { jam } = usePlayback();
  const { did } = useAuth();
  const room = jam && `${jam.host}~${jam.key}`;
  const people = jam?.here?.people;
  useEffect(() => { watch = jamArrivals(); show(none); }, [room]);
  useEffect(() => {
    if (!room || !people) return;
    const fresh = watch(people, did);
    if (!fresh.length) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    // now playing covers the jam's page while it's open
    if (!peopleShown.any || playerSheet.modal) show([...fresh, ...arrived]);
  }, [room, people, did]);
}
