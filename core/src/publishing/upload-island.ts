import { jobLine, type UploadJobView } from './upload-queue-model.ts';

/** What the upload island shows: a short word or two beside the camera, plus the full sentence for VoiceOver. */
export type UploadIsland = { phase: 'active' | 'done' | 'failed'; title: string; summary: string; progress?: number; announce: string };

export function uploadIsland(job: Pick<UploadJobView, 'title' | 'phase' | 'progress' | 'error' | 'kind' | 'step'>): UploadIsland | undefined {
  const island = step(job);
  return island && { ...island, title: job.title };
}

function step(job: Pick<UploadJobView, 'title' | 'phase' | 'progress' | 'error' | 'kind' | 'step'>): Omit<UploadIsland, 'title'> | undefined {
  const announce = jobLine({ id: '', owner: '', ...job });
  switch (job.phase) {
    case 'waiting': return { phase: 'active', summary: job.step ?? 'up next', announce };
    case 'uploading': return job.progress === undefined ? { phase: 'active', summary: job.step ?? 'uploading', announce }
      : { phase: 'active', summary: `${Math.min(100, Math.floor(job.progress * 100))}%`, progress: Math.min(1, job.progress), announce };
    case 'processing': return { phase: 'active', summary: 'converting', announce };
    case 'publishing': return { phase: 'active', summary: job.step ?? 'publishing', announce };
    case 'retrying': return { phase: 'active', summary: 'retrying', announce };
    // The queue stops here and recovery finishes it later, so the island folds away like a finish.
    case 'awaiting-publication': return { phase: 'done', summary: 'almost', announce };
    case 'done': return { phase: 'done', summary: job.kind === 'replace' ? 'replaced' : 'uploaded', announce };
    case 'failed': return { phase: 'failed', summary: job.kind === 'replace' ? 'kept old' : 'failed', announce };
  }
}

/** The job the island follows: the one moving now, else whichever just finished. */
export function islandJob<T extends Pick<UploadJobView, 'phase' | 'step'>>(jobs: readonly T[], changed: T): T {
  const moving = jobs.find(job => (job.phase !== 'waiting' || !!job.step) && job.phase !== 'done' && job.phase !== 'failed' && job.phase !== 'awaiting-publication');
  return changed.phase === 'done' || changed.phase === 'failed' ? changed : moving ?? changed;
}
