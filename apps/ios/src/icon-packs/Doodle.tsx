import { Image, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Painted } from '@plyr/next-core/icon-pack-wearing';

/** a drawing inside the box one of plyr.fm's icons would take, so it never reaches past its button. `lean`: a triangle in the middle of its box looks left of the middle, and plyr.fm's own leans the same way */
export function Doodle({ icon, size, color, off, flat, lean, style }: { icon: Painted; size: number; color?: string; /** a switch that isn't on */ off?: boolean; /** on an accent button, where the drawing's own colors could vanish: its outline in `color` */ flat?: boolean; lean?: boolean; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ width: size, height: size }, style]} pointerEvents="none" accessibilityElementsHidden>
    <Image source={{ uri: off && icon.off || icon.src }} tintColor={icon.shape || flat ? color : undefined} fadeDuration={0} resizeMode="contain"
      style={{ position: 'absolute', left: size * (lean ? 0.09 : 0.03), top: size * 0.03, width: size * 0.94, height: size * 0.94 }} />
  </View>;
}
