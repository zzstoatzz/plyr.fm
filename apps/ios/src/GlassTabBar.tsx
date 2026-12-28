import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions, type ViewInstance } from 'react-native';
import * as Haptics from 'expo-haptics';
import { GlassView } from 'expo-glass-effect';
import { router, usePathname, useSegments, type Href } from 'expo-router';
import Reanimated, { interpolate, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';
import { trackArtwork } from '@plyr/next-core/artwork';
import { TabEdge, TabFade, type TabEdgeRef } from '../modules/tab-edge';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { holdAccount } from './account/account-hold';
import { Cover } from './CatalogPieces';
import { Books, House, MagnifyingGlass, SignIn, UploadTab, UserCircle, type Icon } from './icons';
import { useTabs } from './behaviors/use-tabs';
import { springTo } from './motion-ui';
import { usePlayback, usePlaybackTime } from './playback';
import { PlayerBar } from './PlayerBar';
import { playerSheet, useFlying } from './player-sheet';
import { RadioPlayback } from './radio-session';
import { useMyAvatar } from './use-my-avatar';

const SIDE = 14;
const ROW = 48;
const PLAYER = 54;
const GAP = 10;
const PILL = 58;
const RISE = 40;
const Glass = Reanimated.createAnimatedComponent(GlassView);

/** The iPhone's tabs with no bar behind them: icons over the page as it blurs out, and the player as the one piece of glass. Scrolling down tucks the player in beside the tabs. */
export function GlassTabBar({ hasPlayer }: { hasPlayer: boolean }) {
  const theme = useAppearance();
  const { did } = useAuth();
  const avatar = useMyAvatar(did);
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const segments: readonly string[] = useSegments();
  const edge = useRef<TabEdgeRef>(null);
  const [away, setAway] = useState(false);
  const tucked = away && hasPlayer;
  const tuck = useSharedValue(0);
  useEffect(() => { tuck.value = theme.reduceMotion ? Number(tucked) : springTo(Number(tucked), 'settle'); }, [tucked, theme.reduceMotion, tuck]);

  const tabs: { group: string; label: string; root: string; href: Href; icon: Icon }[] = [
    { group: '(home)', label: 'home', root: '/', href: '/(main)/(home)', icon: House },
    { group: '(search)', label: 'search', root: '/search', href: '/(main)/(search)/search', icon: MagnifyingGlass },
    { group: '(library)', label: 'library', root: '/library', href: '/(main)/(library)/library', icon: Books },
    ...(did ? [{ group: '(publish)', label: 'upload', root: '/upload', href: '/(main)/(publish)/upload' as Href, icon: UploadTab }] : []),
    { group: '(you)', label: did ? 'you' : 'sign in', root: '/portal', href: '/(main)/(you)/portal', icon: did ? UserCircle : SignIn },
  ];
  const active = Math.max(0, tabs.findIndex(tab => tab.group === segments[1]));
  const chosen = useSharedValue(active);
  useEffect(() => { chosen.value = theme.reduceMotion ? active : springTo(active, 'snap'); }, [active, theme.reduceMotion, chosen]);

  const count = tabs.length;
  const wide = width - SIDE * 2;
  const row = useAnimatedStyle(() => ({ width: interpolate(tuck.value, [0, 1], [wide, wide - PLAYER - 6]) }));
  const pill = useAnimatedStyle(() => {
    const slot = interpolate(tuck.value, [0, 1], [wide, wide - PLAYER - 6]) / count;
    return { transform: [{ translateX: (chosen.value + 0.5) * slot - PILL / 2 }] };
  });

  // the tabs keep a fade of their own; the player's sinks into it when that tucks in
  const fade = useAnimatedStyle(() => ({ transform: [{ translateY: tuck.value * (GAP + PLAYER) }] }));

  const below = Math.max(insets.bottom - 6, 10);
  const height = below + ROW + (hasPlayer ? GAP + PLAYER : 0);
  const open = tabs[active]!;
  const nav = useTabs({
    label: 'tabs', value: open.group,
    onChange(group) {
      const tab = tabs.find(item => item.group === group)!;
      if (tab !== open) router.navigate(tab.href);
      else if (path === tab.root) void edge.current?.scrollToTop();
      else router.dismissTo(tab.href);
    },
  });

  return <TabEdge ref={edge} page={path} covers={height - insets.bottom} onScrolledAway={event => setAway(event.nativeEvent.away)}
    pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height }}>
    {hasPlayer && <Reanimated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, right: 0, bottom: 0, height: height + RISE }, fade]}>
      <TabFade ground={theme.background} dark={theme.dark} tabs={below + ROW} style={{ flex: 1 }} />
    </Reanimated.View>}
    <TabFade pointerEvents="none" ground={theme.background} dark={theme.dark} tabs={below + ROW} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: below + ROW + RISE }} />
    {hasPlayer && <RadioPlayback><TuckingPlayer tuck={tuck} tucked={tucked} wide={wide} below={below} /></RadioPlayback>}
    <Reanimated.View {...nav.list} style={[{ position: 'absolute', left: SIDE, bottom: below, height: ROW, flexDirection: 'row' }, row]}>
      <Reanimated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, top: 2, width: PILL, height: 44, borderRadius: 22, backgroundColor: theme.text + (theme.dark ? '24' : '14') }, pill]} />
      {tabs.map(({ group, label, icon: TabIcon }) => {
        const { selected, label: _, ...control } = nav.tab(group);
        const you = group === '(you)' && !!did;
        return <Pressable key={group} {...control} accessibilityLabel={label} accessibilityState={{ selected }} accessibilityShowsLargeContentViewer accessibilityLargeContentTitle={label}
          onLongPress={you ? () => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); holdAccount(); } : undefined}
          accessibilityActions={you ? [{ name: 'longpress', label: 'your accounts' }] : undefined}
          onAccessibilityAction={you ? event => { if (event.nativeEvent.actionName === 'longpress') holdAccount(); } : undefined}
          style={{ flex: 1, height: ROW, alignItems: 'center', justifyContent: 'center' }}>
          {you && avatar ? <View style={{ borderRadius: 16, borderWidth: 2, padding: 1, borderColor: selected ? theme.accent : 'transparent' }}><Cover uri={avatar} size={26} round instant /></View>
            : <TabIcon size={26} color={selected ? theme.accent : theme.text} weight={selected ? group === '(search)' ? 'bold' : 'fill' : 'regular'} />}
        </Pressable>;
      })}
    </Reanimated.View>
  </TabEdge>;
}

