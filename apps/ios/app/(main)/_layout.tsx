import { DarkTheme, DefaultTheme, Tabs, ThemeProvider } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { useAppearance } from '../../src/appearance';
import { useAuth } from '../../src/auth';
import { useTrackPlaybackState } from '../../src/playback-context';
import { GlassTabBar } from '../../src/GlassTabBar';
import { useRadio } from '../../src/radio-session';
import { usesLiquidTabs } from '../../src/tab-platform';

export default function MainLayout() {
  if (!usesLiquidTabs) return <Tabs backBehavior="history" tabBar={() => null} screenOptions={{ headerShown: false }} />;
  return <LiquidTabs />;
}

function LiquidTabs() {
  const theme = useAppearance();
  const { did } = useAuth();
  const { current } = useTrackPlaybackState();
  const radio = useRadio();
  const base = theme.dark ? DarkTheme : DefaultTheme;
  const contentStyle = { backgroundColor: theme.background };
  const hasPlayer = !!current || !!(radio.station && radio.song && radio.snapshot);
  // the system still holds the tabs and their pages; its bar is hidden and ours is drawn over them
  return <ThemeProvider value={{ ...base, colors: { ...base.colors, ...contentStyle } }}>
    <NativeTabs backBehavior="history" hidden>
      {['(home)', '(search)', '(library)', '(publish)', '(you)'].map(name => <NativeTabs.Trigger key={name} name={name} hidden={name === '(publish)' && !did} contentStyle={contentStyle} />)}
    </NativeTabs>
    <GlassTabBar hasPlayer={hasPlayer} />
  </ThemeProvider>;
}
