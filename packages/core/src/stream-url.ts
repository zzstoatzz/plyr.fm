import { audioOrigin } from './downloads/manifest.ts';

const stored = new RegExp(`^${audioOrigin.replaceAll('.', '\\.')}/audio/b[a-z2-7]{58}$`);

/**
 * The address to play a public track from. plyr's own copy of an upload is asked for from its first sound
 * (`?stream`, services/audio stream-start.ts): Chrome is seconds late starting an mp3 that has its cover inside.
 * Only for playing. A download takes the address as it is, the artist's exact file.
 */
export function streamUrl(url: string): string {
  return stored.test(url) ? `${url}?stream` : url;
}
