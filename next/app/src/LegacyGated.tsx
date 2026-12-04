import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Link } from 'expo-router';
import { findLegacyGated, legacyGatedCopy, type LegacyGated } from '@plyr/next-core/publishing/legacy-gated';
import { getAuth, useAuth } from './auth-state';
import { NSID } from './config';
import { createPds } from './pds';
import { confirmTrackDelete } from './publishing/confirm-delete';
import { useAppearance } from './appearance';
import { Lock, Trash, UploadSimple } from './icons';
import { Text } from './Text';

/** On the you tab: tracks gated on the old plyr.fm, which nobody can see or play here. If the read fails, the card stays away. */
export function LegacyGatedCard() {
  const theme = useAppearance();
  const auth = useAuth();
  const [tracks, setTracks] = useState<LegacyGated[]>([]);
  const [deleting, setDeleting] = useState<string>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    if (!auth.did || !auth.rpc) return setTracks([]);
    let live = true;
    const rpc = auth.rpc;
    findLegacyGated(rpc, auth.did, NSID.track as `${string}.${string}.${string}`)
      .then(found => { if (live && getAuth().rpc === rpc) setTracks(found); }, () => {});
    return () => { live = false; };
  }, [auth.did, auth.rpc]);
  if (!tracks.length) return null;
  const copy = legacyGatedCopy(tracks.length);
  // once you've uploaded it again, the old record is all that's left: deleting it clears it from here
  const remove = (track: LegacyGated) => confirmTrackDelete(track.title, () => {
    setDeleting(track.uri); setFailure('');
    createPds(getAuth()).deleteTrack(track.uri).then(
      () => setTracks(list => list.filter(item => item.uri !== track.uri)),
      () => setFailure(`couldn’t delete “${track.title}”. try again.`)
    ).finally(() => setDeleting(undefined));
  });
  const small = { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale };
  return <View accessibilityLabel="tracks that didn’t come over" style={[styles.card, { borderColor: theme.line, backgroundColor: theme.surface }]}>
    <View style={styles.top}>
      <View style={[styles.badge, { backgroundColor: theme.hover }]}><Lock size={21} color={theme.muted} /></View>
      <View style={styles.words}>
        <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, fontWeight: '800' }}>{copy.title}</Text>
        <Text style={{ ...small, lineHeight: 19 * theme.scale }}>{copy.detail}</Text>
      </View>
    </View>
    <View>
      {tracks.slice(0, 5).map(track => <View key={track.uri} style={styles.row}>
        <Text numberOfLines={1} style={{ ...small, flex: 1 }}>{track.title}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`delete ${track.title}`} accessibilityState={{ disabled: !!deleting, busy: deleting === track.uri }} disabled={!!deleting} onPress={() => remove(track)}
          style={({ pressed }) => [styles.icon, { opacity: deleting ? 0.4 : pressed ? 0.6 : 1 }]}><Trash color={theme.muted} size={18} /></Pressable>
      </View>)}
      {tracks.length > 5 && <Text style={{ ...small, paddingVertical: 8 }}>and {tracks.length - 5} more</Text>}
    </View>
    {failure ? <Text accessibilityLiveRegion="polite" style={{ ...small, color: theme.text }}>{failure}</Text> : null}
    <Link href="/(main)/(publish)/upload" asChild>
      <Pressable accessibilityRole="link" style={({ pressed }) => [styles.upload, { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 }]}>
        <UploadSimple size={17} color={theme.onAccent} />
        <Text style={{ color: theme.onAccent, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>upload</Text>
      </Pressable>
    </Link>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 12 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  badge: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  icon: { width: 44, height: 44, marginRight: -6, alignItems: 'center', justifyContent: 'center' },
  upload: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, borderRadius: 12 },
});
