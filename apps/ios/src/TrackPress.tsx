import * as Haptics from 'expo-haptics';
import { useRef, useState } from 'react';
import { usePanGesture } from 'react-native-gesture-handler';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { trackArtwork } from '@plyr/next-core/artwork';
import { useAppearance } from './appearance';
import { artistName, Cover, trackMeta } from './CatalogPieces';
import { cardSurface } from './materials';
import { Text } from './Text';
import { createMenuSlide, type MenuSlide } from './menu-slide';
import { TrackMenu } from './TrackMenu';
import type { Anchor } from './Sheet';
import { useTrackLike } from './likes';

/**
 * Long press on any track row: a haptic tick, then the row lifts with its menu beside it. The same finger can slide
 * to an action and let go to do it; lifted anywhere else, the menu stays for a tap.
 * A native recognizer, so a row that re-renders on every playback tick still sees the hold.
 */
export function useTrackPress(track: Track, returnTo?: string) {
  const row = useRef<ViewInstance>(null);
  const [anchor, setAnchor] = useState<Anchor>();
  const made = useRef<MenuSlide>(null);
  const slide = made.current ??= createMenuSlide(() => void Haptics.selectionAsync().catch(() => {}));
  const held = useRef(false);
  function open() {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const node = row.current;
    if (!node) return;
    node.measureInWindow((x, y, width, height) => { if (width) setAnchor({ x, y, width, height }); });
  }
  const menu = anchor && <TrackMenu track={track} returnTo={returnTo} close={() => setAnchor(undefined)}
    lift={{ anchor, slide, preview: <TrackPreview track={track} height={anchor.height} /> }} />;
  // a pan, not a long press: it goes on reporting the finger once the hold is recognized
  const hold = usePanGesture({
    runOnJS: true, activateAfterLongPress: 350, maxPointers: 1,
    onActivate: event => { held.current = true; slide.begin({ x: event.absoluteX, y: event.absoluteY }); open(); },
    onUpdate: event => { if (held.current) slide.over({ x: event.absoluteX, y: event.absoluteY }); },
    onFinalize: event => {
      if (!held.current) return;
      held.current = false;
      slide.lift(event.canceled ? undefined : { x: event.absoluteX, y: event.absoluteY });
    },
  });
  return { row, hold, menu };
}

function TrackPreview({ track, height }: { track: Track; height: number }) {
  const theme = useAppearance();
  const { count } = useTrackLike(track);
  return <View style={[styles.row, cardSurface(theme), { minHeight: height, backgroundColor: theme.raised }]}>
    <Cover uri={trackArtwork(track)} size={Math.min(48, height - 12)} />
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{track.metadata.title}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{artistName(track)}</Text>
      <Text numberOfLines={1} style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale }}>{trackMeta(track, count)}</Text>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12 },
});
