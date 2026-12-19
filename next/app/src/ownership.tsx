import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import type { TrackBuyers } from '@plyr/next-core/track-buyers';
import { releaseOwnership, trackOwnership, type Ownership, type OwnershipEvidence } from '@plyr/next-core/ownership';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { useGatedWarm } from './gated-warm';
import { Check } from './icons';
import { Text } from './Text';
import { trackBuyers } from './track-extras';

/** who bought a track, cached for the session; quiet on failure */
export function useTrackBuyers(id: string | undefined): TrackBuyers | undefined {
  const [found, setFound] = useState<{ id: string; buyers: TrackBuyers }>();
  useEffect(() => {
    if (!id) return;
    let live = true;
    trackBuyers.load(id).then(buyers => { if (live) setFound({ id, buyers }); }, () => {});
    return () => { live = false; };
  }, [id]);
  return !id ? undefined : found?.id === id ? found.buyers : trackBuyers.peek(id);
}

/**
 * Whether this account owns `track` (core `trackOwnership`): every buy link, buy card and access panel reads this,
 * so none of them offers to sell a buyer what they already have. `rules`, where a surface has read them, lets a
 * grant through a purchase rule count too.
 */
export function useOwnership(track: Track, rules?: OwnershipEvidence['rules']): Ownership | undefined {
  const auth = useAuth();
  const buyers = useTrackBuyers(track.id);
  const granted = useGatedWarm(track, !!auth.agent);
  return trackOwnership(track, { viewer: auth.did, buyers, granted, rules });
}

/** the same for a release, from one of its tracks' buyers (a receipt for the release covers each track) */
export function useReleaseOwnership(release: { uri: string; artist: string; track?: string }): Ownership | undefined {
  const auth = useAuth();
  const buyers = useTrackBuyers(release.track);
  return releaseOwnership(release, { viewer: auth.did, buyers });
}

/** "you bought this on bazaar", where a buy link would otherwise be; nothing for the artist's own */
export function OwnedLine({ owned }: { owned: Ownership | undefined }) {
  const theme = useAppearance();
  if (owned?.kind !== 'bought') return null;
  return <View testID="owned-line" style={styles.line}>
    <Check size={16 * theme.scale} color={theme.muted} />
    <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale }}>{owned.line}</Text>
  </View>;
}

const styles = StyleSheet.create({ line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44 } });
