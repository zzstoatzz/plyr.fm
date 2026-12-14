import { PlainError } from '../plain-error.ts';
import type { Track } from '../api';
import { isPrivateTrack } from '../track-access.ts';

export function publicTrackReference(track: Track): { uri: string; cid: string } {
  if (isPrivateTrack(track)) throw new PlainError('private tracks cannot be included in public records.');
  if (!track.record.cid) throw new Error('track has no verified cid');
  return { uri: track.record.uri, cid: track.record.cid };
}

export function assertPublicCollection(value: unknown, listCollection: string): void {
  if (!value || typeof value !== 'object' || !('$type' in value) || value.$type !== listCollection
    || !('items' in value) || !Array.isArray(value.items)) return;
  for (const item of value.items) {
    const subject: unknown = item && typeof item === 'object' && 'subject' in item ? item.subject : undefined;
    if (subject && typeof subject === 'object' && 'uri' in subject && typeof subject.uri === 'string' && subject.uri.includes('/space/')) {
      throw new PlainError('private tracks cannot be included in public records.');
    }
  }
}
