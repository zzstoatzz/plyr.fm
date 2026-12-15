import type { TextStyle } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { accessLine } from '@plyr/next-core/access/summary';
import { Text } from '../Text';
import { useTrackAccess } from './use-track-access';

/** one line saying who can listen to a closed track; nothing for open ones */
export function AccessSummary({ track, style }: { track: Track; style: TextStyle }) {
  const line = accessLine(useTrackAccess(track));
  return line ? <Text testID="now-playing-access" style={style}>{line}</Text> : null;
}
