import { PlainError } from '@plyr/next-core/plain-error';
import type { MediaFile } from '@plyr/next-core/publishing/private-music';
import { UPLOAD_PART_BYTES, type ChunkReader } from '@plyr/next-core/publishing/upload-model';
export function openUploadReader(file: MediaFile): ChunkReader {
  if (!(file instanceof Blob)) throw new PlainError('select the audio file again.');
  return { size: file.size, async read(offset, length) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1 || length > UPLOAD_PART_BYTES || offset + length > file.size) throw new Error('invalid audio part range.');
    return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  }, close() {} };
}
