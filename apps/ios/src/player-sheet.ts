import { useSyncExternalStore } from 'react';
import { Animated } from 'react-native';
import type { Rect } from '@plyr/next-core/motion/flight';

export type { Rect };
export type Measurable = { measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void };

const translation = new Animated.Value(0);
const listeners = new Set<() => void>();
let flying = false;

export const playerSheet = {
  translation,
  value: 0,
  dockTop: undefined as number | undefined,
  dock: { art: null, title: null } as Record<'art' | 'title', Measurable | null>,
  /** The round cover the player shrinks to, only while it is shrunk: the sheet opens from it and closes into it. */
  disc: null as Measurable | null,
  /** Native: now playing's Modal is mounted and its dismiss owns `translation`. */
  modal: false,
  /** Opens now playing from outside the dock (the radio grid); the dock sets it while it is mounted. */
  expand: undefined as (() => void) | undefined,
  /** Closes now playing from outside it, while it is open. */
  close: undefined as (() => void) | undefined,
};

translation.addListener(({ value }) => { playerSheet.value = value; });

export function setFlying(next: boolean) {
  if (flying === next) return;
  flying = next;
  for (const listener of listeners) listener();
}

export function useFlying() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => flying, () => false);
}

export function measure(target: Measurable | null): Promise<Rect | undefined> {
  return new Promise(resolve => {
    if (!target) { resolve(undefined); return; }
    target.measureInWindow((x, y, width, height) => resolve(width > 0 && height > 0 ? { x, y, width, height } : undefined));
  });
}
