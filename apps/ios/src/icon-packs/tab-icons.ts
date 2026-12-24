import { PixelRatio } from 'react-native';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { useWornPack } from './worn';

/** iOS draws the tab bar itself, so it gets the pack's drawing as a picture, or `symbol`, Apple's own, without one */
export function useTabIcons() {
  const icons = useWornPack()?.icons;
  return <const T>(job: SwappableIcon, symbol: T) => {
    const drawing = icons?.[job];
    return drawing ? { src: { uri: drawing.src, width: 28, height: 28, scale: PixelRatio.get() }, renderingMode: drawing.shape ? 'template' as const : 'original' as const } : { sf: symbol };
  };
}
