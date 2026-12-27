import { useSyncExternalStore } from 'react';
import { readLocal, removeLocal, writeLocal } from '../storage';

const KEY = 'speed-log';
const listeners = new Set<() => void>();
let on = readLocal(KEY) === 'on';

export const speedLogOn = () => on;

export function setSpeedLog(value: boolean) {
  on = value;
  if (value) writeLocal(KEY, 'on'); else removeLocal(KEY);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useSpeedLogOn = () => useSyncExternalStore(subscribe, speedLogOn);
