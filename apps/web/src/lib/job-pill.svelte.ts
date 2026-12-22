import { pillStore, type PillView } from '@plyr/next-core/job-pill';
import type { MediaFile } from '@plyr/next-core/publishing/private-music';

/** The one ring pill for this tab's background jobs; see packages/core/src/job-pill.ts. */
export const jobPill = pillStore<MediaFile | string>();
export const pill = $state({ view: undefined as PillView<MediaFile | string> | undefined });
jobPill.subscribe(() => { pill.view = jobPill.view(); });
