import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { jamWith } from '@plyr/next-core/jam-words';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useFaces } from '../account/faces';
import { useAppearance } from '../appearance';
import { useAuth } from '../auth';
import type { Did } from '../auth-state';
import { X } from '../icons';
import { usePlayback } from '../playback';
import { Text } from '../Text';
import { stacked } from '../stacked';
import { toast } from '../toast';
import { FaceStack } from './FaceStack';
import { enterJam } from './session';

/** This account is in a jam on another device: who with, a way to join from here, and a way out of it. */
export function JamElsewhereBar() {
  const theme = useAppearance();
  const player = usePlayback();
  const { did } = useAuth();
  const [joining, setJoining] = useState(false);
  const jam = player.jamElsewhere;
  // others first: your own face says nothing new
  const people = jam ? [...jam.people.filter(one => one !== did), ...jam.people.filter(one => one === did)] : [];
  const faces = useFaces(people.slice(0, 3));
  if (!jam) return null;
  // nobody else's device holds this account's place, so putting it away is leaving
  const alone = !!did && !!jam.away?.includes(did);
  async function join() {
    if (joining || !jam) return;
    setJoining(true);
    try { await enterJam(player, { host: jam.host as Did, key: jam.key }); }
    catch (error) { toast.error(sayFailure(error, 'couldn’t join the jam. try again.')); }
    finally { setJoining(false); }
  }
  return <View testID="jam-elsewhere" style={{ flexDirection: 'row', flexWrap: theme.large ? 'wrap' : 'nowrap', alignItems: 'center', gap: theme.large ? 0 : 10, paddingLeft: 12, paddingTop: theme.large ? 10 : 0, borderRadius: 14, backgroundColor: theme.accent }}>
    <FaceStack people={people} away={jam.away} size={theme.grow(24)} />
    <Text numberOfLines={2} style={[theme.large ? [stacked.line, { paddingRight: 12 }] : { flex: 1 }, { color: theme.onAccent, fontSize: 15 * theme.scale }]}>you’re in a {jamWith(jam.people, jam.count, did, one => faces[one]?.name)}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="join the jam here" accessibilityState={{ busy: joining }} onPress={() => void join()} hitSlop={4} style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: theme.large ? 0 : 6, marginRight: theme.large ? 'auto' : 0 }}>
      <Text style={{ color: theme.onAccent, fontSize: 13 * theme.scale, fontWeight: '700' }}>{joining ? 'joining…' : 'join here'}</Text>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={alone ? 'leave the jam' : 'hide this'} onPress={player.waveOffJam} style={{ width: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
      <X size={16} color={theme.onAccent} />
    </Pressable>
  </View>;
}
