import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import type { Track } from '@plyr/next-core/api';
import { audienceTitle, trackAudience } from '@plyr/next-core/access/audience';
import { useAppearance } from '../appearance';
import { Globe, Tag, UserCircle } from '../icons';
import { Text } from '../Text';

/** the artist's own track: what's set now, in words, and the way to change it */
export function AudienceRow({ track }: { track: Track }) {
  const theme = useAppearance();
  const audience = trackAudience(track);
  const title = audienceTitle(audience);
  const Glyph = audience === 'everyone' ? Globe : audience === 'supporters' ? Tag : UserCircle;
  return <Pressable accessibilityRole="link" accessibilityLabel={`who can listen: ${title}. change`}
    onPress={() => router.push({ pathname: '/edit-track/[id]', params: { id: track.id, section: 'who-can-listen' } })}
    style={({ pressed }) => [styles.row, { borderColor: theme.line, backgroundColor: pressed ? theme.hover : 'transparent' }]}>
    <Glyph size={18 * theme.scale} color={theme.accent} />
    <View style={{ flexShrink: 1, minWidth: 0 }}>
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale, lineHeight: 16 * theme.scale }}>who can listen</Text>
      <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, lineHeight: 20 * theme.scale, fontWeight: '700' }}>{title}</Text>
    </View>
    <View style={[styles.change, { backgroundColor: theme.raised }]}>
      <Text style={{ color: theme.accent, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '700' }}>change</Text>
    </View>
  </Pressable>;
}

const styles = StyleSheet.create({
  row: { alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingLeft: 14, paddingRight: 6, paddingVertical: 6, borderRadius: 26, borderWidth: 1 },
  change: { flexShrink: 0, minHeight: 38, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 19 },
});
