import { Platform, Share } from 'react-native';
import { formatPlaybackEvents, playbackEvents } from '@plyr/next-core/playback-diagnostics';
import { shareOpen } from './share-open';
import { toast } from './toast';

export async function sharePlaybackLog(signedIn: boolean, authReady: boolean) {
  const text = formatPlaybackEvents(playbackEvents(), { platform: Platform.OS, version: String(Platform.Version), signedIn, authReady });
  try {
    await shareOpen.during(() => Share.share({ message: text }));
  } catch {
    toast.error('could not share the playback log');
  }
}
