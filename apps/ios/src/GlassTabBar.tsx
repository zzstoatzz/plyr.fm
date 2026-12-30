import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions, type ViewInstance } from 'react-native';
import { GlassView } from 'expo-glass-effect';
import * as Haptics from 'expo-haptics';
import { router, usePathname, useSegments, type Href } from 'expo-router';
import Reanimated, { cancelAnimation, interpolate, useAnimatedStyle, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';
import { trackArtwork } from '@plyr/next-core/artwork';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { TabEdge, TabFade, TabPick, type TabEdgeRef, type TabPickItem } from '../modules/tab-edge';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { accountSlide, holdAccount } from './account/account-hold';
import { LARGE_TEXT } from './text-size';
import { Cover } from './CatalogPieces';
import { useWornPack } from './icon-packs/worn';
import { springTo } from './motion-ui';
import { usePlayback, usePlaybackTime } from './playback';
import { PlayerBar } from './PlayerBar';
import { playerSheet, useDrawnTrack, useFlying } from './player-sheet';
import { RadioPlayback } from './radio-session';
import { searchAgain } from './search-again';
import { useMyAvatar } from './use-my-avatar';

const SIDE = 14;
const ROW = 48;
const PLAYER = 54;
const GAP = 10;
const RISE = 40;
/** how far a jam's line reaches past the glass; it covers one point of the glass too */
const LINE_OUT = 2 / 3;
const Glass = Reanimated.createAnimatedComponent(GlassView);

/** The iPhone's tabs with no bar behind them: icons over the page as it blurs out, with the player and the selection as the only glass. Scrolling down tucks the player in beside the tabs. */
export function GlassTabBar({ hasPlayer }: { hasPlayer: boolean }) {
  const theme = useAppearance();
  const { did } = useAuth();
  const avatar = useMyAvatar(did);
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const segments: readonly string[] = useSegments();
  const edge = useRef<TabEdgeRef>(null);
  const [away, setAway] = useState(false);
  const tucked = away && hasPlayer;
  const tuck = useSharedValue(0);
  useEffect(() => { tuck.value = theme.reduceMotion ? Number(tucked) : springTo(Number(tucked), 'settle'); }, [tucked, theme.reduceMotion, tuck]);

  const drawings = useWornPack()?.icons;
  const drawn = (job: SwappableIcon) => drawings?.[job] && { picture: drawings[job].src, tinted: !!drawings[job].shape };
  const tabs: (TabPickItem & { root: string; href: Href })[] = [
    { name: '(home)', label: 'home', root: '/', href: '/(main)/(home)', symbol: 'house', openSymbol: 'house.fill', ...drawn('home') },
    { name: '(search)', label: 'search', root: '/search', href: '/(main)/(search)/search', symbol: 'magnifyingglass', openSymbol: 'magnifyingglass', ...drawn('search') },
    { name: '(library)', label: 'library', root: '/library', href: '/(main)/(library)/library', symbol: 'books.vertical', openSymbol: 'books.vertical.fill', ...drawn('library') },
    ...(did ? [{ name: '(publish)', label: 'upload', root: '/upload', href: '/(main)/(publish)/upload' as Href, symbol: 'plus.circle', openSymbol: 'plus.circle.fill', ...drawn('upload') }] : []),
    did ? { name: '(you)', label: 'you', root: '/portal', href: '/(main)/(you)/portal', symbol: 'person.crop.circle', openSymbol: 'person.crop.circle.fill', picture: avatar, round: true, holds: true }
      : { name: '(you)', label: 'sign in', root: '/portal', href: '/(main)/(you)/portal', symbol: 'person.crop.circle.badge.plus', openSymbol: 'person.crop.circle.fill.badge.plus' },
  ];
  const active = Math.max(0, tabs.findIndex(tab => tab.name === segments[1]));
  const wide = width - SIDE * 2;
  const row = useAnimatedStyle(() => ({ width: interpolate(tuck.value, [0, 1], [wide, wide - PLAYER - 6]) }));

  // the tabs keep a fade of their own; the player's sinks into it when that tucks in
  const fade = useAnimatedStyle(() => ({ transform: [{ translateY: tuck.value * (GAP + PLAYER) }] }));

  const below = Math.max(insets.bottom - 6, 10);
  const height = below + ROW + (hasPlayer ? GAP + PLAYER : 0);
  const hold = () => holdAccount(below + ROW + 8);
  const pick = (index: number) => {
    const tab = tabs[index];
    if (!tab) return;
    if (index !== active) router.navigate(tab.href);
    else if (path === '/search') searchAgain();
    else if (path === tab.root) void edge.current?.scrollToTop();
    else router.dismissTo(tab.href);
  };

  return <TabEdge ref={edge} page={path} covers={height - insets.bottom} onScrolledAway={event => setAway(event.nativeEvent.away)}
    pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height }}>
    {hasPlayer && <Reanimated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, right: 0, bottom: 0, height: height + RISE }, fade]}>
      <TabFade ground={theme.background} dark={theme.dark} tabs={below + ROW} style={{ flex: 1 }} />
    </Reanimated.View>}
    <TabFade pointerEvents="none" ground={theme.background} dark={theme.dark} tabs={below + ROW} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: below + ROW + RISE }} />
    {hasPlayer && <RadioPlayback><TuckingPlayer tuck={tuck} tucked={tucked} wide={wide} below={below} /></RadioPlayback>}
    <Reanimated.View {...accountSlide} style={[{ position: 'absolute', left: SIDE, bottom: below, height: ROW }, row]}>
      <TabPick items={tabs.map(({ root: _root, href: _href, ...item }) => item)} open={active} accent={theme.accent} ink={theme.text} dark={theme.dark}
        onPick={event => pick(event.nativeEvent.index)} onHoldTab={hold} style={{ flex: 1 }} />
      {/* at these sizes a hold on the tabs brings up iOS's own large icons, over the accounts; this takes the you tab's touches first */}
      {!!did && fontScale > LARGE_TEXT && <Pressable accessible={false} onPress={() => pick(tabs.length - 1)} onLongPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); hold(); }}
        style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: `${100 / tabs.length}%` }} />}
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
  const track = useDrawnTrack(player.current);
  const present = !!track;
  useEffect(() => {
    if (!present) return;
    playerSheet.disc = tucked ? cover.current : null;
    playerSheet.dockTop = height - PLAYER - (tucked ? below - (PLAYER - ROW) / 2 : below + ROW + GAP);
    if (!playerSheet.modal) playerSheet.translation.setValue(playerSheet.dockTop);
    return () => { playerSheet.disc = null; playerSheet.dockTop = undefined; };
  }, [present, tucked, below, height]);
  if (!track) return null;
  const jamming = !!(player.jam || player.jamElsewhere);
  return <Glass isInteractive glassEffectStyle="regular" colorScheme={theme.dark ? 'dark' : 'light'} style={[{ position: 'absolute', height: PLAYER, borderRadius: PLAYER / 2 }, shape]}>
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { borderRadius: PLAYER / 2, overflow: 'hidden' }]}>
      <Reanimated.View pointerEvents={tucked ? 'none' : 'box-none'} accessibilityElementsHidden={tucked} style={[{ width: wide, height: PLAYER }, full]}><PlayerBar accessory /></Reanimated.View>
    </View>
    <Reanimated.View pointerEvents={tucked ? 'auto' : 'none'} accessibilityElementsHidden={!tucked} style={[{ position: 'absolute', left: 0, top: 0, width: PLAYER, height: PLAYER }, disc]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open now playing, ${track.metadata.title}`} onPress={() => playerSheet.expand?.()} style={{ padding: 4 }}>
        <View ref={cover} style={flying ? { opacity: 0 } : undefined}><Cover uri={trackArtwork(track)} size={PLAYER - 8} round /></View>
        <ProgressRing inset={jamming ? 3 : 2} />
      </Pressable>
    </Reanimated.View>
    {jamming && <JamGlow />}
  </Glass>;
}

/** In a jam the player glows, wherever you are in the app. It sits on the glass so it stretches with it under a finger, and the line covers the glass's own edge: beside it, a dark sliver shows. */
function JamGlow() {
  const theme = useAppearance();
  const breath = useSharedValue(1);
  useEffect(() => {
    if (theme.reduceMotion) { breath.value = 1; return; }
    breath.value = withRepeat(withTiming(0.55, { duration: 4500 }), -1, true);
    return () => cancelAnimation(breath);
  }, [breath, theme.reduceMotion]);
  const glow = useAnimatedStyle(() => ({ opacity: breath.value }));
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <Reanimated.View style={[StyleSheet.absoluteFill, { borderRadius: PLAYER / 2, boxShadow: `0px 0px 22px ${theme.accent}99` }, glow]} />
    {/* only the light breathes: a see-through line would show the glass's edge under it */}
    <View style={{ position: 'absolute', left: -LINE_OUT, right: -LINE_OUT, top: -LINE_OUT, bottom: -LINE_OUT, borderRadius: PLAYER / 2 + LINE_OUT, borderWidth: LINE_OUT + 1, borderColor: theme.accent }} />
  </View>;
}

function ProgressRing({ inset }: { inset: number }) {
  const theme = useAppearance();
  const player = usePlayback();
  const heard = usePlaybackTime();
  const time = player.seekPreview ?? heard;
  const duration = player.status.duration || player.current?.metadata.duration_seconds || 0;
  if (!duration || player.live) return null;
  const radius = PLAYER / 2 - inset;
  const around = 2 * Math.PI * radius;
  return <Svg pointerEvents="none" width={PLAYER} height={PLAYER} style={{ position: 'absolute', left: 0, top: 0 }}>
    <Circle cx={PLAYER / 2} cy={PLAYER / 2} r={radius} fill="none" stroke={theme.accent} strokeWidth={2.5} strokeLinecap="round"
      strokeDasharray={`${around * Math.min(1, time / duration)} ${around}`} transform={`rotate(-90 ${PLAYER / 2} ${PLAYER / 2})`} />
  </Svg>;
}
