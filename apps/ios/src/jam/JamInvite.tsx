import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Track } from '@plyr/next-core/api';
import { trackArtwork } from '@plyr/next-core/artwork';
import type { JamPeople } from '@plyr/next-core/jam-connection';
import { useFaces } from '../account/faces';
import { useAppearance } from '../appearance';
import { Cover, artistName } from '../CatalogPieces';
import { HeroBackdrop } from '../HeroPieces';
import { Text } from '../Text';
import { JamFaces } from './JamFaces';

/** A jam's door: whose it is and, once you're let in, who's there and what's on. */
export function JamInvite({ host, mine, here, now, over, line, children }: { host: string; mine: boolean; here?: JamPeople; now?: Track; over: boolean; line: string; children: ReactNode }) {
  const theme = useAppearance();
  const { height } = useWindowDimensions();
  const face = useFaces([host])[host];
  const people = here?.count && !over ? here : { people: [host], count: 1 };
  return <View style={{ flex: 1, backgroundColor: theme.background }}>
    <HeroBackdrop uri={now ? trackArtwork(now) : face?.avatar} height={height * 0.7} />
    <SafeAreaView edges={['bottom']} style={styles.page}>
      {/* only large text ever scrolls; the button stays put */}
      <ScrollView alwaysBounceVertical={false} style={styles.scroll} contentContainerStyle={styles.about}>
        <View style={[styles.room, over && { opacity: 0.45 }]}><JamFaces here={people} me={mine ? host : undefined} host={host} bare={people.count === 1} /></View>
        <View style={styles.words}>
          <Text accessibilityRole="header" numberOfLines={2} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 28 * theme.scale, fontWeight: '800', letterSpacing: -0.6, textAlign: 'center' }}>
            {over ? 'this jam is over' : mine ? 'your jam' : face?.name ? `${face.name}’s jam` : 'a jam'}</Text>
          <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, textAlign: 'center' }}>{line}</Text>
        </View>
        {now && !over && <View style={styles.now}>
          <Cover uri={trackArtwork(now)} size={52} radius={10} />
          <View style={{ flexShrink: 1 }}>
            <Text style={{ color: theme.muted, fontSize: 12 * theme.scale }}>playing now</Text>
            <Text numberOfLines={1} style={{ color: theme.text, fontSize: 15 * theme.scale, fontWeight: '700' }}>{now.metadata.title}</Text>
            <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 14 * theme.scale }}>{artistName(now)}</Text>
          </View>
        </View>}
      </ScrollView>
      <View style={styles.acts}>{children}</View>
    </SafeAreaView>
  </View>;
}

const styles = StyleSheet.create({
  // the page fades out for 40 above the player
  page: { flex: 1, paddingHorizontal: 20, paddingBottom: 40, gap: 16 },
  // edge to edge, so it doesn't cut the shadows around the faces
  scroll: { flex: 1, marginHorizontal: -20 },
  about: { flexGrow: 1, paddingHorizontal: 20, gap: 16 },
  room: { flex: 1, minHeight: 200 },
  words: { gap: 6 },
  now: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
  acts: { gap: 10 },
});
