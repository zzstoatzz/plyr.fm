import { publicTrackReference } from '../publishing/track-reference.ts';
import type { AlbumEntry } from './album-membership.ts';
import type { CollectionItem } from './collection-order.ts';

/** An edit in progress: entries are indices into the saved items, or tracks being added to an album. */
export interface CollectionDraft { name: string; entries: AlbumEntry[]; cover: boolean }

/** Whether saving the draft would change anything: a new cover, another name, or tracks added, removed or moved. */
export function draftChanged(draft: CollectionDraft, saved: { name: string; count: number }) {
  return draft.cover || draft.name.trim() !== saved.name.trim() || draft.entries.length !== saved.count
    || draft.entries.some((entry, index) => entry !== index);
}

/** What a public playlist holds once the draft is saved. A track that stays keeps its item exactly as it was stored. */
export function playlistItems(items: readonly CollectionItem[], entries: readonly AlbumEntry[]): CollectionItem[] {
  return entries.map(entry => typeof entry === 'number' ? items[entry] : { subject: publicTrackReference(entry) });
}

/**
 * The writes that turn a stored playlist into the draft when the store only removes and reorders one step at a time:
 * the subjects to remove, then the order of those left, or undefined when it stays.
 */
export function playlistSteps(subjects: readonly string[], entries: readonly AlbumEntry[]) {
  const kept = entries.filter((entry): entry is number => typeof entry === 'number');
  const keep = new Set(kept);
  const removed = subjects.filter((_, index) => !keep.has(index));
  const moved = kept.some((entry, index) => entry !== [...kept].sort((a, b) => a - b)[index]);
  return { removed, order: moved ? kept.map(entry => subjects[entry]) : undefined };
}
