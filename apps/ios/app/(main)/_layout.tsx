import { useMemo } from 'react';
import { DarkTheme, DefaultTheme, Tabs, ThemeProvider } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { useAppearance } from '../../src/appearance';
import { useTrackPlaybackState } from '../../src/playback-context';
import { GlassTabBar } from '../../src/GlassTabBar';
import { useNowPlayingUp } from '../../src/player-sheet';
import { useRadio } from '../../src/radio-session';
import { usesLiquidTabs } from '../../src/tab-platform';

const TABS = ['(home)', '(search)', '(library)', '(publish)', '(you)'];

// our tabs open pages before JavaScript hears of it, so what it says about an earlier page mustn't win
const NATIVE = { rejectStaleNavStateUpdates: true };

export default function MainLayout() {
  return usesLiquidTabs ? <LiquidTabs /> : <PlainTabs />;
}

// Android and iPhones before iOS 26
function PlainTabs() {
  const theme = useAppearance();
  // the router's own background is light in either theme, and each tab's header sits right on it.
  // it draws only the tabs named here: with none, the pages are blank
  return <Tabs backBehavior="history" tabBar={() => null} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: theme.background } }}>
    {TABS.map(name => <Tabs.Screen key={name} name={name} />)}
  </Tabs>;
}

function LiquidTabs() {
  const theme = useAppearance();
  const { current } = useTrackPlaybackState();
  const radio = useRadio();
  const base = theme.dark ? DarkTheme : DefaultTheme;
  const contentStyle = { backgroundColor: theme.background };
  const pages = useMemo(() => ({ ...base, colors: { ...base.colors, background: theme.background } }), [base, theme.background]);
  const nowPlayingUp = useNowPlayingUp();
  const hasPlayer = !!current || nowPlayingUp || !!(radio.station && radio.song && radio.snapshot);
  // the system still holds the tabs and their pages; its bar is hidden and ours is drawn over them, and says which show.
  // always all of them here: the router builds every tab again when the list changes, and the old ones take the room kept for our bar
  return <ThemeProvider value={pages}>
    <NativeTabs backBehavior="history" hidden unstable_nativeProps={NATIVE}>
      {TABS.map(name => <NativeTabs.Trigger key={name} name={name} contentStyle={contentStyle} />)}
    </NativeTabs>
    <GlassTabBar hasPlayer={hasPlayer} />
  </ThemeProvider>;
}
