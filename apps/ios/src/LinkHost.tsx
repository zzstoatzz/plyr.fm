import { useEffect } from 'react';
import { addEventListener } from 'expo-linking';
import { redirectSystemPath } from '../app/+native-intent';
import { playerSheet } from './player-sheet';

/** The router opens a link's page under now playing, so now playing makes way when a link arrives. */
export function LinkHost() {
  useEffect(() => {
    const links = addEventListener('url', ({ url }) => {
      if (redirectSystemPath({ path: url, initial: false }) !== null) playerSheet.close?.();
    });
    return () => links.remove();
  }, []);
  return null;
}
