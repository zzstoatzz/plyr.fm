import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Link, router, usePathname, useSegments, type Href } from 'expo-router';
import { useAppearance } from './appearance';
import { pageFrame } from './controls';
import { ArrowLeft, ChartBar, GearSix as Settings, GlobeHemisphereWest, Radio } from './icons';
import { LinksMenu } from './LinksMenu';
import { screenHeader, TAB_ROOTS } from './screen-header';
import { HEADER_SCALE, Text } from './Text';

const ICON = 21;
const ACTIONS: Record<string, { label: string; href: Href; icon: typeof Radio }[]> = {
  '/': [{ label: 'Radio', href: '/radio', icon: Radio }, { label: 'Atlas', href: '/atlas', icon: GlobeHemisphereWest }, { label: 'Stats', href: '/stats', icon: ChartBar }],
  '/portal': [{ label: 'Settings', href: '/settings', icon: Settings }],
};

/**
 * The top of a tab. Each tab has its own, so it arrives with the page: a slide along the tabs shows pages before JavaScript hears of them.
 * A tab's first page has its name large on the left; every page opened from it has a way back and its name in the middle of the screen.
 */
export function TabHeader({ tab }: { tab: string }) {
  const theme = useAppearance();
  const current = usePathname();
  const segments: readonly string[] = useSegments();
  // the address is the open tab's. a tab out of sight keeps the header it was left with
  const [path, setPath] = useState(TAB_ROOTS[tab]);
  if (segments[1] === tab && current !== path) setPath(current);

  const { name, kind, open } = screenHeader(path);
  if (path === TAB_ROOTS[tab]) return <View style={styles.bar}>
    {path === '/' && <LinksMenu />}
    <Text accessibilityRole="header" aria-level={1} numberOfLines={1} maxFontSizeMultiplier={HEADER_SCALE}
      style={[styles.root, { color: theme.text, fontFamily: theme.fontFamily, fontSize: 26 * theme.scale }]}>{name}</Text>
    {/* the last icon, not the space around it, ends where the page does */}
    <View style={[styles.actions, { marginRight: (theme.grow(ICON, 1.3) - 44) / 2 }]}>
      {(ACTIONS[path] ?? []).map(({ label, href, icon: Icon }) => <Link key={label} href={href} asChild>
        <Pressable accessibilityRole="link" accessibilityLabel={label} style={styles.action}><Icon size={theme.grow(ICON, 1.3)} color={theme.muted} /></Pressable>
      </Link>)}
    </View>
  </View>;
  return <View style={[styles.bar, !open && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: theme.hairline }]}>
    <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.canGoBack() ? router.back() : router.replace('/')} style={styles.side}>
      <ArrowLeft color={theme.text} size={22} />
    </Pressable>
    <Text accessibilityRole={name ? 'header' : undefined} aria-level={name ? 1 : undefined} numberOfLines={1} maxFontSizeMultiplier={HEADER_SCALE}
      style={[styles.name, { fontFamily: theme.fontFamily }, name ? { color: theme.text, fontSize: 17 * theme.scale, fontWeight: '700' } : { color: theme.muted, fontSize: 14 * theme.scale, fontWeight: '600' }]}>{name ?? kind}</Text>
    {/* as wide as the way back, so the name is in the middle of the screen and not of what's left of it */}
    <View style={styles.side} />
  </View>;
}

const styles = StyleSheet.create({
  bar: { ...pageFrame, minHeight: 52, flexDirection: 'row', alignItems: 'center' },
  root: { flex: 1, fontWeight: '800', letterSpacing: -0.8, textTransform: 'lowercase' },
  name: { flex: 1, textAlign: 'center', textTransform: 'lowercase' },
  side: { width: 44, minHeight: 44, justifyContent: 'center' },
  actions: { flexDirection: 'row' },
  action: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
