import { Image, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Painted } from '@plyr/next-core/icon-pack-wearing';

/** a drawing in the box one of plyr.fm's icons would take, a little larger since drawings carry less weight */
export function Doodle({ icon, size, color, off, flat, style }: { icon: Painted; size: number; color?: string; /** a switch that isn't on */ off?: boolean; /** on an accent button, where the drawing's own colors could vanish: its outline in `color` */ flat?: boolean; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ width: size, height: size }, style]} pointerEvents="none" accessibilityElementsHidden>
    <Image source={{ uri: off && icon.off || icon.src }} tintColor={icon.shape || flat ? color : undefined} fadeDuration={0} resizeMode="contain"
      style={{ position: 'absolute', left: -size * 0.2, top: -size * 0.2, width: size * 1.4, height: size * 1.4 }} />
  </View>;
}
