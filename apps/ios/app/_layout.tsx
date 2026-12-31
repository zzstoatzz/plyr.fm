import { HEADER_SCALE, Text } from '../src/Text';
import { type Icon, House, MagnifyingGlass as Search, Books as Library, UserCircle as UserRound, UploadTab as CirclePlus, SignIn } from '../src/icons';
import { Link, Stack, router, usePathname, useSegments, type Href } from 'expo-router';
import { useEffect } from 'react';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Pressable, View } from 'react-native';
import { AppearanceProvider, useAppearance } from '../src/appearance';
import { restoreAuth, useAuth } from '../src/auth';
import { useCrashReports } from '../src/use-crash-reports';
import { PlaybackProvider } from '../src/playback';
import { RadioPlayback, RadioProvider } from '../src/radio-session';
import { PlayerBar } from '../src/PlayerBar';
import { Toasts } from '../src/Toasts';
import { JamArrivals, JamWatchHost } from '../src/jam/JamArrivals';
import { EndedJamsHost } from '../src/jam/EndedJams';
import { SleepTimerHost } from '../src/sleep-timer';
import { SpeedLogHost } from '../src/speed-log/SpeedLogHost';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { PreferencesProvider } from '../src/preference-context';
import { Cover } from '../src/CatalogPieces';
import { useMyAvatar } from '../src/use-my-avatar';
import { usePreferences } from '../src/preferences';
import { useWearPack } from '../src/icon-packs/use-wear-pack';
import { searchAgain } from '../src/search-again';
import { usesLiquidTabs } from '../src/tab-platform';
import { UploadQueueHost } from '../src/publishing/UploadQueue';
import { PdsAudioHost } from '../src/PdsAudio';
import { TermsHost } from '../src/TermsPrompt';
import { LegacyGatedHost } from '../src/LegacyGated';
import { SiriHost } from '../src/siri/SiriHost';
import { LinkHost } from '../src/LinkHost';
import { AccountMenuHost } from '../src/account/AccountMenu';
import { accountSlide, holdAccount } from '../src/account/account-hold';

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    PlyrComic: require('../assets/fonts/ComicNeue-Regular.ttf'),
    PlyrComicBold: require('../assets/fonts/ComicNeue-Bold.ttf')
  });
  const auth = useAuth();
  const prefs = usePreferences(auth);
  useWearPack(prefs.preferences);
  useEffect(() => { void restoreAuth(); }, []);
  useCrashReports();
  if (!fontsLoaded && !fontError) return null;
  return <GestureHandlerRootView style={{ flex: 1 }}><PreferencesProvider value={prefs}>
    <AppearanceProvider preferences={prefs.preferences}>
      <PlaybackProvider playThrough={prefs.preferences.playThrough} keepPlaying={prefs.preferences.keepPlaying} hiddenTags={prefs.preferences.hiddenTags} volume={prefs.preferences.volume}>
        <SpeedLogHost />
        <RadioProvider>
          <UploadQueueHost />
          <Shell />
          <AccountMenuHost />
          <PdsAudioHost />
          <LegacyGatedHost />
          <SiriHost />
          <LinkHost />
          <JamWatchHost />
          <EndedJamsHost />
          <TermsHost />
          <RadioPlayback><SleepTimerHost /></RadioPlayback>
        </RadioProvider>
      </PlaybackProvider>
    </AppearanceProvider>
  </PreferencesProvider></GestureHandlerRootView>;
}

/** The tabs where there's no liquid glass. A part of its own, because it follows the address and the frame around it needn't. */
function BottomTabs() {
  const theme = useAppearance();
  const path = usePathname();
  const segments: readonly string[] = useSegments();
  const tab = segments[1];
  const auth = useAuth();
  const avatar = useMyAvatar(auth.did);
  // holding the you tab opens your accounts, like the desktop chip on web
  const insets = useSafeAreaInsets();
  const hold = () => holdAccount(insets.bottom + 48 + 8);
  const tabs: { label: string; href: Href; icon: Icon; active: boolean }[] = [
    { label: 'Home', href: '/(main)/(home)', icon: House, active: tab === '(home)' },
    { label: 'Search', href: '/(main)/(search)/search', icon: Search, active: tab === '(search)' },
    { label: 'Library', href: '/(main)/(library)/library', icon: Library, active: tab === '(library)' },
    ...(auth.did ? [{ label: 'Upload', href: '/(main)/(publish)/upload' as Href, icon: CirclePlus, active: tab === '(publish)' }] : []),
    { label: auth.did ? 'You' : 'Sign in', href: '/(main)/(you)/portal', icon: auth.did ? UserRound : SignIn, active: tab === '(you)' }
  ];
  return <SafeAreaView edges={['bottom']} role="navigation" {...accountSlide} accessibilityLabel="Main navigation" style={{
    flexDirection: 'row', paddingHorizontal: 8, width: '100%',
    backgroundColor: theme.surface,
    borderTopWidth: 1, borderColor: theme.line
  }}>
    {tabs.map(({ label, href, icon: Icon, active }) => <Link key={label} href={href} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={label} accessibilityShowsLargeContentViewer accessibilityLargeContentTitle={label} aria-current={active ? 'page' : undefined} accessibilityState={{ selected: active }}
        onPress={active && path === '/search' ? searchAgain : undefined}
        onLongPress={label === 'You' ? hold : undefined}
        accessibilityActions={label === 'You' ? [{ name: 'longpress', label: 'your accounts' }] : undefined}
        onAccessibilityAction={label === 'You' ? event => { if (event.nativeEvent.actionName === 'longpress') hold(); } : undefined}
        style={{ minHeight: 48, flex: 1, paddingHorizontal: 8, borderRadius: 12, gap: 2,
          flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        {label === 'You' && avatar ? <View style={{ borderRadius: 13, borderWidth: 1.5, borderColor: active ? theme.accent : 'transparent', padding: 1 }}><Cover uri={avatar} size={22} round instant /></View>
          : <Icon size={22} color={active ? theme.accent : theme.muted} weight={active ? 'fill' : 'regular'} />}
        <Text numberOfLines={1} maxFontSizeMultiplier={HEADER_SCALE} style={{ color: active ? theme.accent : theme.muted, fontSize: 10 * theme.scale, fontWeight: active ? '700' : '500', textTransform: 'lowercase' }}>{label}</Text>
      </Pressable>
    </Link>)}
  </SafeAreaView>;
}

function Shell() {
  const theme = useAppearance();
  const dock = !usesLiquidTabs && <RadioPlayback><PlayerBar /></RadioPlayback>;
  return <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}>
    <StatusBar style={theme.dark ? 'light' : 'dark'} animated />
    <View testID="app-frame" style={{ flex: 1, width: '100%', overflow: 'hidden' }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Toasts />
        <JamArrivals navigate={router.navigate} />
        {/* on iPhone the clock and battery take their color from the page's screen, which goes by the phone's theme unless told */}
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.background }, statusBarStyle: theme.dark ? 'light' : 'dark' }}>
          <Stack.Screen name="(main)" />
        </Stack>
        {dock}
        {!usesLiquidTabs && <BottomTabs />}
      </View>
    </View>
  </SafeAreaView>;
}
