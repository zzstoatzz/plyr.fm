import { useRef } from 'react';
import { Stack, useIsFocused } from 'expo-router';
import { useAppearance } from '../../../src/appearance';
import { CoverWaits } from '../../../src/CatalogPieces';

export const unstable_settings = {
  anchor: 'index',
  search: { anchor: 'search' },
  library: { anchor: 'library' },
  publish: { anchor: 'upload' },
  you: { anchor: 'portal' }
};

export default function TabStack() {
  const theme = useAppearance();
  // the system's tab bar mounts every tab at launch: one you haven't opened yet doesn't load covers ahead of the one you're looking at
  const opened = useRef(false);
  if (useIsFocused()) opened.current = true;
  return <CoverWaits.Provider value={!opened.current}>
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.background } }} />
  </CoverWaits.Provider>;
}
