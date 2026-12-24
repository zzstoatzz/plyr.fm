// Where the sound starts in an mp3 that carries its cover inside.
//
// Chrome reads about 2.6 MB of an mp3 whose ID3 tag holds a picture before it knows the length: 2.7 s to sound
// on a phone, 13 s on a slow one, against under a second without it (measured 12-24). Players ask for
// /audio/{cid}?stream, which is the same object from the first audio frame on. Nothing is stored twice, and
// without `?stream` the address still answers with the artist's exact bytes.

const HEADER = 10;
/** Smaller tags (text, no picture) cost nothing worth a second read. */
const WORTH_SKIPPING = 16 * 1024;

const known = new Map<string, number>();
const remember = (key: string, start: number) => {
  if (known.size >= 5000) known.clear();
  known.set(key, start);
  return start;
};

/** The byte the first audio frame starts at, or 0 to serve the object whole. An object's bytes never change, so neither does this. */
export async function streamStart(bucket: Pick<R2Bucket, "get">, key: string): Promise<number> {
  const before = known.get(key);
  if (before !== undefined) return before;
  const read = async (offset: number, length: number) => {
    const part = await bucket.get(key, { range: { offset, length } });
    return part && new Uint8Array(await part.arrayBuffer());
  };
  const head = await read(0, HEADER);
  if (!head) return 0;
  const end = tagEnd(head);
  if (end < WORTH_SKIPPING) return remember(key, 0);
  // a tag that lies about its length would cut into the sound, so the skip has to land on an mpeg frame
  const frame = await read(end, 2).catch(() => null);
  return remember(key, frame && frame.length === 2 && frame[0] === 0xff && (frame[1] & 0xe0) === 0xe0 ? end : 0);
}

/** Where an ID3v2 tag at the front ends (its size is four 7-bit bytes), or 0 without one. */
export function tagEnd(head: Uint8Array): number {
  if (head.length < HEADER || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return 0;
  const size = head.subarray(6, 10);
  if (size.some(byte => byte > 0x7f)) return 0;
  return HEADER + (size[0] << 21 | size[1] << 14 | size[2] << 7 | size[3]) + (head[5] & 0x10 ? HEADER : 0);
}

export type Span = { start: number; end: number };

/** The one range a request asks for within `size` bytes: none (or several) means all of it, null that it can't be met. */
export function requestedSpan(header: string | null, size: number): Span | undefined | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (!match[1] && !match[2])) return undefined;
  if (!match[1]) return Number(match[2]) === 0 ? null : { start: Math.max(size - Number(match[2]), 0), end: size - 1 };
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (match[2] && Number(match[2]) < start) return undefined;
  return start >= size ? null : { start, end };
}
