import type { Href } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { toastStore, type Toast as StoredToast } from '@plyr/next-core/toast-store';

export type { ToastType } from '@plyr/next-core/toast-store';
export interface ToastAction { label: string; href: Href }
export type Toast = StoredToast<ToastAction>;

export const toast = toastStore<ToastAction>(600);

export function useToasts() {
  return useSyncExternalStore(toast.subscribe, toast.snapshot, toast.snapshot);
}
