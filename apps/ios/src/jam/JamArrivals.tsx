import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import type { Href } from 'expo-router';
import { useFaces } from '../account/faces';
import { useAppearance } from '../appearance';
import { useAuth } from '../auth';
import { Cover } from '../CatalogPieces';
import { glassSurface } from '../materials';
import { leave, spring } from '../motion';
import { usePlayback } from '../playback';
import { HEADER_SCALE, Text } from '../Text';
import { seenArrived, useArrived, useWatchArrivals } from './arrivals';
import { jamRoomPath } from '@plyr/next-core/site-paths';

/** At the root, once: the watching, apart from the drawing. */
export function JamWatchHost() { useWatchArrivals(); return null; }

/** Someone joining drops in at the top for a moment. Now playing is a window of its own, so it draws this too. */
export function JamArrivals({ top = 8, navigate }: { top?: number; navigate(target: Href): void }) {
  const arrived = useArrived();
  // the last ones stay drawn while the note leaves
  const [shown, setShown] = useState(arrived);
  const { jam } = usePlayback();
  const { did } = useAuth();
  const theme = useAppearance();
  const faces = useFaces([...shown]);
  const at = useRef(new Animated.Value(0)).current;
  const on = arrived.length > 0;
  useEffect(() => { if (on) setShown(arrived); }, [arrived]);
  useEffect(() => {
    if (on) spring(at, 1, 'soft', { reduce: theme.reduceMotion }).start();
    else leave(at, 0, undefined, { reduce: theme.reduceMotion }).start(({ finished }) => { if (finished) setShown([]); });
  }, [on]);
  if (!jam || !shown.length) return null;
  const said = `${faces[shown[0]]?.name ?? 'someone'}${shown.length > 1 ? ` and ${shown.length - 1} more` : ''} joined ${jam.host === did ? 'your' : 'the'} jam`;
  return <View pointerEvents="box-none" style={[styles.anchor, { top }]}>
    <Animated.View accessibilityLiveRegion="polite" pointerEvents={on ? 'auto' : 'none'} style={{ maxWidth: '100%', opacity: at.interpolate({ inputRange: [0, 0.5], outputRange: [0, 1], extrapolate: 'clamp' }),
      transform: [{ translateY: at.interpolate({ inputRange: [0, 1], outputRange: [-48, 0] }) }, { scale: at.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }] }}>
      <Pressable accessibilityRole="link" accessibilityLabel={said} onPress={() => { seenArrived(); navigate(jamRoomPath(jam.host, jam.key)); }}
        style={({ pressed }) => [glassSurface(theme), styles.note, { opacity: pressed ? 0.8 : 1, boxShadow: theme.dark ? '0px 8px 28px #00000080' : '0px 8px 28px #00000030' }]}>
        <View style={styles.faces}>{shown.slice(0, 3).map((person, index) => <View key={person} style={{ marginLeft: index ? -18 : 0 }}><Cover round instant uri={faces[person]?.avatar} size={44} /></View>)}</View>
        <Text numberOfLines={1} maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={{ flexShrink: 1, color: theme.text, fontSize: 15 * theme.scale, fontWeight: '600' }}>{said}</Text>
      </Pressable>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', left: 12, right: 12, alignItems: 'center', zIndex: 10001 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 6, paddingRight: 18, borderRadius: 999 },
  faces: { flexDirection: 'row' },
});
