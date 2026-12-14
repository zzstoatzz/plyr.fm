import type { MediaFile } from './private-music';
import { PlainError } from '../plain-error.ts';

export const MAX_AUDIO_BYTES = 104_857_600;
/** the most plyr.fm storage takes; past MAX_AUDIO_BYTES an upload goes there instead of the PDS */
export const MAX_SERVICE_AUDIO_BYTES = 1_610_612_736;

export function canReplaceTrackAudio(record: Record<string, unknown>): boolean {
  return !['audioSpace', 'audioFileId', 'originalAudioBlob', 'originalFileId', 'originalFileType', 'supportGate'].some(key => Object.hasOwn(record, key))
    && (record.downloadPolicy === undefined || record.downloadPolicy === 'open')
    && (record.visibility === undefined || record.visibility === 'public' || record.visibility === 'unlisted');
}

export function validateReplacementAudio(record: Record<string, unknown>, file: MediaFile): void {
  if (!canReplaceTrackAudio(record)) throw new PlainError('replace protected or restricted audio in the current app.');
  if (!file.type.startsWith('audio/')) throw new PlainError('choose an audio file.');
  if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new PlainError('choose a nonempty audio file.');
  if (file.size > MAX_SERVICE_AUDIO_BYTES) throw new PlainError('audio files are limited to 1.5 GiB.');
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

/** The track as it is with new audio kept in plyr.fm storage (`audioUrl`), its original beside it on the PDS when it fit. */
export function pointedTrackAudio(record: Record<string, unknown>, audio: { audioUrl: string; original?: unknown; fileType: string; duration?: number }): Record<string, unknown> {
  if (!canReplaceTrackAudio(record)) throw new PlainError('replace protected or restricted audio in the current app.');
  const next = { ...record };
  for (const key of ['audioBlob', 'audioUrl', 'audioFileId', 'originalAudioBlob', 'originalFileId', 'originalFileType', 'duration']) delete next[key];
  next.audioUrl = audio.audioUrl;
  // plyr.fm serves stored audio only once the record says, in so many words, that it's open
  next.downloadPolicy = 'open';
  if (audio.original) next.audioBlob = audio.original;
  next.fileType = audio.fileType.slice(0, 16);
  if (audio.duration !== undefined && Number.isFinite(audio.duration) && audio.duration > 0) next.duration = Math.round(audio.duration);
  return next;
}

export class TrackWriteUnconfirmed extends PlainError {
  constructor() { super('could not confirm the saved track. reload the latest version before saving again.'); }
}