function TuckingPlayer({ tuck, tucked, wide, below }: { tuck: SharedValue<number>; tucked: boolean; wide: number; below: number }) {
  const theme = useAppearance();
  const player = usePlayback();
  const shape = useAnimatedStyle(() => ({
    left: interpolate(tuck.value, [0, 1], [SIDE, SIDE + wide - PLAYER]),
    width: interpolate(tuck.value, [0, 1], [wide, PLAYER]),
    bottom: interpolate(tuck.value, [0, 1], [below + ROW + GAP, below - (PLAYER - ROW) / 2]),
  }));
  // fade what's on the glass, never the glass: it stops drawing below full opacity
  const full = useAnimatedStyle(() => ({ opacity: interpolate(tuck.value, [0, 0.45], [1, 0], 'clamp') }));
  const disc = useAnimatedStyle(() => ({ opacity: interpolate(tuck.value, [0.35, 0.8], [0, 1], 'clamp') }));
  const { height } = useWindowDimensions();
  const flying = useFlying();
  const cover = useRef<ViewInstance>(null);
  const track = player.current;
  const present = !!track;
  useEffect(() => {
    if (!present) return;
    playerSheet.disc = tucked ? cover.current : null;
    playerSheet.dockTop = height - PLAYER - (tucked ? below - (PLAYER - ROW) / 2 : below + ROW + GAP);
    if (!playerSheet.modal) playerSheet.translation.setValue(playerSheet.dockTop);
    return () => { playerSheet.disc = null; playerSheet.dockTop = undefined; };
  }, [present, tucked, below, height]);
  if (!track) return null;
  return <Glass isInteractive glassEffectStyle="regular" colorScheme={theme.dark ? 'dark' : 'light'} style={[{ position: 'absolute', height: PLAYER, borderRadius: PLAYER / 2 }, shape]}>
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { borderRadius: PLAYER / 2, overflow: 'hidden' }]}>
      <Reanimated.View pointerEvents={tucked ? 'none' : 'box-none'} accessibilityElementsHidden={tucked} style={[{ width: wide, height: PLAYER }, full]}><PlayerBar accessory /></Reanimated.View>
    </View>
    <Reanimated.View pointerEvents={tucked ? 'auto' : 'none'} accessibilityElementsHidden={!tucked} style={[{ position: 'absolute', left: 0, top: 0, width: PLAYER, height: PLAYER }, disc]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open now playing, ${track.metadata.title}`} onPress={() => playerSheet.expand?.()} style={{ padding: 4 }}>
        <View ref={cover} style={flying ? { opacity: 0 } : undefined}><Cover uri={trackArtwork(track)} size={PLAYER - 8} round /></View>
        <ProgressRing />
      </Pressable>
    </Reanimated.View>
  </Glass>;
}

function ProgressRing() {
  const theme = useAppearance();
  const player = usePlayback();
  const heard = usePlaybackTime();
  const time = player.seekPreview ?? heard;
  const duration = player.status.duration || player.current?.metadata.duration_seconds || 0;
  if (!duration || player.live) return null;
  const radius = PLAYER / 2 - 2;
  const around = 2 * Math.PI * radius;
  return <Svg pointerEvents="none" width={PLAYER} height={PLAYER} style={{ position: 'absolute', left: 0, top: 0 }}>
    <Circle cx={PLAYER / 2} cy={PLAYER / 2} r={radius} fill="none" stroke={theme.accent} strokeWidth={2.5} strokeLinecap="round"
      strokeDasharray={`${around * Math.min(1, time / duration)} ${around}`} transform={`rotate(-90 ${PLAYER / 2} ${PLAYER / 2})`} />
  </Svg>;
}
