import { createContext, useContext, useSyncExternalStore } from 'react';
import { savedWorn, type Painted, type Worn } from '@plyr/next-core/icon-pack-wearing';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { readLocal, removeLocal, writeLocal } from '../storage';

const key = 'plyr-next:icon-pack';

/** The pack in use, kept painted on this phone so the first frame already wears it. The code that loads and paints one (wear.ts) comes only for people who pick a pack. */
let current = savedWorn(readLocal(key));
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const wornPack = () => current;
export const useWornPack = () => useSyncExternalStore(subscribe, wornPack);
/** inside this, icons are plyr.fm's own whatever pack is worn */
export const OurIcons = createContext(false);
export function useWornIcon(name: SwappableIcon | undefined): Painted | undefined {
  const ours = useContext(OurIcons);
  return useSyncExternalStore(subscribe, () => ours || !name ? undefined : current?.icons[name]);
}

/** Whether a round button holds a drawing in its own colors: those sit on the player bar's disc, since they could vanish on the accent. */
export function usePaintedDrawing(name: SwappableIcon | undefined): boolean {
  const drawing = useWornIcon(name);
  return !!drawing && !drawing.shape;
}

export function keepWorn(next: Worn | null) {
  if (!next && !current) return;
  current = next;
  if (next) writeLocal(key, JSON.stringify(next));
  else removeLocal(key);
  for (const listener of listeners) listener();
}
