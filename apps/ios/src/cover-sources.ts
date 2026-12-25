import { artworkSources } from '@plyr/next-core/artwork';

/** What to try, in order, for a cover: a web address, or the file an only-you track's cover is kept in on this device. */
export function coverSources(uri: string | null | undefined, size: number, density: number): string[] {
  return uri && /^(?:https?|file):\/\//i.test(uri) ? artworkSources(uri, size, density) : [];
}
