import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View, type AccessibilityRole, type TextStyle } from 'react-native';
import { marqueePlan } from '@plyr/next-core/marquee';
import { useAppearance } from './appearance';
import { Text } from './Text';

/** One line that never wraps: text wider than its line glides through it on a loop, or ends in an ellipsis with reduced motion. */
export function Marquee({ text, style, testID, accessibilityRole }: { text: string; style: TextStyle; testID?: string; accessibilityRole?: AccessibilityRole }) {
  const theme = useAppearance();
  const [box, setBox] = useState(0);
  const [natural, setNatural] = useState(0);
  const plan = marqueePlan(natural, box, theme.reduceMotion);
  const offset = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    offset.setValue(0);
    if (!plan) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.delay(plan.holdMs),
      Animated.timing(offset, { toValue: -plan.distance, duration: plan.travelMs, easing: Easing.linear, useNativeDriver: true, isInteraction: false }),
      Animated.timing(offset, { toValue: 0, duration: 0, useNativeDriver: true, isInteraction: false }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [offset, plan?.distance, plan?.travelMs, plan?.holdMs]);

  const width = Math.ceil(natural) + 1;
  return <View testID={testID} accessible={!!accessibilityRole} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityRole && text} style={styles.box} onLayout={event => setBox(event.nativeEvent.layout.width)}>
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.ruler}>
      <Text {...one} style={[style, styles.measured]} onLayout={event => setNatural(event.nativeEvent.layout.width)}>{text}</Text>
    </View>
    {plan ? <Animated.View style={[styles.row, { width: width * 2 + plan.gap, transform: [{ translateX: offset }] }]}>
      <Text {...one} style={[style, { width }]}>{text}</Text>
      <Text {...one} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[style, { width, marginLeft: plan.gap }]}>{text}</Text>
    </Animated.View> : <Text {...one} style={style}>{text}</Text>}
  </View>;
}

// it glides instead of wrapping, so it stops growing where a line would hold only a word
const one = { numberOfLines: 1, maxFontSizeMultiplier: 2 } as const;

const styles = StyleSheet.create({
  box: { overflow: 'hidden', flexShrink: 1, minWidth: 0, maxWidth: '100%' },
  ruler: { position: 'absolute', left: 0, top: 0, width: 4000, opacity: 0, flexDirection: 'row' },
  measured: { flexShrink: 0 },
  row: { flexDirection: 'row' },
});
