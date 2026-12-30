import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Link, router, usePathname, useSegments } from 'expo-router';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { pageFrame } from './controls';
import { ArrowLeft, ChartBar, GearSix as Settings, GlobeHemisphereWest, Radio } from './icons';
import { LinksMenu } from './LinksMenu';
import { HEADER_SCALE, Text } from './Text';

const ROOTS: Record<string, string> = { '(home)': '/', '(search)': '/search', '(library)': '/library', '(publish)': '/upload', '(you)': '/portal' };

/** The top of a tab. Each tab has its own, so it arrives with the page: a slide along the tabs shows pages before JavaScript hears of them. */
export function TabHeader({ tab }: { tab: string }) {
  const theme = useAppearance();
  const { did } = useAuth();
  const current = usePathname();
  const segments: readonly string[] = useSegments();
  // the address is the open tab's. a tab out of sight keeps the header it was left with
  const [path, setPath] = useState(ROOTS[tab]);
  if (segments[1] === tab && current !== path) setPath(current);

  const root = path === ROOTS[tab];
  const detail = /^\/(track|u|album|playlist|edit-track)\//.test(path);
  const title = path === '/' ? 'plyr.fm' : path === '/search' ? 'search' : path === '/library' ? 'library' : path === '/portal' && did ? 'you' : undefined;
  const detailTitle = path.startsWith('/u/') ? 'artist' : path.startsWith('/edit-track/') ? 'edit track'
    : path.startsWith('/album/') ? 'album' : path.startsWith('/playlist/') ? 'playlist' : 'track';
  return <View style={{
    ...pageFrame, minHeight: title ? 52 : 48, flexDirection: 'row', alignItems: 'center',
    borderBottomWidth: detail ? StyleSheet.hairlineWidth : 0, borderColor: theme.hairline
  }}>
    {!root && <Pressable accessibilityRole="button" accessibilityLabel="Back"
      onPress={() => router.canGoBack() ? router.back() : router.replace('/')}
      style={{ width: 44, minHeight: 44, justifyContent: 'center' }}><ArrowLeft color={theme.text} size={22} /></Pressable>}
    {path === '/' && <LinksMenu />}
    {title ? <Text accessibilityRole="header" aria-level={1} numberOfLines={1} maxFontSizeMultiplier={HEADER_SCALE}
      style={{ flex: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 26 * theme.scale, fontWeight: '800', letterSpacing: -0.8, textTransform: 'lowercase' }}>{title}</Text>
      : detail ? <Text numberOfLines={1} maxFontSizeMultiplier={HEADER_SCALE} style={{ flex: 1, textAlign: 'center', color: theme.muted, fontSize: 14 * theme.scale, fontWeight: '600', textTransform: 'lowercase' }}>{detailTitle}</Text>
      : <View style={{ flex: 1 }} />}
    {path === '/' && <Link href="/radio" asChild><Pressable accessibilityRole="link" accessibilityLabel="Radio"
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Radio size={theme.grow(21, 1.3)} color={theme.muted} />
    </Pressable></Link>}
    {path === '/' && <Link href="/atlas" asChild><Pressable accessibilityRole="link" accessibilityLabel="Atlas"
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <GlobeHemisphereWest size={theme.grow(21, 1.3)} color={theme.muted} />
    </Pressable></Link>}
    {path === '/' && <Link href="/stats" asChild><Pressable accessibilityRole="link" accessibilityLabel="Stats"
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <ChartBar size={theme.grow(21, 1.3)} color={theme.muted} />
    </Pressable></Link>}
    {path === '/portal' && <Link href="/settings" asChild><Pressable accessibilityRole="link" accessibilityLabel="Settings"
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Settings size={theme.grow(20, 1.3)} color={theme.muted} />
    </Pressable></Link>}
  </View>;
}
