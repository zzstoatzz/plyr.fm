import { router } from 'expo-router';
import { Check, Info, Warning as TriangleAlert, X } from './icons';
import { useEffect, useRef, useState } from 'react';
import { Animated, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOppositeAppearance } from './appearance';
import { glassSurface } from './materials';
import { Text } from './Text';
import { useArrived } from './jam/arrivals';
import { playerSheet } from './player-sheet';
import { toast, useRaised, useToasts, type Toast } from './toast';
import { JobPill } from './JobPill';
import { usePill } from './job-pill';
import { leave, spring } from './motion';

const icons = { success: Check, error: X, info: Info, warning: TriangleAlert };

// the ones already on screen don't slide in again when the messages are put back on top
const seen = new Set<number>();

export function Toasts() {
  const items = useToasts();
  const pill = usePill();
  const raised = useRaised();
  const arrived = useArrived();
  const insets = useSafeAreaInsets();
  // messages wait under what already sits at the top: uploads in progress, or someone joining your jam
  const [pillHeight, setPillHeight] = useState(0);
  const above = Math.max(pill ? pillHeight + 8 : 0, arrived.length ? 64 : 0);
  const cards = items.map(item => <ToastCard key={item.id} item={item} />);
  const over = Platform.OS === 'ios';
  return <>
    <View pointerEvents="box-none" style={styles.anchor}>
      {(!!pill || (!over && cards.length > 0)) && <View testID={over ? undefined : 'toasts'} pointerEvents="box-none" style={styles.stack}>
        {!!pill && <View pointerEvents="box-none" style={styles.pill} onLayout={event => setPillHeight(event.nativeEvent.layout.height)}><JobPill /></View>}
        {!over && cards}
      </View>}
    </View>
    {/* now playing and the sheets are windows over the page, so on iPhone messages get one over those */}
    {over && cards.length > 0 && <FullWindowOverlay key={`${raised}:${items[0].id}`} unstable_accessibilityContainerViewIsModal={false}>
      <View testID="toasts" role="region" aria-live="polite" aria-label="notifications" pointerEvents="box-none" style={[styles.stack, { top: insets.top + 8 + above }]}>{cards}</View>
    </FullWindowOverlay>}
  </>;
}

function ToastCard({ item }: { item: Toast }) {
  const theme = useOppositeAppearance();
  const shown = useRef(new Animated.Value(theme.reduceMotion || seen.has(item.id) ? 1 : 0)).current;
  useEffect(() => { seen.add(item.id); }, [item.id]);
  useEffect(() => {
    if (theme.reduceMotion) { shown.setValue(item.leaving ? 0 : 1); return; }
    (item.leaving ? leave(shown, 0, toast.leave) : spring(shown, 1, 'snap')).start();
  }, [item.leaving, shown, theme.reduceMotion]);
  const Icon = icons[item.type];
  const tint = item.type === 'error' || item.type === 'warning' ? theme.danger : item.type === 'success' ? theme.accent : theme.muted;
  const label = { color: theme.text, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '500' as const };
  const body = <>
    <Icon size={theme.grow(16)} color={tint} strokeWidth={2.5} />
    {/* a long title in good news stays short; what went wrong is always said in full */}
    {item.message ? <Text maxFontSizeMultiplier={2} numberOfLines={item.type === 'success' ? 2 : undefined} style={[label, { flexShrink: 1 }]}>{item.message}</Text> : null}
    {item.action && <Text maxFontSizeMultiplier={2} style={[label, { color: theme.accent, fontWeight: '600' }]}>{item.action.label}{item.action.run ? '' : ' ›'}</Text>}
  </>;
  return <Animated.View testID="toast" role={item.type === 'error' ? 'alert' : 'status'} pointerEvents={item.action ? 'box-none' : 'none'}
    style={[glassSurface(theme), styles.card, { boxShadow: '0px 8px 28px #00000059',
      opacity: shown, transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }] }]}>
    {item.action ? <Pressable accessibilityRole={item.action.run ? 'button' : 'link'} accessibilityLabel={[item.message, item.action.label].filter(Boolean).join('. ')}
      onPress={() => { const action = item.action!; toast.dismiss(item.id); if (action.run) action.run(); else if (action.url === undefined) { playerSheet.close?.(); router.navigate(action.href); } else void Linking.openURL(action.url).catch(() => toast.error('couldn’t open that link')); }}
      style={({ pressed }) => [styles.content, { opacity: pressed ? 0.7 : 1 }]}>{body}</Pressable> : <View style={styles.content}>{body}</View>}
  </Animated.View>;
}

const styles = StyleSheet.create({
  anchor: { height: 0, overflow: 'visible', zIndex: 10 },
  stack: { position: 'absolute', top: 8, left: 12, right: 12, gap: 8, alignItems: 'center', zIndex: 10000 },
  pill: { width: '100%', alignItems: 'center' },
  card: { borderRadius: 10, maxWidth: '100%' },
  content: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 14, minHeight: 44 },
});
