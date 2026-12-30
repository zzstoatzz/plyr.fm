import { useAppearance } from './appearance';
import { CaretLeft as ChevronLeft, CaretRight as ChevronRight } from './icons';
import { Children, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions, type ScrollViewInstance } from 'react-native';
import { CoverWaits } from './CatalogPieces';
import { pageFrame } from './controls';
import { PlayerControl } from './PlayerControl';

/** How wide a shelf's card is, the same on every shelf. Large words get nearly the whole screen, with the next card's edge showing. */
export function useShelfCard() {
  const { scale, large } = useAppearance();
  const { width } = useWindowDimensions();
  return large ? Math.min(420, width - 2 * pageFrame.paddingHorizontal - 28) : 220 * scale;
}

export function HomeShelf({ testID, heading, label, busy = false, snap, children }: {
  testID: string; heading: ReactNode; label: string; busy?: boolean;
  /** card width plus gap, so a swipe rests on a card's edge rather than halfway through one */
  snap?: number; children: ReactNode;
}) {
  const colors = useAppearance();
  const scroller = useRef<ScrollViewInstance>(null);
  const [view, setView] = useState({ width: 0, content: 0, offset: 0 });
  // cards sit about 220 apart; one past the edge is ready before a swipe, the rest load once the shelf moves
  const near = Math.ceil(view.width / 228) + 1;
  const overflow = view.content > view.width + 1;
  const page = (direction: 1 | -1) => scroller.current?.scrollTo({ x: Math.max(0, view.offset + direction * view.width * 0.8), animated: !colors.reduceMotion });
  return <View testID={testID} style={styles.section}>
    <View style={styles.header}>
      <View style={styles.heading}>{heading}</View>
      {overflow && view.width >= 600 && <View style={{ flexDirection: 'row' }}>
        <PlayerControl icon={ChevronLeft} label={`Previous ${label}`} disabled={view.offset <= 0} onPress={() => page(-1)} />
        <PlayerControl icon={ChevronRight} label={`Next ${label}`} disabled={view.offset + view.width >= view.content - 1} onPress={() => page(1)} />
      </View>}
    </View>
    <ScrollView ref={scroller} horizontal testID={`${testID}-items`} showsHorizontalScrollIndicator={false} scrollEnabled={!busy} contentContainerStyle={styles.items}
      snapToInterval={snap} decelerationRate={snap ? 'fast' : undefined}
      accessibilityState={{ busy }} scrollEventThrottle={32}
      onLayout={event => { const { width } = event.nativeEvent.layout; setView(previous => ({ ...previous, width })); }}
      onContentSizeChange={content => setView(previous => ({ ...previous, content }))}
      onScroll={event => { const offset = event.nativeEvent.contentOffset.x; setView(previous => ({ ...previous, offset })); }}>
      {Children.map(children, (card, index) => <CoverWaits.Provider value={index >= near && view.offset <= 0}>{card}</CoverWaits.Provider>)}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 6 }, header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  heading: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  items: { gap: 8 },
});
