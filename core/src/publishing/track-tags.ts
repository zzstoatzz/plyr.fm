import { PlainError } from '../plain-error.ts';
export function normalizeTrackTags(tags: readonly string[]): string[] {
  const normalized = [...new Set(tags.map(tag => tag.toLowerCase().replace(/\s+/gu, ' ').replace(/^[ -]+|[ -]+$/gu, '')).filter(Boolean))];
  if (normalized.length > 20) throw new PlainError('use up to 20 tags.');
  if (normalized.some(tag => tag.includes('\0'))) throw new PlainError('a tag has a character plyr.fm can’t save. remove it and try again.');
  if (normalized.some(tag => new TextEncoder().encode(tag).length > 50)) throw new PlainError('a tag is too long. try a shorter tag.');
  return normalized;
}

export function recordTags(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((tag): tag is string => typeof tag === 'string')) throw new PlainError('could not read track tags.');
  return value;
}
