import type { PlaybackProblemReport } from '@plyr/next-core/api';
import { readLocal, writeLocal } from './storage';

export type Crash = Omit<PlaybackProblemReport, 'stage'>;

const KEY = 'crashes';
const LIMIT = 5;

export function savedCrashes(): Crash[] {
  return JSON.parse(readLocal(KEY) ?? '[]') as Crash[];
}

/** Written straight to disk: after a crash there is no later. */
export function saveCrash(crash: Crash) {
  writeLocal(KEY, JSON.stringify([...savedCrashes(), crash].slice(-LIMIT)));
}

export function forgetCrash(sent: Crash) {
  writeLocal(KEY, JSON.stringify(savedCrashes().filter(crash => crash.error !== sent.error || crash.trail !== sent.trail)));
}
