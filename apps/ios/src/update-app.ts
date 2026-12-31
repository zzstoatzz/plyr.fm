import * as Updates from 'expo-updates';
import { Linking } from 'react-native';

/** Moves to the newest plyr.fm: the update waiting for this build, or the page with the newest build. */
export async function updateApp() {
  const waiting = await Updates.checkForUpdateAsync().then(update => update.isAvailable, () => false);
  if (!waiting) { await Linking.openURL('https://plyr.fm/app'); return; }
  await Updates.fetchUpdateAsync();
  await Updates.reloadAsync();
}
