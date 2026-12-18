import type { TextStyle } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { accessLine } from '@plyr/next-core/access/summary';
import { Text } from '../Text';
import { useAuth } from '../auth';
import { useTrackAccess } from './use-track-access';

/** one line for the artist saying who can listen to their closed track; nothing for anyone else */
export function AccessSummary({ track, style }: { track: Track; style: TextStyle }) {
  const { did } = useAuth();
  const line = accessLine(useTrackAccess(track), !!did && did === track.artist.did);
  return line ? <Text testID="now-playing-access" style={style}>{line}</Text> : null;
}
