import type { PillItem, PillState } from '../job-pill.ts';
import { jobLine, type UploadJobView } from './upload-queue-model.ts';

/** How far along a job is, as one number: the transfer is the first 60%, converting and publishing the rest. */
function progressOf(job: UploadJobView) {
  switch (job.phase) {
    case 'uploading': return 0.6 * (job.progress ?? 0);
    case 'processing': return 0.75;
    case 'publishing': return 0.92;
    default: return undefined;
  }
}

function stateOf(job: UploadJobView, online: boolean): PillState {
  switch (job.phase) {
    case 'waiting': return online ? 'waiting' : 'paused';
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
      ...(state === 'problem' ? { reason: job.phase === 'awaiting-publication' ? 'almost' : job.phase === 'done' ? 'not in album' : reasonWord(job.error) } : {}),
      detail: jobLine(job),
      ...(image === undefined ? {} : { cover: image }),
      ...((job.phase === 'done') && job.uri && trackHref ? { href: trackHref(job.uri) } : {}),
    };
  });
}

/** One word for where a job is, for rows that sit beside its title. */
export function phaseWord(job: Pick<UploadJobView, 'phase' | 'progress' | 'error'>): string {
  switch (job.phase) {
    case 'waiting': return 'up next';
    case 'uploading': return job.progress === undefined ? 'uploading' : `${Math.min(100, Math.floor(job.progress * 100))}%`;
    case 'processing': return 'converting';
    case 'publishing': return 'publishing';
    case 'retrying': return 'paused';
    case 'awaiting-publication': return 'almost';
    case 'done': return 'up';
    case 'failed': return reasonWord(job.error);
  }
}
