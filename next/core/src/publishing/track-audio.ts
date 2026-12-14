import type { MediaFile } from './private-music';
import { PlainError } from '../plain-error.ts';

export const MAX_AUDIO_BYTES = 104_857_600;

export function canReplaceTrackAudio(record: Record<string, unknown>): boolean {
  return !['audioSpace', 'audioFileId', 'originalAudioBlob', 'originalFileId', 'originalFileType', 'supportGate'].some(key => Object.hasOwn(record, key))
    && (record.downloadPolicy === undefined || record.downloadPolicy === 'open')
    && (record.visibility === undefined || record.visibility === 'public' || record.visibility === 'unlisted');
}

export function validateReplacementAudio(record: Record<string, unknown>, file: MediaFile): void {
  if (!canReplaceTrackAudio(record)) throw new PlainError('replace protected or restricted audio in the current app.');
  if (!file.type.startsWith('audio/')) throw new PlainError('choose an audio file.');
  if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new PlainError('choose a nonempty audio file.');
  if (file.size > MAX_AUDIO_BYTES) throw new PlainError('replacement audio is limited to 100 MiB.');
}

/** `sniffedType` is the container the bytes turned out to be, which wins over the file's name. */
export function replacedTrackAudio(record: Record<string, unknown>, file: MediaFile, blob: unknown, duration?: number, sniffedType?: string): Record<string, unknown> {
  validateReplacementAudio(record, file);
  const next = { ...record };
  for (const key of ['audioUrl', 'audioFileId', 'originalAudioBlob', 'originalFileId', 'originalFileType', 'duration']) delete next[key];
  next.audioBlob = blob;
  const extension = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() : undefined;
  next.fileType = (sniffedType || extension || file.type.slice('audio/'.length)).slice(0, 16);
  if (duration !== undefined && Number.isFinite(duration) && duration > 0) next.duration = Math.round(duration);
  return next;
}

export class TrackWriteUnconfirmed extends PlainError {
  constructor() { super('could not confirm the saved track. reload the latest version before saving again.'); }
}
