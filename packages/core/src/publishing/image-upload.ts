import { PlainError } from '../plain-error.ts';
import { UNREADABLE_ARTWORK } from './artwork-model.ts';
import { pictureOnly } from './image-metadata.ts';

/** The bytes of a cover or avatar to upload. Every image a person picks goes through here on its way to their PDS. */
export function imageUpload(bytes: ArrayBuffer): ArrayBuffer {
  const picture = pictureOnly(new Uint8Array(bytes));
  if (!picture) throw new PlainError(UNREADABLE_ARTWORK);
  return picture.slice().buffer;
}
