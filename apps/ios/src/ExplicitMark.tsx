import { View } from 'react-native';
import { useAppearance } from './appearance';
import { Text } from './Text';

/** the E beside an explicit track's title */
export function ExplicitMark({ size = 14 }: { size?: number }) {
  const theme = useAppearance();
  const side = theme.grow(Math.round(size * 1.15 * theme.scale));
  return <View accessible accessibilityRole="image" accessibilityLabel="explicit"
    style={{ width: side, height: side, borderRadius: 3, backgroundColor: theme.muted, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
    <Text maxFontSizeMultiplier={theme.large ? 1 : undefined} style={{ color: theme.background, fontFamily: theme.fontFamily, fontSize: theme.grow(size * 0.7 * theme.scale), fontWeight: '800', lineHeight: theme.grow(size * 0.8 * theme.scale) }}>E</Text>
  </View>;
}
