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
    case 'retrying': return 'paused';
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
  if (text.includes("can't be reached") || text.includes('offline')) return 'offline';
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
    case 'retrying': return 'paused';
    case 'awaiting-publication': return 'almost';
    case 'done': return 'up';
    case 'failed': return reasonWord(job.error);
  }
}
