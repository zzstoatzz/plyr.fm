import type { PillItem, PillState } from '../job-pill.ts';
import { jobLine, type UploadJobView, type UploadStep } from './upload-queue-model.ts';

/** Where each step sits on the ring, by route, so it moves a notch per step even where nothing can be measured. */
const STEP_AT: Record<'pds' | 'service', Partial<Record<UploadStep, number>>> = {
  // small files: the audio, then the cover, go straight to the PDS, then the record
  pds: { reading: 0.03, audio: 0.25, cover: 0.55, closing: 0.65, record: 0.78, live: 0.88, album: 0.94 },
  // through plyr.fm: the original and cover to the PDS, the measured transfer (15–60%), converting, then the record
  service: { reading: 0.03, original: 0.08, cover: 0.13, record: 0.82, live: 0.9, album: 0.95 },
};

/** How far along a job is, as one number. */
function progressOf(job: UploadJobView) {
  const at = job.step && STEP_AT[job.route ?? 'pds'][job.step];
  switch (job.phase) {
    case 'waiting': return at;
    case 'uploading': return job.progress !== undefined ? 0.15 + 0.45 * job.progress : at ?? 0;
    case 'processing': return 0.7;
    case 'publishing': return at ?? 0.92;
    default: return undefined;
  }
}

function stateOf(job: UploadJobView, online: boolean): PillState {
  switch (job.phase) {
    case 'waiting': return online ? (job.step ? 'moving' : 'waiting') : 'paused';
    // going again on its own after a dropped connection: still moving, not stopped
    case 'retrying': return online ? 'moving' : 'paused';
    // up, but not playable yet, or not in its album: worth a look, not a failure
    case 'awaiting-publication': return 'problem';
    case 'done': return job.error ? 'problem' : 'done';
    case 'failed': return 'problem';
    default: return online ? 'moving' : 'paused';
  }
}

/** A failure in a word or two; the whole sentence stays in `detail`. */
export function reasonWord(error: string | undefined): string {
  const text = (error ?? '').toLowerCase();
  if (text.includes("can't be reached") || text.includes('offline')) return 'connection dropped';
  if (text.includes("isn't answering")) return 'no answer';
  if (text.includes('conversion') || text.includes('mp3') || text.includes('needs converting')) return 'won’t convert';
  if (text.includes('too big') || text.includes('limited to') || text.includes('up to 100')) return 'too big';
  if (text.includes('sign in')) return 'sign in';
  if (text.includes("isn't audio") || text.includes('nonempty')) return 'not audio';
  if (text.includes('stopped')) return 'stopped';
  if (text.includes('busy') || text.includes('a lot of uploads')) return 'busy';
  if (text.includes('your pds')) return 'your pds';
  return 'failed';
}

/** Upload queue jobs as ring pill items. */
export function uploadPillItems<Cover>(jobs: readonly UploadJobView[], online = true, cover?: (job: UploadJobView) => Cover | undefined, trackHref?: (uri: string) => string): PillItem<Cover>[] {
  return jobs.map(job => {
    const state = stateOf(job, online), image = cover?.(job);
    return {
      id: job.id, title: job.title, state, progress: progressOf(job),
      ...(job.group ? { group: job.group } : {}),
      ...(state === 'problem' ? { reason: job.phase === 'awaiting-publication' ? 'almost' : job.phase === 'done' ? 'not in album' : reasonWord(job.error) } : { word: phaseWord(job) }),
      detail: jobLine(job),
      ...(image === undefined ? {} : { cover: image }),
      ...((job.phase === 'done') && job.uri && trackHref ? { href: trackHref(job.uri) } : {}),
    };
  });
}

/** One word for where a job is: the measured percent while bytes go up to plyr.fm, otherwise the step it's on. */
export function phaseWord(job: Pick<UploadJobView, 'phase' | 'progress' | 'error' | 'step'>): string {
  switch (job.phase) {
    case 'waiting': return job.step ?? 'up next';
    case 'uploading': return job.progress !== undefined ? `${Math.min(100, Math.floor(job.progress * 100))}%` : job.step ?? 'uploading';
    case 'processing': return 'converting';
    case 'publishing': return job.step ?? 'publishing';
    case 'retrying': return 'retrying';
    case 'awaiting-publication': return 'almost';
    case 'done': return 'up';
    case 'failed': return reasonWord(job.error);
  }
}

/** The upload list in sections: an album's tracks under it (numbered, in order), a lone track on its own. */
export type UploadSection<Cover> =
  | { kind: 'album'; name: string; items: PillItem<Cover>[]; done: number; problems: number; cover?: Cover }
  | { kind: 'track'; item: PillItem<Cover> };

export function uploadSections<Cover>(items: readonly PillItem<Cover>[]): UploadSection<Cover>[] {
  const counts = new Map<string, number>();
  for (const item of items) if (item.group) counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
  const sections: UploadSection<Cover>[] = [], albums = new Map<string, Extract<UploadSection<Cover>, { kind: 'album' }>>();
  for (const item of items) {
    // one track going into an album is still one track
    if (!item.group || (counts.get(item.group) ?? 0) < 2) { sections.push({ kind: 'track', item }); continue; }
    let album = albums.get(item.group);
    if (!album) { album = { kind: 'album', name: item.group, items: [], done: 0, problems: 0 }; albums.set(item.group, album); sections.push(album); }
    album.items.push(item);
    if (item.state === 'done') album.done++;
    if (item.state === 'problem') album.problems++;
    if (album.cover === undefined && item.cover !== undefined) album.cover = item.cover;
  }
  return sections;
}
