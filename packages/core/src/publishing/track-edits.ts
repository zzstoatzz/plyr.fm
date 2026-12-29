import type { DownloadPolicy } from '../pds';
import { withTrackSelfLabels } from '../content-labels.ts';
import { PlainError } from '../plain-error.ts';
import type { MediaFile } from './private-music';
import { normalizeTrackTags } from './track-tags.ts';

export class TrackRevisionConflict extends PlainError {
  constructor() { super('this track changed elsewhere. reload the latest version before saving.'); }
}

export interface TrackEdits {
  /** undefined leaves them as they are */
  tags?: string[];
  title: string;
  album: string;
  description: string;
  /** a new cover (File), remove it (null), or keep it (undefined) */
  artwork?: MediaFile | null;
  /** in home, latest and top tracks; undefined leaves it as it is */
  listed?: boolean;
  downloads?: DownloadPolicy;
  /** the explicit and sexual self-labels; undefined leaves each as it is */
  explicit?: boolean;
  sexual?: boolean;
}

/** a track's record at one version, in the public repo or the private space */
export interface TrackRevision { uri: string; cid: string; value: unknown }

/** The record with the edits made, wherever it's kept: everything the form doesn't show stays as it was. A new cover is left to the caller, who uploads it. */
export function editedRecord(value: unknown, edits: TrackEdits): Record<string, unknown> {
  const tags = edits.tags === undefined ? undefined : normalizeTrackTags(edits.tags);
  const record = { ...(value as Record<string, unknown>) };
  if (tags !== undefined) record.tags = tags;
  if (!edits.title.trim()) throw new PlainError('a track needs a title');
  record.title = edits.title.trim();
  for (const key of ['album', 'description'] as const) {
    const text = edits[key].trim();
    if (text) record[key] = text;
    else if (record[key]) delete record[key];
  }
  if (edits.listed === true) delete record.visibility;
  else if (edits.listed === false) record.visibility = 'unlisted';
  if (edits.downloads) record.downloadPolicy = edits.downloads;
  if (edits.artwork === null) {
    delete record.imageBlob;
    delete record.imageUrl;
  }
  return withTrackSelfLabels(record, { explicit: edits.explicit, sexual: edits.sexual });
}
