import { useSyncExternalStore } from 'react';
import { pillStore, type PillItem } from '@plyr/next-core/job-pill';
import type { MediaFile } from '@plyr/next-core/publishing/private-music';

export type PillCover = MediaFile | string;
/** The one ring pill for the app's background jobs; see packages/core/src/job-pill.ts. Each kind of job feeds its own source. */
export const jobPill = pillStore<PillCover>();
const sources = new Map<string, readonly PillItem<PillCover>[]>();

export function setPillSource(source: string, items: readonly PillItem<PillCover>[]) {
  sources.set(source, items);
  jobPill.update([...sources.values()].flat());
}

const direct = new Map<string, PillItem<PillCover>>();
/** A job that isn't in the upload queue (a private upload) shows or updates its item; undefined drops it. */
export function setDirectJob(id: string, item: Omit<PillItem<PillCover>, 'id'> | undefined) {
  // a later step keeps the cover the first one brought
  if (item) direct.set(id, { ...(direct.get(id)?.cover === undefined ? {} : { cover: direct.get(id)!.cover }), ...item, id }); else direct.delete(id);
  setPillSource('direct', [...direct.values()]);
}

export function usePill() {
  return useSyncExternalStore(jobPill.subscribe, jobPill.view, jobPill.view);
}
