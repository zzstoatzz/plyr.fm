import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Stack, useNavigation } from 'expo-router';
import { useAppearance } from '../../../src/appearance';
import { CoverWaits } from '../../../src/CatalogPieces';
import { TabHeader } from '../../../src/TabHeader';

export const unstable_settings = {
  anchor: 'index',
  search: { anchor: 'search' },
  library: { anchor: 'library' },
  publish: { anchor: 'upload' },
  you: { anchor: 'portal' }
};

const ORDER = ['(home)', '(search)', '(library)', '(publish)', '(you)'];

export default function TabStack({ segment }: { segment: string }) {
  const theme = useAppearance();
  const navigation = useNavigation();
  // the system's tab bar mounts every tab at launch: one you haven't opened yet doesn't load covers ahead of the one you're looking at.
  // a moment later it does, one tab after another, so a first visit has its pictures. passing over a tab afterwards doesn't draw its stack again
  const [ready, setReady] = useState(() => navigation.isFocused());
  useEffect(() => {
    if (ready) return;
    const visited = navigation.addListener('focus', () => setReady(true));
    const turn = setTimeout(() => setReady(true), 3000 + 400 * ORDER.indexOf(segment));
    return () => { visited(); clearTimeout(turn); };
  }, [navigation, ready, segment]);
  return <CoverWaits.Provider value={!ready}>
    {/* the stack comes first because the system looks for the page's list down the first views; the header still sits on top */}
    <View style={{ flex: 1, flexDirection: 'column-reverse' }}>
      <View style={{ flex: 1 }}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.background } }} />
      </View>
      <TabHeader tab={segment} />
    </View>
  </CoverWaits.Provider>;
}
