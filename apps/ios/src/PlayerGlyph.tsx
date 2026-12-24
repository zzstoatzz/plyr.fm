import type { ComponentType } from 'react';
import type { SwappableIcon } from '@plyr/next-core/icons';
import Svg, { Path } from 'react-native-svg';
import { Doodle } from './icon-packs/Doodle';
import { useWornIcon } from './icon-packs/worn';

/** `job`: what an icon pack knows it as, for the controls whose own look depends on it */
export type Glyph = ComponentType<{ size?: number; color?: string; fill?: string; flat?: boolean }> & { job?: SwappableIcon };

function glyph(job: SwappableIcon, path: string): Glyph {
  function PlayerGlyph({ size = 24, color = '#000', flat }: { size?: number; color?: string; fill?: string; flat?: boolean }) {
    const drawing = useWornIcon(size < 17 ? undefined : job);
    return drawing ? <Doodle icon={drawing} size={size} color={color} flat={flat} lean={job === 'play'} /> : <Svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden><Path d={path} /></Svg>;
  }
  return Object.assign(PlayerGlyph, { job });
}

export const PlayGlyph = glyph('play', 'M8.5 5.6v12.8a.8.8 0 0 0 1.2.7l10.3-6.4a.8.8 0 0 0 0-1.4L9.7 4.9a.8.8 0 0 0-1.2.7z');
export const PauseGlyph = glyph('pause', 'M7.4 5h2.2a.9.9 0 0 1 .9.9v12.2a.9.9 0 0 1-.9.9H7.4a.9.9 0 0 1-.9-.9V5.9a.9.9 0 0 1 .9-.9zM14.4 5h2.2a.9.9 0 0 1 .9.9v12.2a.9.9 0 0 1-.9.9h-2.2a.9.9 0 0 1-.9-.9V5.9a.9.9 0 0 1 .9-.9z');
export const PreviousGlyph = glyph('previous', 'M6.9 5h.2a.9.9 0 0 1 .9.9v12.2a.9.9 0 0 1-.9.9h-.2a.9.9 0 0 1-.9-.9V5.9a.9.9 0 0 1 .9-.9zM19 5.5v13a.7.7 0 0 1-1.1.6L9 12.6a.7.7 0 0 1 0-1.2l8.9-6.5A.7.7 0 0 1 19 5.5z');
export const NextGlyph = glyph('next', 'M17.1 5h-.2a.9.9 0 0 0-.9.9v12.2a.9.9 0 0 0 .9.9h.2a.9.9 0 0 0 .9-.9V5.9a.9.9 0 0 0-.9-.9zM5 5.5v13a.7.7 0 0 0 1.1.6L15 12.6a.7.7 0 0 0 0-1.2L6.1 4.9A.7.7 0 0 0 5 5.5z');
