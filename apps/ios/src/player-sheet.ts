import { createContext, useRef, useSyncExternalStore } from 'react';
import { Animated } from 'react-native';
import type { Rect } from '@plyr/next-core/motion/flight';

export type { Rect };
export type Measurable = { measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void };

const translation = new Animated.Value(0);
const listeners = new Set<() => void>();
let flying = false;
let up = false;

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

/** Now playing is on screen, or was closed and waits for what's on top of it to go first. */
export function setNowPlayingUp(next: boolean) {
  if (up === next) return;
  up = next;
  for (const listener of listeners) listener();
}

/** True for what now playing draws itself: its sheets open over it, a page's wait until it is gone. */
export const InNowPlaying = createContext(false);

/** Whether now playing is still up: whatever draws it stays too, even with nothing left to play. */
export function useNowPlayingUp(): boolean {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => up, () => false);
}

/** The track the player draws. It keeps the last one while now playing is still up: both would go in one step otherwise. */
export function useDrawnTrack<T>(current: T | null | undefined): T | undefined {
  const still = useNowPlayingUp();
  const last = useRef(current);
  if (current) last.current = current;
  return current ?? (still ? last.current ?? undefined : undefined);
}

export function measure(target: Measurable | null): Promise<Rect | undefined> {
  return new Promise(resolve => {
    if (!target) { resolve(undefined); return; }
    target.measureInWindow((x, y, width, height) => resolve(width > 0 && height > 0 ? { x, y, width, height } : undefined));
  });
}
