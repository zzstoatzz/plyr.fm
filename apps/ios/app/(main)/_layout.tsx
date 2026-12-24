import { DarkTheme, DefaultTheme, Tabs, ThemeProvider } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { PixelRatio } from 'react-native';
import { useAppearance } from '../../src/appearance';
import { useAuth } from '../../src/auth';
import { useMyAvatar } from '../../src/use-my-avatar';
import { useTrackPlaybackState } from '../../src/playback-context';
import { PlayerBar } from '../../src/PlayerBar';
import { RadioPlayback, useRadio } from '../../src/radio-session';
import { useTabIcons } from '../../src/icon-packs/tab-icons';
import { usesLiquidTabs } from '../../src/tab-platform';

export default function MainLayout() {
  if (!usesLiquidTabs) return <Tabs backBehavior="history" tabBar={() => null} screenOptions={{ headerShown: false }} />;
  return <LiquidTabs />;
}

function LiquidTabs() {
  const theme = useAppearance();
  const { did } = useAuth();
  const tabIcon = useTabIcons();
  const avatar = useMyAvatar(did);
  const { current } = useTrackPlaybackState();
  const radio = useRadio();
  const base = theme.dark ? DarkTheme : DefaultTheme;
  const contentStyle = { backgroundColor: theme.background };
  const hasPlayer = !!current || !!(radio.station && radio.song && radio.snapshot);
  return <ThemeProvider value={{ ...base, colors: { ...base.colors, ...contentStyle } }}>
    <NativeTabs backBehavior="history" minimizeBehavior="never" tintColor={theme.accent}
      unstable_nativeProps={{ ios: { bottomAccessoryHidden: !hasPlayer } }}>
      <NativeTabs.BottomAccessory><LiquidPlayerAccessory /></NativeTabs.BottomAccessory>
      <NativeTabs.Trigger name="(home)" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Icon {...tabIcon('home', { default: 'house', selected: 'house.fill' })} />
        <NativeTabs.Trigger.Label>home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(search)" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Icon {...tabIcon('search', 'magnifyingglass')} />
        <NativeTabs.Trigger.Label>search</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(library)" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Icon {...tabIcon('library', 'books.vertical')} />
        <NativeTabs.Trigger.Label>library</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(publish)" hidden={!did} contentStyle={contentStyle}>
        <NativeTabs.Trigger.Icon {...tabIcon('upload', 'plus.circle')} />
        <NativeTabs.Trigger.Label>upload</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(you)" contentStyle={contentStyle}>
        {avatar && did ? <NativeTabs.Trigger.Icon src={{ uri: avatar, width: 22, height: 22, scale: PixelRatio.get() }} renderingMode="original" />
          : <NativeTabs.Trigger.Icon sf={did ? 'person.crop.circle' : 'person.crop.circle.badge.plus'} />}
        <NativeTabs.Trigger.Label>{did ? 'you' : 'sign in'}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  </ThemeProvider>;
}

function LiquidPlayerAccessory() {
  const placement = NativeTabs.BottomAccessory.usePlacement();
  return placement === 'regular' ? <RadioPlayback><PlayerBar accessory /></RadioPlayback> : null;
}
