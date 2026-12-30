import type { Href } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { toastStore, type Toast as StoredToast } from '@plyr/next-core/toast-store';

export type { ToastType } from '@plyr/next-core/toast-store';
/** an app screen by `href`, an outside page (a store) by `url`, or something that happens right here */
export type ToastAction = { label: string } & ({ href: Href; url?: undefined; run?: undefined } | { url: string; href?: undefined; run?: undefined } | { run: () => void; href?: undefined; url?: undefined });
export type Toast = StoredToast<ToastAction>;

export const toast = toastStore<ToastAction>(600);

// now playing and the sheets open above whatever is on screen, messages too: each says so once it's up, and the messages go back on top
let raised = 0;
const listeners = new Set<() => void>();
export function raiseToasts() { raised += 1; for (const listener of listeners) listener(); }
export const useRaised = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => raised, () => raised);

export function useToasts() {
  return useSyncExternalStore(toast.subscribe, toast.snapshot, toast.snapshot);
}
